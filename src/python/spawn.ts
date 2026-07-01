// Shared spawn helper used by venv setup, connector-deps install, and the
// preflight version probe. Centralizes:
//   - line-callback streaming (matches the existing output-channel pattern)
//   - separate stderr capture (so we can categorize pip failures)
//   - timeout + kill (so a hung child can't wedge activation)
//   - ENOENT translation into an actionable error
//
// Engine `run.ts` keeps its own runEngineCapture: it streams char-by-char to
// the output channel without line buffering, which matters for interactive
// connector output. This helper is for non-interactive subprocesses.

import { spawn } from "child_process";

export interface SpawnResult {
  code: number;
  stderr: string;
}

export interface SpawnOptions {
  /** Streamed line-by-line to caller for live logging. Stdout + stderr both. */
  onLine?: (line: string) => void;
  /** Kill the child after this many ms. Resolves with code = -1 + stderr explaining the timeout. */
  timeoutMs?: number;
  /** Working directory passed to spawn. */
  cwd?: string;
}

export async function spawnAndCollect(cmd: string, args: string[], opts: SpawnOptions = {}): Promise<SpawnResult> {
  return new Promise<SpawnResult>((resolve, reject) => {
    const child = spawn(cmd, args, opts.cwd ? { cwd: opts.cwd } : {});
    let stderr = "";
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;

    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }, opts.timeoutMs);
    }

    const flushOut = (buf: Buffer) => {
      if (!opts.onLine) return;
      for (const line of buf.toString("utf8").split(/\r?\n/)) {
        if (line) opts.onLine(line);
      }
    };
    const flushErr = (buf: Buffer) => {
      const s = buf.toString("utf8");
      stderr += s;
      if (!opts.onLine) return;
      for (const line of s.split(/\r?\n/)) {
        if (line) opts.onLine(line);
      }
    };

    child.stdout.on("data", flushOut);
    child.stderr.on("data", flushErr);
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      if (err.code === "ENOENT") {
        reject(new Error(
          `Cannot find executable "${cmd}". Set fortisoar.pythonPath in Settings, or pick a valid interpreter via the Python extension (Cmd+Shift+P → "Python: Select Interpreter").`,
        ));
        return;
      }
      reject(err);
    });
    child.on("exit", (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) {
        resolve({ code: -1, stderr: stderr + `\n[timed out after ${opts.timeoutMs}ms]` });
        return;
      }
      resolve({ code: code ?? -1, stderr });
    });
  });
}

// Translate raw pip stderr into a one-line, user-actionable hint. Returns
// undefined when nothing recognizable is found — caller falls back to a
// generic message.
export function categorizePipFailure(stderr: string): string | undefined {
  const s = stderr.toLowerCase();
  if (s.includes("could not find a version") || s.includes("no matching distribution")) {
    return "no matching package version (check requirements pins and Python version)";
  }
  if (s.includes("temporary failure in name resolution") || s.includes("could not resolve host") || s.includes("nodename nor servname")) {
    return "network unreachable — DNS lookup failed (check VPN / proxy settings)";
  }
  if (s.includes("read timed out") || s.includes("connection timeout") || s.includes("connection timed out")) {
    return "network timeout reaching package index";
  }
  if (s.includes("ssl") && (s.includes("certificate") || s.includes("verify"))) {
    return "SSL verification failed (corporate proxy intercepting pip?)";
  }
  if (s.includes("permission denied") || s.includes("eacces")) {
    return "permission denied writing to the venv (file locked or owned by another user)";
  }
  if (s.includes("no space left") || s.includes("enospc")) {
    return "no disk space left for install";
  }
  if (s.includes("read-only file system") || s.includes("erofs")) {
    return "filesystem is read-only";
  }
  return undefined;
}

// Translate a node fs error into a user-actionable hint. Used by venv /
// connectorDeps when mkdir / writeFile fails.
export function describeFsError(err: NodeJS.ErrnoException, path: string): string {
  switch (err.code) {
    case "EACCES":
    case "EPERM":
      return `permission denied writing to ${path}. Check folder ownership or run VS Code with access to that path.`;
    case "ENOSPC":
      return `no disk space left while writing to ${path}.`;
    case "EROFS":
      return `${path} is on a read-only filesystem.`;
    case "ENOENT":
      return `parent directory missing for ${path}.`;
    default:
      return `${err.code ?? "error"}: ${err.message}`;
  }
}
