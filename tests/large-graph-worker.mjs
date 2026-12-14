import { parentPort, workerData } from "node:worker_threads";
import { readFile } from "node:fs/promises";
import { initSync } from "@qdrant/graph-layout-wasm";
import { projectGraph } from "../src/graph-projection.ts";

// 单独线程运行与 UI 相同的 WASM 投影，报告真实进度并校验全部输出坐标。
try {
  initSync({ module: await readFile(new URL("../node_modules/@qdrant/graph-layout-wasm/pkg/graph_layout_wasm_bg.wasm", import.meta.url)) });
  const started = performance.now(); let updates = 0;
  const positions = projectGraph(workerData, (done, total) => { updates++; parentPort.postMessage({ progress: { done, total } }); });
  const unique = new Set();
  for (const row of positions) {
    if (row.length !== 2 || !row.every(Number.isFinite)) throw new Error("Projection contains an invalid coordinate");
    unique.add(row.join(","));
  }
  if (positions.length !== workerData.count || unique.size < workerData.count * 0.9) throw new Error("Projection is incomplete or collapsed");
  parentPort.postMessage({ result: { points: positions.length, unique: unique.size, elapsedMs: performance.now() - started, updates } });
} catch (error) { parentPort.postMessage({ error: String(error) }); process.exitCode = 1; }
