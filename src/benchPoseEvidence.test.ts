import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recording, blank, updateChannel, channel, type Book } from './bench/notebook';
import { metricsCsv, type PoseRow } from './bench/poseMeasurements';
import { analyzeTrial } from './bench/measurements';
import { summarize } from './bench/summary';

const sample = async () => {
  const rows: PoseRow[] = ['astra', 'corrected', 'manual'].map((source, i) => ({
    source: source as PoseRow['source'],
    t: i / 10,
    points: [{ x: 0, y: 0.5 }, { x: 0.5, y: 0.5 }, i === 0 ? { x: 0.5, y: 1 } : { x: 1, y: 1 }],
  }));
  return blank([await recording('local-clip.csv', metricsCsv(rows, 200, 200, 90, 0.5))]);
};
const facts = (book: Book) => summarize(book, [analyzeTrial(book.runs[0].trial, book.metric, channel(book))]);
test('projected readings keep unreviewed AI provenance without editable note or test condition', async () => {
  const book = await sample();
  const [summary] = facts(book);
  assert.match(summary.value, /AI/);
  assert.ok(!summary.value.includes('local-clip'));
  assert.match(summary.source, /local-clip.csv/);
  assert.ok(!facts(blank([await recording('encoder.csv', 'time_ms,angle_deg\n0,90')]))[0].value.includes('AI'));
});
test('sensitivity follows the current bounds after changing them in the notebook', async () => {
  const book = await sample();
  const first = facts(updateChannel(book, { key: 'angle_deg', min: 90, max: 172 }))[0];
  const second = facts(updateChannel(book, { key: 'angle_deg', min: 100, max: 135 }))[0];
  assert.match(first.value, /1 px.*1\/3.*0 ms/);
  assert.match(second.value, /1 px.*2\/3.*100 ms.*200 ms/);
  assert.doesNotMatch(facts(book)[0].value, /1 px/);
});

test('a peak does not round down to its limit and raw integer counts retain their digits', async () => {
  const { fmt } = await import('./bench/summary');
  assert.equal(fmt(1234567), '1234567');
  const b = blank([await recording('precision.csv', 'time_ms,A\n0,1\n10,1.0000004')]);
  assert.match(facts(updateChannel(b, { key: 'A', max: 1 }))[1].value, /1\.0000004/);
});
test('a point with missing coordinates is not considered stable in a sensitivity check', async () => {
  const b = await sample();
  b.runs[0].trial.samples[0].values.base_x = null;
  const [s] = facts(updateChannel(b, { key: 'angle_deg', min: 90, max: 172 }));
  assert.match(s.value, /1 px.*0\/2/);
});
