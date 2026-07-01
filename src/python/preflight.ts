import * as fs from "fs";
import * as vscode from "vscode";
import { spawnAndCollect } from "./spawn";
import { logDebug } from "../log";

const MIN_MAJOR = 3;
const MIN_MINOR = 9;
// Hard cap on `python --version`. A broken symlink or NFS-stalled binary can
// otherwise hang activation indefinitely (we hit this in 0.0.1 with a stale
// pyenv shim pointing at a removed Python).
const PROBE_TIMEOUT_MS = 5000;

export class GateCanceled extends Error {
  constructor() {
    super("python preflight canceled by user");
    this.name = "GateCanceled";
  }
}

export type PreflightFailure =
  | { kind: "not-found"; tried: string[] }
  | { kind: "too-old"; python: string; version: string }
  | { kind: "missing"; python: string };

export interface PreflightResult {
  python: string;
  version: string;
  source: "setting" | "pythonExt" | "path";
}

class PreflightError extends Error {
  constructor(public readonly failure: PreflightFailure) {
    super(describeFailure(failure));
    this.name = "PreflightError";
  }
}

type Action = "Select Interpreter" | "Open Settings" | "Install Python";

// Single resolver + probe for the base Python interpreter the extension uses
// to build its managed venv. Every Python-touching command must await
// `ensure()` before doing anything; on hard failure the user gets a modal
// with actionable buttons instead of a raw spawn error mid-progress.
export class PythonPreflight implements vscode.Disposable {
  private cached?: PreflightResult;
  private subs: vscode.Disposable[] = [];

  constructor(private readonly output: vscode.OutputChannel) {
    this.subs.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("fortisoar.pythonPath")) this.invalidate();
      }),
    );
    void this.subscribePythonExt();
  }

  private async subscribePythonExt(): Promise<void> {
    try {
      const ext = vscode.extensions.getExtension("ms-python.python");
      if (!ext) return;
      if (!ext.isActive) await ext.activate();
      const api = ext.exports as {
        environments?: { onDidChangeActiveEnvironmentPath?: (cb: () => void) => vscode.Disposable };
      };
      const sub = api?.environments?.onDidChangeActiveEnvironmentPath?.(() => this.invalidate());
      if (sub) this.subs.push(sub);
    } catch {
      // best-effort
    }
  }

  invalidate(): void {
    this.cached = undefined;
  }

  // Like resolve() but never throws — returns the failure for UI display
  // (e.g. tree banner) without triggering the modal gate. Result is NOT
  // cached, so the caller can poll cheaply.
  async peekFailure(): Promise<PreflightFailure | undefined> {
    try {
      await this.resolve();
      return undefined;
    } catch (e) {
      if (e instanceof PreflightError) return e.failure;
      return undefined;
    }
  }

  dispose(): void {
    this.subs.forEach((d) => d.dispose());
    this.subs = [];
  }

  async resolve(): Promise<PreflightResult> {
    if (this.cached) return this.cached;
    const tried: string[] = [];

    const cfgPath = vscode.workspace.getConfiguration("fortisoar").get<string>("pythonPath");
    if (cfgPath && cfgPath.trim() !== "") {
      tried.push(cfgPath);
      if (!fs.existsSync(cfgPath)) {
        throw new PreflightError({ kind: "missing", python: cfgPath });
      }
      const v = await probeVersion(cfgPath);
      if (!v) throw new PreflightError({ kind: "missing", python: cfgPath });
      assertVersion(cfgPath, v);
      return (this.cached = { python: cfgPath, version: v, source: "setting" });
    }

    const fromExt = await getPythonExtInterpreter();
    if (fromExt) {
      tried.push(fromExt);
      const v = await probeVersion(fromExt);
      if (v) {
        assertVersion(fromExt, v);
        return (this.cached = { python: fromExt, version: v, source: "pythonExt" });
      }
    }

    const pathCmd = process.platform === "win32" ? "python" : "python3";
    tried.push(pathCmd);
    const v = await probeVersion(pathCmd);
    if (!v) throw new PreflightError({ kind: "not-found", tried });
    assertVersion(pathCmd, v);
    return (this.cached = { python: pathCmd, version: v, source: "path" });
  }

  // Like resolve(), but on failure shows a modal with actionable buttons and
  // retries after the user picks one. Throws GateCanceled on dismiss.
  async ensure(): Promise<PreflightResult> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const result = await this.resolve();
        logDebug(this.output, `[preflight] using ${result.python} (Python ${result.version}, source=${result.source})`);
        return result;
      } catch (e) {
        if (!(e instanceof PreflightError)) throw e;
        this.output.appendLine(`[preflight] ${e.message}`);
        const action = await this.promptForFailure(e.failure);
        if (!action) throw new GateCanceled();
        this.invalidate();
        const canRetry = await this.runAction(action);
        if (!canRetry) throw new GateCanceled();
      }
    }
    throw new GateCanceled();
  }

  private async promptForFailure(f: PreflightFailure): Promise<Action | undefined> {
    // Hide "Select Interpreter" if ms-python.python isn't available — the
    // command no-ops in that case and leaves the user wondering why nothing
    // happened. extensionDependencies should make this rare, but corporate
    // installs that strip the Python ext still hit it.
    const pythonExt = vscode.extensions.getExtension("ms-python.python");
    const hasPicker = !!pythonExt;
    const buttons: Action[] = hasPicker
      ? ["Select Interpreter", "Open Settings", "Install Python"]
      : ["Open Settings", "Install Python"];
    const choice = await vscode.window.showErrorMessage(
      describeFailure(f),
      { modal: true },
      ...buttons,
    );
    return choice as Action | undefined;
  }

  private async runAction(action: Action): Promise<boolean> {
    switch (action) {
      case "Select Interpreter":
        await vscode.commands.executeCommand("python.setInterpreter");
        return true;
      case "Open Settings":
        await vscode.commands.executeCommand(
          "workbench.action.openSettings",
          "fortisoar.pythonPath",
        );
        return true;
      case "Install Python": {
        const url =
          process.platform === "win32" || process.platform === "darwin"
            ? "https://www.python.org/downloads/"
            : "https://wiki.python.org/moin/BeginnersGuide/Download";
        await vscode.env.openExternal(vscode.Uri.parse(url));
        return false;
      }
    }
  }
}

