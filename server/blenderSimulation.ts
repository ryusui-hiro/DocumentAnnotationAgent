import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { constants, rmSync } from 'node:fs';
import { access, mkdtemp, open, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, type RunEvent } from '../src/runs/runs';
import { judge, parseTabletopInput, parseTabletopSample, sceneProblems, tabletopLimits, type TabletopInput, type TabletopSample } from '../src/runs/tabletop';

const script = fileURLToPath(new URL('./blender/tabletop.py', import.meta.url));
const temporaryPrefix = 'astra-simulation-';
export const simulationLimits = { active: 4, kept: 200, keepMs: 30 * 60_000, runMs: 60_000, waitMs: 5_000, outputBytes: 30_000_000 } as const;

export class SimulationError extends Error { constructor(message: string, readonly status: number) { super(message); } }
type Event = RunEvent<TabletopSample>;
type Job = { inputDigest: string; events: Event[]; wake: Set<() => void>; child: ChildProcess | null; directory: string; stop: '' | 'cancelled' | 'time' | 'size'; endedAt: number };

async function executable(path: string) { try { await access(path, constants.X_OK); return (await stat(path)).isFile(); } catch { return false; } }
/** The installed Blender: BLENDER_BIN, then PATH, then the usual macOS place. Null when there is none or it is turned off. */
export async function findBlender(env: NodeJS.ProcessEnv = process.env): Promise<{ path: string; version: string } | null> {
  if (env.SIMULATION_DISABLED === 'true') return null;
  const names = process.platform === 'win32' ? ['blender.exe'] : ['blender'];
  const candidates = env.BLENDER_BIN ? [env.BLENDER_BIN] : [...(env.PATH ?? '').split(delimiter).filter(Boolean).flatMap((folder) => names.map((name) => join(folder, name))), ...(process.platform === 'darwin' ? ['/Applications/Blender.app/Contents/MacOS/Blender'] : [])];
  for (const path of candidates) {
    if (!await executable(path)) continue;
    const output = await new Promise<string>((resolve) => { execFile(path, ['--version'], { timeout: 20_000, windowsHide: true, env: childEnvironment(env) }, (error, stdout) => resolve(error ? '' : stdout)); });
    const version = /^Blender (\d+\.\d+\.\d+)/mu.exec(output)?.[1];
    if (version) return { path, version };
  }
  return null;
}
/** Blender gets no API keys and no user settings. */
function childEnvironment(env: NodeJS.ProcessEnv, home?: string): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'USERPROFILE', 'LANG'].flatMap((key) => env[key] === undefined ? [] : [[key, env[key]]]));
  return home ? { ...kept, BLENDER_USER_RESOURCES: home } : kept;
}

