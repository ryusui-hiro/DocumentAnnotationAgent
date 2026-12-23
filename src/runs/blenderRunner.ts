import type { Runner, RunEvent, RunListener } from './runs';
import { parseTabletopSample, sceneProblems, type TabletopInput, type TabletopSample } from './tabletop';

type Send = (path: string, init?: RequestInit) => Promise<Response>;
export type BlenderStatus = { available: boolean; version: string };
export async function blenderStatus(send: Send): Promise<BlenderStatus> {
  try { const response = await send('/api/simulation'); const body = response.ok ? await response.json() as Partial<BlenderStatus> : {}; return { available: body.available === true, version: String(body.version ?? '') }; } catch { return { available: false, version: '' }; }
}
const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const errorOf = async (response: Response) => { try { return String((await response.json() as { error?: unknown }).error ?? `HTTP ${response.status}`); } catch { return `HTTP ${response.status}`; } };

/** Runs scenes in the Blender of the local API. It only sends numbers and ids; the server owns the script. */
export function createBlenderRunner<Input extends { scene: TabletopInput }>(version: string, send: Send, pauseMs = 200): Runner<Input, TabletopSample> {
  const stopping = new Set<string>();
  const stop = (runId: string) => send(`/api/simulation/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' }).catch(() => undefined);
  const follow = async (runId: string, from: number, listener: RunListener<TabletopSample>, open: () => boolean) => {
    let next = from; let failures = 0;
    while (open()) {
      let response: Response;
      try { response = await send(`/api/simulation/runs/${encodeURIComponent(runId)}/events?from=${next}`); } catch { failures += 1; if (failures > 3) { if (open()) listener.closed('The simulator can’t be reached.'); return; } await wait(pauseMs * failures); continue; }
      if (!open()) return;
      if (!response.ok) { listener.closed(await errorOf(response)); return; }
      failures = 0;
      const body = await response.json() as { events: Array<RunEvent<unknown>>; finished: boolean };
      for (const event of body.events) {
        if (!open()) return;
        next = event.seq + 1;
        listener.event(event.type === 'sample' ? { ...event, data: parseTabletopSample(event.data) } : event);
        if (event.type === 'finished') return;
      }
      await wait(pauseMs);
    }
  };
  const listen = (work: (open: () => boolean) => Promise<void>, listener: RunListener<TabletopSample>) => {
    let active = true;
    void work(() => active).catch((error: unknown) => { if (active) listener.closed(error instanceof Error ? error.message : String(error)); });
    return () => { active = false; };
  };
  return {
    id: 'blender-bullet', version, kind: 'simulation',
    check: ({ scene }) => version ? sceneProblems(scene).map(({ code, ids }) => `${code}: ${ids.join(', ')}`) : ['Blender was not found on this computer.'],
    start: ({ runId, input }, listener) => listen(async (open) => {
      // The same run id every time: a request whose answer was lost can't start a second simulation.
      for (let attempt = 1; open(); attempt += 1) {
        let response: Response;
        try { response = await send('/api/simulation/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId, version, scene: input.scene }) }); } catch { if (attempt >= 3) { if (open()) listener.closed('The simulator can’t be reached.'); return; } await wait(pauseMs * attempt); continue; }
        if (response.status >= 500 && response.status !== 503) { if (open()) listener.closed(await errorOf(response)); return; }
        // A refusal is certain: nothing was started.
        if (!response.ok) { const reason = await errorOf(response); if (open()) listener.event({ runId, seq: 0, type: 'finished', outcome: 'error', reason }); return; }
        break;
      }
      // Stopping was asked for before the simulator knew the run.
      if (stopping.has(runId)) await stop(runId);
      await follow(runId, 0, listener, open);
    }, listener),
    attach: (runId, fromSeq, listener) => listen((open) => follow(runId, fromSeq, listener, open), listener),
    cancel(runId) { stopping.add(runId); void stop(runId); },
  };
}
