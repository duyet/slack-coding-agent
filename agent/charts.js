import { Resvg } from '@resvg/resvg-js';
import * as vega from 'vega';
import { compile } from 'vega-lite';

export const MAX_SPEC_BYTES = 1_000_000;
export const MAX_CHART_ROWS = 5000;
const CHART_SCALE = 2;
const CHART_FONT = 'Helvetica, Arial, DejaVu Sans, Liberation Sans, sans-serif';

/**
 * @param {unknown} node
 * @param {(key: string, value: unknown) => void} visit
 */
function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      visit(key, value);
      if (key !== 'values' || !Array.isArray(value)) walk(value, visit);
    }
  }
}

/**
 * Check a Vega-Lite spec from the model. Errors read as instructions the model can act on.
 * @param {unknown} spec
 * @returns {{ ok: true, spec: Record<string, unknown> } | { ok: false, error: string }}
 */
export function parseChartSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, error: 'Chart rejected: spec must be a Vega-Lite JSON object.' };
  }
  const bytes = Buffer.byteLength(JSON.stringify(spec));
  if (bytes > MAX_SPEC_BYTES) {
    return {
      ok: false,
      error: `Chart rejected: spec is ${bytes} bytes, the limit is ${MAX_SPEC_BYTES}. Aggregate first.`,
    };
  }
  let hasUrl = false;
  let rows = 0;
  walk(spec, (key, value) => {
    if (key === 'url') hasUrl = true;
    if (key === 'values' && Array.isArray(value)) rows += value.length;
  });
  if (hasUrl) {
    return { ok: false, error: 'Chart rejected: put the data inline in data.values, URLs are not fetched.' };
  }
  if (rows > MAX_CHART_ROWS) {
    return { ok: false, error: `Chart rejected: ${rows} data rows, the limit is ${MAX_CHART_ROWS}. Aggregate first.` };
  }
  return { ok: true, spec: /** @type {Record<string, unknown>} */ (spec) };
}

const offlineLoader = Object.assign(vega.loader(), {
  load: () => Promise.reject(new Error('Charts cannot load external data.')),
  sanitize: () => Promise.reject(new Error('Charts cannot load external data.')),
});

/**
 * Render a checked Vega-Lite spec to a PNG without a browser or network.
 * @param {Record<string, unknown>} spec
 * @returns {Promise<Buffer>}
 */
export async function renderChart(spec) {
  const config = /** @type {Record<string, unknown>} */ (spec.config ?? {});
  const compiled = compile(/** @type {any} */ ({ ...spec, config: { font: CHART_FONT, ...config } })).spec;
  const view = new vega.View(vega.parse(compiled), { renderer: 'none', loader: offlineLoader });
  try {
    const svg = await view.toSVG(CHART_SCALE);
    const resvg = new Resvg(svg, {
      background: 'white',
      font: { loadSystemFonts: true, defaultFontFamily: 'Arial' },
    });
    return resvg.render().asPng();
  } finally {
    view.finalize();
  }
}
