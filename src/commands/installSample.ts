import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Store } from "../store";
import { InfoJson } from "../types";

export type SampleId = "hello-world" | "dad-joke";

export interface SampleDefinition {
  id: SampleId;
  label: string;
  description: string;
  detail: string;
  // Folder name inside resources/sample-connectors/.
  source: string;
}

export const SAMPLES: SampleDefinition[] = [
  {
    id: "hello-world",
    label: "Hello World (offline)",
    description: "No network calls",
    detail:
      "Minimal connector with greet / add / reverse operations. Runs without any external API — good for learning the structure.",
    source: "hello-world",
  },
  {
    id: "dad-joke",
    label: "Dad Joke (online)",
    description: "Calls icanhazdadjoke.com",
    detail:
      "Live HTTP calls to the dad-joke REST API. Requires you to set the API base URL and a custom User-Agent before running.",
    source: "dad-joke",
  },
];

// Pure: copy a sample template into <targetDir>/<sampleName>. Atomic-ish via
// temp-dir-then-rename. Returns the final connector path.
export async function installSample(
  extensionPath: string,
  sample: SampleDefinition,
  targetDir: string,
): Promise<string> {
  const sourceDir = path.join(extensionPath, "resources", "sample-connectors", sample.source);
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Sample source missing at ${sourceDir}.`);
  }
  const infoPath = path.join(sourceDir, "info.json");
  if (!fs.existsSync(infoPath)) {
    throw new Error(`Sample ${sample.id} is missing info.json.`);
  }
  const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
  const finalPath = path.join(targetDir, info.name);
  if (fs.existsSync(finalPath)) {
    throw new Error(`A folder named "${info.name}" already exists at ${targetDir}.`);
  }
  fs.mkdirSync(targetDir, { recursive: true });
  const tmp = path.join(targetDir, `.${info.name}.tmp.${Date.now().toString(36)}`);
  fs.cpSync(sourceDir, tmp, { recursive: true });
  try {
    fs.renameSync(tmp, finalPath);
  } catch (e) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    throw e;
  }
  return finalPath;
}

// UI wrapper: pick a sample, copy into the workspace, register, open the
// connector's operations.py, and offer Configure Now.
export async function installSampleCommand(
  context: vscode.ExtensionContext,
  store: Store,
): Promise<void> {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!workspaceRoot) {
    vscode.window.showErrorMessage(
      "FortiSOAR: open a folder before installing a sample — the registry lives in <workspace>/.fortisoar/local_data.json.",
    );
    return;
  }

  const pick = await vscode.window.showQuickPick(
    SAMPLES.map((s) => ({ label: s.label, description: s.description, detail: s.detail, id: s.id })),
    { title: "Install Sample Connector", ignoreFocusOut: true },
  );
  if (!pick) return;
  const sample = SAMPLES.find((s) => s.id === (pick as unknown as { id: SampleId }).id);
  if (!sample) return;

  let connectorPath: string;
  try {
    connectorPath = await installSample(context.extensionPath, sample, workspaceRoot);
  } catch (e) {
    vscode.window.showErrorMessage(`FortiSOAR: ${(e as Error).message}`);
    return;
  }

  // Re-read info to get name + version for registration.
  const info = JSON.parse(
    fs.readFileSync(path.join(connectorPath, "info.json"), "utf8"),
  ) as InfoJson;
  store.upsert({ name: info.name, version: info.version, path: connectorPath });

  try {
    const doc = await vscode.workspace.openTextDocument(path.join(connectorPath, "operations.py"));
    await vscode.window.showTextDocument(doc);
  } catch {
    // best-effort
  }

  const requiresConfig = (info.configuration?.fields ?? []).some((f) => f.required);
  const message = requiresConfig
    ? `FortiSOAR: installed ${info.label ?? info.name}. Configure required fields before running operations.`
    : `FortiSOAR: installed ${info.label ?? info.name}. Right-click an operation to run.`;
  const action = await vscode.window.showInformationMessage(
    message,
    requiresConfig ? "Configure Now" : "OK",
  );
  if (action === "Configure Now") {
    await vscode.commands.executeCommand("fortisoar.configureConnector", { connectorName: info.name });
  }
}
