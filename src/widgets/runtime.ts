import { evaluateBinding, formatNumber, parseWidgetScene, WidgetSceneError, type BindingStatus, type EvaluatedBinding, type MotionProperty, type WidgetScene } from './scene';
import { prepareSvg } from './svgDocument';

export type WidgetClock = {
  now: () => number;
  requestFrame: (callback: () => void) => unknown;
  cancelFrame: (handle: unknown) => void;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};
export type WidgetOptions = {
  /** Values older than this are marked stale. Off when omitted. */
  staleAfterMs?: number;
  /** Upper bound on redraws; updates that arrive faster are merged and only the newest is drawn. */
  maxFramesPerSecond?: number;
  /** Skip transitions, for example for people who prefer reduced motion. */
  reducedMotion?: boolean;
  onState?: (state: WidgetState) => void;
  clock?: WidgetClock;
  parser?: Pick<DOMParser, 'parseFromString'>;
  serializer?: Pick<XMLSerializer, 'serializeToString'>;
};
export type WidgetConnection = 'waiting' | 'live' | 'disconnected' | 'destroyed';
export type WidgetState = {
  connection: WidgetConnection;
  sequence: number | null;
  observedAt: number | null;
  /** Updates refused because a newer one was already shown. */
  outOfOrder: number;
  bindings: Array<{ id: string; elementId: string; status: BindingStatus; value: EvaluatedBinding['value'] }>;
};
export type UpdateMeta = { sequence?: number; observedAt?: number };
export interface AstraWidget {
  /** Queues new data for the next frame. Returns false when it is older than what was already received. */
  update: (data: unknown, meta?: UpdateMeta) => boolean;
  setConnection: (connection: 'live' | 'disconnected') => void;
  getState: () => WidgetState;
  /** The current values as a standalone SVG, with transitions finished. */
  toSvg: () => string;
  destroy: () => void;
}

