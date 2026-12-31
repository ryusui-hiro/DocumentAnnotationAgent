import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, chmod, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import JSZip from 'jszip';

export const NODE_VERSION = 'v24.21.0';
export const bundledDemoPdfNames = ['demo-specification.pdf', 'fictional-termination-contract.pdf', 'demos/product-hunt-termination-contract.pdf', 'demos/openai-paper-selected.pdf'];
export const bundledDemoAssetNames = [...bundledDemoPdfNames, 'demos/customer-feedback-demo.xlsx', 'demos/customer-churn-risk-demo.xlsx', 'demos/openai-paper-preview.json', 'demos/openai-paper-ocr.json'];
export const bundledApiSharedSourceNames = ['annotationStatus.ts', 'taskPlan.ts', 'types.ts', 'validatorSnapshotSignature.ts', 'csv.ts', 'pdfAnnotation.ts', 'intentAnnotation.ts', 'evidenceReport.ts', 'modelCapabilities.ts', 'videoAnalysis.ts', 'videoMotion.ts', 'searchText.ts', 'textTarget.ts', 'paperOcrTypes.ts', 'shapes.ts', 'embed/session.ts', 'embed/mcpProtocol.ts', 'recipeChecks.ts', 'stepProposals.ts', 'providerAdapter.ts', 'runs/runs.ts', 'runs/tabletop.ts'];
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = join(ROOT, 'src-tauri', 'resources', 'desktop-runtime');
const CACHE = join(ROOT, '.cache', 'desktop-runtime');

export function desktopTarget(targetTriple) {
  if (/^(aarch64|arm64)-apple-darwin$/.test(targetTriple)) {
    return { targetTriple, platform: 'darwin', arch: 'arm64', archive: `node-${NODE_VERSION}-darwin-arm64.tar.gz`, nativePlatform: 'darwin', nativeArch: 'arm64' };
  }
  if (/^x86_64-apple-darwin$/.test(targetTriple)) {
    return { targetTriple, platform: 'darwin', arch: 'x64', archive: `node-${NODE_VERSION}-darwin-x64.tar.gz`, nativePlatform: 'darwin', nativeArch: 'x64' };
  }
  if (/^aarch64-pc-windows-msvc$/.test(targetTriple)) {
    return { targetTriple, platform: 'win32', arch: 'arm64', archive: `node-${NODE_VERSION}-win-arm64.zip`, nativePlatform: 'win32', nativeArch: 'arm64', windows: true };
  }
  if (/^x86_64-pc-windows-msvc$/.test(targetTriple)) {
    return { targetTriple, platform: 'win32', arch: 'x64', archive: `node-${NODE_VERSION}-win-x64.zip`, nativePlatform: 'win32', nativeArch: 'x64', windows: true };
  }
  if (/^aarch64-unknown-linux-gnu$/.test(targetTriple)) {
    return { targetTriple, platform: 'linux', arch: 'arm64', archive: `node-${NODE_VERSION}-linux-arm64.tar.gz`, nativePlatform: 'linux', nativeArch: 'arm64', nativeLibc: 'glibc' };
  }
  if (/^x86_64-unknown-linux-gnu$/.test(targetTriple)) {
    return { targetTriple, platform: 'linux', arch: 'x64', archive: `node-${NODE_VERSION}-linux-x64.tar.gz`, nativePlatform: 'linux', nativeArch: 'x64', nativeLibc: 'glibc' };
  }
  throw new Error(`Unsupported desktop target triple: ${targetTriple}. Supported targets: macOS x64/arm64, Windows x64/arm64, and Linux GNU x64/arm64.`);
}

async function sha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH',
  'EAI_AGAIN', 'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);

function errorChain(error) {
  const chain = [];
  for (let current = error; current && chain.length < 5; current = current.cause) chain.push(current);
  return chain;
}

// Allowlist only: disk, TLS certificate and unknown errors fail immediately.
function isTransientDownloadError(error) {
  return errorChain(error).some((item) => item.transient === true || item.name === 'TimeoutError' || TRANSIENT_NETWORK_CODES.has(item.code));
}

