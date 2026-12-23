import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMImplementation, DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { connectFeed, createWidget, type WidgetClock, type WidgetFeed, type WidgetOptions } from './widgets/runtime';
import { evaluateBinding, parseWidgetScene, type WidgetScene } from './widgets/scene';
import { prepareSvg } from './widgets/svgDocument';

const parser = new DOMParser() as unknown as globalThis.DOMParser;
const serializer = new XMLSerializer() as unknown as globalThis.XMLSerializer;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><defs><linearGradient id="grad"><stop offset="0"/></linearGradient></defs>
<rect id="lamp" width="10" height="10" fill="url(#grad)" style="stroke: black"/><text id="price" x="5"><tspan x="5">old</tspan></text><text id="name">old</text><g id="badge" transform="rotate(5)"/></svg>`;
const scene = (bindings: WidgetScene['bindings']): WidgetScene => ({ kind: 'astra-widget', version: 1, name: 'Price', svg, bindings });
const bindings: WidgetScene['bindings'] = [
  { id: 'p', elementId: 'price', key: 'items.0.price', kind: 'number', min: 0, max: 1000, unit: 'yen', format: { decimals: 0 } },
  { id: 'n', elementId: 'name', key: 'items.0.name', kind: 'text' },
  { id: 'c', elementId: 'lamp', key: 'state', kind: 'color', colors: { run: '#0a0', stop: 'red' } },
  { id: 'v', elementId: 'badge', key: 'sale', kind: 'visibility' },
];
const good = { items: [{ name: 'お茶', price: { value: 120, unit: 'yen' } }], state: 'run', sale: false };

function harness(input: WidgetScene, options: WidgetOptions = {}) {
  let time = 0; let next = 1;
  const jobs = new Map<number, { at: number; run: () => void }>();
  const add = (run: () => void, ms: number) => { jobs.set(next, { at: time + ms, run }); return next++; };
  const remove = (handle: unknown) => { jobs.delete(handle as number); };
  const clock: WidgetClock = { now: () => time, requestFrame: (run) => add(run, 1), cancelFrame: remove, setTimer: add, clearTimer: remove };
  const host = new DOMImplementation().createDocument(null, 'host').documentElement as unknown as Element;
  let frames = 0;
  const widget = createWidget(host, input, { ...options, clock, parser, serializer, onState: () => { frames += 1; } });
  const advance = (ms: number) => {
    const end = time + ms;
    for (;;) {
      const due = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      jobs.delete(due[0]); time = Math.max(time, due[1].at); due[1].run();
    }
    time = end;
  };
  const statuses = () => Object.fromEntries(widget.getState().bindings.map((item) => [item.id, item.status]));
  return { widget, host, advance, jobs, statuses, frames: () => frames };
}

test('the same scene and data always draw the same picture', () => {
  const [a, b] = [harness(scene(bindings)), harness(scene(bindings))];
  a.widget.update({ items: [] }); a.advance(100);
  for (const item of [a, b]) { item.widget.update(good); item.advance(100); }
  const picture = a.widget.toSvg();
  assert.equal(picture, b.widget.toSvg());
  assert.match(picture, /<tspan x="5"[^>]*>120 yen<\/tspan>/u);
  assert.match(picture, /お茶/u);
  assert.match(picture, /fill: #0a0/u);
  assert.match(picture, /stroke: black/u);
  assert.match(picture, /display: none/u);
});

test('bad values are told apart and never shown as a reading', () => {
  const { widget, advance, statuses } = harness(scene([...bindings, { id: 'x', elementId: 'gone', key: 'sale', kind: 'visibility' }]));
  assert.deepEqual(statuses(), { p: 'missing', n: 'missing', c: 'missing', v: 'missing', x: 'unresolved-element' });
  widget.update({ items: [{ name: { nested: true }, price: { value: 3, unit: 'usd' } }], state: 'unknown', sale: 'yes' }); advance(100);
  assert.deepEqual(statuses(), { p: 'unit-mismatch', n: 'type-mismatch', c: 'out-of-range', v: 'type-mismatch', x: 'unresolved-element' });
  assert.doesNotMatch(widget.toSvg(), /old|>0|>3/u);
  widget.update({ ...good, items: [{ name: 'x', price: 5000 }] }); advance(100);
  assert.equal(statuses().p, 'out-of-range');
  assert.match(widget.toSvg(), /5,000 yen ⚠/u);
  assert.equal(evaluateBinding(bindings[1]!, { items: [Object.create({ name: 'inherited' })] }).status, 'missing');
});

test('older updates are refused, bursts are merged and silence becomes stale', () => {
  const { widget, advance, statuses, frames } = harness(scene(bindings), { staleAfterMs: 1000, maxFramesPerSecond: 10 });
  for (let index = 1; index <= 500; index += 1) widget.update({ ...good, items: [{ name: `n${index}`, price: index }] }, { sequence: index });
  assert.equal(widget.update({ ...good, items: [{ name: 'late', price: 1 }] }, { sequence: 499 }), false);
  advance(50);
  assert.equal(frames(), 1);
  assert.equal(widget.getState().bindings[0]!.value, 500);
  assert.equal(widget.getState().outOfOrder, 1);
  advance(1200);
  assert.equal(statuses().p, 'stale');
  assert.match(widget.toSvg(), /500 yen/u);
});

test('a lost feed is shown, and nothing runs after it is stopped or the widget is destroyed', () => {
  const { widget, host, advance, jobs } = harness(scene(bindings), { staleAfterMs: 1000 });
  let sink: Parameters<WidgetFeed>[0] | undefined; let stopped = 0;
  const stop = connectFeed(widget, (value) => { sink = value; return () => { stopped += 1; }; });
  sink!.next(good, { sequence: 1 }); advance(50);
  assert.equal(widget.getState().connection, 'live');
  sink!.lost(); advance(50);
  assert.equal(widget.getState().connection, 'disconnected');
  sink!.next({ ...good, state: 'stop' }, { sequence: 2 }); advance(50);
  assert.equal(widget.getState().connection, 'live');
  stop(); stop(); sink!.next(good, { sequence: 3 });
  assert.deepEqual([stopped, widget.getState().sequence, widget.getState().connection], [1, 2, 'disconnected']);
  widget.destroy(); widget.destroy();
  assert.equal(jobs.size, 0);
  assert.equal(host.childNodes.length, 0);
  assert.equal(widget.update(good), false);
});

test('transitions follow the injected clock and a picture shows where they end', () => {
  const { widget, host, advance } = harness(scene([{ id: 'm', elementId: 'badge', key: 'x', kind: 'motion', property: 'x', transitionMs: 1000 }]));
  const transform = () => (host.getElementsByTagName('g')[0] as Element).getAttribute('transform')!;
  widget.update({ x: 0 }); advance(100);
  assert.equal(transform(), 'translate(0 0) rotate(5)');
  widget.update({ x: 100 }); advance(400);
  const middle = Number(/translate\(([\d.]+)/u.exec(transform())![1]);
  assert.ok(middle > 10 && middle < 100, String(middle));
  assert.match(widget.toSvg(), /translate\(100 0\) rotate\(5\)/u);
  assert.notEqual(transform(), 'translate(100 0) rotate(5)');
  advance(1000);
  assert.equal(transform(), 'translate(100 0) rotate(5)');
});

test('two widgets from one scene share no ids', () => {
  const ids = [harness(scene(bindings)), harness(scene(bindings))].map(({ host }) => {
    const text = serializer.serializeToString(host);
    assert.match(text, /url\(#aw\d+-grad\)/u);
    return [...text.matchAll(/ id="([^"]+)"/gu)].map((match) => match[1]!);
  });
  assert.equal(ids[0]!.length, 6);
  assert.equal(ids[0]!.filter((id) => ids[1]!.includes(id)).length, 0);
});

test('active and remote content is removed and reported, and unnamed parts get ids', () => {
  const { root, elements, removed } = prepareSvg(`<svg xmlns="http://www.w3.org/2000/svg" onload="x()"><script>x()</script><style>@import "https://e.example/a.css";</style>
    <foreignObject><body xmlns="http://www.w3.org/1999/xhtml"/></foreignObject><a href="javascript:x()"><text>inside</text></a>
    <image href="https://e.example/a.png"/><use href="https://e.example/a.svg#b"/><rect fill="url(https://e.example/f)" onclick="x()"/><animate attributeName="href"/><text>keep</text></svg>`, parser);
  const text = serializer.serializeToString(root);
  assert.doesNotMatch(text, /example|x\(\)|foreignObject|animate/u);
  assert.match(text, /keep/u);
  assert.deepEqual(removed, ['<a>', '<animate>', '<foreignObject>', '<script>', '<style>', 'image[href]', 'rect[fill]', 'rect[onclick]', 'svg[onload]', 'use[href]']);
  assert.ok(elements.has('part-1'));
  assert.throws(() => prepareSvg('<html/>', parser), /not a valid SVG/u);
});

test('scene files are checked before use', () => {
  assert.deepEqual(parseWidgetScene(JSON.parse(JSON.stringify(scene(bindings)))), scene(bindings));
  for (const [change, message] of [
    [{ version: 2 }, /version 2/u], [{ svg: '' }, /no SVG/u],
    [{ bindings: [bindings[0], bindings[0]] }, /unique/u], [{ bindings: [{ ...bindings[0], kind: 'script' }] }, /unknown kind/u],
    [{ bindings: [{ ...bindings[2], colors: { a: 'url(https://e.example)' } }] }, /colours/u], [{ bindings: [{ ...bindings[0], min: 5, max: 1 }] }, /larger/u],
  ] as const) assert.throws(() => parseWidgetScene({ ...scene(bindings), ...change }), message);
});
