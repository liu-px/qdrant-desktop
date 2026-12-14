import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "lossless-json";
import { indexConfig, payloadSamples, suggestIndex, validIndex } from "../src/index-config.ts";
import { payloadImages, imageUrl } from "../src/payload-images.ts";
import { statistics, serverMilliseconds } from "../src/analysis-metrics.ts";
import { documentPath, documentRequests, requestSnippet } from "../src/http-document.ts";
import { cloudItems } from "../src/cloud-response.ts";
import { parseMapMatrix } from "../src/map-matrix.ts";
import { cloudEndpointUrls } from "../src/cloud-endpoint.ts";
import { effectiveCloudResources } from "../src/cloud-resources.ts";
import { billingDiscount, billingMoney, billingNumber, billingPeriod } from "../src/cloud-billing-model.ts";

test("index configuration preserves advanced and future settings", () => {
  const current = { data_type: "text", params: { type: "text", tokenizer: "multilingual", phrase_matching: true, scoring: { type: "bm25" }, nested: "items", stopwords: { languages: ["english"], custom: ["brand"] } } };
  assert.deepEqual(indexConfig(current), { lowercase: true, ...current.params });
  assert.equal(validIndex({ type: "integer", lookup: false, range: false }), false);
  assert.equal(validIndex({ type: "text", min_token_len: 9, max_token_len: 3 }), false);
  assert.equal(validIndex({ type: "text", min_token_len: 0, max_token_len: 40 }), true);
});

test("field suggestions cover arrays, nested objects, geo and lossless numbers", () => {
  const fields = payloadSamples([parse('{"id":18446744073709551615,"price":1.25,"tags":["a"],"items":[{"title":"A book"}],"location":{"lat":1,"lon":2},"active":true}') as Record<string, unknown>]);
  assert.equal(suggestIndex(fields.get("id")), "integer");
  assert.equal(suggestIndex(fields.get("price")), "float");
  assert.equal(suggestIndex(fields.get("tags")), "keyword");
  assert.equal(suggestIndex(fields.get("items[].title")), "text");
  assert.equal(suggestIndex(fields.get("location")), "geo");
  assert.equal(suggestIndex(fields.get("active")), "bool");
  assert.equal(suggestIndex("2026-12-01T12:30:00Z"), "datetime");
  assert.equal(suggestIndex("0dbcf760-b2a7-4573-86c4-011eb986e78c"), "uuid");
});

test("image URL detection preserves signatures and rejects unsafe schemes", () => {
  assert.equal(imageUrl("https://example.com/image.webp?signature=x"), "https://example.com/image.webp?signature=x");
  for (const value of ["javascript:alert(1)", "data:image/svg+xml,<svg/>", "file:///private.png", "https://user:secret@example.com/photo.png", "https://example.com/page"]) assert.equal(imageUrl(value), null);
  const images = payloadImages({ image: "http://localhost:9000/a.PNG", related: [{ thumbnail: "https://example.com/b.svg" }], duplicate: "http://localhost:9000/a.PNG" });
  assert.deepEqual(images.map((image) => image.path), ["image", "related[0].thumbnail"]);
  assert.equal(payloadImages({ images: Array.from({ length: 100 }, (_, i) => `https://example.com/${i}.jpg`) }).length, 24);
});

test("recall summary uses population deviation and preserves missing timing", () => {
  assert.deepEqual(statistics([50, 100]), { mean: 75, deviation: 25 });
  assert.equal(statistics([]), null);
  assert.deepEqual(statistics([NaN, 100]), { mean: 100, deviation: 0 });
  assert.equal(serverMilliseconds(undefined), null);
  assert.equal(serverMilliseconds(null), null);
  assert.equal(serverMilliseconds(-1), null);
  assert.equal(serverMilliseconds(parse("0.00125")), 1.25);
  assert.equal(serverMilliseconds(0), 0);
});

test("HTTP documents preserve bodies and map editor lines to separate requests", () => {
  const requests = documentRequests('# Read requests\r\nGET collections\r\n\r\n###\r\nPOST /collections/{collection_name}/points\r\n{\r\n "ids":[18446744073709551615],\r\n "with_payload":true\r\n}\r\n');
  assert.equal(requests.length, 2);
  assert.equal(requests[1]!.line, 5);
  assert.match(requests[1]!.body, /18446744073709551615/);
  assert.equal(documentPath(requests[1]!.path, "中文 集合"), "/collections/%E4%B8%AD%E6%96%87%20%E9%9B%86%E5%90%88/points");
  assert.equal(documentPath("/collections/aliases", "a"), "/collections/aliases");
  assert.equal(documentPath("/collections/a/points?limit=10", "a"), "/collections/a/points?limit=10");
  for (const path of ["https://example.com", "//example.com", "/collections/other/points", "/collections/{collection_name}/points/{id}", "/collections/a/../other", "/collections/a/%2e%2e/other"]) assert.throws(() => documentPath(path, "a"));
  assert.throws(() => documentPath("/collections/{collection_name}", ""));
  assert.throws(() => documentRequests("not a request"));
  assert.equal(requestSnippet("POST", "/collections/old/points?wait=true", '{"ids":[1]}'), 'POST /collections/{collection_name}/points?wait=true\n{"ids":[1]}');
});