// `consume` runs inside the attempt, so an interrupted body restarts the whole request.
async function fetchWithRetry(url, consume, {
  fetchImpl = fetch, sleep = delay, now = Date.now, attempts = 4, attemptMs = 240_000, totalMs = 600_000,
} = {}) {
  const deadline = now() + totalMs;
  for (let attempt = 1; ; attempt += 1) {
    const remaining = deadline - now();
    if (remaining <= 0) throw new Error(`Timed out downloading ${url}.`);
    const signal = AbortSignal.timeout(Math.min(attemptMs, remaining));
    try {
      const response = await fetchImpl(url, { redirect: 'follow', signal });
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        const transient = response.status >= 500 || response.status === 408 || response.status === 429;
        throw Object.assign(new Error(`HTTP ${response.status}`), { transient });
      }
      return await consume(response);
    } catch (error) {
      const code = errorChain(error).map((item) => item.code).find((value) => typeof value === 'string');
      const reason = `${error?.message ?? 'Download failed'}${code ? ` [${code}]` : ''}`;
      const waitMs = 1_000 * 2 ** (attempt - 1);
      if ((!isTransientDownloadError(error) && !(signal.aborted && error?.name === 'AbortError')) || attempt >= attempts || now() + waitMs >= deadline) {
        throw new Error(`Download failed on attempt ${attempt}/${attempts}: ${url}: ${reason}`, { cause: error });
      }
      console.warn(`Download attempt ${attempt}/${attempts} failed: ${url}: ${reason}. Retrying in ${waitMs} ms.`);
      await sleep(waitMs);
    }
  }
}

async function download(url, destination, retryOptions) {
  await fetchWithRetry(url, async (response) => {
    try {
      await pipeline(response.body, createWriteStream(destination));
    } catch (error) {
      await rm(destination, { force: true }).catch(() => {}); // Preserve the original error.
      throw error;
    }
  }, retryOptions);
}

// Options exist for tests; production callers pass only `spec`.
export async function verifiedNodeArchive(spec, { cacheDirectory = CACHE, ...retryOptions } = {}) {
  if (desktopTarget(spec.targetTriple).archive !== spec.archive) throw new Error('Unexpected Node.js archive name.');
  await mkdir(cacheDirectory, { recursive: true });
  const archivePath = join(cacheDirectory, spec.archive);
  const baseUrl = `https://nodejs.org/dist/${NODE_VERSION}`;
  const checksums = await fetchWithRetry(`${baseUrl}/SHASUMS256.txt`, (response) => response.text(), { attemptMs: 30_000, ...retryOptions });
  const row = checksums.split(/\r?\n/).find((line) => line.trim().split(/\s+/).at(-1) === spec.archive);
  const expectedHash = row?.trim().split(/\s+/)[0];
  if (!expectedHash || !/^[a-f\d]{64}$/i.test(expectedHash)) throw new Error(`Node.js ${NODE_VERSION} has no checksum entry for ${spec.archive}.`);

  let validCached = false;
  try { validCached = (await sha256(archivePath)) === expectedHash; } catch { /* Cache miss; fetch the archive below. */ }
  if (!validCached) {
    await rm(archivePath, { force: true });
    await download(`${baseUrl}/${spec.archive}`, archivePath, retryOptions);
    // Outside the retry: a complete download with the wrong hash is never retried or accepted.
    if ((await sha256(archivePath)) !== expectedHash) {
      await rm(archivePath, { force: true });
      throw new Error(`SHA-256 verification failed for ${spec.archive}.`);
    }
  }
  return archivePath;
}

