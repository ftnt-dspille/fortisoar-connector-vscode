import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { describeFsError, spawnAndCollect } from "./spawn";
import { failureMessage } from "./venv";
import { GLYPHS, logCommand, logDebug, logResult, logSection, logSectionEnd } from "../log";

// Installs each connector's own `requirements.txt` into the **shared** engine
// venv before Run / Debug / Check Health. Matches FortiSOAR runtime parity:
// in production all connector deps live in a single environment, and version
// conflicts between connectors are exactly the kind of issue authors should
// see in the inner loop. Keyed per-connector by a sha256 of requirements.txt
// so unchanged files install at most once.

const MARKER_DIR = "connector-deps";

export function hashRequirements(requirementsPath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(requirementsPath)).digest("hex").slice(0, 16);
}

export class ConnectorDepsManager {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
  ) {}

  private markerPath(connectorName: string): string {
    return path.join(this.context.globalStorageUri.fsPath, MARKER_DIR, `${connectorName}.marker`);
  }

  // No-op when the connector has no requirements.txt or its hash matches the
  // cached marker. Otherwise: pip install -r requirements.txt into the
  // managed venv, surfaced under a progress notification.
  async ensureInstalled(connectorName: string, connectorPath: string, python: string): Promise<void> {
    const requirementsPath = path.join(connectorPath, "requirements.txt");
    const marker = this.markerPath(connectorName);
    if (!fs.existsSync(requirementsPath)) {
      // No requirements: clear any stale marker so a later-added file
      // triggers a fresh install.
      try { fs.unlinkSync(marker); } catch { /* ignore */ }
      return;
    }
    const expected = `req:${hashRequirements(requirementsPath)}`;
    if (fs.existsSync(marker)) {
      try {
        if (fs.readFileSync(marker, "utf8").trim() === expected) return;
      } catch { /* fall through to install */ }
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `FortiSOAR: installing ${connectorName} requirements`,
        cancellable: false,
      },
      async (progress) => {
        progress.report({ message: "pip install -r requirements.txt" });
        const log = (l: string) => this.output.appendLine(l);
        logSection(this.output, `${GLYPHS.pkg} Installing requirements for ${connectorName}`);
        logDebug(this.output, `[connector-deps] ${connectorName}: ${requirementsPath}`);
        logCommand(this.output, "pip install", ["-r", path.basename(requirementsPath)]);
        const t0 = Date.now();
        const r = await spawnAndCollect(
          python,
          ["-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", requirementsPath],
          { onLine: log },
        );
        if (r.code !== 0) {
          logResult(this.output, false, `${connectorName} requirements`, Date.now() - t0);
          logSectionEnd(this.output);
          throw new Error(failureMessage(`pip install -r ${path.basename(requirementsPath)}`, r.code, r.stderr));
        }
        logResult(this.output, true, `${connectorName} requirements`, Date.now() - t0);
        logSectionEnd(this.output);
        try {
          fs.mkdirSync(path.dirname(marker), { recursive: true });
          fs.writeFileSync(marker, expected);
        } catch (e) {
          throw new Error(`FortiSOAR: ${describeFsError(e as NodeJS.ErrnoException, marker)}`);
        }
      },
    );
  }

  // Force re-install on next call.
  invalidate(connectorName: string): void {
    try { fs.unlinkSync(this.markerPath(connectorName)); } catch { /* ignore */ }
  }

  // Drops every marker — needed after the engine venv is wiped, since the
  // installed packages no longer exist but the markers would still claim
  // they do.
  invalidateAll(): void {
    const dir = path.join(this.context.globalStorageUri.fsPath, MARKER_DIR);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
