import { Agent, Runner } from "@openai/agents";
import { z } from "zod";
import { SkillAgentSet } from "./agents.js";
import { extractUrls, fetchPage } from "./fetcher.js";
import { capText } from "./text.js";
import { OrchestrateResult, Subtask, SubtaskResult } from "./types.js";

let lastModelCallAt = 0;
const MIN_CALL_INTERVAL_MS = 1500;
const MAX_SUBTASKS = 12;
const MAX_URLS_IN_CONTEXT = 3;

async function paceModelCall(): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, MIN_CALL_INTERVAL_MS - (now - lastModelCallAt));
  lastModelCallAt = now + wait;
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

export class Orchestrator {
  private readonly runner: Runner;

  constructor(
    private readonly agents: SkillAgentSet,
    private readonly concurrency = 4,
    private readonly maxTurns = 40,
    private readonly maxContextChars = 30000,
  ) {
    this.runner = new Runner({ tracingDisabled: true });
  }

  private get resultsBudget(): number {
    return Math.max(2000, Math.floor(this.maxContextChars / 2));
  }

  async run(task: string, priorContext = ""): Promise<OrchestrateResult> {
    const context = await this.collectContext(task, this.maxContextChars);
    const prior = priorContext
      ? capText(priorContext, Math.max(2000, Math.floor(this.maxContextChars * 0.5)))
      : "";
    const combinedContext = prior
      ? `${context}\n\n=== PREVIOUS STAGES OUTPUT ===\n${prior}`
      : context;
    const fullContext = capText(combinedContext, this.maxContextChars);
    const allResults: SubtaskResult[] = [];

    for (const phase of this.agents.phases) {
      console.log(`\n[Phase] ${phase.name}...`);
      const resultsSoFar = this.resultsBlock(allResults, this.resultsBudget);

      if (phase.planner && phase.worker) {
        try {
          const subtasks = await this.plan(
            task,
            fullContext,
            resultsSoFar,
            phase.planner,
          );
          const results = await this.dispatch(
            task,
            fullContext,
            resultsSoFar,
            subtasks,
            phase.worker,
          );
          allResults.push(...results);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(`[Phase] ${phase.name} PLANNING FAILED: ${message}`);
          allResults.push({
            subtask: {
              id: String(allResults.length + 1),
              title: `${phase.name} (planning)`,
              description: "",
            },
            output: "",
            ok: false,
            error: message,
          });
        }
      } else if (phase.agent) {
        const title = phase.name;
        const startedAt = Date.now();
        console.log(`[Agent] ${title}...`);
        try {
          const output = await this.callWithRetry(
            phase.agent,
            `Overall task:\n${task}${fullContext}${resultsSoFar}\n\nProduce: ${phase.name}`,
          );
          console.log(`[Agent] ${title} — done in ${formatDuration(Date.now() - startedAt)}`);
          allResults.push({
            subtask: {
              id: String(allResults.length + 1),
              title,
              description: "",
            },
            output,
            ok: true,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(
            `[Agent] ${title} — FAILED in ${formatDuration(Date.now() - startedAt)}: ${message}`,
          );
          allResults.push({
            subtask: {
              id: String(allResults.length + 1),
              title,
              description: "",
            },
            output: "",
            ok: false,
            error: message,
          });
        }
      }
    }

    console.log("\nCompiling final report...");
    const aggregatorStartedAt = Date.now();
    let final: string;
    try {
      final = await this.callWithRetry(
        this.agents.aggregator,
        `Original task:\n${task}${fullContext}\n\nWork results:\n${this.formatResults(allResults, this.maxContextChars)}\n\nCompose the final detailed report.`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Aggregator failed: ${message}`);
      final = `Final report could not be compiled (${message}).\n\nWork results:\n${this.formatResults(allResults, this.maxContextChars)}`;
    }
    console.log(`Final report — done in ${formatDuration(Date.now() - aggregatorStartedAt)}`);

    return { task, subtasks: allResults, final };
  }

  private async call(agent: Agent, input: string): Promise<string> {
    await paceModelCall();
    const result = await this.runner.run(agent, input, { maxTurns: this.maxTurns });
    const output = result.finalOutput;
    return typeof output === "string" ? output : output == null ? "" : String(output);
  }

  private async callWithRetry(
    agent: Agent,
    input: string,
    maxAttempts = 8,
  ): Promise<string> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.call(agent, input);
      } catch (error) {
        lastError = error;
        const status = (error as { status?: number })?.status;
        const retriable = status === 429 || (status !== undefined && status >= 500);
        if (!retriable || attempt === maxAttempts) throw error;

        const headers = (error as { headers?: Headers })?.headers;
        const retryAfter = headers?.get?.("retry-after");
        const parsed = retryAfter ? Number(retryAfter) : NaN;
        const delayMs = !Number.isNaN(parsed)
          ? parsed * 1000
          : Math.min(90000, 10000 * Math.pow(2, attempt - 1)) + Math.random() * 2000;
        console.warn(
          `[Retry] ${agent.name} attempt ${attempt}/${maxAttempts} failed (HTTP ${status}). Waiting ${Math.round(delayMs / 1000)}s...`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    throw lastError;
  }

  private async plan(
    task: string,
    context: string,
    resultsSoFar: string,
    plannerAgent: Agent,
  ): Promise<Subtask[]> {
    const startedAt = Date.now();
    console.log(`[Plan] ${plannerAgent.name}: asking the planner...`);
    const raw = await this.callWithRetry(plannerAgent, `${task}${context}${resultsSoFar}`);
    const subtasks = parseSubtasks(raw, plannerAgent.name);
    console.log(
      `[Plan] ${plannerAgent.name}: ${subtasks.length} subtask(s) in ${formatDuration(
        Date.now() - startedAt,
      )}: ${subtasks.map((s) => s.title).join(" | ")}`,
    );
    return subtasks;
  }

  private async dispatch(
    task: string,
    context: string,
    resultsSoFar: string,
    subtasks: Subtask[],
    workerAgent: Agent,
  ): Promise<SubtaskResult[]> {
    const results: SubtaskResult[] = new Array(subtasks.length);
    let next = 0;

    const runner = async (): Promise<void> => {
      while (next < subtasks.length) {
        const index = next++;
        results[index] = await this.runWorker(
          task,
          context,
          resultsSoFar,
          subtasks[index],
          workerAgent,
          index,
          subtasks.length,
        );
      }
    };

    const poolSize = Math.max(1, Math.min(this.concurrency, subtasks.length));
    await Promise.all(Array.from({ length: poolSize }, runner));
    return results;
  }

  private async runWorker(
    task: string,
    context: string,
    resultsSoFar: string,
    subtask: Subtask,
    workerAgent: Agent,
    index = 0,
    total = 1,
  ): Promise<SubtaskResult> {
    const label = `[Worker ${index + 1}/${total}] ${subtask.title}`;
    const startedAt = Date.now();
    console.log(`${label} — started`);
    try {
      const output = await this.callWithRetry(
        workerAgent,
        `Overall task:\n${task}${context}${resultsSoFar}\n\nYour subtask — ${subtask.title}:\n${subtask.description}`,
      );
      console.log(`${label} — OK in ${formatDuration(Date.now() - startedAt)}`);
      return { subtask, output, ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`${label} — ERR in ${formatDuration(Date.now() - startedAt)}: ${message}`);
      return {
        subtask,
        output: "",
        ok: false,
        error: message,
      };
    }
  }

  private resultsBlock(results: SubtaskResult[], maxChars?: number): string {
    if (results.length === 0) return "";
    return `\n\n=== WORK COMPLETED SO FAR ===\n${this.formatResults(results, maxChars)}\n=== END ===`;
  }

  private formatResults(results: SubtaskResult[], maxChars?: number): string {
    const perResult = maxChars
      ? Math.max(500, Math.floor(maxChars / Math.max(1, results.length)))
      : Number.POSITIVE_INFINITY;
    const text = results
      .map((r) =>
        r.ok
          ? `### ${r.subtask.title}\n${capText(r.output, perResult)}`
          : `### ${r.subtask.title}\n[ERROR: ${r.error}]`,
      )
      .join("\n\n");
    return maxChars ? capText(text, maxChars) : text;
  }

  private async collectContext(task: string, maxTotal: number): Promise<string> {
    const urls = extractUrls(task).slice(0, MAX_URLS_IN_CONTEXT);
    if (urls.length === 0) return "";

    const perUrl = Math.max(2000, Math.floor((maxTotal - 500) / urls.length));
    const blocks: string[] = [];
    for (const url of urls) {
      try {
        console.log(`Fetching ${url}...`);
        const page = await fetchPage(url, perUrl);
        const renderedNote = page.rendered ? " (rendered)" : "";
        blocks.push(`URL: ${page.url}${renderedNote}\n${page.text}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        blocks.push(`URL: ${url}\n[FETCH FAILED: ${message}]`);
      }
    }

    return `\n=== WEBSITE CONTENT (fetched automatically) ===\n${blocks.join("\n\n---\n\n")}\n=== END OF WEBSITE CONTENT ===`;
  }
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 100) / 10;
  return `${seconds}s`;
}

const RawSubtaskSchema = z
  .object({
    title: z.string().optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    task: z.string().optional(),
  })
  .passthrough();

export function parseSubtasks(raw: string, agentName: string): Subtask[] {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(
      `${agentName}: planner returned invalid JSON. Response: ${raw.slice(0, 500)}`,
    );
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${agentName}: planner did not return a list of subtasks`);
  }

  if (parsed.length > MAX_SUBTASKS) {
    console.warn(
      `${agentName}: planner returned ${parsed.length} subtasks, keeping the first ${MAX_SUBTASKS}`,
    );
  }

  return parsed.slice(0, MAX_SUBTASKS).map((item, index) => {
    const result = RawSubtaskSchema.safeParse(item);
    if (!result.success) {
      throw new Error(
        `${agentName}: subtask ${index + 1} has an invalid shape (${result.error.issues
          .map((issue) => issue.message)
          .join("; ")})`,
      );
    }
    const entry = result.data;
    const title = (entry.title ?? entry.name ?? "").trim() || `Subtask ${index + 1}`;
    const description = (entry.description ?? entry.task ?? "").trim();
    return { id: String(index + 1), title, description };
  });
}