function npmInstall(runtimeDirectory, spec) {
  const args = ['ci', '--omit=dev', '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund'];
  const env = {
    ...process.env,
    npm_config_os: spec.nativePlatform,
    npm_config_cpu: spec.nativeArch,
    ...(spec.nativeLibc ? { npm_config_libc: spec.nativeLibc } : {}),
  };
  const npmCli = process.env.npm_execpath;
  const result = npmCli
    ? spawnSync(process.execPath, [npmCli, ...args], { cwd: runtimeDirectory, env, stdio: 'inherit' })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: runtimeDirectory, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ci failed for ${spec.targetTriple} (exit ${result.status ?? 'unknown'}).`);
}

export async function copyApiSources(runtimeDirectory) {
  const sourceServer = join(ROOT, 'server');
  const destinationServer = join(runtimeDirectory, 'server');
  await cp(sourceServer, destinationServer, {
    recursive: true,
    filter: (source) => !source.endsWith('.test.ts') && !source.endsWith('.map'),
  });
  const sourceDirectory = join(runtimeDirectory, 'src');
  await mkdir(sourceDirectory, { recursive: true });
  for (const name of bundledApiSharedSourceNames) await cp(join(ROOT, 'src', name), join(sourceDirectory, name));
  await cp(join(ROOT, 'scripts', 'desktop-api-launcher.mjs'), join(runtimeDirectory, 'desktop-api-launcher.mjs'));
  await copyBundledDemoAssets(runtimeDirectory);
  // Built by `npm run build:annotator`. Without it the MCP server answers with text and images only.
  await cp(join(ROOT, 'dist-annotator', 'mcp-view.html'), join(runtimeDirectory, 'dist-annotator', 'mcp-view.html')).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  await cp(join(ROOT, 'package.json'), join(runtimeDirectory, 'package.json'));
  await cp(join(ROOT, 'package-lock.json'), join(runtimeDirectory, 'package-lock.json'));
}

export async function copyBundledDemoAssets(runtimeDirectory) {
  const destination = join(runtimeDirectory, 'public');
  await mkdir(destination, { recursive: true });
  for (const name of bundledDemoAssetNames) {
    const target = join(destination, name);
    await mkdir(dirname(target), { recursive: true });
    await cp(join(ROOT, 'public', name), target);
  }
}

export async function extractWindowsNodeArchive(archivePath, outputNode) {
  const archive = await JSZip.loadAsync(await readFile(archivePath));
  const nodeEntry = Object.values(archive.files).find((entry) => !entry.dir && basename(entry.name).toLowerCase() === 'node.exe');
  if (!nodeEntry) throw new Error(`The Windows Node.js archive contains no node.exe: ${archivePath}`);
  await mkdir(dirname(outputNode), { recursive: true });
  await writeFile(outputNode, await nodeEntry.async('nodebuffer'));
}

async function extractNode(archivePath, runtimeDirectory, spec) {
  const outputNode = join(runtimeDirectory, 'bin', spec.windows ? 'node.exe' : 'node');
  await mkdir(join(runtimeDirectory, 'bin'), { recursive: true });
  if (spec.windows) {
    // Do not rely on platform-specific `tar` implementations accepting ZIP files.
    await extractWindowsNodeArchive(archivePath, outputNode);
    return;
  }

  const extraction = join(CACHE, `extract-${spec.targetTriple}`);
  await rm(extraction, { recursive: true, force: true });
  await mkdir(extraction, { recursive: true });
  const result = spawnSync('tar', ['-xf', archivePath, '-C', extraction], { stdio: 'inherit' });
  if (result.error) throw new Error(`The system 'tar' utility is required to unpack the bundled Node.js runtime: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`Could not unpack Node.js ${NODE_VERSION} for ${spec.targetTriple}.`);
  const unpacked = (await readdir(extraction, { withFileTypes: true })).find((entry) => entry.isDirectory());
  if (!unpacked) throw new Error(`The downloaded Node.js archive was empty: ${spec.archive}`);
  const nodeFile = join(extraction, unpacked.name, 'bin', 'node');
  await stat(nodeFile);
  await cp(nodeFile, outputNode);

  // macOS Node builds link to libnode through an @rpath relative to bin/node.
  const sourceLib = join(extraction, unpacked.name, 'lib');
  try {
    const libraries = (await readdir(sourceLib)).filter((name) => /(?:\.dylib(?:\..*)?|\.so(?:\..*)?|\.dll)$/i.test(name));
    if (libraries.length) {
      await mkdir(join(runtimeDirectory, 'lib'), { recursive: true });
      for (const library of libraries) await cp(join(sourceLib, library), join(runtimeDirectory, 'lib', library));
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  await chmod(outputNode, 0o755);
}

function hostTriple() {
  return execFileSync('rustc', ['--print', 'host-tuple'], { encoding: 'utf8' }).trim();
}

export async function prepareDesktopRuntime({
  targetTriple = process.env.ANNOTATION_STUDIO_TARGET_TRIPLE || process.env.TAURI_ENV_TARGET_TRIPLE || process.env.CARGO_BUILD_TARGET || hostTriple(),
  outputDirectory = OUTPUT,
} = {}) {
  const spec = desktopTarget(targetTriple);
  await rm(outputDirectory, { recursive: true, force: true });
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(join(outputDirectory, '.keep'), '');
  const archive = await verifiedNodeArchive(spec);
  await extractNode(archive, outputDirectory, spec);
  await copyApiSources(outputDirectory);
  npmInstall(outputDirectory, spec);
  await writeFile(join(outputDirectory, 'runtime-manifest.json'), `${JSON.stringify({ nodeVersion: NODE_VERSION, targetTriple, preparedAt: new Date().toISOString() }, null, 2)}\n`);
  console.log(`Prepared bundled Node.js ${NODE_VERSION} API runtime for ${targetTriple} at ${relative(ROOT, outputDirectory)}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepareDesktopRuntime().catch((error) => {
    console.error(`Could not prepare the desktop API runtime: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
