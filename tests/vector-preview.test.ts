import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "lossless-json";
import { formatVector, storedVectors } from "../src/vector-preview.ts";

test("full dense vector stays continuous and retains all 1536 components", () => {
  const vector = Array.from({ length: 1536 }, (_, i) => i / 100);
  const text = formatVector(vector);
  assert.ok(text.startsWith("[0, 0.01, 0.02, 0.03, "));
  assert.equal(text.split("\n").length, 1);
  assert.deepEqual(JSON.parse(text), vector);
});

test("sparse arrays and multivector rows stay compact within their structure", () => {
  const sparse = { indices: [3, 19, 100000], values: [.2, .5, .9] };
  assert.equal(formatVector(sparse), '{\n  "indices": [3, 19, 100000],\n  "values": [0.2, 0.5, 0.9]\n}');
  const multi = [[1, 0, 0], [0, 1, 0]];
  assert.equal(formatVector(multi), "[\n  [1, 0, 0],\n  [0, 1, 0]\n]");
  assert.deepEqual(JSON.parse(formatVector(multi)), multi);
});

test("continuous formatting keeps lossless numbers and escaped field text", () => {
  const source = '{"dense":[0.123456789123456789,18446744073709551614],"custom,field":{"label":"first, second\\nnext"}}';
  const text = formatVector(parse(source));
  assert.ok(text.includes("[0.123456789123456789, 18446744073709551614]"));
  assert.deepEqual(parse(text), parse(source));
  assert.equal(formatVector([]), "[]");
  assert.equal(formatVector({}), "{}");
});

test("unread/null/empty named vectors never invent stored fields", () => {
  assert.deepEqual(storedVectors(undefined), []);
  assert.deepEqual(storedVectors(null), []);
  assert.deepEqual(storedVectors({}), []);
});

test("1536-dimensional preview stays bounded and keeps original values", () => {
  const vector = Array.from({ length: 1536 }, (_, i) => i / 100);
  const [field] = storedVectors(vector);
  assert.equal(field!.name, "");
  assert.equal(field!.kind, "dense");
  assert.equal(field!.dimensions, 1536);
  assert.equal(field!.value, vector);
  assert.equal(field!.preview, "[0, 0.01, 0.02, 0.03, …]");
  assert.ok(field!.preview.length < 40);
});

test("named dense and sparse fields keep distinct shapes", () => {
  const value = { dense: [1, 2, 3], lexical: { indices: [3, 19, 100], values: [.2, .5, .8] } };
  const fields = storedVectors(value);
  assert.deepEqual(fields.map(({ name, kind, dimensions, count }) => ({ name, kind, dimensions, count })), [
    { name: "dense", kind: "dense", dimensions: 3, count: 1 },
    { name: "lexical", kind: "sparse", dimensions: null, count: 3 },
  ]);
  assert.equal(fields[1]!.preview, "{3: 0.2, 19: 0.5, 100: 0.8}");
  assert.equal(fields[1]!.value, value.lexical);
});

test("multivector reports row count and per-row dimensions", () => {
  const rows = Array.from({ length: 100 }, () => [1, 2, 3, 4, 5]);
  const [field] = storedVectors({ tokens: rows });
  assert.equal(field!.kind, "multi");
  assert.equal(field!.count, 100);
  assert.equal(field!.dimensions, 5);
  assert.equal(field!.preview, "[[1, 2, 3, 4, …], …]");
});

test("sparse indices and dense component text keep lossless precision", () => {
  const data = parse('{"dense":[0.123456789123456789,2,3],"sparse":{"indices":[4294967295],"values":[0.999999999999999999]}}');
  const fields = storedVectors(data);
  assert.equal(fields[0]!.preview, "[0.123456789123456789, 2, 3]");
  assert.equal(fields[1]!.preview, "{4294967295: 0.999999999999999999}");
});

test("vector names that are also sparse schema keys are not misclassified", () => {
  const fields = storedVectors({ indices: [1, 2], values: [3, 4] });
  assert.equal(fields.length, 2);
  assert.ok(fields.every((field) => field.kind === "dense"));
});

test("zero-entry sparse vector remains a reported named field", () => {
  const [field] = storedVectors({ sparse: { indices: [], values: [] } });
  assert.equal(field!.kind, "sparse");
  assert.equal(field!.count, 0);
  assert.equal(field!.preview, "{}");
});

test("unknown structures do not expose invalid data as a dimension count", () => {
  const [field] = storedVectors({ foreign: { custom: true } });
  assert.equal(field!.kind, "unknown");
  assert.equal(field!.dimensions, null);
  assert.equal(field!.preview, "—");
});
