import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_TOKEN_URL = "https://auth.atlassian.com/oauth/token";
const MCP_PROTOCOL_VERSION = "2025-03-26";
const REFRESH_SKEW_SECONDS = 60;

interface McpSession {
  sessionId: string;
}

let session: McpSession | null = null;
let requestId = 0;
let cachedCloudId: string | null = null;

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

export function isJiraMcpConfigured(): boolean {
  const url = env("JIRA_MCP_URL");
  const token = env("JIRA_MCP_ACCESS_TOKEN");
  const refresh = env("JIRA_MCP_REFRESH_TOKEN");
  const clientId = env("JIRA_MCP_CLIENT_ID");
  const clientSecret = env("JIRA_MCP_CLIENT_SECRET");
  return Boolean(url && (token || (refresh && clientId && clientSecret)));
}

async function refreshAccessToken(): Promise<string> {
  const refreshToken = env("JIRA_MCP_REFRESH_TOKEN");
  const clientId = env("JIRA_MCP_CLIENT_ID");
  const clientSecret = env("JIRA_MCP_CLIENT_SECRET");
  if (!refreshToken || !clientId || !clientSecret) {
    throw new Error(
      "Jira MCP token expired and refresh credentials are missing (JIRA_MCP_REFRESH_TOKEN, JIRA_MCP_CLIENT_ID, JIRA_MCP_CLIENT_SECRET)",
    );
  }

  const tokenUrl = env("JIRA_MCP_TOKEN_URL") || DEFAULT_TOKEN_URL;
  const res = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }),
  });
  if (!res.ok) {
    throw new Error(`Jira MCP token refresh failed: HTTP ${res.status} ${await res.text()}`);
  }

  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!data.access_token) {
    throw new Error("Jira MCP token refresh returned no access_token");
  }

  const expiresIn = typeof data.expires_in === "number" ? data.expires_in : 3600;
  const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
  const nextRefresh = data.refresh_token || refreshToken;

  process.env.JIRA_MCP_ACCESS_TOKEN = data.access_token;
  process.env.JIRA_MCP_REFRESH_TOKEN = nextRefresh;
  process.env.JIRA_MCP_EXPIRES_AT = String(expiresAt);

  await persistTokens(data.access_token, nextRefresh, expiresAt);
  session = null;
  return data.access_token;
}

async function persistTokens(
  accessToken: string,
  refreshToken: string,
  expiresAtSeconds: number,
): Promise<void> {
  await updateEnvFile({
    JIRA_MCP_ACCESS_TOKEN: accessToken,
    JIRA_MCP_REFRESH_TOKEN: refreshToken,
    JIRA_MCP_EXPIRES_AT: String(expiresAtSeconds),
  }).catch(() => undefined);

  await syncOpenCodeAuth(accessToken, refreshToken, expiresAtSeconds).catch(() => undefined);
}

async function updateEnvFile(updates: Record<string, string>): Promise<void> {
  const file = path.join(process.cwd(), ".env");
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch {
    content = "";
  }

  const lines = content.split(/\r?\n/);
  const pending = new Map(Object.entries(updates));
  const out = lines.map((line) => {
    const match = line.match(/^(\s*)([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!match) return line;
    const key = match[2];
    if (!pending.has(key)) return line;
    const value = pending.get(key) as string;
    pending.delete(key);
    return `${key}=${value}`;
  });
  for (const [key, value] of pending) out.push(`${key}=${value}`);

  await writeFile(file, out.join("\n"), "utf8");
}

async function syncOpenCodeAuth(
  accessToken: string,
  refreshToken: string,
  expiresAtSeconds: number,
): Promise<void> {
  const file = path.join(os.homedir(), ".local", "share", "opencode", "mcp-auth.json");
  const raw = await readFile(file, "utf8");
  const data = JSON.parse(raw) as {
    atlassian?: { tokens?: { accessToken?: string; refreshToken?: string; expiresAt?: number } };
  };
  if (!data.atlassian?.tokens) return;

  data.atlassian.tokens.accessToken = accessToken;
  data.atlassian.tokens.refreshToken = refreshToken;
  data.atlassian.tokens.expiresAt = expiresAtSeconds;
  await writeFile(file, JSON.stringify(data, null, 2), "utf8");
}

async function getAccessToken(): Promise<string> {
  let token = env("JIRA_MCP_ACCESS_TOKEN");
  const rawExpiresAt = env("JIRA_MCP_EXPIRES_AT");
  const expiresAt = rawExpiresAt ? Number(rawExpiresAt) : NaN;
  const now = Math.floor(Date.now() / 1000);

  const expired = !token || (!Number.isNaN(expiresAt) && now >= expiresAt - REFRESH_SKEW_SECONDS);
  if (expired) {
    token = await refreshAccessToken();
  }
  return token;
}

async function mcpPost(
  body: unknown,
  token: string,
  sessionId?: string,
): Promise<{ status: number; sessionId: string | null; text: string; headers: Headers }> {
  const url = env("JIRA_MCP_URL");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, sessionId: res.headers.get("mcp-session-id"), text, headers: res.headers };
}

function parseMcpResponse(text: string, expectedId?: number): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return JSON.parse(trimmed);
  }

  const messages: unknown[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    messages.push(JSON.parse(payload));
  }
  if (messages.length === 0) return null;
  if (expectedId === undefined) return messages[0];
  for (const message of messages) {
    const m = message as { id?: number };
    if (m.id === expectedId) return message;
  }
  return messages[0];
}

