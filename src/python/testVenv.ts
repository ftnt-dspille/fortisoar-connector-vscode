import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { describeFsError, spawnAndCollect } from "./spawn";
import { failureMessage, findBundledWheel, venvPython } from "./venv";
import { logDebug } from "../log";

const TEST_VENVS_DIR = "test-venvs";

// Atomic marker write: temp file + rename. A crash mid-write would otherwise
// leave a stale or empty marker that mismatches `expected` and triggers a
// full reinstall on every test run.
function writeMarkerAtomic(marker: string, content: string): void {
  const tmp = `${marker}.tmp.${process.pid}`;
  try {
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, marker);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw new Error(`FortiSOAR: ${describeFsError(e as NodeJS.ErrnoException, marker)}`);
  }
}

function hashFile(p: string): string {
  const content = fs.readFileSync(p);
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
}

// Per-connector venvs for test runs. Live-test deps (pyfmg, vendor SDKs) are
// heavy and connector-specific, so they get their own env keyed by a hash of
// the connector's tests/requirements.txt -- bumping the requirements forces a
// reinstall on the next run.
export class TestVenvManager {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
  ) {}

  root(connectorName: string): string {
    return path.join(this.context.globalStorageUri.fsPath, TEST_VENVS_DIR, connectorName);
  }

  python(connectorName: string): string {
    return venvPython(this.root(connectorName));
  }

  async ensureReady(
    connectorName: string,
    requirementsPath: string,
    basePython: string,
    framework: "pytest" | "unittest" = "pytest",
    connectorRequirementsPath?: string,
  ): Promise<string> {
    const venvRoot = this.root(connectorName);
    const py = venvPython(venvRoot);
    const marker = path.join(venvRoot, ".fortisoar-tests");
    // The tests import the connector, which imports `connectors.core.connector`
    // (the engine wheel) and whatever its own requirements.txt declares. Without
    // both, every scaffolded test dies at collection with ModuleNotFoundError.
    const wheel = findBundledWheel(this.context.extensionPath);
    // Framework is part of the cache key so flipping the setting (or
    // switching scaffolds) forces a clean reinstall instead of leaving
    // stale pytest deps in a venv that's now driving unittest runs.
    const reqPart = fs.existsSync(requirementsPath) ? `req:${hashFile(requirementsPath)}` : "req:none";
    const connReqPart =
      connectorRequirementsPath && fs.existsSync(connectorRequirementsPath)
        ? `conn:${hashFile(connectorRequirementsPath)}`
        : "conn:none";
    const expected = `fw:${framework}|${reqPart}|${connReqPart}|engine:${path.basename(wheel)}`;

    // Marker matches AND interpreter is still on disk → cache hit.
    // (A user could have wiped the venv folder while leaving the marker; the
    // co-existence check guards against that race.)
    if (fs.existsSync(py) && fs.existsSync(marker)) {
      try {
        if (fs.readFileSync(marker, "utf8").trim() === expected) return py;
      } catch { /* fall through to full install */ }
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `FortiSOAR: preparing test venv for ${connectorName}`,
        cancellable: false,
      },
      async (progress) => {
        try {
          fs.mkdirSync(path.dirname(venvRoot), { recursive: true });
        } catch (e) {
          throw new Error(`FortiSOAR: ${describeFsError(e as NodeJS.ErrnoException, venvRoot)}`);
        }
        const log = (l: string) => this.output.appendLine(l);
        if (!fs.existsSync(py)) {
          progress.report({ message: "creating venv…" });
          logDebug(this.output, `[test-venv] base interpreter: ${basePython}`);
          const r = await spawnAndCollect(basePython, ["-m", "venv", venvRoot], { onLine: log });
          if (r.code !== 0) throw new Error(failureMessage("test venv creation", r.code, r.stderr));
        }
        progress.report({ message: "upgrading pip…" });
        await spawnAndCollect(
          py,
          ["-m", "pip", "install", "--upgrade", "pip", "--disable-pip-version-check", "-q"],
          { onLine: log },
        );
        if (fs.existsSync(requirementsPath)) {
          progress.report({ message: "installing test requirements…" });
          const r = await spawnAndCollect(
            py,
            ["-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", requirementsPath],
            { onLine: log },
          );
          if (r.code !== 0) throw new Error(failureMessage("tests requirements install", r.code, r.stderr));
        } else {
          const fallbackPkgs = framework === "unittest"
            ? ["responses", "python-dotenv"]
            : ["pytest", "responses", "python-dotenv"];
          progress.report({ message: `installing ${framework} test deps…` });
          await spawnAndCollect(
            py,
            ["-m", "pip", "install", "--disable-pip-version-check", "-q", ...fallbackPkgs],
            { onLine: log },
          );
        }
        progress.report({ message: "installing connector engine…" });
        const engine = await spawnAndCollect(
          py,
          ["-m", "pip", "install", "--disable-pip-version-check", "-q", wheel],
          { onLine: log },
        );
        if (engine.code !== 0) {
          throw new Error(failureMessage("engine wheel install (test venv)", engine.code, engine.stderr));
        }

        if (connectorRequirementsPath && fs.existsSync(connectorRequirementsPath)) {
          progress.report({ message: "installing connector requirements…" });
          const conn = await spawnAndCollect(
            py,
            ["-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", connectorRequirementsPath],
            { onLine: log },
          );
          if (conn.code !== 0) {
            throw new Error(
              failureMessage("connector requirements install (test venv)", conn.code, conn.stderr),
            );
          }
        }

        // debugpy for "Debug Tests" launches.
        await spawnAndCollect(
          py,
          ["-m", "pip", "install", "--disable-pip-version-check", "-q", "debugpy"],
          { onLine: log },
        );
        writeMarkerAtomic(marker, expected);
      },
    );
    return py;
  }

  async reset(connectorName: string): Promise<void> {
    const r = this.root(connectorName);
    if (fs.existsSync(r)) {
      fs.rmSync(r, { recursive: true, force: true });
      logDebug(this.output, `[test-venv] removed ${r}`);
    }
  }
}
