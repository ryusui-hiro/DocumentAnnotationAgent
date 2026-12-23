import { createWidget, type WidgetClock, type WidgetOptions } from '../widgets/runtime';
import type { WidgetScene } from '../widgets/scene';
import { fileObservation, readingOf, valueText, type Flag, type Observation, type ObservationDocument, type ObservationSource, type View } from './observation';

export { createFakeSource, parseObservationDocument } from './observation';
export type { Observation, ObservationDocument, ObservationSource } from './observation';

export type FlagWords = Partial<Record<Flag | 'ok' | 'fake', string>>;
const english: Record<Flag | 'ok' | 'fake', string> = { ok: 'Normal', fake: 'Made-up', unlinked: 'Not linked', unconfirmed: 'Unconfirmed', none: 'Not observed', missing: 'No value', unreadable: 'Unreadable', unit: 'Wrong unit', low: 'Below limit', high: 'Above limit', conflict: 'Two values at once', clock: 'Time unknown', stale: 'Out of date', 'image-time': 'Old picture', disconnected: 'Feed lost' };
const tone = (flags: Flag[]) => !flags.length ? '#e7f1ee' : flags.some((flag) => flag === 'low' || flag === 'high') ? '#fbe9e7' : '#fdf4e2';

/** The drawing with a value and a state beside each linked part, as a widget scene. */
export function observationScene(document: ObservationDocument): WidgetScene {
  const end = document.svg.lastIndexOf('</svg>');
  if (end < 0) throw new Error('The drawing can’t be embedded.');
  const width = Number(/viewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)/iu.exec(document.svg)?.[1]) || 600; const size = width / 46;
  const tags = document.links.map(({ x, y }, index) => `<g transform="translate(${x} ${y + size * 0.4})"><rect id="astra-obs-${index}-b" width="${size * 9}" height="${size * 2.9}" rx="${size * 0.3}" fill="#fdf4e2"/><text id="astra-obs-${index}-v" x="${size * 0.4}" y="${size * 1.2}" font-family="sans-serif" font-size="${size}">—</text><text id="astra-obs-${index}-s" x="${size * 0.4}" y="${size * 2.4}" font-family="sans-serif" font-size="${size * 0.85}">—</text></g>`);
  return { kind: 'astra-widget', version: 1, name: document.name, svg: `${document.svg.slice(0, end)}${tags.join('')}${document.svg.slice(end)}`, bindings: document.links.flatMap((_, index) => [
    { id: `b${index}`, elementId: `astra-obs-${index}-b`, key: `${index}.color`, kind: 'color' as const },
    { id: `v${index}`, elementId: `astra-obs-${index}-v`, key: `${index}.value`, kind: 'text' as const },
    { id: `s${index}`, elementId: `astra-obs-${index}-s`, key: `${index}.state`, kind: 'text' as const },
  ]) };
}
export function observationData(document: ObservationDocument, view: View, words: FlagWords = {}) {
  return document.links.map(({ equipmentId }) => { const { flags, latest } = readingOf(view, equipmentId); return { color: tone(flags), value: `${equipmentId} ${valueText(latest)}`, state: [...latest?.fake ? ['fake' as const] : [], ...(flags.length ? flags : ['ok' as const]).slice(0, 2)].map((flag) => words[flag] ?? english[flag]).join(' · ') }; });
}

/**
 * Shows a saved drawing and its observations inside `host`, for pages without React. Each call has its own ids,
 * subscription and data. The returned function unsubscribes, clears the timers and removes the drawing.
 */
export function mountObservations(host: Element, document: ObservationDocument, source: ObservationSource, options: Pick<WidgetOptions, 'parser' | 'serializer' | 'reducedMotion'> & { words?: FlagWords; clock?: WidgetClock } = {}) {
  const { words, ...widgetOptions } = options;
  const clock = options.clock ?? { now: () => Date.now(), setTimer: (run: () => void, ms: number) => setTimeout(run, ms), clearTimer: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  const widget = createWidget(host, observationScene(document), widgetOptions);
  let observations: Observation[] = document.observations; let connected = true; let open = true; let timer: unknown = null;
  const show = () => { widget.update(observationData(document, { ...document, observations, connected, now: clock.now() }, words)); if (!connected) widget.setConnection('disconnected'); };
  // Values go stale without any message, so the state is looked at again every second.
  const tick = () => { show(); timer = clock.setTimer(tick, 1000); };
  tick();
  const stop = source({ next: (item) => { if (!open) return; connected = true; observations = fileObservation(observations, item); show(); }, lost: () => { if (!open) return; connected = false; show(); } });
  return { getState: () => widget.getState(), toSvg: () => widget.toSvg(), destroy: () => { if (!open) return; open = false; stop(); clock.clearTimer(timer); widget.destroy(); } };
}
