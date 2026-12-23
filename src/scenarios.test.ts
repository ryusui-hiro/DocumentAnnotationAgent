import assert from 'node:assert/strict';
import test from 'node:test';
import { readRunFile, RunBook, writeRunFile } from './runs/runs';
import { clockBreaks, createScenarioRunner, newScenario, parseScenarioDocument, parseScenarioInput, parseScenarioSample, passesThrough, scenarioProblems, simulate, stateAt, type Scenario, type ScenarioInput, type ScenarioRun, type ScenarioSample } from './scenarios/scenario';

const path = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
const input = (patch: Partial<Scenario>): ScenarioInput => ({ path, fault: patch.fault && patch.fault !== 'none' ? { from: 40, to: 60 } : null, scenario: { ...newScenario('case'), id: 's', ...patch } });
const until = async (done: () => boolean) => { for (let index = 0; index < 1000; index += 1) { if (done()) return; await new Promise((resolve) => setTimeout(resolve, 2)); } throw new Error('Timed out.'); };

test('normal, missing and late readings end differently, and the newer firmware waits longer', () => {
  const stopped = (patch: Partial<Scenario>) => simulate(input(patch)).samples.at(-1)!;
  assert.equal(stopped({}).along, 100);
  assert.deepEqual([stopped({ fault: 'missing', milliseconds: 40 }).state, stopped({ fault: 'missing', milliseconds: 40 }).along], ['MOVE', 100]);
  assert.deepEqual([stopped({ fault: 'missing', milliseconds: 100 }).state, stopped({ fault: 'missing', milliseconds: 100 }).along], ['STOP', 40]);
  assert.equal(stopped({ fault: 'missing', milliseconds: 100, firmware: 'fw-1.1' }).along, 100);
  const late = stopped({ fault: 'delay', milliseconds: 100 });
  assert.equal(late.state, 'STOP'); assert.ok(late.along > 40 && late.along < 60);
  assert.equal(simulate(input({ fault: 'missing', milliseconds: 100 })).outcome, 'failed', 'stopping was not expected');
  assert.equal(simulate(input({ fault: 'missing', milliseconds: 100, expect: 'stops' })).outcome, 'passed');
  assert.deepEqual(simulate(input({ fault: 'delay' })), simulate(input({ fault: 'delay' })), 'same conditions, same result');
});

test('a part of the drawing becomes a condition only when it names one stretch of the path', () => {
  const loop = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 5 }, { x: 0, y: 5 }];
  assert.equal(passesThrough(path, { x: 40, y: -5, width: 20, height: 10 }).length, 1);
  const twice = passesThrough(loop, { x: 40, y: -5, width: 20, height: 20 });
  assert.equal(twice.length, 2);
  const scenario = { ...newScenario('x'), fault: 'missing' as const, elementId: 'gap', pass: -1 };
  assert.deepEqual(scenarioProblems(scenario, loop, 1, twice), ['choose-pass']);
  assert.deepEqual(scenarioProblems(scenario, path, 0, []), ['no-scale', 'not-on-path']);
  assert.deepEqual(scenarioProblems({ ...newScenario('x'), sensor: 'camera' }, path, 1, null), ['unsupported-sensor']);
});

test('a broken clock and a partial log make the state at that moment uncertain', async () => {
  const book = new RunBook(createScenarioRunner(0));
  await book.start(input({ runnerFault: 'partial' }), {}, 'partial'); await book.start(input({ runnerFault: 'desync' }), {}, 'desync');
  await until(() => book.records.every((run) => run.status === 'passed'));
  const partial = book.get('partial')!; const desync = book.get('desync')!;
  assert.deepEqual(partial.missing, [10, 11, 12]);
  assert.equal(stateAt(partial, 220)!.certain, false);
  assert.equal(stateAt(partial, 100)!.certain, true);
  assert.equal(stateAt(partial, 1e6), null, 'nothing is known after the log');
  assert.ok(clockBreaks(desync.samples).length > 0);
  assert.equal(stateAt(desync, clockBreaks(desync.samples)[0]!)!.certain, false);
});

test('a saved workspace restores the conditions, and editing a scenario leaves past runs alone', async () => {
  const book = new RunBook(createScenarioRunner(0));
  const scenario = input({ fault: 'missing', milliseconds: 100 }).scenario;
  await book.start({ scenario, path, fault: { from: 40, to: 60 } }, { drawing: 'd1', calibration: '1' }, 'old');
  await until(() => book.get('old')!.status === 'failed');
  const document = { name: 'Cell', svg: '<svg/>', pathId: 'p', mmPerUnit: 1, calibration: 1, scenarios: [{ ...scenario, revision: 2, milliseconds: 40 }] };
  const file = await readRunFile(writeRunFile('astra-scenarios', document, book.records), 'astra-scenarios', { document: parseScenarioDocument, input: parseScenarioInput, sample: parseScenarioSample });
  assert.deepEqual(file.document, document);
  const run = file.runs[0] as ScenarioRun;
  assert.deepEqual([run.manifest.input.scenario.milliseconds, run.manifest.input.scenario.revision, run.samples.at(-1)!.data.along], [100, 1, 40]);
  assert.throws(() => parseScenarioSample({ ...run.samples[0]!.data, state: 'FLY' } as unknown as ScenarioSample), /state/);
});
