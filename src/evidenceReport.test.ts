import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkReport, unverifiedMarker } from './evidenceReport.ts';

const sent = [
  { id: 1, field: 'Angle', value: '14.9 deg' },
  { id: 3, field: 'Load', value: '20 N' },
];
const make = (text: string, citations = [1, 3]) => ({
  title: '分析',
  sections: [{ heading: '結果', text, citations }],
});
const textOf = (text: string, evidence = sent, citations = [1, 3]) =>
  checkReport(make(text, citations), evidence, 4).sections[0]?.text;

test('keeps original non-contiguous IDs and removes duplicates', () => {
  assert.deepEqual(checkReport(make('【事実】低下', [3, 1, 3]), sent, 4).sections[0]?.citations, [3, 1]);
});

test('rejects unknown and missing citations', () => {
  for (const citations of [[2], [1, 2], []]) {
    assert.throws(() => checkReport(make('【事実】低下', citations), sent, 4));
  }
});

test('replaces unselected or uncited inline references', () => {
  for (const marker of ['[2]', '[1, 2]', '［２］', '【2】', '[出典2]', '[id: 2]', '[99]']) {
    assert.equal(textOf(`【事実】低下${marker}。`), `【事実】低下${unverifiedMarker}。`, marker);
  }
  assert.equal(textOf('【事実】低下[3]。', sent, [1]), `【事実】低下${unverifiedMarker}。`);
});

test('removes inline references already in the citation list', () => {
  for (const marker of [' [3]', '[1, 3]', '［３］', '[1][3]', '[出典3]']) {
    assert.equal(textOf(`【事実】低下${marker}。`), '【事実】低下。', marker);
  }
});

test('preserves numeric evidence', () => {
  const evidence = [...sent, { id: 4, field: 'Range', value: '[0.1,0.2] [2024] [0, 10]' }];
  const text = '【事実】範囲は[0.1,0.2]、年は[2024]、区間は[0,10]。';
  assert.equal(textOf(text, evidence, [4]), text);
});

test('labels quoted numbers that could be mistaken for a row', () => {
  const evidence = [{ id: 1, field: 'Channel', value: 'CH [2]' }];
  assert.equal(textOf('【事実】CH [2]を使用。', evidence, [1]), '【事実】CH 原文「[2]」を使用。');
});

test('finds quoted numbers in notes', () => {
  const evidence = [{ id: 1, field: 'Year', value: 'x', note: '[2024]' }];
  assert.equal(textOf('【事実】[2024]の値。', evidence, [1]), '【事実】[2024]の値。');
});

test('gives the same result when run twice and does not mutate its input', () => {
  const evidence = [...sent, { id: 4, field: 'Channel', value: 'CH [2]' }];
  const input = make('【事実】CH [2]は低下[3]、未確認[9]。', [3, 4]);
  const before = structuredClone(input);
  const once = checkReport(input, evidence, 4);
  assert.deepEqual(checkReport(once, evidence, 4), once);
  assert.deepEqual(input, before);
});

test('cleans the title and headings', () => {
  const result = checkReport(
    { title: '分析 [3]', sections: [{ heading: '結果 [2]', text: '【事実】低下', citations: [3] }] },
    sent,
    4,
  );
  assert.equal(result.title, '分析');
  assert.equal(result.sections[0]?.heading, `結果 ${unverifiedMarker}`);
});

test('rejects a section containing only a reference', () => {
  assert.throws(() => checkReport(make('【事実】[3]', [3]), sent, 4));
});

test('a range must have every row cited, not only its endpoints', () => {
  const all = [...sent, { id: 2, field: 'Speed', value: '5 rpm' }];
  for (const marker of ['[1-3]', '［1〜3］', '[1–3]', '[3-1]']) {
    assert.equal(textOf(`【事実】低下${marker}。`), `【事実】低下${unverifiedMarker}。`, marker);
    assert.equal(textOf(`【事実】低下${marker}。`, all, [1, 2, 3]), '【事実】低下。', marker);
  }
  assert.equal(textOf('【事実】低下[1-999999999]。'), `【事実】低下${unverifiedMarker}。`);
});
