// info.json ↔ operations.py drift diagnostics. Writes to a
// DiagnosticCollection so issues land in the Problems panel with file:line
// jumps. Re-runs on save of either file or on connector registration.
//
// Detected categories:
//   - "unregistered": operation declared in info.json but not in operation_map.
//     The connector will fail at dispatch time with a KeyError.
//   - "unused": handler in operation_map but no matching info.json entry. The
//     handler is dead code from the FortiSOAR UI's perspective.
//   - "missing-handler": operation_map entry whose handler def isn't found in
//     the file. The runtime import will explode.
//
// We deliberately keep this advisory: pre-export validation (errors block /
// warnings prompt) is the gate that actually stops a broken connector from
// shipping. Diagnostics are the always-on inner loop equivalent.

import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Store } from "../store";
import { InfoJson } from "../types";
import { parseOperationsPy } from "../python/pyparse";

const SOURCE = "fortisoar";

export class DriftDiagnostics {
  private readonly collection = vscode.languages.createDiagnosticCollection("fortisoar-drift");

  constructor(private readonly store: Store) {}

  dispose(): void {
    this.collection.dispose();
  }

  // Refresh diagnostics for one connector. Cheap: parses two files and emits
  // ranges. Safe to call on every save.
  refreshFor(connectorName: string): void {
    const reg = this.store.find(connectorName);
    if (!reg) return;

    const infoPath = path.join(reg.path, "info.json");
    const opsPath = path.join(reg.path, "operations.py");
    const infoUri = vscode.Uri.file(infoPath);
    const opsUri = vscode.Uri.file(opsPath);
    this.collection.delete(infoUri);
    this.collection.delete(opsUri);

    if (!fs.existsSync(infoPath) || !fs.existsSync(opsPath)) return;

    let info: InfoJson;
    try {
      info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
    } catch {
      return; // info.json malformed; let the JSON schema validator handle it
    }
    const opsContent = fs.readFileSync(opsPath, "utf8");
    const parsed = parseOperationsPy(opsContent);

    const issues = computeDrift(info, parsed, opsContent);

    const infoDiags: vscode.Diagnostic[] = [];
    const opsDiags: vscode.Diagnostic[] = [];
    for (const issue of issues) {
      const diag = new vscode.Diagnostic(issue.range, issue.message, issue.severity);
      diag.source = SOURCE;
      diag.code = issue.code;
      if (issue.target === "info") infoDiags.push(diag);
      else opsDiags.push(diag);
    }
    if (infoDiags.length) this.collection.set(infoUri, infoDiags);
    if (opsDiags.length) this.collection.set(opsUri, opsDiags);
  }

  refreshAll(): void {
    for (const c of this.store.list()) this.refreshFor(c.name);
  }

  // Find the registered connector that owns `filePath` (info.json or
  // operations.py). Returns the connector name or undefined.
  ownerOf(filePath: string): string | undefined {
    const norm = path.resolve(filePath);
    for (const c of this.store.list()) {
      const root = path.resolve(c.path) + path.sep;
      if (norm.startsWith(root)) return c.name;
    }
    return undefined;
  }
}

export interface DriftIssue {
  target: "info" | "ops";
  range: vscode.Range;
  severity: vscode.DiagnosticSeverity;
  code: string;
  message: string;
}

// Pure: takes the parsed inputs and returns issue records. Exported for tests.
export function computeDrift(
  info: InfoJson,
  parsed: ReturnType<typeof parseOperationsPy>,
  infoJsonContent?: string,
): DriftIssue[] {
  const issues: DriftIssue[] = [];
  const declared = new Set((info.operations ?? []).map((o) => o.operation));
  const registered = new Set(parsed.operations.map((o) => o.name));

  // Unregistered: declared in info, missing from operation_map.
  if (parsed.operationMap) {
    for (const op of info.operations ?? []) {
      const name = op.operation;
      if (name === "check_health") continue; // dispatched on the class, not the map
      if (!registered.has(name)) {
        issues.push({
          target: "info",
          range: locateOperationInInfo(infoJsonContent, name),
          severity: vscode.DiagnosticSeverity.Error,
          code: "drift.unregistered",
          message: `Operation "${name}" is declared in info.json but missing from operation_map. Dispatch will fail at runtime.`,
        });
      }
    }
  }

  // Unused: in operation_map but not declared in info.json.
  for (const op of parsed.operations) {
    if (!declared.has(op.name)) {
      const line = Math.max(0, (parsed.operationMap?.entries.find((e) => e.name === op.name)?.mapLine ?? op.defLine) - 1);
      issues.push({
        target: "ops",
        range: new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER),
        severity: vscode.DiagnosticSeverity.Warning,
        code: "drift.unused",
        message: `Handler "${op.name}" is in operation_map but not declared in info.json — it will not appear in the FortiSOAR UI.`,
      });
    }
  }

  // Missing handler def: operation_map entry whose target def isn't in this
  // file. defLine === -1 means the parser couldn't resolve it.
  for (const op of parsed.operations) {
    if (op.defLine !== -1) continue;
    const entry = parsed.operationMap?.entries.find((e) => e.name === op.name);
    if (!entry) continue;
    // External handler (e.g. `"foo": some_module.foo`) — dotted handler is
    // legal; only flag bare names that don't resolve.
    if (entry.handlerExpr.includes(".")) continue;
    const line = Math.max(0, entry.mapLine - 1);
    issues.push({
      target: "ops",
      range: new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER),
      severity: vscode.DiagnosticSeverity.Error,
      code: "drift.missing-handler",
      message: `Handler "${entry.handlerExpr}" referenced in operation_map but no matching def found in operations.py.`,
    });
  }

  return issues;
}

// Best-effort: find the line where an operation appears in info.json so the
// diagnostic lands on a useful place. Falls back to line 0.
function locateOperationInInfo(infoJsonContent: string | undefined, opName: string): vscode.Range {
  if (!infoJsonContent) return new vscode.Range(0, 0, 0, 0);
  const lines = infoJsonContent.split(/\r?\n/);
  const needle = `"operation": "${opName}"`;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(needle)) {
      return new vscode.Range(i, 0, i, lines[i].length);
    }
  }
  return new vscode.Range(0, 0, 0, 0);
}

// Wires save listeners + initial refresh. Returns the disposable bundle.
export function attachDriftDiagnostics(store: Store): vscode.Disposable {
  const drift = new DriftDiagnostics(store);
  drift.refreshAll();
  const subs: vscode.Disposable[] = [
    drift,
    vscode.workspace.onDidSaveTextDocument((doc) => {
      const f = doc.uri.fsPath;
      if (!f.endsWith("info.json") && !f.endsWith("operations.py")) return;
      const owner = drift.ownerOf(f);
      if (owner) drift.refreshFor(owner);
    }),
    store.onDidChange(() => drift.refreshAll()),
  ];
  return { dispose: () => subs.forEach((s) => s.dispose()) };
}
