import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { SecretStore } from "./secretStore";
import { Store } from "./store";
import { fieldKind } from "./commands/runForm";
import { InfoJson, RegisteredConnector } from "./types";
import { PreflightFailure, PythonPreflight, describeFailure } from "./python/preflight";

export type Node =
  | ConnectorNode
  | OperationNode
  | MessageNode
  | ConfigureCallToActionNode
  | PythonBannerNode;

export class PythonBannerNode extends vscode.TreeItem {
  readonly kind = "python-banner" as const;
  constructor(public readonly failure: PreflightFailure) {
    super(bannerLabel(failure), vscode.TreeItemCollapsibleState.None);
    this.contextValue = "python-banner";
    this.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("list.warningForeground"));
    this.tooltip = describeFailure(failure);
    this.command = {
      command: "fortisoar.checkPython",
      title: "Fix Python",
    };
  }
}

function bannerLabel(f: PreflightFailure): string {
  switch (f.kind) {
    case "not-found":
      return "Python not found -- click to fix";
    case "too-old":
      return `Python ${f.version} is too old -- click to fix`;
    case "missing":
      return "Configured Python interpreter is missing -- click to fix";
  }
}

export class ConnectorNode extends vscode.TreeItem {
  readonly kind = "connector" as const;
  constructor(
    public readonly connector: RegisteredConnector,
    public readonly info: InfoJson | null,
    public readonly needsConfig: boolean,
  ) {
    super(`${info?.label ?? connector.name} (${connector.version})`, vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = "connector";
    // Custom scheme so file-decoration providers (git, problems) don't paint
    // the label red when the connector folder is untracked/modified in the
    // host workspace's repo.
    this.resourceUri = vscode.Uri.from({ scheme: "fortisoar-connector", path: connector.path });
    if (needsConfig) {
      this.description = "needs configuration";
      this.tooltip = `${connector.path}\n\nThis connector declares configuration fields. Right-click → Configure Connector before running operations.`;
      this.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("list.warningForeground"));
    } else {
      this.tooltip = connector.path;
      this.iconPath = new vscode.ThemeIcon("plug");
    }
  }
}

export class ConfigureCallToActionNode extends vscode.TreeItem {
  readonly kind = "configure-cta" as const;
  constructor(public readonly connector: RegisteredConnector) {
    super("Configure connector first…", vscode.TreeItemCollapsibleState.None);
    this.description = "click to set credentials, URLs, etc.";
    this.contextValue = "configure-cta";
    this.iconPath = new vscode.ThemeIcon("gear", new vscode.ThemeColor("list.warningForeground"));
    this.tooltip = "Connector declares configuration fields that aren't filled in yet.";
    this.command = {
      command: "fortisoar.configureConnector",
      title: "Configure Connector",
      arguments: [{ connectorName: connector.name }],
    };
  }
}

export class OperationNode extends vscode.TreeItem {
  readonly kind = "operation" as const;
  constructor(
    public readonly connector: RegisteredConnector,
    public readonly operationName: string,
    public readonly title: string,
  ) {
    super(title || operationName, vscode.TreeItemCollapsibleState.None);
    this.description = title ? operationName : undefined;
    this.contextValue = "operation";
    this.iconPath = new vscode.ThemeIcon("play");
    this.command = {
      command: "fortisoar.runOperation",
      title: "Run Operation",
      arguments: [{ connectorName: connector.name, operationName }],
    };
  }
}

class MessageNode extends vscode.TreeItem {
  readonly kind = "message" as const;
  constructor(label: string, iconId?: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.contextValue = "message";
    if (iconId) {
      this.iconPath = new vscode.ThemeIcon(iconId);
    }
  }
}

export class ConnectorTreeProvider implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  // Connectors whose required config (JSON + secrets) is fully present.
  // Maintained as a sync-readable Set so getChildren stays sync; refreshed
  // asynchronously whenever the underlying store fires onDidChange.
  private readonly configReady = new Set<string>();
  // Until the first refreshConfigReady() resolves we render a spinner so the
  // tree doesn't briefly flash the "No connectors imported" welcome screen
  // before auto-discover and config-readiness checks have run.
  private ready = false;
  // Cached preflight failure shown as a banner at the top of the tree.
  // undefined = no banner (Python is fine OR we haven't probed yet).
  private pythonFailure: PreflightFailure | undefined;

  constructor(
    private readonly store: Store,
    private readonly secrets?: SecretStore,
    private readonly preflight?: PythonPreflight,
  ) {
    store.onDidChange(() => {
      void this.refreshConfigReady();
    });
  }

  async refreshPythonBanner(): Promise<void> {
    if (!this.preflight) return;
    const prev = this.pythonFailure?.kind;
    this.pythonFailure = await this.preflight.peekFailure();
    if (prev !== this.pythonFailure?.kind) {
      this.emitter.fire();
    }
  }

  refresh(): void {
    this.emitter.fire();
  }

  markReady(): void {
    this.ready = true;
    this.emitter.fire();
  }

  async refreshConfigReady(): Promise<void> {
    this.configReady.clear();
    for (const c of this.store.list()) {
      const info = this.readInfo(c.path);
      const declared = info?.configuration?.fields ?? [];
      if (declared.length === 0) {
        this.configReady.add(c.name);
        continue;
      }
      const saved = this.store.getConfig(c.name);
      const requiredNonSecret = declared.filter(
        (f) => f.required && fieldKind(f) !== "password",
      );
      const nonSecretOk = requiredNonSecret.every(
        (f) => saved && saved[f.name] !== undefined && saved[f.name] !== "",
      );
      if (!nonSecretOk) continue;

      const requiredSecret = declared
        .filter((f) => f.required && fieldKind(f) === "password")
        .map((f) => f.name);
      let secretsOk = true;
      if (requiredSecret.length > 0) {
        if (!this.secrets) {
          secretsOk = false;
        } else {
          secretsOk = await this.secrets.hasAllRequired(c.name, requiredSecret);
        }
      }
      if (secretsOk) {
        this.configReady.add(c.name);
      }
    }
    this.emitter.fire();
  }

  getTreeItem(element: Node): vscode.TreeItem {
    return element;
  }

  getChildren(element?: Node): Node[] {
    if (!element) {
      if (!this.ready) {
        return [new MessageNode("Loading FortiSOAR connectors…", "loading~spin")];
      }
      const roots: Node[] = [];
      if (this.pythonFailure) {
        roots.push(new PythonBannerNode(this.pythonFailure));
      }
      for (const c of this.store.list()) {
        const info = this.readInfo(c.path);
        const needs = !this.configReady.has(c.name) && (info?.configuration?.fields?.length ?? 0) > 0;
        roots.push(new ConnectorNode(c, info, needs));
      }
      return roots;
    }
    if (element.kind === "connector") {
      const info = element.info;
      const ops = info?.operations ?? [];
      const children: Node[] = [];
      if (element.needsConfig) {
        children.push(new ConfigureCallToActionNode(element.connector));
      }
      if (ops.length === 0) {
        children.push(new MessageNode("No operations defined."));
      } else {
        for (const op of ops) {
          children.push(new OperationNode(element.connector, op.operation, op.title ?? op.operation));
        }
      }
      return children;
    }
    return [];
  }

  private readInfo(connectorPath: string): InfoJson | null {
    const p = path.join(connectorPath, "info.json");
    if (!fs.existsSync(p)) {
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(p, "utf8")) as InfoJson;
    } catch {
      return null;
    }
  }
}
