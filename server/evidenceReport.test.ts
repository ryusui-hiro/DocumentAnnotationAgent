// server/evidenceReport.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeEvidence } from "./evidenceReport.ts";

process.env.ANTHROPIC_API_KEY = "test-key";
const body = { instruction: "売上を分析", evidence: [{ id: 1, field: "売上", value: "100万円" }] };
const report = (id: number) => JSON.stringify({
  title: "売上分析",
  sections: [{ heading: "売上", text: "【事実】売上は100万円です。", citations: [id] }],
});
const reply = (text: string, stop_reason = "end_turn") => async () => Response.json({
  id: "msg_test", type: "message", role: "assistant", model: "test-model",
  content: text ? [{ type: "text", text }] : [], stop_reason, stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
});

test("returns a validated report", async (t) => {
  t.mock.method(globalThis, "fetch", reply(report(1)));
  const result = await analyzeEvidence(body);
  assert.equal(result.model, "test-model");
  assert.equal(result.usage?.totalTokens, 2);
  assert.deepEqual(result.sections[0]?.citations, [1]);
});

test("rejects fabricated, empty, malformed and truncated responses", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", reply(report(99)));
  await assert.rejects(analyzeEvidence(body), { code: "GENERATION_FAILED" });
  for (const next of [reply(""), reply("not json"), reply(report(1), "max_tokens")]) {
    mock.mock.mockImplementation(next);
    await assert.rejects(analyzeEvidence(body), { code: "GENERATION_FAILED" });
  }
});

test("rejects invalid input without calling the API", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", reply(report(1)));
  const [entry] = body.evidence;
  for (const evidence of [[], [entry, entry], [{ ...entry, value: "x".repeat(50_001) }]]) {
    await assert.rejects(analyzeEvidence({ ...body, evidence }), { code: "INVALID_INPUT" });
  }
  assert.equal(mock.mock.callCount(), 0);
});

test('allows optional context notes and includes them in the input budget', async t => {
  const mock = t.mock.method(globalThis, 'fetch', reply(report(1)));
  const entry = { ...body.evidence[0], note: '前年より減少' };
  const result = await analyzeEvidence({ ...body, evidence: [entry] });
  assert.equal(result.model, 'test-model');
  await assert.rejects(analyzeEvidence({ ...body, evidence: [{...entry, value:'x'.repeat(49_999)}] }), {code:'INVALID_INPUT'});
  assert.equal(mock.mock.callCount(), 1);
});

test("keeps non-contiguous IDs and never returns an unselected inline reference", async (t) => {
  const evidence = [1, 3].map((id) => ({ id, field: `項目${id}`, value: "100" }));
  const answer = (citations: number[]) => reply(JSON.stringify({
    title: "分析",
    sections: [{ heading: "結果", text: "【事実】値は100です[2]。", citations }],
  }));
  const mock = t.mock.method(globalThis, "fetch", answer([3]));
  const result = await analyzeEvidence({ ...body, evidence });
  assert.deepEqual(result.sections[0]?.citations, [3]);
  assert.doesNotMatch(result.sections[0]?.text ?? "", /\[2\]/);

  const [, init] = mock.mock.calls[0]?.arguments as unknown as [unknown, RequestInit];
  const request = JSON.parse(String(init.body));
  const sent = JSON.parse(request.messages[0].content);
  assert.deepEqual(sent.evidence.map((e: { id: number }) => e.id), [1, 3]);

  mock.mock.mockImplementation(answer([2]));
  await assert.rejects(analyzeEvidence({ ...body, evidence }), { code: "GENERATION_FAILED" });
});
