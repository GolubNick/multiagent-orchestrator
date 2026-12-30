import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import {
  buildShellInvocation,
  isPathInside,
  resolveCommandCwd,
  sanitizeEnv,
} from "../src/command.js";

test("isPathInside detects nested paths and rejects traversal", () => {
  const root = path.resolve("C:/workspace/project");
  assert.equal(isPathInside(root, path.join(root, "out", "autotests")), true);
  assert.equal(isPathInside(root, root), true);
  assert.equal(isPathInside(root, path.resolve("C:/workspace/project-evil")), false);
  assert.equal(isPathInside(root, path.resolve("C:/windows/system32")), false);
});

test("resolveCommandCwd restricts the working directory to allowed roots", () => {
  const base = path.resolve("C:/workspace/project");
  const roots = [base, path.join(base, "results")];
  assert.equal(resolveCommandCwd(undefined, base, roots), base);
  assert.equal(
    resolveCommandCwd(path.join(base, "results", "run1", "autotests"), base, roots),
    path.join(base, "results", "run1", "autotests"),
  );
  assert.throws(
    () => resolveCommandCwd(path.resolve("C:/windows"), base, roots),
    /outside the allowed roots/,
  );
});

test("buildShellInvocation encodes PowerShell commands on Windows and uses sh elsewhere", () => {
  const win = buildShellInvocation("Get-ChildItem", "win32");
  assert.equal(win.file, "powershell.exe");
  assert.ok(win.args.includes("-EncodedCommand"));
  const encoded = win.args[win.args.length - 1];
  const decoded = Buffer.from(encoded, "base64").toString("utf16le");
  assert.ok(decoded.includes("Get-ChildItem"));

  const nix = buildShellInvocation("ls -la", "linux");
  assert.equal(nix.file, "/bin/sh");
  assert.deepEqual(nix.args, ["-lc", "ls -la"]);
});

test("sanitizeEnv strips secret-like variables", () => {
  const env = sanitizeEnv({
    PATH: "/usr/bin",
    OPENAI_API_KEY: "secret",
    JIRA_MCP_ACCESS_TOKEN: "secret",
    JIRA_MCP_CLIENT_SECRET: "secret",
    DB_PASSWORD: "secret",
  });
  assert.deepEqual(Object.keys(env), ["PATH"]);
});
