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

test('charge and unknown C columns do not become temperature', () => {
  const trial = parseTrial('time_s,charge_C,current [C],temperature_C,temp_C,bearing_°C\n0,1,2,3,4,5', 'motor.csv');
  assert.deepEqual(
    trial.metrics.map((m) => m.unit),
    ['C', 'C', '°C', '°C', '°C'],
  );
});

test('invalid numeric scales, lossy ordinals and overflowing elapsed time identify their source row', () => {
  for (const input of ['time_ms,current_A\n0,1e-500', 'time_s,rpm\n1e-500,2', 'sample,rpm\n1.0000000000000001,2']) {
    assert.throws(() => parseTrial(input, 'bad.csv'), { line: 2 });
  }
  assert.throws(() => parseTrial('timestamp_ms,rpm\n-1e308,3\n1e308,4', 'bad.csv'), { line: 3 });
  const ordinary = parseTrial('sample,current_A\n0,0e-500\n1.0,2e-8\n2000e-3,3e-7', 'ok.csv');
  assert.deepEqual(
    ordinary.samples.map((s) => s.timeMs),
    [0, 1, 2],
  );
  assert.deepEqual(
    ordinary.samples.map((s) => s.values.current_mA),
    [0, 2e-5, 3e-4],
  );
});

test('forces of opposite signs preserve the small residual in the sample mean', () => {
  const run = parseTrial('time_ms,force_N\n0,1e16\n1,1\n2,-1e16', 'force.csv');
  assert.equal(analyzeTrial(run, 'force_N').mean, 1 / 3);
  const large = parseTrial('time_ms,v\n0,1e308\n1,1e308', 'large.csv');
  assert.equal(analyzeTrial(large, 'v').mean, 1e308);
});

test('ordinals are checked as exact decimals', () => {
  for (const index of ['0.99999999999999999', '9007199254740990.9', '-1e-500']) {
    assert.throws(() => parseTrial(`sample,v\n${index},1`, 'bad'), { line: 2 });
  }
  const trial = parseTrial('sample,v\n0.00,1\n1.5e1,2\n+2.000e1,3\n9007199254740991,4', 'ok');
  assert.deepEqual(
    trial.samples.map((s) => s.timeMs),
    [0, 15, 20, 9007199254740991],
  );
});

test('elapsed time is bounded across the whole recording', () => {
  assert.throws(() => parseTrial('time_ms,v\n-1e308,1\n0,2\n1e308,3', 'span'), { line: 4 });
});

test('C means Celsius only beside a whole temperature word', () => {
  const trial = parseTrial('time_ms,temperature [C],motor_temp_C,Temp (C),attempt_C\n0,1,2,3,4', 'units');
  assert.deepEqual(
    trial.metrics.map((m) => m.unit),
    ['°C', '°C', '°C', 'C'],
  );
});

test('mean keeps residuals across missing values and intermediate overflow', () => {
  const mean = (values: (string | number)[]) =>
    analyzeTrial(parseTrial('time_ms,v\n' + values.map((v, i) => `${i},${v}`).join('\n'), 'mean'), 'v').mean;
  assert.equal(mean([1e16, '', 1, -1e16]), 1 / 3);
  assert.equal(mean([1e308, 1e308, 4, -1e308, -1e308]), 0.8);
  assert.equal(mean([Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE]), Number.MAX_VALUE);
});

test('pose projection roundoff does not produce a false out-of-band row after notebook transfer', () => {
  const projected = parseTrial(
    'time_ms,angle_deg,target_deg,signed_error_deg,source_track,source_manual,source_astra,pivot_x,pivot_y\n0,0.8,0.7,0.10000000000000009,1,0,0,0.2,0.3\n1,0.80001,0.7,0.10001,1,0,0,0.2,0.3',
    'pose.csv',
  );
  for (const key of ['angle_deg', 'error_deg', 'signed_error_deg']) {
    const max = key === 'angle_deg' ? 0.7 + 0.1 : 0.1;
    const stats = analyzeTrial(projected, key, { max });
    assert.equal(stats.events.length, 1);
    assert.equal(stats.events[0].start, 1);
  }
  const sensor = parseTrial('time_ms,angle_deg\n0,0.8', 'raw.csv');
  assert.equal(analyzeTrial(sensor, 'angle_deg', { max: 0.7 + 0.1 }).events.length, 1);
});
