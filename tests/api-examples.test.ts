import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { apiExampleTruncation, apiPathExamples, apiRequestExample, formatApiExample } from "../src/api-examples.ts";

/** 新增 JSON 接口时必须同时补充示例，不能静默回退成空正文。 */
test("all catalog JSON operations have a complete nonempty example", () => {
  const catalog = JSON.parse(readFileSync(new URL("../src/qdrant-api-1.20.2.json", import.meta.url), "utf8"));
  const examples = catalog.operations.filter((operation: { schema: unknown }) => operation.schema);
  assert.equal(examples.length, 29);
  for (const operation of examples) {
    const example = apiRequestExample(operation.id, { collection: "current" });
    assert.ok(example && typeof example === "object", operation.id);
    assert.ok(Object.keys(example).length, operation.id);
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(example)), operation.id);
  }
  assert.equal(apiRequestExample("get_collections", { collection: "current" }), undefined);
});

test("high-dimensional query and upsert examples only show three components", () => {
  const context = { collection: "dense", fields: [{ name: "", size: 1024, multi: false, distance: "Dot" }] };
  const query = apiRequestExample("query_points", context) as { query: number[]; using?: string };
  assert.equal(query.query.length, 3);
  assert.ok(query.query.some((value) => value !== 0));
  assert.equal(query.using, undefined);
  const upsert = apiRequestExample("upsert_points", context) as { points: { vector: number[] }[] };
  assert.equal(upsert.points[0]!.vector.length, 3);
  assert.deepEqual(apiExampleTruncation("query_points", context), { expected: 1024, actual: 3 });
  assert.equal((apiRequestExample("create_collection", context) as { vectors: { size: number } }).vectors.size, 1024);
});

test("named dense sparse and multivector examples keep each structure", () => {
  const context = { collection: "named", fields: [
    { name: "dense", size: 4, multi: false }, { name: "sparse", size: null, multi: false }, { name: "tokens", size: 3, multi: true },
  ] };
  const update = apiRequestExample("update_vectors", context) as { points: { vector: Record<string, unknown> }[] };
  assert.deepEqual(update.points[0]!.vector, { dense: [0, 1, 0], sparse: { indices: [0], values: [1] }, tokens: [[0, 1, 0]] });
  const query = apiRequestExample("query_points", { ...context, fields: [context.fields[1]!] }) as { query: unknown; using: string };
  assert.equal(query.using, "sparse");
  assert.deepEqual(query.query, { indices: [0], values: [1] });
});

test("collection references and path samples derive from current sidebar name", () => {
  const collection = "当前集合-01";
  const alias = apiRequestExample("update_aliases", { collection }) as { actions: { create_alias: { collection_name: string } }[] };
  assert.equal(alias.actions[0]!.create_alias.collection_name, collection);
  assert.equal(apiPathExamples(collection).collection_name, collection);
  const restore = apiRequestExample("recover_from_snapshot", { collection }) as { location: string };
  assert.ok(restore.location.includes(encodeURIComponent(collection)));
});

test("high-dimensional examples keep vector arrays continuous without losing request structure", () => {
  const value = apiRequestExample("batch_update", { collection: "current", fields: [{ name: "", size: 1024, multi: false }] });
  const text = formatApiExample(value);
  assert.deepEqual(JSON.parse(text), value);
  assert.ok(text.includes('"vector": [0, 1, 0]'));
  assert.ok(text.length < 1000);
  assert.ok(text.split("\n").length < 40);
  assert.equal(formatApiExample(undefined), "");
});

test("small and sparse vectors are not padded and multivectors keep their row structure", () => {
  for (const size of [1, 2, 3]) {
    const context = { collection: "small", fields: [{ name: "", size, multi: false }] };
    const query = apiRequestExample("query_points", context) as { query: number[] };
    assert.equal(query.query.length, size);
    assert.equal(apiExampleTruncation("query_points", context), undefined);
  }
  const context = { collection: "multi", fields: [{ name: "tokens", size: 128, multi: true }] };
  assert.deepEqual((apiRequestExample("query_points", context) as { query: unknown }).query, [[0, 1, 0]]);
  assert.deepEqual(apiExampleTruncation("upsert_points", context), { expected: 128, actual: 3 });
  assert.equal(apiExampleTruncation("search_matrix_offsets", context), undefined);
});
