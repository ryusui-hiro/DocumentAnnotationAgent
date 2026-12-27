import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeTrial, parseTrial, trialLimits } from './bench/measurements';

test('keeps source line numbers and converts explicit seconds and amps before deriving absolute error', () => {
  const trial = parseTrial(
    '\uFEFF"target_deg",angle_deg,time_s,"current_A",temperature_C,voltage_V\r\n\r\n90,92,"1.001",.25,30,5\r\n90,,2,1e-3, ,4.8',
    'bench.csv',
  );
  assert.equal(trial.name, 'bench.csv');
  assert.equal(trial.axis, undefined);
  assert.deepEqual(
    trial.metrics.map((m) => m.unit),
    ['deg', 'deg', 'mA', '°C', 'V', 'deg'],
  );
  assert.deepEqual(trial.samples[0], {
    line: 3,
    timeMs: 1001,
    values: {
      target_deg: 90,
      angle_deg: 92,
      current_mA: 250,
      temperature_C: 30,
      voltage_V: 5,
      error_deg: 2,
    },
  });
  assert.equal(trial.samples[1].line, 4);
  assert.equal(trial.samples[1].values.current_mA, 1);
  assert.equal(trial.samples[1].values.temperature_C, null);
  assert.equal(trial.samples[1].values.error_deg, null);
});

test('quoted custom columns and multiline fields keep their units and first physical line', () => {
  const trial = parseTrial(
    'timestamp_ms,"arm, ""left"" [mm/s]",torque_Nm,rpm,current_mA\n0,"\n1",1.2,1500,2\n10,3,5,1600,6',
    'arm',
  );
  assert.deepEqual(trial.metrics[0], { key: 'arm, "left" [mm/s]', unit: 'mm/s' });
  assert.deepEqual(
    trial.metrics.map((m) => m.unit),
    ['mm/s', 'Nm', 'rpm', 'mA'],
  );
  assert.deepEqual(
    trial.samples.map((s) => s.line),
    [2, 4],
  );
  assert.equal(trial.samples[0].values.current_mA, 2);
});

test('sample index is an ordinal rather than an assumed clock', () => {
  const trial = parseTrial('sample,force_N\n0,5\n1,6\n9,7', 'unknown clock');
  assert.equal(trial.axis, 'sample');
  assert.deepEqual(
    trial.samples.map((s) => s.timeMs),
    [0, 1, 9],
  );
  assert.deepEqual(analyzeTrial(trial, 'force_N').gaps, []);
  assert.deepEqual(analyzeTrial(trial, 'force_N', { gapMs: 1 }).gaps, [2]);
  for (const index of ['1', '0', '1.5', '9007199254740992']) {
    assert.throws(() => parseTrial(`sample,value\n1,0\n${index},1`, 'bad'), { line: 3 });
  }
});

test('excursions split at missing values, explicit gaps, side changes and inclusive limits', () => {
  const trial = parseTrial('time_ms,rpm\n0,0\n1,10\n2,11\n3,14\n4,14\n5,\n6,12\n20,13\n21,-1\n22,-8\n23,10', 'rpm');
  const result = analyzeTrial(trial, 'rpm', { min: 0, max: 10, gapMs: 1 });
  assert.deepEqual(result.gaps, [7]);
  assert.deepEqual(result.events, [
    { start: 2, end: 4, kind: 'high', peak: 14, peakIndex: 3 },
    { start: 6, end: 6, kind: 'high', peak: 12, peakIndex: 6 },
    { start: 7, end: 7, kind: 'high', peak: 13, peakIndex: 7 },
    { start: 8, end: 9, kind: 'low', peak: -8, peakIndex: 9 },
  ]);
  assert.deepEqual([result.count, result.missing, result.min, result.max], [10, 1, -8, 14]);
  assert.ok(Math.abs(result.mean! - 7.5) < 1e-12);
  assert.equal(analyzeTrial(trial, 'rpm', { max: 10 }).events.length, 2);
});

