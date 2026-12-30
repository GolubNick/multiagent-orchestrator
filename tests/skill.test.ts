import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSkill, resolveSkills, Skill } from "../src/skill.js";

const baseSkill = `
## Phase: Work

### Planner
Plan it.

### Worker
Do it.

## Aggregator
Combine results.
`;

test("parses YAML frontmatter with a YAML keyword list and CRLF", () => {
  const content =
    "---\r\nid: demo\r\nname: Demo skill\r\ndescription: Does demo things\r\n" +
    "keywords:\r\n  - alpha\r\n  - beta*\r\n---\r\n" +
    baseSkill.replace(/\n/g, "\r\n");
  const skill = parseSkill("demo.md", content);
  assert.ok(skill);
  assert.equal(skill.id, "demo");
  assert.equal(skill.name, "Demo skill");
  assert.deepEqual(skill.keywords, ["alpha", "beta*"]);
  assert.equal(skill.phases.length, 1);
  assert.equal(skill.phases[0].name, "Work");
  assert.equal(skill.phases[0].planner, "Plan it.");
  assert.equal(skill.phases[0].worker, "Do it.");
  assert.equal(skill.aggregator, "Combine results.");
});

test("parses JSON, inline and comma-separated keyword formats", () => {
  const json = parseSkill(
    "a.md",
    '---\nid: a\nkeywords: ["one", "two*"]\n---\n' + baseSkill,
  );
  assert.deepEqual(json?.keywords, ["one", "two*"]);

  const inline = parseSkill("b.md", "---\nid: b\nkeywords: [one, two]\n---\n" + baseSkill);
  assert.deepEqual(inline?.keywords, ["one", "two"]);

  const commas = parseSkill("c.md", "---\nid: c\nkeywords: one, two\n---\n" + baseSkill);
  assert.deepEqual(commas?.keywords, ["one", "two"]);
});

test("rejects skills without frontmatter, phases or aggregator", () => {
  assert.equal(parseSkill("x.md", "no frontmatter"), null);
  assert.equal(parseSkill("x.md", "---\nid: x\n---\n## Aggregator\nhi"), null);
  assert.equal(parseSkill("x.md", "---\nid: x\n---\n## Phase: A\n### Worker\nw"), null);
});

test("resolveSkills picks matching skills and respects preferred order on ties", () => {
  const make = (id: string, keywords: string[]): Skill => ({
    id,
    name: id,
    description: "",
    keywords,
    phases: [],
    aggregator: "agg",
  });
  const skills = [make("seo-audit", ["seo"]), make("jira-scope", ["epic"]), make("manual-qa", ["qa"])];

  const selected = resolveSkills("Make an epic and a QA plan", skills);
  assert.deepEqual(
    selected.map((s) => s.id),
    ["jira-scope", "manual-qa"],
  );

  const prefix = resolveSkills("epics please", [make("jira-scope", ["epic*"])]);
  assert.deepEqual(
    prefix.map((s) => s.id),
    ["jira-scope"],
  );
});