async function ensureSession(token: string): Promise<string> {
  if (session) return session.sessionId;

  const initBody = {
    jsonrpc: "2.0",
    id: ++requestId,
    method: "initialize",
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "multiagent-orchestrator", version: "0.1.0" },
    },
  };
  const res = await mcpPost(initBody, token);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`MCP initialize failed: HTTP ${res.status} ${res.text.slice(0, 300)}`);
  }
  const parsed = parseMcpResponse(res.text, initBody.id) as { error?: { message?: string } };
  if (parsed?.error) {
    throw new Error(`MCP initialize error: ${parsed.error.message ?? JSON.stringify(parsed.error)}`);
  }
  if (!res.sessionId) {
    throw new Error("MCP initialize returned no Mcp-Session-Id header");
  }
  session = { sessionId: res.sessionId };

  await mcpPost({ jsonrpc: "2.0", method: "notifications/initialized" }, token, session.sessionId);
  return session.sessionId;
}

function extractToolText(result: any): string {
  if (!result || typeof result !== "object") return "";
  const content = Array.isArray(result.content) ? result.content : [];
  const parts = content
    .map((item: { type?: string; text?: string }) => (typeof item.text === "string" ? item.text : ""))
    .filter(Boolean);
  if (parts.length > 0) return parts.join("\n");
  return JSON.stringify(result);
}

export async function callJiraMcpTool(
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  if (!isJiraMcpConfigured()) {
    throw new Error("Jira MCP is not configured");
  }

  let token = await getAccessToken();
  for (let attempt = 1; attempt <= 2; attempt++) {
    const sessionId = await ensureSession(token);
    const body = {
      jsonrpc: "2.0",
      id: ++requestId,
      method: "tools/call",
      params: { name, arguments: args },
    };
    const res = await mcpPost(body, token, sessionId);

    if (res.status === 401 && attempt === 1) {
      session = null;
      token = await refreshAccessToken();
      continue;
    }
    if ((res.status === 400 || res.status === 404) && attempt === 1) {
      session = null;
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`MCP tools/call ${name} failed: HTTP ${res.status} ${res.text.slice(0, 300)}`);
    }

    const parsed = parseMcpResponse(res.text, body.id) as {
      error?: { message?: string };
      result?: { isError?: boolean; content?: unknown };
    };
    if (parsed?.error) {
      throw new Error(`MCP ${name} error: ${parsed.error.message ?? JSON.stringify(parsed.error)}`);
    }
    const result = parsed?.result;
    if (result?.isError) {
      const message = extractToolText(result);
      throw new Error(`MCP ${name} failed: ${message}`);
    }
    return extractToolText(result);
  }
  throw new Error(`MCP tools/call ${name} failed after retry`);
}

export async function resolveJiraCloudId(): Promise<string> {
  const configured = env("JIRA_MCP_CLOUD_ID");
  if (configured) return configured;
  if (cachedCloudId) return cachedCloudId;

  const raw = await callJiraMcpTool("getAccessibleAtlassianResources", {});
  const match = raw.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  let cloudId = match?.[0];
  if (!cloudId) {
    try {
      const parsed = JSON.parse(raw) as Array<{ id?: string }>;
      cloudId = Array.isArray(parsed) ? parsed[0]?.id : undefined;
    } catch {
      cloudId = undefined;
    }
  }
  if (!cloudId) {
    throw new Error(
      "Could not resolve Jira cloudId; set JIRA_MCP_CLOUD_ID in .env",
    );
  }
  cachedCloudId = cloudId;
  return cloudId;
}