/** Runs checked tabletop scenes in Blender, one process per run id, and keeps their events so a client can come back. */
export class BlenderSimulation {
  private jobs = new Map<string, Job>();
  private found: Promise<{ path: string; version: string } | null> | undefined;
  constructor(private find = () => findBlender(), private limits: { active: number; kept: number; keepMs: number; runMs: number; waitMs: number; outputBytes: number } = simulationLimits) {
    process.once('exit', this.stopAll);
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, this.leave);
    void removeStale();
  }
  private stopAll = () => { for (const job of this.jobs.values()) { job.child?.kill('SIGKILL'); if (job.directory) rmSync(job.directory, { recursive: true, force: true }); } };
  /** Leaves neither a process nor a folder behind, then lets the signal end the server as usual. */
  private leave = (signal: NodeJS.Signals) => { this.close(); process.kill(process.pid, signal); };
  close() { process.removeListener('exit', this.stopAll); for (const signal of ['SIGTERM', 'SIGINT'] as const) process.removeListener(signal, this.leave); this.stopAll(); }

  blender() { return this.found ??= this.find(); }
  async status() { const blender = await this.blender(); return { available: Boolean(blender), id: 'blender-bullet', version: blender?.version ?? '' }; }

  /** Starts a run, or reports the one that already has this id. The same id with another scene is refused. */
  async start(runId: string, version: string, value: unknown): Promise<{ known: boolean }> {
    let input: TabletopInput;
    try { input = parseTabletopInput(value); } catch (error) { throw new SimulationError(error instanceof Error ? error.message : 'The scene can’t be read.', 400); }
    const inputDigest = await digest(input); const blender = await this.blender();
    const known = this.jobs.get(runId);
    if (known) { if (known.inputDigest !== inputDigest) throw new SimulationError('This run id was already used for another scene.', 409); return { known: true }; }
    if (!blender) throw new SimulationError('Blender was not found on this computer.', 503);
    if (blender.version !== version) throw new SimulationError(`This computer has Blender ${blender.version}, not ${version}.`, 409);
    const problems = sceneProblems(input);
    if (problems.length) throw new SimulationError(problems.map(({ code, ids }) => `${code}: ${ids.join(', ')}`).join('; '), 422);
    this.prune();
    if ([...this.jobs.values()].filter((job) => !job.endedAt).length >= this.limits.active) throw new SimulationError(`${this.limits.active} simulations are already running.`, 429);
    const job: Job = { inputDigest, events: [], wake: new Set(), child: null, directory: '', stop: '', endedAt: 0 };
    this.jobs.set(runId, job);
    void this.execute(runId, job, input, blender.path);
    return { known: false };
  }

  /** Events from a sequence number on, waiting a little for new ones. Null: this server has no such run. */
  async events(runId: string, from: number): Promise<{ events: Event[]; finished: boolean } | null> {
    const job = this.jobs.get(runId);
    if (!job) return null;
    if (job.events.length <= from && !job.endedAt) await new Promise<void>((resolve) => { const done = () => { clearTimeout(timer); job.wake.delete(done); resolve(); }; const timer = setTimeout(done, this.limits.waitMs); job.wake.add(done); });
    return { events: job.events.slice(from, from + 500), finished: Boolean(job.endedAt) };
  }

  /** The run counts as stopped when Blender has gone, which the events then say. */
  cancel(runId: string): boolean {
    const job = this.jobs.get(runId);
    if (!job) return false;
    this.stop(job, 'cancelled');
    return true;
  }

  private stop(job: Job, why: Job['stop']) {
    if (job.endedAt || job.stop) return;
    job.stop = why; const child = job.child;
    child?.kill('SIGTERM');
    if (child) setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 2_000).unref();
  }

  private async execute(runId: string, job: Job, input: TabletopInput, path: string) {
    let broken = '';
    const say = (event: Record<string, unknown>) => { job.events.push({ runId, seq: job.events.length, ...event } as Event); for (const wake of [...job.wake]) wake(); };
    try {
      const directory = job.directory = await mkdtemp(join(tmpdir(), temporaryPrefix));
      const [source, target] = [join(directory, 'input.json'), join(directory, 'events.jsonl')];
      await writeFile(source, JSON.stringify(input), { mode: 0o600 }); await writeFile(target, '', { mode: 0o600 });
      if (!job.stop) {
        const child = spawn(path, ['--background', '--factory-startup', '--offline-mode', '--python-exit-code', '3', '--python', script, '--', source, target], { cwd: directory, env: childEnvironment(process.env, directory), stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
        job.child = child;
        const exited = new Promise<number | null>((resolve) => { child.once('error', () => resolve(-1)); child.once('exit', (code) => resolve(code)); });
        const timer = setTimeout(() => this.stop(job, 'time'), this.limits.runMs);
        const file = await open(target, 'r'); let offset = 0; let rest = Buffer.alloc(0);
        const read = async () => {
          const buffer = Buffer.alloc(256 * 1024);
          for (;;) {
            const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
            if (!bytesRead) return;
            offset += bytesRead;
            if (offset > this.limits.outputBytes) { this.stop(job, 'size'); return; }
            const lines = Buffer.concat([rest, buffer.subarray(0, bytesRead)]); const end = lines.lastIndexOf(10) + 1;
            rest = Buffer.from(lines.subarray(end));
            for (const line of lines.subarray(0, end).toString('utf8').split('\n')) if (line && !broken) {
              if (job.events.length >= tabletopLimits.samples) { this.stop(job, 'size'); return; }
              try { say({ type: 'sample', data: parseTabletopSample(JSON.parse(line)) }); } catch { broken = 'The simulator sent something unreadable.'; this.stop(job, 'size'); }
            }
          }
        };
        try {
          let code: number | null | undefined;
          while (code === undefined) { code = await Promise.race([exited, new Promise<undefined>((resolve) => { setTimeout(() => resolve(undefined), 60); })]); await read(); }
          if (code !== 0 && !job.stop) broken ||= code === -1 ? 'Blender could not be started.' : `Blender ended with code ${code ?? 'none'}.`;
        } finally { clearTimeout(timer); await file.close(); }
      }
    } catch { broken ||= 'The simulation could not be run on this computer.'; job.child?.kill('SIGKILL'); }
    if (job.directory) await rm(job.directory, { recursive: true, force: true }).catch(() => undefined);
    job.directory = '';
    // The flags change while the lines above wait.
    const why = job.stop as Job['stop'];
    job.child = null; job.endedAt = Date.now();
    if (broken) say({ type: 'finished', outcome: 'error', reason: broken });
    else if (why === 'cancelled') say({ type: 'finished', outcome: 'cancelled' });
    else if (why) say({ type: 'finished', outcome: 'error', reason: why === 'time' ? `Stopped after ${this.limits.runMs / 1000} seconds.` : 'The simulation sent too much.' });
    else say({ type: 'finished', ...judge(input, job.events.flatMap((event) => event.type === 'sample' ? [{ seq: event.seq, data: event.data }] : [])) });
  }

  private prune() {
    const ended = [...this.jobs].filter(([, job]) => job.endedAt).sort(([, a], [, b]) => a.endedAt - b.endedAt);
    for (const [index, [runId, job]] of ended.entries()) if (Date.now() - job.endedAt > this.limits.keepMs || ended.length - index > this.limits.kept) this.jobs.delete(runId);
  }
}

/** Folders left by a server that was killed in the middle of a run. */
async function removeStale() {
  try {
    for (const name of await readdir(tmpdir())) if (name.startsWith(temporaryPrefix)) { const path = join(tmpdir(), name); if (Date.now() - (await stat(path)).mtimeMs > 3_600_000) await rm(path, { recursive: true, force: true }); }
  } catch { /* The next start tries again. */ }
}