test('all blank values never become zero and invalid ranges are rejected', () => {
  const trial = parseTrial('time_ms,reading\n0,\n1,""', 'empty');
  assert.deepEqual(analyzeTrial(trial, 'reading'), {
    count: 0,
    missing: 2,
    min: null,
    max: null,
    mean: null,
    events: [],
    gaps: [],
  });
  assert.throws(() => analyzeTrial(trial, 'unknown'));
  for (const range of [{ min: 9, max: 2 }, { min: NaN }, { max: Infinity }, { gapMs: 0 }]) {
    assert.throws(() => analyzeTrial(trial, 'reading', range));
  }
});

test('invalid and ambiguous rows fail with their source line', () => {
  for (const row of [
    '1',
    '1,2,3',
    '1,nan',
    '1,1e1000',
    '1,+Infinity',
    '1,0xA',
    '1,1A',
    '1,"5',
    '1,"5"x',
    '1,1"2',
    '0,2',
    '-1,3',
    ',0',
  ]) {
    assert.throws(() => parseTrial('time_ms,rpm\n0,1\n\n' + row, 'invalid'), { line: 4 });
  }
  for (const header of [
    'time_ms',
    'rpm,current_A',
    'sample,time_s,rpm',
    'time_ms,time_s',
    'time_ms,,rpm',
    'time_ms,current_A,current_mA',
    'time_ms,target_deg,angle_deg,error_deg',
    'time_ms,rpm,rpm',
  ]) {
    assert.throws(() => parseTrial(header + '\n1,2', 'invalid'), { line: 1 });
  }
  assert.throws(() => parseTrial('time_ms,current_A\n1,1e307', 'overflow'), { line: 2 });
  assert.throws(() => parseTrial('time_ms,target_deg,angle_deg\n1,1e308,-1e308', 'overflow'), { line: 2 });
  assert.throws(() => parseTrial('time_ms,rpm\n', 'empty'), /No samples/);
});

test('oversized input is refused rather than silently truncated', () => {
  assert.throws(() => parseTrial('a'.repeat(trialLimits.bytes + 1), 'large'), /10 MiB/);
  const extraColumns = Array.from({ length: trialLimits.metrics + 1 }, (_, i) => `c${i}`);
  assert.throws(() => parseTrial('time_ms,' + extraColumns.join(','), 'wide'), /Too many columns/);
  assert.throws(() => parseTrial('time_ms,rpm\n0,' + '1'.repeat(trialLimits.fieldLength + 1), 'large'), { line: 2 });
});

test('name suffixes are not units; explicit units need not be known', () => {
  const trial = parseTrial('time_ms,force_x,joint_1,motor_current,load [ozf],speed_rpm\n0,1,2,3,4,5', 'signals');
  assert.deepEqual(
    trial.metrics.map((m) => m.unit),
    ['', '', '', 'ozf', 'rpm'],
  );
});

test('inclusive limits tolerate input rounding in subtraction without rounding the data', () => {
  const trial = parseTrial('time_ms,target_deg,angle_deg\n1.0,30,30.1\n1.1,12,12.1\n1.200001,30,30.100001', 'servo');
  const result = analyzeTrial(trial, 'error_deg', { min: 0.1, max: 0.1, gapMs: 0.1 });
  assert.deepEqual(result.gaps, [2]);
  assert.equal(trial.samples[0].values.error_deg, 30.1 - 30);
  assert.deepEqual(result.events, [{ start: 2, end: 2, kind: 'high', peak: 30.100001 - 30, peakIndex: 2 }]);
  assert.equal(analyzeTrial(trial, 'error_deg', { max: 0.05, gapMs: 0.1 }).events[0].end, 1);

  const small = parseTrial('time_ms,target_deg,angle_deg\n0,0,2e-13', 'fine');
  assert.equal(analyzeTrial(small, 'error_deg', { max: 1e-13 }).events.length, 1);
});
