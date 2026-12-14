/** 教程主题与官方 Web UI 的教程范围一致。 */
export type TutorialKind = "quickstart" | "filterBasic" | "filterAdvanced" | "fullText" | "multivector" | "sparse" | "hybrid" | "multitenancy";
/** 教程每一步可编辑的真实 REST 请求。 */
export interface TutorialStep {
  /** 步骤名称的翻译键。 */ title: "tutorialCreateStep" | "tutorialInsertStep" | "tutorialQueryStep" | "tutorialIndexStep" | "tutorialInspectStep";
  /** 该步骤的操作方法。 */ method: string;
  /** 已绑定练习集合的路径。 */ path: string;
  /** 可供编辑的完整 JSON，缺省时没有正文。 */ body?: unknown;
}

/** 每个主题生成完整、自足的数据和请求，练习不依赖外部嵌入模型。 */
export function tutorialSteps(kind: TutorialKind, name: string): TutorialStep[] {
  const path = "/collections/" + encodeURIComponent(name);
  const vectors = kind === "sparse" ? undefined : kind === "multivector" ? { tokens: { size: 2, distance: "Cosine", multivector_config: { comparator: "max_sim" } } } : { size: 3, distance: "Cosine" };
  const sparse = ["sparse", "hybrid"].includes(kind);
  const points = Array.from({ length: 8 }, (_, index) => {
    const dense = [1 - index / 10, index / 10, 0.1];
    const sparseVector = { indices: [1, 3, index + 10], values: [1, 0.5, 0.3] };
    return { id: index + 1, vector: kind === "multivector" ? { tokens: [[0.95 - index / 10, 0.05 + index / 10], [0.2, 0.8]] } : kind === "sparse" ? { text: sparseVector } : kind === "hybrid" ? { "": dense, text: sparseVector } : dense,
      payload: { city: index % 2 ? "London" : "Berlin", price: 20 + index * 10, active: index % 3 !== 0, tenant: index % 2 ? "team-a" : "team-b",
        title: index % 2 ? "A vector database tutorial" : "A database for image search", diet: [{ food: "apple", likes: index % 2 === 0 }, { food: "carrot", likes: true }] } };
  });
  const steps: TutorialStep[] = [
    { title: "tutorialCreateStep", method: "PUT", path, body: { ...(vectors ? { vectors } : {}), ...(sparse ? { sparse_vectors: { text: {} } } : {}) } },
    { title: "tutorialInsertStep", method: "PUT", path: path + "/points?wait=true", body: { points } },
  ];
  if (["fullText", "multitenancy"].includes(kind)) steps.push({ title: "tutorialIndexStep", method: "PUT", path: path + "/index?wait=true", body: kind === "fullText" ?
    { field_name: "title", field_schema: { type: "text", tokenizer: "word", lowercase: true, phrase_matching: true } } : { field_name: "tenant", field_schema: { type: "keyword", is_tenant: true } } });
  const query: Record<string, unknown> = { query: [0.9, 0.1, 0.1], limit: 5, with_payload: true, with_vector: false };
  if (kind === "filterBasic") query.filter = { must: [{ key: "city", match: { value: "London" } }, { key: "price", range: { lt: 80 } }] };
  if (kind === "filterAdvanced") query.filter = { must: [{ nested: { key: "diet", filter: { must: [{ key: "food", match: { value: "apple" } }, { key: "likes", match: { value: true } }] } } }], must_not: [{ key: "active", match: { value: false } }] };
  if (kind === "fullText") query.filter = { must: [{ key: "title", match: { phrase: "vector database" } }] };
  if (kind === "multitenancy") query.filter = { must: [{ key: "tenant", match: { value: "team-a" } }] };
  if (kind === "multivector") { query.query = [[0.9, 0.1], [0.2, 0.8]]; query.using = "tokens"; }
  if (kind === "sparse") { query.query = { indices: [1, 3], values: [1, 0.5] }; query.using = "text"; }
  if (kind === "hybrid") { query.prefetch = [{ query: [0.9, 0.1, 0.1], limit: 8 }, { query: { indices: [1, 3], values: [1, 0.5] }, using: "text", limit: 8 }]; query.query = { fusion: "rrf" }; }
  steps.push({ title: "tutorialQueryStep", method: "POST", path: path + "/points/query", body: query });
  steps.push({ title: "tutorialInspectStep", method: "GET", path: path + "/points/1?with_vector=true&with_payload=true" });
  return steps;
}
