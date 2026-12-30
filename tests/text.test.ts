import assert from "node:assert/strict";
import { test } from "node:test";
import { capText } from "../src/text.js";

test("returns short text unchanged", () => {
  assert.equal(capText("hello", 100), "hello");
});

test("keeps head and tail with a truncation marker", () => {
  const text = "a".repeat(500) + "b".repeat(500);
  const capped = capText(text, 200);
  assert.ok(capped.length <= 200);
  assert.match(capped, /\[truncated\]/);
  assert.ok(capped.startsWith("aaaa"));
  assert.ok(capped.endsWith("bbbb"));
});
