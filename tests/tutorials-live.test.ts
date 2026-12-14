import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { tutorialSteps, type TutorialKind } from "../src/tutorial-model.ts";
import { compatibleDataset, parseDatasets } from "../src/dataset-model.ts";

test("dataset compatibility compares numeric versions and rejects unsafe paths", () => {
  const [dataset] = parseDatasets([{ name: "Docs", file_name: "docs.snapshot", min_version: "v1.20.0", max_version: "v2.0.0" }, { name: "Bad", file_name: "../private.snapshot" }]);
  assert.equal(parseDatasets([{ name: "Bad", file_name: "https://other/snapshot" }]).length, 0);
  assert.equal(compatibleDataset(dataset!, "1.20.2"), true);
  assert.equal(compatibleDataset(dataset!, "1.9.0"), false);
  assert.equal(compatibleDataset(dataset!, "2.0.1"), false);
  assert.equal(compatibleDataset(dataset!, undefined), false);
});

test("all interactive tutorial requests execute against a disposable Qdrant", { skip: !process.env.QDRANT_ALIGNMENT_URL, timeout: 120000 }, async () => {
  const report: object[] = [];
  for (const topic of ["quickstart", "filterBasic", "filterAdvanced", "fullText", "multivector", "sparse", "hybrid", "multitenancy"] as TutorialKind[]) {
    const name = "alignment_tutorial_" + topic.toLowerCase() + "_" + crypto.randomUUID().slice(0, 8);
    const statuses: number[] = [];
    for (const step of tutorialSteps(topic, name)) {
      const response = await fetch(process.env.QDRANT_ALIGNMENT_URL + step.path, { method: step.method, headers: { "content-type": "application/json" }, body: step.body === undefined ? undefined : JSON.stringify(step.body) });
      const raw = await response.text();
      assert.ok(response.ok, `${topic} ${step.title}: ${response.status} ${raw}`);
      const data = JSON.parse(raw);
      if (step.title === "tutorialQueryStep") {
        assert.ok(data.result.points.length > 0, `${topic}: query must have hits`);
        if (topic === "filterBasic") assert.ok(data.result.points.every((point: { payload: { city: string; price: number } }) => point.payload.city === "London" && point.payload.price < 80));
        if (topic === "multitenancy") assert.ok(data.result.points.every((point: { payload: { tenant: string } }) => point.payload.tenant === "team-a"));
        if (topic === "filterAdvanced") assert.ok(data.result.points.every((point: { payload: { active: boolean; diet: { food: string; likes: boolean }[] } }) => point.payload.active && point.payload.diet.some((food) => food.food === "apple" && food.likes)));
        if (topic === "fullText") assert.ok(data.result.points.every((point: { payload: { title: string } }) => point.payload.title.includes("vector database")));
      }
      statuses.push(response.status);
    }
    report.push({ topic, collection: name, statuses });
  }
  const output = new URL("./artifacts/alignment/", import.meta.url);
  await mkdir(output, { recursive: true });
  await writeFile(new URL("tutorial-report.json", output), JSON.stringify(report, null, 2));
});
