import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { categorizePipFailure, describeFsError, spawnAndCollect } from "./spawn";
import { GLYPHS, logCommand, logDebug, logResult, logSection, logSectionEnd, logStep, formatElapsed } from "../log";

const VENV_DIR = "fortisoar-venv";
const WHEEL_REL = path.join("resources", "wheels");

export function venvPython(venvRoot: string): string {
  return process.platform === "win32"
    ? path.join(venvRoot, "Scripts", "python.exe")
    : path.join(venvRoot, "bin", "python");
}

// Throws a user-actionable Error if `op` (mkdir/writeFile/etc.) fails.
function withFsContext<T>(p: string, op: () => T): T {
  try {
    return op();
  } catch (e) {
    throw new Error(`FortiSOAR: ${describeFsError(e as NodeJS.ErrnoException, p)}`);
  }
}

export function findBundledWheel(extensionPath: string): string {
  const wheelDir = path.join(extensionPath, WHEEL_REL);
  const wheels = fs.readdirSync(wheelDir).filter((f) => f.endsWith(".whl"));
  if (wheels.length === 0) {
    throw new Error(`No bundled wheel in ${wheelDir}`);
  }
  wheels.sort();
  return path.join(wheelDir, wheels[wheels.length - 1]);
}

export class VenvManager {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
  ) {}

  private get venvRoot(): string {
    return path.join(this.context.globalStorageUri.fsPath, VENV_DIR);
  }

  python(): string {
    return venvPython(this.venvRoot);
  }

  private wheelMarker(): string {
    return path.join(this.venvRoot, ".fortisoar-wheel");
  }

  // Bumped when the install recipe changes (added debugpy) so existing user
  // venvs get force-reinstalled on next run.
  private static readonly INSTALL_REVISION = "r2-debugpy";

  // ms-python.debugpy's resolveDebugConfiguration silently rejects launches
  // whose `python` field isn't a known environment, which leaves the user with
  // a "Debug Stopped → open launch.json" picker and no error. Tell the Python
  // extension about our managed venv (and select it for the workspace if
  // nothing valid is currently selected) so debug launches resolve cleanly.
  private async ensurePythonExtensionKnowsVenv(py: string): Promise<void> {
    try {
      const ext = vscode.extensions.getExtension("ms-python.python");
      if (!ext) return;
      if (!ext.isActive) await ext.activate();
      const api = ext.exports as {
        environments?: {
          getActiveEnvironmentPath: (resource?: vscode.Uri) => { path: string };
          updateActiveEnvironmentPath: (path: string, resource?: vscode.Uri) => Thenable<void>;
          refreshEnvironments?: () => Thenable<void>;
        };
      };
      const envs = api?.environments;
      if (!envs) return;
      const folderUri = vscode.workspace.workspaceFolders?.[0]?.uri;
      const active = envs.getActiveEnvironmentPath(folderUri);
      const activeValid = !!active?.path && fs.existsSync(active.path);
      // Only override the user's selection when their current interpreter is
      // missing/invalid — otherwise registering via refreshEnvironments is
      // enough for the resolver to accept our venv path on launch.
      if (!activeValid) {
        logDebug(this.output, `[venv] selecting managed venv as workspace interpreter: ${py}`);
        await envs.updateActiveEnvironmentPath(py, folderUri);
      } else {
        logDebug(this.output, `[venv] workspace interpreter already valid: ${active.path}`);
        await envs.refreshEnvironments?.();
      }
    } catch (err) {
      // Failure to register isn't fatal — debug runs may still work via the
      // active interpreter. Surface as warning so users notice if it later
      // matters but don't dominate the channel.
      const w = (this.output as Partial<vscode.LogOutputChannel>).warn;
      const msg = `[venv] failed to register venv with Python extension: ${err instanceof Error ? err.message : String(err)}`;
      if (typeof w === "function") w.call(this.output, msg); else this.output.appendLine(msg);
    }
  }

  async ensureReady(basePython: string): Promise<string> {
    const py = this.python();
    const wheel = findBundledWheel(this.context.extensionPath);
    const marker = this.wheelMarker();
    const expectedMarker = `${path.basename(wheel)}|${VenvManager.INSTALL_REVISION}`;

    const haveVenv = fs.existsSync(py);
    const haveMatchingWheel =
      haveVenv && fs.existsSync(marker) && fs.readFileSync(marker, "utf8").trim() === expectedMarker;

    if (haveMatchingWheel) {
      await this.ensurePythonExtensionKnowsVenv(py);
      return py;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "FortiSOAR: preparing Python environment",
        cancellable: false,
      },
      async (progress) => {
        const parent = path.dirname(this.venvRoot);
        withFsContext(parent, () => fs.mkdirSync(parent, { recursive: true }));
        const log = (line: string) => this.output.appendLine(line);
        const sectionStart = Date.now();
        logSection(this.output, `${GLYPHS.py} Preparing managed Python environment`);
        logStep(this.output, `base interpreter: ${basePython}`);
        logStep(this.output, `venv root:        ${this.venvRoot}`);

        if (!haveVenv) {
          progress.report({ message: "creating venv…" });
          const t0 = Date.now();
          logCommand(this.output, basePython, ["-m", "venv", this.venvRoot]);
          const r = await spawnAndCollect(basePython, ["-m", "venv", this.venvRoot], { onLine: log });
          if (r.code !== 0) {
            logResult(this.output, false, "create venv", Date.now() - t0);
            logSectionEnd(this.output);
            throw new Error(failureMessage("venv creation", r.code, r.stderr));
          }
          logResult(this.output, true, "create venv", Date.now() - t0);
        }

        progress.report({ message: "upgrading pip…" });
        const tPip = Date.now();
        await spawnAndCollect(
          py,
          ["-m", "pip", "install", "--upgrade", "pip", "--disable-pip-version-check", "-q"],
          { onLine: log },
        );
        logResult(this.output, true, "upgrade pip", Date.now() - tPip);

        progress.report({ message: `installing ${path.basename(wheel)}…` });
        const tWheel = Date.now();
        logCommand(this.output, "pip install", [path.basename(wheel)]);
        const wheelRes = await spawnAndCollect(
          py,
          ["-m", "pip", "install", "--force-reinstall", "--disable-pip-version-check", "-q", wheel],
          { onLine: log },
        );
        if (wheelRes.code !== 0) {
          logResult(this.output, false, `install ${GLYPHS.pkg} ${path.basename(wheel)}`, Date.now() - tWheel);
          logSectionEnd(this.output);
          throw new Error(failureMessage("engine wheel install", wheelRes.code, wheelRes.stderr));
        }
        logResult(this.output, true, `install ${GLYPHS.pkg} ${path.basename(wheel)}`, Date.now() - tWheel);

        // debugpy must be importable in this interpreter for ms-python.debugpy
        // to attach. Without it, vscode.debug.startDebugging returns true but
        // the session terminates immediately with a cryptic error.
        progress.report({ message: "installing debugpy…" });
        const tDbg = Date.now();
        const dbgRes = await spawnAndCollect(
          py,
          ["-m", "pip", "install", "--disable-pip-version-check", "-q", "debugpy"],
          { onLine: log },
        );
        if (dbgRes.code !== 0) {
          logResult(this.output, false, "install debugpy", Date.now() - tDbg);
          logSectionEnd(this.output);
          throw new Error(failureMessage("debugpy install", dbgRes.code, dbgRes.stderr));
        }
        logResult(this.output, true, "install debugpy", Date.now() - tDbg);
        withFsContext(marker, () => fs.writeFileSync(marker, expectedMarker));
        this.output.appendLine(`  ${GLYPHS.ok} environment ready in ${formatElapsed(Date.now() - sectionStart)}`);
        logSectionEnd(this.output);
      },
    );
    await this.ensurePythonExtensionKnowsVenv(py);
    return py;
  }

  async reset(): Promise<void> {
    if (fs.existsSync(this.venvRoot)) {
      fs.rmSync(this.venvRoot, { recursive: true, force: true });
      logDebug(this.output, `[venv] removed ${this.venvRoot}`);
    }
  }
}

// Format a pip / venv subprocess failure for the user. Pulls the most
// recognizable signal out of stderr (network, permission, disk-full, …) and
// falls back to the raw exit code + last stderr line.
export function failureMessage(action: string, code: number, stderr: string): string {
  const hint = categorizePipFailure(stderr);
  if (hint) return `FortiSOAR: ${action} failed — ${hint}.`;
  const tail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0];
  if (tail) return `FortiSOAR: ${action} failed (exit ${code}) — ${tail}`;
  return `FortiSOAR: ${action} failed (exit ${code}). See FortiSOAR output for details.`;
}
