import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSubtasks } from "../src/orchestrator.js";

test("parses a plain JSON array", () => {
  const subtasks = parseSubtasks(
    '[{"title":"A","description":"do A"},{"title":"B","description":"do B"}]',
    "Planner",
  );
  assert.deepEqual(subtasks, [
    { id: "1", title: "A", description: "do A" },
    { id: "2", title: "B", description: "do B" },
  ]);
});

test("strips code fences and accepts name/task aliases", () => {
  const subtasks = parseSubtasks(
    '```json\n[{"name":"N","task":"T"}]\n```',
    "Planner",
  );
  assert.deepEqual(subtasks, [{ id: "1", title: "N", description: "T" }]);
});

test("throws on invalid JSON, non-arrays and empty arrays", () => {
  assert.throws(() => parseSubtasks("not json", "Planner"), /invalid JSON/);
  assert.throws(() => parseSubtasks('{"title":"A"}', "Planner"), /did not return a list/);
  assert.throws(() => parseSubtasks("[]", "Planner"), /did not return a list/);
});

test("throws on subtasks with invalid shape", () => {
  assert.throws(() => parseSubtasks('[{"title":"A"}, "bad"]', "Planner"), /invalid shape/);
  assert.throws(() => parseSubtasks('[{"title": 42}]', "Planner"), /invalid shape/);
});

test("caps the number of subtasks", () => {
  const many = JSON.stringify(
    Array.from({ length: 20 }, (_, i) => ({ title: `T${i}`, description: `D${i}` })),
  );
  const subtasks = parseSubtasks(many, "Planner");
  assert.equal(subtasks.length, 12);
  assert.equal(subtasks[11].title, "T11");
});