test("Cloud collection fields follow official response envelopes", () => {
  assert.deepEqual(cloudItems("cloudPermissions", { permissions: [{ value: "read:clusters" }] }), [{ value: "read:clusters" }]);
  assert.deepEqual(cloudItems("cloudUserRoles", { roles: [{ id: "role" }] }), [{ id: "role" }]);
  assert.deepEqual(cloudItems("cloudClusters", { items: [{ id: "cluster" }] }), [{ id: "cluster" }]);
  assert.deepEqual(cloudItems("cloudDatabaseKeys", {}), []);
  assert.throws(() => cloudItems("cloudRoles", { items: "invalid" }));
  assert.throws(() => cloudItems("cloudMembers", null));
});

test("large graph parsing preserves uint64 IDs without allocating number wrappers for edges", () => {
  const matrix = parseMapMatrix('{"result":{"ids":[1,18446744073709551615,"00000000-0000-4000-8000-000000000001"],"offsets_row":[0,1],"offsets_col":[1,2],"scores":[0.12,0.98765]}}');
  assert.equal(String(matrix.ids[1]), "18446744073709551615");
  assert.equal(String(matrix.ids[0]), "1");
  assert.equal(typeof matrix.offsets_row[0], "number");
  assert.equal(typeof matrix.scores[0], "number");
  assert.throws(() => parseMapMatrix('{"result":{"ids":[],"offsets_row":[0],"offsets_col":[],"scores":[]}}'));
});

test("Cloud connections use metadata REST/gRPC ports without leaking endpoint credentials", () => {
  assert.deepEqual(cloudEndpointUrls({ url: "https://example.cloud.qdrant.io", restPort: 6333, grpcPort: 6334 }), { restUrl: "https://example.cloud.qdrant.io:6333", grpcUrl: "https://example.cloud.qdrant.io:6334" });
  assert.deepEqual(cloudEndpointUrls({ url: "https://example.test/base/", restPort: 443, grpcPort: 8444 }), { restUrl: "https://example.test/base", grpcUrl: "https://example.test:8444/base" });
  assert.equal(cloudEndpointUrls({ url: "https://example.test:8443" }).restUrl, "https://example.test:8443");
  for (const endpoint of [{ url: "http://example.test" }, { url: "https://user:key@example.test" }, { url: "https://example.test?key=value" }, { url: "https://example.test", restPort: 0 }, { url: "https://example.test", grpcPort: 65536 }]) assert.throws(() => cloudEndpointUrls(endpoint));
});

test("Cloud quotes and downscale assessments respect the submitted JSON and update mask", () => {
  const current = { cloudProviderId: "aws", cloudProviderRegionId: "eu-central-1", configuration: { numberOfNodes: 3, packageId: "original-package" } };
  const body = { cluster: { cloudProviderId: "gcp", cloudProviderRegionId: "other", configuration: { numberOfNodes: 1, packageId: "new-package" } }, updateMask: "name" };
  assert.deepEqual(effectiveCloudResources(body, current), { cloudProviderId: "aws", cloudProviderRegionId: "eu-central-1", packageId: "original-package", numberOfNodes: 3 });
  assert.equal(effectiveCloudResources({ ...body, updateMask: "configuration.package_id" }, current).packageId, "new-package");
  assert.equal(effectiveCloudResources({ ...body, updateMask: "configuration.packageId" }, current).numberOfNodes, 3);
  assert.equal(effectiveCloudResources({ ...body, updateMask: "configuration" }, current).numberOfNodes, 1);
  assert.deepEqual(effectiveCloudResources(body), { cloudProviderId: "gcp", cloudProviderRegionId: "other", packageId: "new-package", numberOfNodes: 1 });
  assert.throws(() => effectiveCloudResources({ cluster: { configuration: { numberOfNodes: -1 } } }));
});

test("billing preserves invoice integers and distinguishes monetary and percentage units", () => {
  const invoice = parse('{"totalAmount":9223372036854775807,"amountDue":0,"createdAt":"2026-12-01T12:00:00Z"}') as Record<string, unknown>;
  assert.equal(billingNumber(invoice.totalAmount), "9223372036854775807");
  assert.equal(billingNumber(invoice.amountDue), "0");
  assert.equal(billingNumber(undefined), "—");
  assert.equal(billingNumber(undefined, true), "0");
  assert.equal(billingMoney(parse("1234.56789"), "USD"), "1234.56789 USD");
  assert.equal(billingMoney(undefined, "EUR", true), "0 EUR");
  assert.equal(billingDiscount(parse('{"percentage":{"value":12.5}}') as Record<string, unknown>), "12.5%");
  assert.equal(billingDiscount({ percentage: {} }), "0%");
  assert.equal(billingDiscount({ fixed: { value: 25, currency: "EUR" } }), "25 EUR");
  assert.equal(billingDiscount({}), "—");
  assert.equal(billingNumber({ invalid: true }), "—");
  assert.deepEqual(billingPeriod("cloudInvoices", invoice), { start: "2026-12-01T12:00:00Z", end: undefined });
  assert.deepEqual(billingPeriod("cloudDiscounts", { validFrom: "from", validUntil: "until", createdAt: "ignored" }), { start: "from", end: "until" });
  assert.deepEqual(billingPeriod("cloudCommitments", { activeFrom: "from", activeTo: "until" }), { start: "from", end: "until" });
});
