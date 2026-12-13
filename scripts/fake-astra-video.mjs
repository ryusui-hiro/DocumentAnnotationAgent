#!/usr/bin/env node
// A stand-in for GPT-6.3-Astra's Responses endpoint, for tests and local demos.
// It never calls a real model: it reads the motion summary the app sends,
// names each candidate segment, and cites the measured features back, so the
// whole video flow can run offline. Like the real Responses API it takes the
// clip as a Files API upload referenced by `input_video_reference` through the
// `video_read` tool, and refuses a reference to a file it does not hold.
//   node scripts/fake-astra-video.mjs [port]
// then use provider "OpenAI-compatible" with endpoint http://127.0.0.1:<port>/v1.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const steps = ['Pick part from bin', 'Place on fixture', 'Fasten', 'Return to home'];

/** Builds a structured answer from the request body (the shape createOpenAIVideoAdapter sends). */
export function fakeVideoAnswer(body) {
  const content = body?.input?.[0]?.content ?? [];
  const summary = JSON.parse(content.find((part) => part.type === 'input_text')?.text ?? '{}');
  const hasVideo = content.some((part) => part.type === 'input_video_reference');
  const frames = content.filter((part) => part.type === 'input_image').length;
  const pinned = body?.text?.format?.schema?.properties?.segments?.items?.properties?.action?.enum;
  const candidates = summary.motion?.candidates ?? [];
  const segments = candidates.map((candidate, index) => {
    const f = candidate.features;
    const score = f.veteranScore;
    const assessment = f.trackedRatio < 0.5 ? 'unclear' : score >= 0.7 ? 'veteran' : score >= 0.45 ? 'developing' : 'novice';
    const veteran = assessment === 'veteran';
    return {
      start: candidate.start, end: candidate.end,
      action: pinned?.[0] ?? `Assemble bracket (${steps.join(' → ')})`, step: index + 1,
      assessment, veteranLikeness: score, confidence: veteran || assessment === 'novice' ? 0.86 : 0.55,
      rationale: [
        veteran
          ? { aspect: 'economy', claim: 'One smooth reach to the bin and straight to the fixture, with no corrective movements.', evidence: [{ metric: 'submovementsPerCycle', value: f.submovementsPerCycle }, { metric: 'smoothnessLdlj', value: f.smoothnessLdlj }] }
          : { aspect: 'economy', claim: 'Overshoots the bin and corrects before grasping, then adjusts again at the fixture.', evidence: [{ metric: 'submovementsPerCycle', value: f.submovementsPerCycle }, { metric: 'handPathPerCycle', value: f.handPathPerCycle }] },
        veteran
          ? { aspect: 'safety', claim: 'Bends the knees and keeps the back near upright when reaching low.', evidence: [{ metric: 'stoopRatio', value: f.stoopRatio }, { metric: 'trunkFlexionP90Deg', value: f.trunkFlexionP90Deg }] }
          : { aspect: 'safety', claim: 'Stoops with straight legs to reach the bin, a lower-back load the veteran avoids.', evidence: [{ metric: 'stoopRatio', value: f.stoopRatio }, { metric: 'trunkFlexionP90Deg', value: f.trunkFlexionP90Deg }] },
        veteran
          ? { aspect: 'timing', claim: 'Starts the next reach as the previous part is seated; no waiting at home.', evidence: [{ metric: 'idleRatio', value: f.idleRatio }] }
          : { aspect: 'timing', claim: 'Waits at the home position before each reach.', evidence: [{ metric: 'idleRatio', value: f.idleRatio }, { metric: 'idleS', value: f.idleS }] },
      ],
      keyFrameTimes: [Number((candidate.start + (candidate.end - candidate.start) * 0.3).toFixed(2))],
      uncertain: assessment === 'developing', uncertaintyReason: assessment === 'developing' ? 'Mixed signals: some steps look practiced, others hesitant.' : '',
    };
  });
  return {
    segments,
    referenceComparison: summary.reference ? `Compared with the reference veteran (idle ${summary.reference.idleRatio}, ${summary.reference.submovementsPerCycle} speed peaks per cycle).` : '',
    warnings: [`Fake GPT-6.3-Astra: ${hasVideo ? 'clip and ' : ''}${frames} frames received. Not a real model.`],
  };
}

