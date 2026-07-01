import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import * as tar from "tar";
import { Store } from "../store";
import { SecretStore } from "../secretStore";
import { InfoJson } from "../types";
import { fieldKind } from "./runForm";

export function readInfo(folder: string): InfoJson {
  const infoPath = path.join(folder, "info.json");
  if (!fs.existsSync(infoPath)) {
    throw new Error(`info.json not found in ${folder}`);
  }
  const parsed = JSON.parse(fs.readFileSync(infoPath, "utf8")) as Partial<InfoJson>;
  if (!parsed.name || !parsed.version) {
    throw new Error("info.json missing required fields: name, version");
  }
  return parsed as InfoJson;
}

export async function importFromFolder(store: Store, preselected?: string): Promise<void> {
  let folder = preselected;
  if (!folder) {
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: "Import Connector",
    });
    if (!picked || picked.length === 0) {
      return;
    }
    folder = picked[0].fsPath;
  }
  try {
    const info = readInfo(folder);
    if (!vscode.workspace.workspaceFolders?.length) {
      const choice = await vscode.window.showInformationMessage(
        "FortiSOAR: open a folder first so the connector registry can be persisted.",
        { modal: true },
        "Open This Folder",
      );
      if (choice === "Open This Folder") {
        await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(folder), false);
      }
      return;
    }
    store.upsert({ name: info.name, version: info.version, path: folder });
    vscode.window.showInformationMessage(`FortiSOAR: imported ${info.name} ${info.version}`);
    // Make the connector folder editable from the explorer pane: if it's not
    // already inside an open workspace folder, add it as one. Skip if already
    // covered so we don't duplicate roots when importing into the workspace.
    const folderUri = vscode.Uri.file(folder);
    const existing = vscode.workspace.workspaceFolders ?? [];
    const alreadyVisible = existing.some((f) => folder === f.uri.fsPath || folder.startsWith(f.uri.fsPath + path.sep));
    if (!alreadyVisible) {
      vscode.workspace.updateWorkspaceFolders(existing.length, null, { uri: folderUri, name: info.name });
    }
    try {
      await vscode.commands.executeCommand("revealInExplorer", folderUri);
    } catch {
      /* best effort */
    }
  } catch (e) {
    vscode.window.showErrorMessage(`FortiSOAR: import failed — ${(e as Error).message}`);
  }
}

export async function importFromTarball(store: Store): Promise<void> {
  const tgz = await vscode.window.showOpenDialog({
    canSelectFolders: false,
    canSelectFiles: true,
    canSelectMany: false,
    filters: { Tarball: ["tgz", "gz", "tar"] },
    openLabel: "Select connector .tgz",
  });
  if (!tgz || tgz.length === 0) {
    return;
  }
  // Use the open workspace as the extract root; only prompt when no folder is
  // open. The connector folder name must match info.json's `name`, so the
  // user has nothing meaningful to choose anyway.
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  let extractRoot = workspaceRoot;
  if (!extractRoot) {
    const target = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: "Extract into…",
    });
    if (!target || target.length === 0) {
      return;
    }
    extractRoot = target[0].fsPath;
  }
  const tgzPath = tgz[0].fsPath;
  // Extract to a temp dir first so we can read info.json before placing the
  // connector at its final, info.name-matching path.
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "fortisoar-import-"));
  try {
    await tar.x({ file: tgzPath, cwd: stagingDir });
    const entries = fs.readdirSync(stagingDir);
    let connectorRoot = stagingDir;
    if (entries.length === 1) {
      const inner = path.join(stagingDir, entries[0]);
      if (fs.statSync(inner).isDirectory() && fs.existsSync(path.join(inner, "info.json"))) {
        connectorRoot = inner;
      }
    }
    const infoPath = path.join(connectorRoot, "info.json");
    if (!fs.existsSync(infoPath)) {
      vscode.window.showErrorMessage("FortiSOAR: tarball does not contain an info.json at the connector root.");
      return;
    }
    const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as { name?: string };
    if (!info.name) {
      vscode.window.showErrorMessage("FortiSOAR: info.json missing required `name` field.");
      return;
    }
    const dest = path.join(extractRoot, info.name);
    if (fs.existsSync(dest)) {
      const choice = await vscode.window.showWarningMessage(
        `FortiSOAR: ${dest} already exists. Replace its contents with the contents of this tarball?`,
        { modal: true },
        "Replace",
      );
      if (choice !== "Replace") {
        return;
      }
      fs.rmSync(dest, { recursive: true, force: true });
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(connectorRoot, dest);
    if (!workspaceRoot) {
      const choice = await vscode.window.showInformationMessage(
        `FortiSOAR: extracted to ${dest}. Open “${extractRoot}” as your workspace so this and other connectors there can be registered together.`,
        { modal: true },
        "Open Workspace Folder",
      );
      if (choice === "Open Workspace Folder") {
        await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(extractRoot), false);
      }
      return;
    }
    await importFromFolder(store, dest);
  } catch (e) {
    vscode.window.showErrorMessage(`FortiSOAR: extract failed — ${(e as Error).message}`);
  } finally {
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }
}

export async function autoDiscover(store: Store): Promise<void> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) {
    return;
  }
  const candidates: string[] = [];
  for (const entry of fs.readdirSync(root)) {
    const full = path.join(root, entry);
    if (!fs.statSync(full).isDirectory()) {
      continue;
    }
    if (!fs.existsSync(path.join(full, "info.json"))) {
      continue;
    }
    if (store.findByPath(full)) {
      continue;
    }
    candidates.push(full);
  }
  if (candidates.length === 0) {
    return;
  }
  const choice = await vscode.window.showInformationMessage(
    `FortiSOAR: found ${candidates.length} unimported connector(s). Import all?`,
    "Import All",
    "Choose…",
    "Dismiss",
  );
  if (choice === "Import All") {
    for (const c of candidates) {
      await importFromFolder(store, c);
    }
  } else if (choice === "Choose…") {
    const picks = await vscode.window.showQuickPick(
      candidates.map((c) => ({ label: path.basename(c), description: c, picked: true })),
      { canPickMany: true, title: "Select connectors to import" },
    );
    for (const p of picks ?? []) {
      await importFromFolder(store, p.description!);
    }
  }
}

export async function removeConnector(
  store: Store,
  secrets: SecretStore | undefined,
  name: string,
): Promise<void> {
  // Best-effort: if info.json is still on disk, walk declared password fields
  // and delete each from SecretStorage. If info.json is gone we can't enumerate;
  // the caller should prefer to remove before deleting the connector folder.
  if (secrets) {
    const reg = store.find(name);
    if (reg) {
      try {
        const infoPath = path.join(reg.path, "info.json");
        if (fs.existsSync(infoPath)) {
          const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
          const pwFields = (info.configuration?.fields ?? [])
            .filter((f) => fieldKind(f) === "password")
            .map((f) => f.name);
          await secrets.deleteAll(name, pwFields);
        }
      } catch {
        /* best-effort */
      }
    }
  }
  store.remove(name);
}
