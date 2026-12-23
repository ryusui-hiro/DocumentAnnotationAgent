import assert from 'node:assert/strict';
import { access, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bundledApiSharedSourceNames, bundledDemoAssetNames, copyApiSources, copyBundledDemoAssets } from './prepare-tauri-runtime.mjs';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

test('Tauri API runtime includes every built-in demo file', async () => {
  assert.ok(bundledDemoAssetNames.includes('demos/customer-churn-risk-demo.xlsx'), 'the synthetic churn workbook must be listed as a bundled desktop asset');
  const runtimeDirectory = await mkdtemp(join(tmpdir(), 'annotation-studio-runtime-demo-assets-'));
  try {
    await copyBundledDemoAssets(runtimeDirectory);
    for (const fileName of bundledDemoAssetNames) {
      const source = await readFile(join(projectRoot, 'public', fileName));
      const bundled = await readFile(join(runtimeDirectory, 'public', fileName));
      assert.deepEqual(bundled, source, `${fileName} must be copied into the desktop API runtime unchanged`);
    }
  } finally {
    await rm(runtimeDirectory, { recursive: true, force: true });
  }
});

test('Tauri API runtime includes the shared validator snapshot implementation', async () => {
  assert.ok(bundledApiSharedSourceNames.includes('validatorSnapshotSignature.ts'));
  const runtimeDirectory = await mkdtemp(join(tmpdir(), 'annotation-studio-runtime-shared-api-'));
  try {
    await copyApiSources(runtimeDirectory);
    const source = await readFile(join(projectRoot, 'src', 'validatorSnapshotSignature.ts'));
    const bundled = await readFile(join(runtimeDirectory, 'src', 'validatorSnapshotSignature.ts'));
    assert.deepEqual(bundled, source, 'documentAgent imports this runtime module during bundled startup');
    for (const name of ['server/blenderSimulation.ts', 'server/blender/tabletop.py', 'src/runs/runs.ts', 'src/runs/tabletop.ts']) assert.deepEqual(await readFile(join(runtimeDirectory, name)), await readFile(join(projectRoot, name)), `${name} runs simulations in the desktop app`);
  } finally {
    await rm(runtimeDirectory, { recursive: true, force: true });
  }
});

test('every module the bundled API imports is in the Tauri runtime', async () => {
  const runtimeDirectory = await mkdtemp(join(tmpdir(), 'annotation-studio-runtime-imports-'));
  try {
    await copyApiSources(runtimeDirectory);
    for (const folder of ['server', 'src']) for (const name of await readdir(join(runtimeDirectory, folder), { recursive: true })) {
      if (!name.endsWith('.ts')) continue;
      const file = join(runtimeDirectory, folder, name);
      for (const [, path] of (await readFile(file, 'utf8')).matchAll(/^(?:import|export)(?! type\b)[^;]*? from '(\.[^']+)'/gmu)) {
        await access(join(dirname(file), path.endsWith('.ts') ? path : `${path}.ts`)).catch(() => assert.fail(`${folder}/${name} imports ${path}, which is not bundled`));
      }
    }
  } finally {
    await rm(runtimeDirectory, { recursive: true, force: true });
  }
});
