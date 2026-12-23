/** An SVG plus the rules that tie its elements to values in a JSON document. Saved and embedded as one file. */
export interface WidgetScene {
  kind: 'astra-widget';
  version: 1;
  name: string;
  svg: string;
  bindings: WidgetBinding[];
}

type BindingBase = {
  id: string;
  /** Id of the element in the scene's SVG. */
  elementId: string;
  /** Dot path into the data, such as `items.0.price`. */
  key: string;
  /** Expected unit. Data sent as `{ value, unit }` with another unit is reported, never converted. */
  unit?: string;
};
export type NumberFormat = { decimals?: number; prefix?: string; suffix?: string; locale?: string };
export type MotionProperty = 'opacity' | 'x' | 'y' | 'scale';
export type WidgetBinding =
  | BindingBase & { kind: 'text' }
  | BindingBase & { kind: 'number'; min?: number; max?: number; format?: NumberFormat }
  /** Either a CSS colour in the data, or a value looked up in `colors`. */
  | BindingBase & { kind: 'color'; paint?: 'fill' | 'stroke'; colors?: Record<string, string> }
  | BindingBase & { kind: 'visibility' }
  | BindingBase & { kind: 'image' }
  | BindingBase & { kind: 'motion'; property: MotionProperty; min?: number; max?: number; transitionMs?: number };
export type BindingKind = WidgetBinding['kind'];

export type BindingStatus = 'ok' | 'missing' | 'type-mismatch' | 'unit-mismatch' | 'out-of-range' | 'stale' | 'unresolved-element';
export type EvaluatedBinding = { binding: WidgetBinding; status: BindingStatus; value: string | number | boolean | null };

export const widgetLimits = { svgCharacters: 5_000_000, elements: 20_000, bindings: 500, textCharacters: 2_000, imageCharacters: 3_000_000, transitionMs: 10_000 } as const;

