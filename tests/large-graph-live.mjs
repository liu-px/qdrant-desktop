import { Worker } from "node:worker_threads";
import { mkdir, writeFile } from "node:fs/promises";
import { LosslessNumber, parse, stringify } from "lossless-json";
import { parseMapMatrix } from "../src/map-matrix.ts";

// 仅向显式指定的独立实例创建唯一集合，保留报告以供后续检查。
const endpoint = process.env.QDRANT_ALIGNMENT_URL;
if (!endpoint) throw new Error("Set QDRANT_ALIGNMENT_URL to a disposable instance");
const name = "alignment_large_" + crypto.randomUUID().slice(0, 8), path = `/collections/${name}`;
const count = 100000;
const report = { endpoint, collection: name, count, cases: [], started: new Date().toISOString() };
await mkdir("tests/artifacts/alignment", { recursive: true });

/** 请求时保留 uint64，不借用或修改现有集合。 */
async function request(method, route, body) {
  const started = performance.now();
  const response = await fetch(endpoint + route, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : stringify(body), signal: AbortSignal.timeout(180000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text}`);
  return { text, elapsedMs: performance.now() - started };
}

try {
  await request("PUT", path, { vectors: { size: 16, distance: "Cosine" }, optimizers_config: { indexing_threshold: 1000 } });
  for (let start = 0; start < count; start += 500) {
    const points = Array.from({ length: Math.min(500, count - start) }, (_, offset) => {
      const i = start + offset;
      return { id: i < 8 ? new LosslessNumber(String(18446744073709551615n - BigInt(i))) : i + 1,
        vector: Array.from({ length: 16 }, (_, j) => (j % 8 === i % 8 ? 1 : 0) + Math.sin((i + 1) * (j + 1) * 1.71) * 0.12), payload: { group: i % 8, sample: i } };
    });
    await request("PUT", path + "/points?wait=true", { points });
    if ((start + 500) % 20000 === 0) console.log(`Seeded ${start + 500} / ${count}`);
  }
  const actual = parse((await request("POST", path + "/points/count", { exact: true })).text).result.count;
  if (Number(actual) !== count) throw new Error("Seeded point count mismatch");
  report.highIds = Array.from({ length: 8 }, (_, i) => String(18446744073709551615n - BigInt(i)));
  // 等待已经提交的数据形成索引；小段不一定被优化，因此不要求全部向量已索引。
  const waiting = Date.now();
  while (Date.now() - waiting < 60000) {
    const info = parse((await request("GET", path)).text).result;
    if (Number(info.indexed_vectors_count) >= 70000) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  for (const [method, sample, neighbors] of [["UMAP", count, 15], ["t-SNE", Math.floor(4000000 / 90), 90]]) {
    console.log(`Requesting ${method}: ${sample} samples, ${neighbors} neighbors`);
    const response = await request("POST", path + "/points/search/matrix/offsets", { sample, limit: neighbors });
    const matrix = parseMapMatrix(response.text);
    if (matrix.ids.length !== sample || matrix.scores.length > 4000000) throw new Error("Matrix exceeds the UI sample or edge budget");
    if (method === "UMAP") for (const id of report.highIds) if (!matrix.ids.some((value) => String(value) === id)) throw new Error("A uint64 ID was lost");
    const rows = Uint32Array.from(matrix.offsets_row), cols = Uint32Array.from(matrix.offsets_col), scores = Float64Array.from(matrix.scores);
    const worker = new Worker(new URL("./large-graph-worker.mjs", import.meta.url), { workerData: { method, count: sample, rows, cols, scores, metric: "Cosine", perplexity: 30, minDistance: 0.1 }, transferList: [rows.buffer, cols.buffer, scores.buffer] });
    const projection = await new Promise((resolve, reject) => {
      let lastLog = 0;
      const timer = setTimeout(() => { void worker.terminate(); reject(new Error("Projection exceeded five minutes")); }, 300000);
      worker.on("message", (message) => {
        if (message.error) { clearTimeout(timer); reject(new Error(message.error)); }
        else if (message.result) { clearTimeout(timer); resolve(message.result); }
        else if (Date.now() - lastLog > 15000) { lastLog = Date.now(); console.log(`${method}: ${message.progress.done}/${message.progress.total}`); }
      });
      worker.on("error", (error) => { clearTimeout(timer); reject(error); });
      worker.on("exit", (code) => { if (code) { clearTimeout(timer); reject(new Error("Projection worker exited: " + code)); } });
    });
    report.cases.push({ method, sample, neighbors, edges: matrix.scores.length, matrixMs: response.elapsedMs, projection });
    await worker.terminate();
    console.log(JSON.stringify(report.cases[report.cases.length - 1]));
  }
  report.success = true;
} catch (error) { report.success = false; report.error = String(error); process.exitCode = 1; console.error(report.error); }
finally { report.finished = new Date().toISOString(); await writeFile("tests/artifacts/alignment/large-graph-report.json", JSON.stringify(report, null, 2)); }
