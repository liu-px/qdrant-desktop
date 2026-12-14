import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, type SimulationNodeDatum } from "d3-force";

/** 后台布局只传 ID 和边，Payload 和原始向量留在页面。 */
interface LayoutRequest {
  /** 节点 ID。 */ ids: string[];
  /** 节点间的边。 */ edges: { from: string; to: string }[];
}
/** 力导向迭代不阻塞表单和窗口拖动。 */
self.onmessage = (event: MessageEvent<LayoutRequest>) => {
  const nodes: (SimulationNodeDatum & { id: string })[] = event.data.ids.map((id) => ({ id }));
  const links = event.data.edges.map((e) => ({ source: e.from, target: e.to }));
  const sim = forceSimulation(nodes)
    .force("link", forceLink<(typeof nodes)[number], (typeof links)[number]>(links).id((n) => n.id).distance(38))
    .force("charge", forceManyBody().strength(-100))
    .force("center", forceCenter()).force("collision", forceCollide(9)).stop();
  sim.tick(100);
  const xs = nodes.map((n) => n.x!), ys = nodes.map((n) => n.y!);
  const left = Math.min(...xs), top = Math.min(...ys), width = Math.max(...xs) - left, height = Math.max(...ys) - top;
  const scale = Math.min(600 / (width || 1), 310 / (height || 1));
  self.postMessage(nodes.map((n) => [n.id, { x: 320 + (n.x! - left - width / 2) * scale, y: 175 + (n.y! - top - height / 2) * scale }]));
};
