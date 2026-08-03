import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import * as tar from "tar";
import { Store } from "../store";
import { InfoJson } from "../types";
import { ExportIssue, countBySeverity, validateConnectorForExport } from "./exportValidators";
import { GLYPHS, logResult, logSection, logSectionEnd, logStep } from "../log";

// Mirrors PyCharm packaging exclusions. Plan §2.3 flags byte-parity as a follow-up;
// this is the structural pass.
const EXCLUDE_DIRS = new Set([
  "__pycache__",
  ".git",
  ".idea",
  ".vscode",
  "build",
  "dist",
  ".pytest_cache",
  ".mypy_cache",
  "node_modules",
]);
const EXCLUDE_FILE_NAMES = new Set(["local_data.json", ".DS_Store"]);
const EXCLUDE_SUFFIXES = [".pyc", ".pyo"];

export function shouldExclude(relPath: string, isDir: boolean): boolean {
  const segments = relPath.split(path.sep);
  if (segments.some((s) => EXCLUDE_DIRS.has(s))) {
    return true;
  }
  if (isDir) {
    return false;
  }
  const base = segments[segments.length - 1];
  if (EXCLUDE_FILE_NAMES.has(base)) {
    return true;
  }
  return EXCLUDE_SUFFIXES.some((s) => base.endsWith(s));
}

export function collectEntries(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (shouldExclude(rel, entry.isDirectory())) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  };
  walk(root);
  return out;
}

export async function exportTarball(
  store: Store,
  connectorName?: string,
  output?: vscode.OutputChannel,
): Promise<string | undefined> {
  const reg = connectorName
    ? store.find(connectorName)
    : await pickConnector(store);
  if (!reg) {
    return undefined;
  }
  const infoPath = path.join(reg.path, "info.json");
  if (!fs.existsSync(infoPath)) {
    vscode.window.showErrorMessage("FortiSOAR: info.json missing.");
    return undefined;
  }
  const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;

  if (output) logSection(output, `📤 Export ${info.name} ${info.version}`);
  const start = Date.now();

  const issues = validateConnectorForExport(reg.path);
  if (output) {
    const { errors, warnings } = countBySeverity(issues);
    if (errors === 0 && warnings === 0) {
      logStep(output, `${GLYPHS.ok} validation: 0 issues`);
    } else {
      logStep(output, `${GLYPHS.warn} validation: ${errors} error(s), ${warnings} warning(s)`);
    }
  }
  const ok = await presentExportIssues(issues);
  if (!ok) {
    if (output) {
      logResult(output, false, "export cancelled or blocked by validation");
      logSectionEnd(output);
    }
    return undefined;
  }

  const buildDir = path.join(reg.path, "build");
  fs.mkdirSync(buildDir, { recursive: true });
  const outName = `${info.name}-${info.version}.tgz`;
  const defaultOut = path.join(buildDir, outName);

  const target = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(defaultOut),
    saveLabel: "Export",
    filters: { Tarball: ["tgz"] },
  });
  if (!target) {
    if (output) {
      logResult(output, false, "save dialog cancelled");
      logSectionEnd(output);
    }
    return undefined;
  }
  const entries = collectEntries(reg.path);
  if (entries.length === 0) {
    vscode.window.showErrorMessage("FortiSOAR: nothing to package.");
    if (output) {
      logResult(output, false, "no files matched packaging filter");
      logSectionEnd(output);
    }
    return undefined;
  }
  if (output) logStep(output, `packaging ${entries.length} file(s) → ${target.fsPath}`);
  // FortiSOAR's importer requires exactly ONE top-level directory in the
  // archive, named for the connector, holding info.json et al. Packing from
  // `cwd: reg.path` produced a flat archive (info.json at the root), which the
  // appliance rejects -- with the misleading error "Connector with same name is
  // already active", even for a name it has never seen. Pack from the parent so
  // every entry is prefixed with the connector folder name.
  //
  // validateFolderName (an export *error*) already guarantees the folder name
  // matches info.json's name, so this prefix is the connector's own name.
  await tar.c(
    {
      gzip: true,
      file: target.fsPath,
      cwd: path.dirname(reg.path),
      portable: true,
    },
    entries.map((e) => path.join(path.basename(reg.path), e)),
  );
  if (output) {
    logResult(output, true, `wrote ${path.basename(target.fsPath)}`, Date.now() - start);
    logSectionEnd(output);
  }
  const choice = await vscode.window.showInformationMessage(
    `FortiSOAR: exported ${path.basename(target.fsPath)}`,
    "Reveal in Finder",
  );
  if (choice === "Reveal in Finder") {
    await vscode.commands.executeCommand("revealFileInOS", target);
  }
  return target.fsPath;
}

