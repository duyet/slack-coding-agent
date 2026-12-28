import assert from 'node:assert';
import { describe, it } from 'node:test';

import { MAX_CHART_ROWS, parseChartSpec, renderChart } from '../../agent/charts.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const barChart = {
  title: 'Jobs per team',
  data: {
    values: [
      { team: 'Alpha', jobs: 3 },
      { team: 'Beta', jobs: 7 },
    ],
  },
  mark: 'bar',
  encoding: { x: { field: 'team', type: 'nominal' }, y: { field: 'jobs', type: 'quantitative' } },
};

describe('parseChartSpec', () => {
  it('accepts a spec with inline data', () => {
    assert.strictEqual(parseChartSpec(barChart).ok, true);
  });

  it('rejects data URLs anywhere so the renderer never fetches the network', () => {
    assert.strictEqual(parseChartSpec({ ...barChart, data: { url: 'https://example.com/d.csv' } }).ok, false);
    const layered = { layer: [{ ...barChart, data: { url: 'file:///etc/passwd' } }] };
    const result = parseChartSpec(layered);
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /data\.values/);
  });

  it('allows a url column in inline rows, which is data and never fetched', () => {
    assert.strictEqual(parseChartSpec({ ...barChart, data: { values: [{ team: 'A', jobs: 1, url: 'x' }] } }).ok, true);
  });

  it('rejects too many rows and non-object specs', () => {
    const rows = Array.from({ length: MAX_CHART_ROWS + 1 }, (_, i) => ({ team: `t${i}`, jobs: i }));
    assert.strictEqual(parseChartSpec({ ...barChart, data: { values: rows } }).ok, false);
    assert.strictEqual(parseChartSpec([barChart]).ok, false);
    assert.strictEqual(parseChartSpec('bar').ok, false);
  });
});

describe('renderChart', () => {
  it('renders a titled chart to a PNG without a browser', async () => {
    const png = await renderChart(barChart);
    assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE));
    const untitled = await renderChart({ ...barChart, title: undefined });
    assert.ok(png.length > 2000);
    assert.notStrictEqual(png.length, untitled.length, 'the title text draws pixels');
  });

  it('throws on a spec Vega-Lite cannot compile, for the tool to report', async () => {
    await assert.rejects(renderChart({ data: { values: [] }, mark: 'not-a-mark' }));
  });
});