export function describeFailure(f: PreflightFailure): string {
  switch (f.kind) {
    case "not-found":
      return `FortiSOAR needs Python ${MIN_MAJOR}.${MIN_MINOR}+, but no interpreter was found.\n\nTried: ${f.tried.join(", ")}.\n\nInstall Python or pick an existing interpreter to continue.`;
    case "too-old":
      return `FortiSOAR needs Python ${MIN_MAJOR}.${MIN_MINOR}+, but ${f.python} is ${f.version}.\n\nSelect a newer interpreter or install one to continue.`;
    case "missing":
      return `FortiSOAR can't run the configured Python interpreter:\n${f.python}\n\nThe file doesn't exist or can't be executed. Update the setting or pick a different interpreter.`;
  }
}

function assertVersion(python: string, version: string): void {
  const m = /^(\d+)\.(\d+)/.exec(version);
  if (!m) throw new PreflightError({ kind: "missing", python });
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major < MIN_MAJOR || (major === MIN_MAJOR && minor < MIN_MINOR)) {
    throw new PreflightError({ kind: "too-old", python, version });
  }
}

async function probeVersion(cmd: string): Promise<string | undefined> {
  let buf = "";
  let result;
  try {
    result = await spawnAndCollect(cmd, ["--version"], {
      timeoutMs: PROBE_TIMEOUT_MS,
      onLine: (l) => { buf += l + "\n"; },
    });
  } catch {
    return undefined;
  }
  if (result.code !== 0) return undefined;
  const m = buf.match(/Python\s+(\d+\.\d+(?:\.\d+)?)/);
  return m?.[1];
}

async function getPythonExtInterpreter(): Promise<string | undefined> {
  try {
    const ext = vscode.extensions.getExtension("ms-python.python");
    if (!ext) return undefined;
    if (!ext.isActive) await ext.activate();
    const api = ext.exports as {
      environments?: { getActiveEnvironmentPath: () => { path: string } };
    };
    const p = api?.environments?.getActiveEnvironmentPath?.()?.path;
    return p && fs.existsSync(p) ? p : undefined;
  } catch {
    return undefined;
  }
}
