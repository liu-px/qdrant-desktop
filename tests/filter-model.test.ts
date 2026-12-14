import assert from "node:assert/strict";
import test from "node:test";
import { parse, stringify } from "lossless-json";
import { appendFilter, buildFilter, compactFilter, decodeFilter, matchCondition, readFilter, type FilterRule } from "../src/filter-model.ts";

/** 公开行为回归：回填、完整替换、复杂逻辑和大整数不可被改写。 */
test("existing filter populates keys, operators and original value types", () => {
  const form = decodeFilter('{"must":[{"key":"category","match":{"value":"shoes"}},{"key":"active","match":{"value":false}},{"key":"price","range":{"gte":450}}]}')!;
  assert.equal(form.group, "must");
  assert.deepEqual(form.rules.map(({ key, op, type, value }) => ({ key, op, type, value })), [
    { key: "category", op: "equals", type: "text", value: "shoes" },
    { key: "active", op: "equals", type: "boolean", value: "false" },
    { key: "price", op: "greaterEqual", type: "number", value: "450" },
  ]);
});

test("editing replaces the previous value rather than intersecting it", () => {
  const form = decodeFilter('{"must":[{"key":"category","match":{"value":"shoes"}}]}')!;
  form.rules[0]!.value = "books";
  assert.equal(buildFilter(form.group, form.rules), '{"must":[{"key":"category","match":{"value":"books"}}]}');
});

test("reopening and reapplying remains stable after twenty edits", () => {
  let filter = '{"must":[{"must":[{"must":[{"key":"category","match":{"value":"shoes"}}]}]}]}';
  for (let i = 0; i < 20; i++) {
    const form = decodeFilter(filter)!;
    filter = buildFilter(form.group, form.rules);
    assert.equal(filter, '{"must":[{"key":"category","match":{"value":"shoes"}}]}');
  }
});

test("shortcut appends without nesting or duplicating identical clauses", () => {
  let filter = appendFilter("", matchCondition("category", "shoes"));
  filter = appendFilter(filter, matchCondition("active", false));
  for (let i = 0; i < 10; i++) filter = appendFilter(filter, matchCondition("category", "shoes"));
  assert.equal((readFilter(filter).must as unknown[]).length, 2);
  assert.equal(filter, '{"must":[{"key":"category","match":{"value":"shoes"}},{"key":"active","match":{"value":false}}]}');
});

test("OR and NOT keep their logic when editable or combined with a new shortcut", () => {
  for (const group of ["should", "must_not"] as const) {
    const source = stringify({ [group]: [{ key: "category", match: { value: "shoes" } }, { key: "category", match: { value: "books" } }] })!;
    const form = decodeFilter(source)!;
    assert.equal(form.group, group);
    assert.equal(buildFilter(group, form.rules), source);
    const combined = readFilter(appendFilter(source, matchCondition("active", true)));
    assert.deepEqual(combined[group], parse(source)[group]);
    assert.equal((combined.must as unknown[]).length, 1);
    assert.equal(decodeFilter(stringify(combined)!), null);
  }
});

test("mixed, nested, and minimum-match expressions retain all JSON clauses", () => {
  const filters = [
    '{"must":[{"key":"active","match":{"value":true}}],"should":[{"key":"category","match":{"value":"shoes"}}]}',
    '{"must":[{"nested":{"key":"orders","filter":{"must":[{"key":"price","range":{"gt":1,"lt":10}}]}}}]}',
    '{"min_should":{"conditions":[{"has_id":[1,2]},{"key":"active","match":{"value":true}}],"min_count":1}}',
    '{"must_not":[{"key":"price","range":{"gte":1,"lte":10}}]}',
    '{"should":[]}',
  ];
  for (const source of filters) {
    assert.equal(decodeFilter(source), null);
    assert.deepEqual(parse(compactFilter(source)), parse(source));
  }
});

test("normalization only flattens conjunctive wrappers", () => {
  const input = '{"must":[{"should":[{"key":"a","match":{"value":1}},{"key":"b","match":{"value":2}}]},{"must_not":[{"key":"c","match":{"value":3}}]}]}';
  assert.equal(decodeFilter(input), null);
  assert.equal(compactFilter(input), input);
});

test("integer precision and numeric strings survive form round trips", () => {
  const source = '{"must":[{"key":"serial","match":{"value":9223372036854775806}},{"key":"label","match":{"value":"00123"}}]}';
  const form = decodeFilter(source)!;
  assert.equal(form.rules[0]!.value, "9223372036854775806");
  assert.equal(form.rules[1]!.type, "text");
  assert.equal(buildFilter(form.group, form.rules), source);
});

test("floating equality, null, empty and text conditions round trip", () => {
  const source = '{"must":[{"key":"price","range":{"gte":1.25,"lte":1.25}},{"is_null":{"key":"deleted"}},{"is_empty":{"key":"tags"}},{"key":"title","match":{"text":"hello"}}]}';
  const form = decodeFilter(source)!;
  assert.equal(buildFilter(form.group, form.rules), source);
});

test("strict and inclusive range operators round trip", () => {
  const source = '{"must":[{"key":"a","range":{"gt":1}},{"key":"b","range":{"lt":10}},{"key":"c","range":{"gte":3}},{"key":"d","range":{"lte":8}}]}';
  const form = decodeFilter(source)!;
  assert.equal(buildFilter(form.group, form.rules), source);
});

test("clear produces no filter; malformed JSON never replaces the valid filter", () => {
  assert.equal(buildFilter("must", []), "");
  assert.equal(compactFilter("{}"), "");
  assert.equal(compactFilter('{"must":[]}'), "");
  for (const source of ["{", "null", "[]", "5", '"abc"']) assert.throws(() => readFilter(source));
});

test("invalid form types are rejected and typed empty strings remain valid", () => {
  const rule: FilterRule = { id: 1, key: "a", op: "equals", type: "number", value: '"450"' };
  assert.throws(() => buildFilter("must", [rule]));
  assert.throws(() => buildFilter("must", [{ ...rule, type: "boolean", value: "1" }]));
  assert.equal(buildFilter("must", [{ ...rule, type: "text", value: "" }]), '{"must":[{"key":"a","match":{"value":""}}]}');
});
