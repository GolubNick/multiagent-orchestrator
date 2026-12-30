import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";

test("invalid numeric env values fall back to defaults", () => {
  const config = loadConfig({ CONCURRENCY: "abc", MAX_TURNS: "NaN", MAX_CONTEXT_CHARS: "" });
  assert.equal(config.concurrency, 2);
  assert.equal(config.maxTurns, 40);
  assert.equal(config.maxContextChars, 30000);
});

test("numeric env values are clamped to safe bounds", () => {
  const low = loadConfig({ CONCURRENCY: "-5", MAX_TURNS: "0", MAX_CONTEXT_CHARS: "10" });
  assert.equal(low.concurrency, 1);
  assert.equal(low.maxTurns, 1);
  assert.equal(low.maxContextChars, 2000);

  const high = loadConfig({ CONCURRENCY: "999", MAX_TURNS: "9999", MAX_CONTEXT_CHARS: "9999999" });
  assert.equal(high.concurrency, 16);
  assert.equal(high.maxTurns, 200);
  assert.equal(high.maxContextChars, 200000);
});

test("agent provider falls back to the worker provider", () => {
  const config = loadConfig({
    WORKER_PROVIDER: "openai",
    WORKER_MODEL: "worker-model",
    WORKER_BASE_URL: "https://example.test/v1",
    WORKER_API_KEY: "worker-key",
  });
  assert.deepEqual(config.agent, config.worker);
});

test("agent provider can be configured separately", () => {
  const config = loadConfig({
    WORKER_PROVIDER: "openai",
    WORKER_MODEL: "worker-model",
    AGENT_PROVIDER: "openai",
    AGENT_MODEL: "agent-model",
  });
  assert.equal(config.agent.model, "agent-model");
  assert.equal(config.worker.model, "worker-model");
});
