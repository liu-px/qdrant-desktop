import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { initSync } from "@qdrant/graph-layout-wasm";
import { graphDistances } from "../src/graph-distances.ts";
import { projectGraph } from "../src/graph-projection.ts";

test("distance conversions preserve nearest ordering across Qdrant metrics", () => {
  assert.deepEqual([...graphDistances([0.9, 0.4], "Cosine")].map((n) => Number(n.toFixed(2))), [0.1, 0.6]);
  assert.deepEqual([...graphDistances([5, 2, -3], "Dot")], [0, 3, 8]);
  assert.deepEqual([...graphDistances([0, -2, -5], "Euclid")], [0, 2, 5]);
  assert.deepEqual([...graphDistances([0, 2, 5], "Manhattan")], [0, 2, 5]);
  assert.throws(() => graphDistances([Infinity], "Cosine"));
});

test("real 10,000-point matrices project through the same WASM path as the UI", { skip: process.env.QDRANT_ALIGNMENT_PROJECTION !== "1", timeout: 120000 }, async () => {
  initSync({ module: await readFile(new URL("../node_modules/@qdrant/graph-layout-wasm/pkg/graph_layout_wasm_bg.wasm", import.meta.url)) });
  const report: object[] = [];
  for (const [method, neighbors] of [["UMAP", 15], ["t-SNE", 90]] as const) {
    const matrix = JSON.parse(await readFile(new URL(`./artifacts/alignment/matrix-${neighbors}.json`, import.meta.url), "utf8"));
    const started = performance.now();
    let updates = 0;
    const positions = projectGraph({ method, count: matrix.ids.length, rows: matrix.offsets_row, cols: matrix.offsets_col, scores: matrix.scores, metric: "Cosine", perplexity: 30, minDistance: 0.1 }, (done, total) => { assert.ok(done <= total); updates++; });
    assert.equal(positions.length, 10000);
    for (const [x, y] of positions) { assert.ok(Number.isFinite(x) && Number.isFinite(y)); assert.ok(x! >= 29 && x! <= 611 && y! >= 26 && y! <= 324); }
    assert.ok(new Set(positions.map((point) => point.join(","))).size > 9000);
    report.push({ method, points: positions.length, edges: matrix.scores.length, elapsedMs: performance.now() - started, progressUpdates: updates });
  }
  await writeFile(new URL("./artifacts/alignment/projection-report.json", import.meta.url), JSON.stringify(report, null, 2));
  console.log(report);
});

test("server graph projections accept named dense, sparse and multivector fields", { skip: !process.env.QDRANT_ALIGNMENT_URL, timeout: 30000 }, async () => {
  initSync({ module: await readFile(new URL("../node_modules/@qdrant/graph-layout-wasm/pkg/graph_layout_wasm_bg.wasm", import.meta.url)) });
  for (const [using, metric] of [["dense", "Euclid"], ["sparse", "Dot"], ["tokens", "Cosine"]]) {
    const response = await fetch(process.env.QDRANT_ALIGNMENT_URL + "/collections/alignment_named/points/search/matrix/offsets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sample: 120, limit: 15, using }) });
    const body = await response.json();
    assert.ok(response.ok, JSON.stringify(body));
    const graph = body.result;
    const positions = projectGraph({ method: "UMAP", count: graph.ids.length, rows: graph.offsets_row, cols: graph.offsets_col, scores: graph.scores, metric, perplexity: 5, minDistance: 0.1 }, () => {});
    assert.equal(positions.length, 120);
    assert.ok(positions.every((point) => point.every(Number.isFinite)));
  }
});
