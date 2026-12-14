import { writeFile, mkdir } from "node:fs/promises";

// 必须明确提供隔离实例，防止误写用户默认的 6333 端口。
const endpoint = process.env.QDRANT_ALIGNMENT_URL;
if (!endpoint) throw new Error("Set QDRANT_ALIGNMENT_URL to an isolated Qdrant test instance");
const count = Number(process.env.QDRANT_ALIGNMENT_POINTS ?? 12000);
if (!Number.isInteger(count) || count < 1000 || count > 100000) throw new Error("Expected 1,000–100,000 points");

/** 仅对显式指定的实例发请求；错误时保留完整状态和正文。 */
async function request(method, path, body) {
  const started = performance.now();
  const response = await fetch(endpoint + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${raw}`);
  return { ...JSON.parse(raw), clientMs: performance.now() - started };
}

/** 有簇结构且可复现的 16 维向量，适合真实矩阵与检索联调。 */
function vector(i, dimensions = 16) {
  return Array.from({ length: dimensions }, (_, j) => (j % 8 === i % 8 ? 1 : 0) + Math.sin((i + 1) * (j + 1) * 1.71) * 0.12);
}
await request("GET", "/");
for (const [name, config, rows] of [
  ["alignment_dense", { vectors: { size: 16, distance: "Cosine" }, optimizers_config: { indexing_threshold: 1000 } }, count],
  ["alignment_named", { vectors: { dense: { size: 16, distance: "Euclid" }, tokens: { size: 4, distance: "Cosine", multivector_config: { comparator: "max_sim" } } }, sparse_vectors: { sparse: {} } }, 200],
]) {
  await request("PUT", `/collections/${name}`, config);
  for (let offset = 0; offset < rows; offset += 256) {
    const points = Array.from({ length: Math.min(256, rows - offset) }, (_, j) => {
      const i = offset + j;
      return { id: i + 1, vector: name === "alignment_dense" ? vector(i) : { dense: vector(i), tokens: [vector(i, 4), vector(i + 1, 4)], sparse: { indices: [i % 10, i % 10 + 20], values: [1, 0.5] } },
        payload: { category: `group_${i % 8}`, title: `Document ${i + 1} about vector databases`, price: i % 300 + 0.25, active: i % 3 !== 0,
          timestamp: "2026-12-01T12:00:00Z", location: { lat: 30 + (i % 10) / 10, lon: 120 + (i % 20) / 10 }, tags: ["sample", `tag_${i % 5}`], items: [{ label: "example", index: i }],
          image: "http://127.0.0.1:19120/fixture.svg", invalid_image: "http://127.0.0.1:19120/missing.png" } };
    });
    await request("PUT", `/collections/${name}/points?wait=true`, { points });
  }
  console.log(`Seeded ${name}: ${rows} points`);
}
const indexes = [
  ["category", { type: "keyword", prefix: true, on_disk: true }],
  ["price", { type: "float", is_principal: true }],
  ["items[].index", { type: "integer", lookup: true, range: true }],
  ["title", { type: "text", tokenizer: "word", lowercase: true, phrase_matching: true, ascii_folding: true, min_token_len: 2, max_token_len: 50, stemmer: { type: "snowball", language: "english" }, stopwords: { languages: ["english"], custom: ["about"] } }],
];
for (const [field_name, field_schema] of indexes) await request("PUT", "/collections/alignment_dense/index?wait=true", { field_name, field_schema });

const report = { endpoint, points: count, createdAt: new Date().toISOString(), indexes: [], recall: [], matrices: [] };
const info = await request("GET", "/collections/alignment_dense");
for (const [name, config] of indexes) {
  const actual = info.result.payload_schema[name];
  if (actual?.data_type !== config.type) throw new Error(`Index not applied: ${name}`);
  report.indexes.push({ field: name, config: actual });
}
for (let id = 1; id <= 5; id++) {
  const common = { query: id, limit: 10, with_payload: false, with_vector: false, params: { hnsw_ef: 128 } };
  const [approximate, exact] = await Promise.all([request("POST", "/collections/alignment_dense/points/query?timeout=30", common), request("POST", "/collections/alignment_dense/points/query?timeout=30", { ...common, params: { ...common.params, exact: true } })]);
  const reference = new Set(exact.result.points.map((p) => p.id));
  const shared = approximate.result.points.filter((p) => reference.has(p.id)).length;
  report.recall.push({ id, recall: shared / reference.size, approximateServerMs: approximate.time * 1000, exactServerMs: exact.time * 1000, approximateClientMs: approximate.clientMs, exactClientMs: exact.clientMs });
}
await mkdir("tests/artifacts/alignment", { recursive: true });
for (const neighbors of [15, 90]) {
  const result = await request("POST", "/collections/alignment_dense/points/search/matrix/offsets", { sample: 10000, limit: neighbors });
  if (result.result.ids.length !== 10000) throw new Error("Matrix sampling returned fewer than 10,000 points");
  await writeFile(`tests/artifacts/alignment/matrix-${neighbors}.json`, JSON.stringify(result.result));
  report.matrices.push({ points: result.result.ids.length, edges: result.result.scores.length, neighbors, serverMs: result.time * 1000, clientMs: result.clientMs });
  console.log(`Matrix: 10,000 points, ${result.result.scores.length} edges`);
}
await writeFile("tests/artifacts/alignment/seed-report.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, indexes: report.indexes.map((index) => index.field) }, null, 2));
