import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Store } from "../store";
import { InfoJson, InfoJsonOperation, InfoJsonParam } from "../types";
import { parseOperationsPy } from "../python/pyparse";

const SNAKE_RE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

export function validateOperationName(name: string, existing: ReadonlySet<string>): string | undefined {
  if (!name) return "Name is required.";
  if (!SNAKE_RE.test(name)) return "Use snake_case: lowercase letters, digits, underscores (e.g. get_item).";
  if (name.length > 60) return "Name must be 60 characters or fewer.";
  if (existing.has(name)) return `An operation named "${name}" already exists.`;
  return undefined;
}

// Pure builders ----------------------------------------------------------

export interface NewOperationSpec {
  name: string;
  title: string;
  description: string;
  parameters: InfoJsonParam[];
}

// Returns a copy of `info` with the new operation appended. Caller writes it.
export function appendOperationToInfo(info: InfoJson, spec: NewOperationSpec): InfoJson {
  const op: InfoJsonOperation = {
    operation: spec.name,
    title: spec.title,
    description: spec.description,
  };
  if (spec.parameters.length > 0) op.parameters = spec.parameters;
  return { ...info, operations: [...(info.operations ?? []), op] };
}

export function buildOperationStub(spec: NewOperationSpec): string {
  const paramComments = spec.parameters
    .map((p) => `    #   ${p.name}${p.required ? " (required)" : ""}: ${p.title ?? p.name}`)
    .join("\n");
  return [
    "",
    "",
    `def ${spec.name}(config, params):`,
    `    """${spec.description || spec.title || spec.name}`,
    "",
    "    params:",
    paramComments || "    #   (none declared)",
    `    """`,
    "    s = make_session(config)",
    "    # TODO: implement.",
    `    raise NotImplementedError("${spec.name} not yet implemented")`,
  ].join("\n");
}

// Inserts a new operation entry (handler stub + operation_map registration)
// into operations.py text. Throws if the file has no operation_map. The new
// stub is inserted just before the `operation_map = {` line so the dict's
// references remain forward-defined; the new dict entry goes on the line
// before the closing brace.
export function appendOperationToPy(content: string, spec: NewOperationSpec): string {
  const parsed = parseOperationsPy(content);
  if (!parsed.operationMap) {
    throw new Error("operations.py is missing an `operation_map = { ... }` block.");
  }
  if (parsed.operationMap.entries.some((e) => e.name === spec.name)) {
    throw new Error(`operation_map already contains "${spec.name}".`);
  }

  const lines = content.split(/\r?\n/);
  const stub = buildOperationStub(spec).split("\n");
  const headerIdx = parsed.operationMap.headerLine - 1; // 0-based
  const closingIdx = parsed.operationMap.closingLine - 1;

  // Insert the entry into the dict first (closingIdx is fixed until we shift).
  const indent = detectMapIndent(lines, parsed.operationMap.entries);
  lines.splice(closingIdx, 0, `${indent}"${spec.name}": ${spec.name},`);

  // Insert the stub just before the operation_map header. Since we already
  // mutated `lines` past `headerIdx` only by adding a line at closingIdx
  // (which is > headerIdx), the headerIdx is still correct.
  lines.splice(headerIdx, 0, ...stub);

  return lines.join("\n");
}

function detectMapIndent(lines: string[], entries: { mapLine: number }[]): string {
  if (entries.length === 0) return "    ";
  const sample = lines[entries[0].mapLine - 1];
  const m = sample.match(/^(\s*)/);
  return m?.[1] || "    ";
}

// File-level mutation -----------------------------------------------------

export interface AddOperationFiles {
  infoPath: string;
  opsPath: string;
}