/** Shown in place of a value that cannot be trusted, so it never looks like a real reading. */
const placeholders: Record<Exclude<BindingStatus, 'ok' | 'stale' | 'out-of-range' | 'unresolved-element'>, string> = { missing: '—', 'type-mismatch': '⚠ type', 'unit-mismatch': '⚠ unit' };
const browserClock: WidgetClock = {
  now: () => Date.now(),
  requestFrame: (callback) => requestAnimationFrame(callback), cancelFrame: (handle) => cancelAnimationFrame(handle as number),
  setTimer: (callback, ms) => setTimeout(callback, ms), clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
let instances = 0;

type Motion = { from: number; to: number; startedAt: number; durationMs: number };

/** Draws a scene inside `host` and keeps it in step with the data it is given. It never calls a model or the network. */
export function createWidget(host: Element, input: WidgetScene, options: WidgetOptions = {}): AstraWidget {
  const scene = parseWidgetScene(input);
  const clock = options.clock ?? browserClock;
  const minimumFrameMs = 1000 / Math.max(1, Math.min(60, options.maxFramesPerSecond ?? 30));
  const prefix = `aw${++instances}-`;
  const { root, elements } = prepareSvg(scene.svg, options.parser ?? new DOMParser(), prefix);
  const node = host.ownerDocument?.importNode ? host.ownerDocument.importNode(root, true) as Element : root;
  const mounted = new Map<string, Element>();
  const byRenamedId = new Map([...elements].map(([id, element]) => [element.getAttribute('id'), id]));
  const collect = (element: Element) => {
    const id = byRenamedId.get(element.getAttribute('id'));
    if (id) mounted.set(id, element);
    for (let child = element.firstChild; child; child = child.nextSibling) if (child.nodeType === 1) collect(child as Element);
  };
  collect(node);
  const originals = new Map([...mounted].map(([id, element]) => [id, { style: element.getAttribute('style'), transform: element.getAttribute('transform') ?? '' }]));
  // A shadow root keeps the SVG's own CSS away from the page and from other widgets.
  const container = typeof host.attachShadow === 'function' ? host.shadowRoot ?? host.attachShadow({ mode: 'open' }) : host;
  container.appendChild(node);

  let data: unknown; let hasData = false; let connection: WidgetConnection = 'waiting';
  let sequence: number | null = null; let observedAt: number | null = null; let outOfOrder = 0;
  let evaluated: EvaluatedBinding[] = [];
  let frame: unknown = null; let timer: unknown = null; let staleTimer: unknown = null; let lastFrameAt = -Infinity;
  const motions = new Map<string, Motion>();

  const evaluate = () => {
    const stale = options.staleAfterMs !== undefined && observedAt !== null && clock.now() - observedAt > options.staleAfterMs;
    evaluated = scene.bindings.map((binding) => {
      if (!mounted.has(binding.elementId)) return { binding, status: 'unresolved-element', value: null };
      const result = evaluateBinding(binding, hasData ? data : undefined);
      return stale && result.status === 'ok' ? { ...result, status: 'stale' } : result;
    });
  };
  const motionValue = (motion: Motion, now: number) => {
    const progress = motion.durationMs <= 0 ? 1 : Math.min(1, Math.max(0, (now - motion.startedAt) / motion.durationMs));
    return motion.from + (motion.to - motion.from) * (1 - (1 - progress) ** 3);
  };
  const retarget = () => {
    const now = clock.now();
    for (const { binding, status, value } of evaluated) {
      if (binding.kind !== 'motion') continue;
      if ((status !== 'ok' && status !== 'stale') || typeof value !== 'number') { motions.delete(binding.id); continue; }
      const existing = motions.get(binding.id);
      if (existing?.to === value) continue;
      motions.set(binding.id, { from: existing ? motionValue(existing, now) : value, to: value, startedAt: now, durationMs: existing && !options.reducedMotion ? binding.transitionMs ?? 0 : 0 });
    }
  };
  /** Draws from the original element every time, so a frame depends only on the current values. */
  const draw = (now: number) => {
    const byElement = new Map<string, EvaluatedBinding[]>();
    for (const item of evaluated) byElement.set(item.binding.elementId, [...byElement.get(item.binding.elementId) ?? [], item]);
    for (const [id, results] of byElement) {
      const element = mounted.get(id); const original = originals.get(id);
      if (!element || !original) continue;
      const style: Record<string, string> = {}; const motion: Partial<Record<MotionProperty, number>> = {};
      let trusted = true;
      for (const { binding, status, value } of results) {
        if (status !== 'ok') trusted = false;
        const usable = status === 'ok' || status === 'stale';
        if (binding.kind === 'text' || binding.kind === 'number') setText(element, usable || status === 'out-of-range'
          ? `${binding.kind === 'number' ? formatNumber(value as number, binding.format, binding.unit) : String(value)}${status === 'out-of-range' ? ' ⚠' : ''}`
          : placeholders[status as keyof typeof placeholders]);
        else if (!usable) continue;
        else if (binding.kind === 'color') style[binding.paint ?? 'fill'] = String(value);
        else if (binding.kind === 'visibility') { if (!value) style.display = 'none'; }
        else if (binding.kind === 'image') element.setAttribute('href', String(value));
        else { const current = motions.get(binding.id); if (current) motion[binding.property] = motionValue(current, now); }
      }
      if (motion.opacity !== undefined) style.opacity = String(Math.min(1, Math.max(0, motion.opacity)));
      if (!trusted) style.opacity = '0.4';
      setStyle(element, original.style, style);
      const moves = [motion.x !== undefined || motion.y !== undefined ? `translate(${motion.x ?? 0} ${motion.y ?? 0})` : '', original.transform, motion.scale !== undefined ? `scale(${motion.scale})` : ''].filter(Boolean).join(' ');
      if (moves) element.setAttribute('transform', moves); else element.removeAttribute('transform');
      element.setAttribute('data-status', results.find((item) => item.status !== 'ok')?.status ?? 'ok');
    }
    node.setAttribute('data-connection', connection);
  };
  const state = (): WidgetState => ({
    connection, sequence, observedAt, outOfOrder,
    bindings: evaluated.map(({ binding, status, value }) => ({ id: binding.id, elementId: binding.elementId, status, value })),
  });
  const moving = (now: number) => [...motions.values()].some((motion) => now - motion.startedAt < motion.durationMs);
  const schedule = () => {
    if (connection === 'destroyed' || frame !== null || timer !== null) return;
    const wait = lastFrameAt + minimumFrameMs - clock.now();
    if (wait > 0) { timer = clock.setTimer(() => { timer = null; schedule(); }, wait); return; }
    frame = clock.requestFrame(() => {
      frame = null;
      const now = clock.now(); lastFrameAt = now;
      if (dirty) { dirty = false; evaluate(); retarget(); draw(now); watchStale(); options.onState?.(state()); }
      else draw(now);
      if (moving(now)) schedule();
    });
  };
  const watchStale = () => {
    if (staleTimer !== null) { clock.clearTimer(staleTimer); staleTimer = null; }
    if (options.staleAfterMs === undefined || observedAt === null) return;
    const wait = observedAt + options.staleAfterMs - clock.now();
    if (wait >= 0) staleTimer = clock.setTimer(() => { staleTimer = null; dirty = true; schedule(); }, wait + 1);
  };
  let dirty = false;
  evaluate(); draw(clock.now());

  return {
    update(value, meta = {}) {
      if (connection === 'destroyed') return false;
      const older = (meta.sequence !== undefined && sequence !== null && meta.sequence <= sequence)
        || (meta.sequence === undefined && meta.observedAt !== undefined && observedAt !== null && meta.observedAt < observedAt);
      if (older) { outOfOrder += 1; return false; }
      data = structuredClone(value); hasData = true; connection = 'live';
      if (meta.sequence !== undefined) sequence = meta.sequence;
      observedAt = meta.observedAt ?? clock.now();
      dirty = true; schedule(); return true;
    },
    setConnection(value) { if (connection === 'destroyed' || connection === value) return; connection = value; dirty = true; schedule(); },
    getState() { if (dirty) evaluate(); return state(); },
    toSvg() {
      if (connection === 'destroyed') throw new WidgetSceneError('This widget was destroyed.');
      if (dirty) { evaluate(); retarget(); }
      draw(Infinity);
      const text = (options.serializer ?? new XMLSerializer()).serializeToString(node as unknown as Node);
      draw(clock.now());
      return text.replaceAll(prefix, '');
    },
    destroy() {
      if (connection === 'destroyed') return;
      if (frame !== null) clock.cancelFrame(frame);
      if (timer !== null) clock.clearTimer(timer);
      if (staleTimer !== null) clock.clearTimer(staleTimer);
      frame = timer = staleTimer = null; connection = 'destroyed'; data = undefined; motions.clear();
      node.parentNode?.removeChild(node);
    },
  };
}

/** Keeps the first run's position and font by writing into the first innermost tspan. */
function setText(element: Element, value: string) {
  let target = element;
  for (;;) {
    let inner: Element | null = null;
    for (let child = target.firstChild; child; child = child.nextSibling) if (child.nodeType === 1 && (child as Element).localName === 'tspan') { inner = child as Element; break; }
    if (!inner) break;
    for (let child = target.firstChild; child;) { const next = child.nextSibling; if (child !== inner) target.removeChild(child); child = next; }
    target = inner;
  }
  if (target.textContent !== value) target.textContent = value;
}

function setStyle(element: Element, original: string | null, values: Record<string, string>) {
  const styled = element as Element & { style?: CSSStyleDeclaration };
  if (original === null) element.removeAttribute('style'); else element.setAttribute('style', original);
  const entries = Object.entries(values);
  if (!entries.length) return;
  if (styled.style?.setProperty) { for (const [name, value] of entries) styled.style.setProperty(name, value); return; }
  const kept = (original ?? '').split(';').map((item) => item.trim()).filter((item) => item && !Object.hasOwn(values, item.split(':')[0]!.trim()));
  element.setAttribute('style', [...kept, ...entries.map(([name, value]) => `${name}: ${value}`)].join('; '));
}

/** A source of updates, such as a WebSocket or SSE wrapper written by the host. */
export type WidgetFeed = (sink: { next: (data: unknown, meta?: UpdateMeta) => void; lost: () => void }) => () => void;

/** Connects a feed. After the returned function runs, late messages are ignored and the widget shows it is disconnected. */
export function connectFeed(widget: AstraWidget, feed: WidgetFeed): () => void {
  let open = true;
  const stop = feed({ next: (data, meta) => { if (open) widget.update(data, meta); }, lost: () => { if (open) widget.setConnection('disconnected'); } });
  return () => { if (!open) return; open = false; stop(); widget.setConnection('disconnected'); };
}
