import initWasm from "@qdrant/graph-layout-wasm";
import wasmUrl from "@qdrant/graph-layout-wasm/pkg/graph_layout_wasm_bg.wasm?url";
import { projectGraph, type GraphProjection } from "./graph-projection";

/** WASM 随应用离线提供；主线程取消时终止 worker 并释放全部投影内存。 */
self.onmessage = async ({ data }: MessageEvent<GraphProjection>) => {
  try {
    await initWasm({ module_or_path: wasmUrl });
    const positions = projectGraph(data, (done, total) => self.postMessage({ progress: { done, total } }));
    self.postMessage({ positions });
  } catch (reason) { self.postMessage({ error: reason instanceof Error ? reason.message : String(reason) }); }
};