// Read both files, mutate in memory, write to .tmp siblings, then rename
// both. If anything fails we leave the originals untouched and clean up the
// temps. Mirrors the atomicity pattern in newConnector.generateConnector.
export function performAddOperation(files: AddOperationFiles, spec: NewOperationSpec): void {
  const infoText = fs.readFileSync(files.infoPath, "utf8");
  const info = JSON.parse(infoText) as InfoJson;
  const existingNames = new Set((info.operations ?? []).map((o) => o.operation));
  const nameErr = validateOperationName(spec.name, existingNames);
  if (nameErr) throw new Error(nameErr);

  const opsText = fs.readFileSync(files.opsPath, "utf8");

  const updatedInfo = appendOperationToInfo(info, spec);
  const updatedOps = appendOperationToPy(opsText, spec);

  // Preserve the trailing newline policy of the original info.json.
  const trailingNewline = infoText.endsWith("\n") ? "\n" : "";
  const newInfoText = JSON.stringify(updatedInfo, null, 2) + trailingNewline;

  const tmpInfo = `${files.infoPath}.tmp.${crypto.randomBytes(4).toString("hex")}`;
  const tmpOps = `${files.opsPath}.tmp.${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(tmpInfo, newInfoText);
    fs.writeFileSync(tmpOps, updatedOps);
    fs.renameSync(tmpInfo, files.infoPath);
    try {
      fs.renameSync(tmpOps, files.opsPath);
    } catch (e) {
      // Roll back info.json — restore the original content.
      fs.writeFileSync(files.infoPath, infoText);
      throw e;
    }
  } catch (e) {
    for (const t of [tmpInfo, tmpOps]) {
      try {
        if (fs.existsSync(t)) fs.unlinkSync(t);
      } catch {
        /* ignore */
      }
    }
    throw e;
  }
}

// Interactive command ---------------------------------------------------

export async function addOperationCommand(store: Store, connectorName: string | undefined): Promise<void> {
  const reg = connectorName ? store.find(connectorName) : await pickConnector(store);
  if (!reg) return;

  const infoPath = path.join(reg.path, "info.json");
  const opsPath = path.join(reg.path, "operations.py");
  if (!fs.existsSync(infoPath) || !fs.existsSync(opsPath)) {
    vscode.window.showErrorMessage(
      `FortiSOAR: ${reg.name} is missing info.json or operations.py — can't add an operation.`,
    );
    return;
  }
  const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
  const existing = new Set((info.operations ?? []).map((o) => o.operation));

  const name = await vscode.window.showInputBox({
    title: "Add Operation — name",
    prompt: "Use snake_case (e.g. get_item, list_items, create_user).",
    ignoreFocusOut: true,
    validateInput: (v) => validateOperationName(v, existing),
  });
  if (!name) return;

  const title = await vscode.window.showInputBox({
    title: "Add Operation — display title",
    value: titleCase(name),
    ignoreFocusOut: true,
  });
  if (title === undefined) return;

  const description = await vscode.window.showInputBox({
    title: "Add Operation — description",
    prompt: "Shown in the FortiSOAR UI.",
    value: title,
    ignoreFocusOut: true,
  });
  if (description === undefined) return;

  const parameters = await collectParameters();
  if (parameters === undefined) return;

  try {
    performAddOperation({ infoPath, opsPath }, { name, title, description, parameters });
  } catch (e) {
    vscode.window.showErrorMessage(`FortiSOAR: ${(e as Error).message}`);
    return;
  }

  // Open the new function so the user can fill in the body.
  try {
    const doc = await vscode.workspace.openTextDocument(opsPath);
    const editor = await vscode.window.showTextDocument(doc);
    const text = doc.getText();
    const idx = text.indexOf(`def ${name}(`);
    if (idx >= 0) {
      const pos = doc.positionAt(idx);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos));
    }
  } catch {
    /* best effort */
  }

  vscode.window.showInformationMessage(`FortiSOAR: added ${name} to ${reg.name}.`);
}

async function pickConnector(store: Store) {
  const items = store.list().map((c) => ({ label: c.name, description: c.version, id: c.name }));
  if (items.length === 0) {
    vscode.window.showErrorMessage("FortiSOAR: no connectors registered.");
    return undefined;
  }
  const pick = await vscode.window.showQuickPick(items, { title: "Add Operation — connector", ignoreFocusOut: true });
  return pick ? store.find((pick as { id: string }).id) : undefined;
}

async function collectParameters(): Promise<InfoJsonParam[] | undefined> {
  const params: InfoJsonParam[] = [];
  for (let i = 0; i < 10; i++) {
    const more = await vscode.window.showQuickPick(
      [
        { label: i === 0 ? "Add a parameter" : "Add another parameter", id: "yes" as const },
        { label: i === 0 ? "No parameters" : "Done — finish operation", id: "no" as const },
      ],
      { title: `Parameters so far: ${params.length}`, ignoreFocusOut: true },
    );
    if (!more) return undefined;
    if (more.id === "no") return params;

    const name = await vscode.window.showInputBox({
      title: `Parameter ${params.length + 1} — name`,
      prompt: "snake_case parameter name.",
      ignoreFocusOut: true,
      validateInput: (v) => (v && SNAKE_RE.test(v) ? undefined : "Use snake_case."),
    });
    if (!name) return undefined;
    const type = await vscode.window.showQuickPick(
      [
        { label: "text", id: "text" as const },
        { label: "integer", id: "integer" as const },
        { label: "checkbox", id: "checkbox" as const },
        { label: "json", id: "json" as const },
        { label: "password", id: "password" as const },
      ],
      { title: `Parameter ${name} — type`, ignoreFocusOut: true },
    );
    if (!type) return undefined;
    const requiredPick = await vscode.window.showQuickPick(
      [
        { label: "Required", id: "yes" as const },
        { label: "Optional", id: "no" as const },
      ],
      { title: `Parameter ${name} — required?`, ignoreFocusOut: true },
    );
    if (!requiredPick) return undefined;
    params.push({
      name,
      title: titleCase(name),
      type: type.id,
      required: requiredPick.id === "yes",
    });
  }
  return params;
}

function titleCase(snake: string): string {
  return snake
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