const kinds: BindingKind[] = ['text', 'number', 'color', 'visibility', 'image', 'motion'];
const motionProperties: MotionProperty[] = ['opacity', 'x', 'y', 'scale'];
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isColor = (value: string) => /^(#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z]{3,30}|(rgb|hsl)a?\([\d\s.,%/+-]{1,60}\))$/iu.test(value);

export class WidgetSceneError extends Error {}
const invalid = (message: string): never => { throw new WidgetSceneError(message); };

/** Reads a saved or AI-proposed scene. Anything outside the format is refused rather than ignored. */
export function parseWidgetScene(input: unknown): WidgetScene {
  if (!isObject(input) || input.kind !== 'astra-widget') return invalid('This is not an Astra widget file.');
  if (input.version !== 1) return invalid(`Widget version ${String(input.version)} is not supported.`);
  if (typeof input.svg !== 'string' || !input.svg.trim()) return invalid('The widget has no SVG.');
  if (input.svg.length > widgetLimits.svgCharacters) return invalid('The SVG is too large for a widget.');
  if (!Array.isArray(input.bindings) || input.bindings.length > widgetLimits.bindings) return invalid(`A widget holds up to ${widgetLimits.bindings} bindings.`);
  const bindings = input.bindings.map(parseBinding);
  if (new Set(bindings.map((binding) => binding.id)).size !== bindings.length) return invalid('Binding ids must be unique.');
  return { kind: 'astra-widget', version: 1, name: typeof input.name === 'string' ? input.name.slice(0, 200) : 'Widget', svg: input.svg, bindings };
}

function parseBinding(input: unknown, index: number): WidgetBinding {
  const at = `Binding ${index + 1}`;
  if (!isObject(input)) return invalid(`${at} is not an object.`);
  const text = (name: string) => { const value = input[name]; return typeof value === 'string' && value.trim() && value.length <= 300 ? value : invalid(`${at} needs ${name}.`); };
  const optionalNumber = (name: string) => { const value = input[name]; return value === undefined || (typeof value === 'number' && Number.isFinite(value)) ? value as number | undefined : invalid(`${at}: ${name} must be a number.`); };
  const base = { id: text('id'), elementId: text('elementId'), key: text('key'), ...(input.unit === undefined ? {} : { unit: text('unit') }) };
  const kind = kinds.find((item) => item === input.kind) ?? invalid(`${at} has an unknown kind.`);
  const range = () => {
    const min = optionalNumber('min'); const max = optionalNumber('max');
    if (min !== undefined && max !== undefined && min > max) return invalid(`${at}: min is larger than max.`);
    return { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
  };
  if (kind === 'number') return { ...base, kind, ...range(), ...(input.format === undefined ? {} : { format: parseFormat(input.format, at) }) };
  if (kind === 'color') {
    const colors = input.colors;
    if (colors !== undefined && (!isObject(colors) || Object.values(colors).some((color) => typeof color !== 'string' || !isColor(color)))) return invalid(`${at}: colors must map values to CSS colours.`);
    if (input.paint !== undefined && input.paint !== 'fill' && input.paint !== 'stroke') return invalid(`${at}: paint must be fill or stroke.`);
    return { ...base, kind, ...(input.paint ? { paint: input.paint as 'fill' | 'stroke' } : {}), ...(colors ? { colors: colors as Record<string, string> } : {}) };
  }
  if (kind === 'motion') {
    const property = motionProperties.find((item) => item === input.property) ?? invalid(`${at} has an unknown motion property.`);
    const transitionMs = optionalNumber('transitionMs');
    if (transitionMs !== undefined && (transitionMs < 0 || transitionMs > widgetLimits.transitionMs)) return invalid(`${at}: transitionMs must be 0–${widgetLimits.transitionMs}.`);
    return { ...base, kind, property, ...range(), ...(transitionMs === undefined ? {} : { transitionMs }) };
  }
  return { ...base, kind };
}

function parseFormat(input: unknown, at: string): NumberFormat {
  if (!isObject(input)) return invalid(`${at}: format must be an object.`);
  const { decimals, prefix, suffix, locale } = input;
  if (decimals !== undefined && (!Number.isInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 10)) return invalid(`${at}: decimals must be 0–10.`);
  if ([prefix, suffix, locale].some((value) => value !== undefined && (typeof value !== 'string' || value.length > 40))) return invalid(`${at}: prefix, suffix and locale must be short text.`);
  if (locale !== undefined) { try { new Intl.NumberFormat(locale as string); } catch { return invalid(`${at}: unknown locale.`); } }
  return { ...(decimals === undefined ? {} : { decimals: decimals as number }), ...(prefix === undefined ? {} : { prefix: prefix as string }), ...(suffix === undefined ? {} : { suffix: suffix as string }), ...(locale === undefined ? {} : { locale: locale as string }) };
}

/** Follows a dot path through own properties only. */
export function valueAt(data: unknown, key: string): unknown {
  let current = data;
  for (const part of key.split('.')) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** Resolves one binding. The same binding and data always give the same result; no clock or model is involved. */
export function evaluateBinding(binding: WidgetBinding, data: unknown): EvaluatedBinding {
  let raw = valueAt(data, binding.key);
  if (isObject(raw) && Object.hasOwn(raw, 'value')) {
    if (binding.unit && raw.unit !== undefined && raw.unit !== binding.unit) return { binding, status: 'unit-mismatch', value: null };
    raw = raw.value;
  }
  const result = (status: BindingStatus, value: EvaluatedBinding['value'] = null): EvaluatedBinding => ({ binding, status, value });
  if (raw === undefined || raw === null || raw === '') return result('missing');
  switch (binding.kind) {
    case 'text':
      return typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' ? result('ok', String(raw).slice(0, widgetLimits.textCharacters)) : result('type-mismatch');
    case 'number': case 'motion':
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return result('type-mismatch');
      return result((binding.min !== undefined && raw < binding.min) || (binding.max !== undefined && raw > binding.max) ? 'out-of-range' : 'ok', raw);
    case 'visibility':
      return typeof raw === 'boolean' ? result('ok', raw) : result('type-mismatch');
    case 'color': {
      const color = binding.colors ? (Object.hasOwn(binding.colors, String(raw)) ? binding.colors[String(raw)] : undefined) : raw;
      return typeof color === 'string' && isColor(color) ? result('ok', color) : result(binding.colors ? 'out-of-range' : 'type-mismatch');
    }
    case 'image':
      return typeof raw === 'string' && raw.length <= widgetLimits.imageCharacters && isEmbeddedRaster(raw) ? result('ok', raw) : result('type-mismatch');
  }
}

export const isEmbeddedRaster = (value: string) => /^data:image\/(png|jpeg|webp|gif);base64,[a-z\d+/=\s]*$/iu.test(value);

export function formatNumber(value: number, format: NumberFormat = {}, unit?: string) {
  const digits = format.decimals === undefined ? { maximumFractionDigits: 10 } : { minimumFractionDigits: format.decimals, maximumFractionDigits: format.decimals };
  return `${format.prefix ?? ''}${new Intl.NumberFormat(format.locale ?? 'en-US', digits).format(value)}${format.suffix ?? (unit ? ` ${unit}` : '')}`;
}
