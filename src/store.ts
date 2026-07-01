import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { LocalData, RegisteredConnector } from "./types";

const REL_PATH = path.join(".fortisoar", "local_data.json");

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function storePath(): string | undefined {
  const root = workspaceRoot();
  return root ? path.join(root, REL_PATH) : undefined;
}

export class Store {
  private data: LocalData = { connectors: [] };
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  load(): void {
    const p = storePath();
    if (!p || !fs.existsSync(p)) {
      this.data = { connectors: [] };
      return;
    }
    try {
      const raw = fs.readFileSync(p, "utf8");
      const parsed = JSON.parse(raw) as Partial<LocalData>;
      this.data = { connectors: parsed.connectors ?? [], lastRun: parsed.lastRun };
    } catch (e) {
      vscode.window.showWarningMessage(`FortiSOAR: failed to read local_data.json — ${(e as Error).message}`);
      this.data = { connectors: [] };
    }
  }

  private save(): void {
    const p = storePath();
    if (!p) {
      return;
    }
    const dir = path.dirname(p);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(p, JSON.stringify(this.data, null, 2));
    // Auto-write a .gitignore so local_data.json (which holds last-run params,
    // and may eventually hold credentials) doesn't leak into commits.
    const gi = path.join(dir, ".gitignore");
    if (!fs.existsSync(gi)) {
      fs.writeFileSync(gi, "# Auto-created by the FortiSOAR VSCode extension.\n*\n");
    }
    this.emitter.fire();
  }

  list(): RegisteredConnector[] {
    return [...this.data.connectors];
  }

  find(name: string): RegisteredConnector | undefined {
    return this.data.connectors.find((c) => c.name === name);
  }

  findByPath(p: string): RegisteredConnector | undefined {
    const norm = path.resolve(p);
    return this.data.connectors.find((c) => path.resolve(c.path) === norm);
  }

  upsert(c: RegisteredConnector): void {
    const idx = this.data.connectors.findIndex((x) => x.name === c.name);
    if (idx >= 0) {
      this.data.connectors[idx] = { ...this.data.connectors[idx], ...c };
    } else {
      this.data.connectors.push(c);
    }
    this.save();
  }

  remove(name: string): void {
    this.data.connectors = this.data.connectors.filter((c) => c.name !== name);
    this.save();
  }

  recordRun(name: string, operation: string, params: Record<string, unknown>): void {
    const c = this.find(name);
    if (!c) {
      return;
    }
    c.lastRunOperation = operation;
    c.lastParams = { ...(c.lastParams ?? {}), [operation]: params };
    this.save();
  }

  paramsFor(name: string, operation: string): Record<string, unknown> | undefined {
    return this.find(name)?.lastParams?.[operation];
  }

  getConfig(name: string): Record<string, unknown> | undefined {
    return this.find(name)?.config;
  }

  setConfig(name: string, values: Record<string, unknown>): void {
    const c = this.find(name);
    if (!c) {
      return;
    }
    c.config = values;
    this.save();
  }

  setLastRun(connectorName: string, operationName: string): void {
    this.data.lastRun = { connectorName, operationName };
    this.save();
  }

  getLastRun(): { connectorName: string; operationName: string } | undefined {
    return this.data.lastRun;
  }
}
