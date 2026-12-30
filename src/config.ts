import "dotenv/config";
import { ProviderConfig, ProviderType } from "./types.js";

export interface AppConfig {
  planner: ProviderConfig;
  worker: ProviderConfig;
  agent: ProviderConfig;
  aggregator: ProviderConfig;
  concurrency: number;
  maxTurns: number;
  maxContextChars: number;
  skillsDir: string;
}

type Env = Record<string, string | undefined>;

function providerFromEnv(
  prefix: string,
  env: Env,
  fallback?: ProviderConfig,
): ProviderConfig {
  const hasAny = ["PROVIDER", "MODEL", "BASE_URL", "API_KEY"].some(
    (suffix) => (env[`${prefix}_${suffix}`] ?? "").trim() !== "",
  );
  if (!hasAny && fallback) return fallback;

  const type = ((env[`${prefix}_PROVIDER`] ?? "ollama").trim() || "ollama") as ProviderType;
  const defaultModel = type === "ollama" ? "llama3.1" : "gpt-4o";
  return {
    type,
    model: (env[`${prefix}_MODEL`] ?? "").trim() || defaultModel,
    baseUrl: (env[`${prefix}_BASE_URL`] ?? "").trim() || undefined,
    apiKey: (env[`${prefix}_API_KEY`] ?? "").trim() || undefined,
  };
}

function intFromEnv(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = (env[name] ?? "").trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

export function loadConfig(env: Env = process.env): AppConfig {
  const worker = providerFromEnv("WORKER", env);
  return {
    planner: providerFromEnv("PLANNER", env),
    worker,
    agent: providerFromEnv("AGENT", env, worker),
    aggregator: providerFromEnv("AGGREGATOR", env),
    concurrency: intFromEnv(env, "CONCURRENCY", 2, 1, 16),
    maxTurns: intFromEnv(env, "MAX_TURNS", 40, 1, 200),
    maxContextChars: intFromEnv(env, "MAX_CONTEXT_CHARS", 30000, 2000, 200000),
    skillsDir: (env.SKILLS_DIR ?? "").trim() || "skills",
  };
}