export function startFakeAstraVideoServer(port = 0) {
  const requests = [];
  /** Uploaded clips by id: { bytes, purpose, deleted }. */
  const files = new Map();
  const json = (response, status, value) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); response.end(JSON.stringify(value)); };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/files') { json(response, 200, [...files.entries()].map(([id, file]) => ({ id, ...file }))); return; }
    const fileMatch = url.pathname.match(/\/files\/([^/]+)$/u);
    if (request.method === 'DELETE' && fileMatch) {
      const file = files.get(fileMatch[1]);
      if (!file) { json(response, 404, { error: { message: 'No such file.' } }); return; }
      file.deleted = true; json(response, 200, { id: fileMatch[1], object: 'file', deleted: true }); return;
    }
    if (request.method === 'POST' && url.pathname.endsWith('/files')) {
      const chunks = [];
      request.on('data', (chunk) => chunks.push(chunk));
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString('latin1');
        const purpose = /name="purpose"\r\n\r\n([^\r]*)/u.exec(body)?.[1] ?? '';
        const type = /name="file"[^\r]*\r\nContent-Type: ([^\r]+)/iu.exec(body)?.[1] ?? '';
        if (purpose !== 'user_data' || !type.startsWith('video/')) { json(response, 400, { error: { message: 'Expected a video file with purpose user_data.' } }); return; }
        const id = `file-fake-${files.size + 1}`;
        files.set(id, { bytes: chunks.reduce((total, chunk) => total + chunk.length, 0), purpose, type, deleted: false });
        json(response, 200, { id, object: 'file', purpose, filename: 'clip', bytes: files.get(id).bytes, created_at: 1, status: 'processed' });
      });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/requests') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(requests)); return; }
    if (request.method === 'GET' && url.pathname.endsWith('/models')) { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-6.3-astra', object: 'model' }] })); return; }
    if (request.method === 'OPTIONS') { response.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, GET' }); response.end(); return; }
    if (request.method !== 'POST' || !url.pathname.endsWith('/responses')) { response.writeHead(404); response.end(); return; }
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const content = body.input?.[0]?.content ?? [];
        requests.push({ model: body.model, parts: content.map((part) => part.type), tools: (body.tools ?? []).map((tool) => tool.type), schemaName: body.text?.format?.name, authorization: Boolean(request.headers.authorization) });
        if (content.some((part) => part.type === 'input_video')) { json(response, 400, { error: { message: "Invalid value: 'input_video'. Supported values are: 'input_text', 'input_image', 'input_file', 'input_audio' and 'input_video_reference'." } }); return; }
        for (const part of content.filter((item) => item.type === 'input_video_reference')) {
          const file = files.get(part.file_id);
          if (!file || file.deleted || part.execution !== 'server' || !(body.tools ?? []).some((tool) => tool.type === 'video_read')) { json(response, 400, { error: { message: 'input_video_reference needs an uploaded file and the video_read tool.' } }); return; }
        }
        const answer = fakeVideoAnswer(body);
        response.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        response.end(JSON.stringify({
          id: `resp_fake_${requests.length}`, object: 'response', status: 'completed', model: body.model,
          output: [{ type: 'message', id: 'msg_fake', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(answer), annotations: [] }] }],
          usage: { input_tokens: 1200, output_tokens: 600, total_tokens: 1800, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
        }));
      } catch (error) {
        console.error('fake-astra-video: bad request', error);
        response.writeHead(400, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: { message: 'Bad request' } }));
      }
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port, requests, files })));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { port } = await startFakeAstraVideoServer(Number(process.argv[2] ?? 4319));
  console.log(`Fake GPT-6.3-Astra video endpoint: http://127.0.0.1:${port}/v1`);
}
