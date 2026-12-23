import { createWidget, type AstraWidget, type UpdateMeta, type WidgetOptions } from './runtime';
import type { WidgetScene } from './scene';

/**
 * `<astra-widget>`: the same runtime as a custom element, for pages without React.
 * Set `scene`, then call `update(data)`. Listen for `astra-widget-state`. Removing the element frees everything.
 */
export function defineWidgetElement(name = 'astra-widget') {
  if (customElements.get(name)) return;
  customElements.define(name, class extends HTMLElement {
    #widget: AstraWidget | null = null;
    #scene: WidgetScene | null = null;
    #last: { data: unknown; meta?: UpdateMeta } | null = null;

    get scene() { return this.#scene; }
    set scene(value: WidgetScene | null) { this.#scene = value; this.#last = null; if (this.isConnected) this.#mount(); }
    get widget() { return this.#widget; }

    connectedCallback() { if (!this.style.display) this.style.display = 'block'; this.#mount(); }
    disconnectedCallback() { this.#widget?.destroy(); this.#widget = null; }

    update(data: unknown, meta?: UpdateMeta) {
      const accepted = this.#widget?.update(data, meta) ?? true;
      if (accepted) this.#last = { data, meta };
      return accepted;
    }

    #mount() {
      this.#widget?.destroy(); this.#widget = null;
      if (!this.#scene) return;
      const staleAfterMs = Number(this.getAttribute('stale-after-ms') ?? NaN);
      const options: WidgetOptions = {
        ...(staleAfterMs > 0 ? { staleAfterMs } : {}),
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        onState: (detail) => this.dispatchEvent(new CustomEvent('astra-widget-state', { detail })),
      };
      this.#widget = createWidget(this, this.#scene, options);
      if (this.#last) this.#widget.update(this.#last.data, this.#last.meta);
    }
  });
}
