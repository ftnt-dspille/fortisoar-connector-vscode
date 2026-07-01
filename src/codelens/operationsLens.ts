import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Store } from "../store";
import { parseOperationsPy } from "../python/pyparse";
import { findTestsDir } from "../commands/tests";
import { RegisteredConnector } from "../types";

// Resolves which registered connector "owns" a given file: the connector
// whose path is a containing ancestor of the file. If multiple match (nested
// connectors — pathological but possible), the deepest one wins.
export function resolveConnectorForFile(
  store: Store,
  fileFsPath: string,
): RegisteredConnector | undefined {
  let best: RegisteredConnector | undefined;
  let bestLen = -1;
  for (const c of store.list()) {
    const cp = path.resolve(c.path) + path.sep;
    const fp = path.resolve(fileFsPath);
    if ((fp + path.sep).startsWith(cp) && cp.length > bestLen) {
      best = c;
      bestLen = cp.length;
    }
  }
  return best;
}

// Returns true when the URI refers to a top-level operations.py inside a
// registered connector. We don't lens nested operations.py files (e.g. a
// `lib/` subfolder) because the engine only dispatches off the connector
// root's operations.py.
export function isOperationsFile(connector: RegisteredConnector, fileFsPath: string): boolean {
  const expected = path.resolve(path.join(connector.path, "operations.py"));
  return path.resolve(fileFsPath) === expected;
}

export class OperationsCodeLensProvider implements vscode.CodeLensProvider {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;

  constructor(private readonly store: Store) {
    // Lenses recompute when connectors are added/removed (e.g. import).
    store.onDidChange(() => this.emitter.fire());
  }

  refresh(): void {
    this.emitter.fire();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (document.languageId !== "python") return [];
    const connector = resolveConnectorForFile(this.store, document.uri.fsPath);
    if (!connector) return [];
    if (!isOperationsFile(connector, document.uri.fsPath)) return [];

    const parsed = parseOperationsPy(document.getText());
    const hasTests = !!findTestsDir(connector.path);

    const lenses: vscode.CodeLens[] = [];
    for (const op of parsed.operations) {
      // Only lens operations whose handler def lives in this file. Operations
      // dispatched to other modules are skipped because Run/Debug rely on the
      // engine's normal entry point and the user can right-click them in the
      // tree if needed; the def isn't here to put a lens on anyway.
      if (op.defLine < 1) continue;
      const range = new vscode.Range(op.defLine - 1, 0, op.defLine - 1, 0);
      const argsRun = [{ connectorName: connector.name, operationName: op.name }];

      lenses.push(
        new vscode.CodeLens(range, {
          title: "▶ Run",
          command: "fortisoar.runOperation",
          arguments: argsRun,
        }),
        new vscode.CodeLens(range, {
          title: "🐞 Debug",
          command: "fortisoar.debugOperation",
          arguments: argsRun,
        }),
      );

      if (hasTests) {
        // Best-effort filter: pytest -k matches tests whose name contains the
        // operation name. Generated mock/live tests already follow this.
        lenses.push(
          new vscode.CodeLens(range, {
            title: "🧪 Test",
            command: "fortisoar.runOperationTests",
            arguments: [{ connectorName: connector.name, operationName: op.name }],
          }),
        );
      }
    }
    return lenses;
  }
}

// Wires file-save refresh so editing the operation_map updates the lenses.
export function watchOperationsForLens(
  provider: OperationsCodeLensProvider,
  store: Store,
): vscode.Disposable {
  return vscode.workspace.onDidSaveTextDocument((doc) => {
    if (!doc.fileName.endsWith("operations.py")) return;
    const connector = resolveConnectorForFile(store, doc.uri.fsPath);
    if (connector && isOperationsFile(connector, doc.uri.fsPath)) {
      provider.refresh();
    }
  });
}

// Companion command — the "Test" lens runs only the tests matching the
// operation name via pytest's `-k` flag. Wired in extension.ts to call into
// the existing runTestsCommand with a custom filter.
export interface RunOperationTestsArgs {
  connectorName: string;
  operationName: string;
}

// Returns true when the connector folder has a usable tests/ scaffold.
export function operationHasTestsScaffold(connectorPath: string): boolean {
  return !!findTestsDir(connectorPath);
}

// Used in tests to build deterministic content without touching disk.
export function readTextSafely(fsPath: string): string {
  try {
    return fs.readFileSync(fsPath, "utf8");
  } catch {
    return "";
  }
}
