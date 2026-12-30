import path from "node:path";

export function isPathInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveCommandCwd(
  requested: string | undefined,
  baseDir: string,
  allowedRoots: string[],
): string {
  const cwd = path.resolve(baseDir, requested ?? ".");
  if (!allowedRoots.some((root) => isPathInside(root, cwd))) {
    const roots = allowedRoots.map((root) => path.resolve(root)).join(", ");
    throw new Error(`Working directory "${cwd}" is outside the allowed roots: ${roots}`);
  }
  return cwd;
}

export interface ShellInvocation {
  file: string;
  args: string[];
}

export function buildShellInvocation(
  command: string,
  platform: NodeJS.Platform = process.platform,
): ShellInvocation {
  if (platform === "win32") {
    const ps = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`;
    const encoded = Buffer.from(ps, "utf16le").toString("base64");
    return {
      file: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encoded,
      ],
    };
  }
  return { file: "/bin/sh", args: ["-lc", command] };
}

export function sanitizeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (/(API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i.test(key)) continue;
    out[key] = value;
  }
  return out;
}