// Surfaces validator findings before the tarball is written. Errors block;
// warnings prompt to confirm. Returns true when the export should proceed.
export async function presentExportIssues(issues: ExportIssue[]): Promise<boolean> {
  if (issues.length === 0) return true;
  const { errors, warnings } = countBySeverity(issues);
  // Surface every issue in the QuickPick so users can scan before deciding.
  const items = issues.map((i) => ({
    label: `${i.severity === "error" ? "$(error)" : "$(warning)"} ${i.message}`,
    description: i.file ?? "",
    detail: i.code,
  }));
  if (errors > 0) {
    await vscode.window.showQuickPick(items, {
      title: `Export blocked: ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}`,
      placeHolder: "Fix the errors below and try again.",
    });
    vscode.window.showErrorMessage(
      `FortiSOAR: export blocked -- ${errors} validation error${errors === 1 ? "" : "s"}. See the picker above.`,
    );
    return false;
  }
  // Warnings only -- show them and ask whether to continue.
  await vscode.window.showQuickPick(items, {
    title: `Export warnings: ${warnings} issue${warnings === 1 ? "" : "s"} found`,
    placeHolder: "Review the warnings; choose Export Anyway to proceed.",
  });
  const choice = await vscode.window.showWarningMessage(
    `FortiSOAR: ${warnings} warning${warnings === 1 ? "" : "s"} found. Export anyway?`,
    "Export Anyway",
    "Cancel",
  );
  return choice === "Export Anyway";
}

async function pickConnector(store: Store) {
  const items = store.list().map((c) => ({ label: c.name, description: c.version, detail: c.path, c }));
  const picked = await vscode.window.showQuickPick(items, { title: "Select connector to export" });
  return picked?.c;
}

export async function newVersion(store: Store, connectorName?: string): Promise<void> {
  const reg = connectorName ? store.find(connectorName) : await pickConnector(store);
  if (!reg) {
    return;
  }
  const infoPath = path.join(reg.path, "info.json");
  if (!fs.existsSync(infoPath)) {
    vscode.window.showErrorMessage(`FortiSOAR: info.json missing at ${reg.path}.`);
    return;
  }
  const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
  // Folder name must equal info.json's `name` -- that's how the engine imports
  // the connector module. Version lives only in info.json.
  if (path.basename(reg.path) !== info.name) {
    vscode.window.showErrorMessage(
      `FortiSOAR: connector folder "${path.basename(reg.path)}" does not match info.json name "${info.name}". Rename the folder to "${info.name}" before bumping.`,
    );
    return;
  }
  const next = await vscode.window.showInputBox({
    title: "New version",
    prompt: `Current: ${reg.version}`,
    value: bump(reg.version),
  });
  if (!next || next === reg.version) {
    return;
  }
  info.version = next;
  fs.writeFileSync(infoPath, JSON.stringify(info, null, 2));
  store.upsert({ name: info.name, version: next, path: reg.path });
  vscode.window.showInformationMessage(`FortiSOAR: ${info.name} bumped to ${next}`);
}

export function bump(v: string): string {
  const parts = v.split(".");
  const last = parts.length - 1;
  const n = Number(parts[last]);
  if (Number.isFinite(n)) {
    parts[last] = String(n + 1);
    return parts.join(".");
  }
  return v;
}

export function copyDir(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) {
        continue;
      }
      copyDir(s, d);
    } else if (entry.isFile()) {
      if (EXCLUDE_FILE_NAMES.has(entry.name)) {
        continue;
      }
      fs.copyFileSync(s, d);
    }
  }
}
