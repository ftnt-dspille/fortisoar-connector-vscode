/* Minimal stub of the `vscode` module for unit tests. */
import { EventEmitter as NodeEventEmitter } from "events";

export enum TreeItemCollapsibleState {
  None = 0,
  Collapsed = 1,
  Expanded = 2,
}

export enum ProgressLocation {
  SourceControl = 1,
  Window = 10,
  Notification = 15,
}

export class ThemeIcon {
  constructor(public readonly id: string, public readonly color?: ThemeColor) {}
}

export class ThemeColor {
  constructor(public readonly id: string) {}
}

export class Range {
  constructor(
    public readonly startLine: number,
    public readonly startChar: number,
    public readonly endLine: number,
    public readonly endChar: number,
  ) {}
}

export enum DiagnosticSeverity {
  Error = 0,
  Warning = 1,
  Information = 2,
  Hint = 3,
}

export class Diagnostic {
  source?: string;
  code?: string | number;
  constructor(public range: Range, public message: string, public severity: DiagnosticSeverity = DiagnosticSeverity.Error) {}
}

export class CodeLens {
  constructor(public readonly range: Range, public readonly command?: { command: string; title: string; arguments?: unknown[] }) {}
}

export class TreeItem {
  contextValue?: string;
  iconPath?: ThemeIcon;
  description?: string;
  resourceUri?: { fsPath: string };
  tooltip?: string;
  command?: { command: string; title: string; arguments?: unknown[] };
  constructor(public label: string, public collapsibleState: TreeItemCollapsibleState = TreeItemCollapsibleState.None) {}
}

export class EventEmitter<T> {
  private readonly inner = new NodeEventEmitter();
  readonly event = (listener: (e: T) => unknown) => {
    this.inner.on("e", listener);
    return { dispose: () => this.inner.off("e", listener) };
  };
  fire(data?: T): void {
    this.inner.emit("e", data as T);
  }
  dispose(): void {
    this.inner.removeAllListeners();
  }
}

export const Uri = {
  file: (fsPath: string) => ({ fsPath, scheme: "file", path: fsPath, toString: () => fsPath }),
  from: (parts: { scheme: string; path: string }) => ({
    fsPath: parts.path,
    scheme: parts.scheme,
    path: parts.path,
    toString: () => `${parts.scheme}:${parts.path}`,
  }),
};

interface QueueResponder<T> {
  queue: T[];
  resolver?: (input: unknown) => T | undefined;
}

class WindowMock {
  showOpenDialog: QueueResponder<Array<{ fsPath: string }> | undefined> = { queue: [] };
  showSaveDialog: QueueResponder<{ fsPath: string } | undefined> = { queue: [] };
  showInformationMessage: QueueResponder<string | undefined> = { queue: [] };
  showWarningMessage: QueueResponder<string | undefined> = { queue: [] };
  showErrorMessage: QueueResponder<string | undefined> = { queue: [] };
  showInputBox: QueueResponder<string | undefined> = { queue: [] };
  showQuickPick: QueueResponder<unknown> = { queue: [] };

  errors: string[] = [];
  warnings: string[] = [];
  infos: string[] = [];
  inputBoxCalls: Array<Record<string, unknown>> = [];

  async _show<T>(r: QueueResponder<T>, input?: unknown): Promise<T | undefined> {
    if (r.resolver) {
      return r.resolver(input);
    }
    return r.queue.shift();
  }
  showOpenDialog_call(_opts?: unknown) { return this._show(this.showOpenDialog, _opts); }
  showSaveDialog_call(_opts?: unknown) { return this._show(this.showSaveDialog, _opts); }
  withProgress = async <R>(_opts: unknown, task: (p: { report: (v: { message?: string }) => void }) => Promise<R>): Promise<R> => {
    return task({ report: () => undefined });
  };
  createOutputChannel = (_name: string) => {
    const lines: string[] = [];
    return {
      name: _name,
      append: (s: string) => { lines.push(s); },
      appendLine: (s: string) => { lines.push(s + "\n"); },
      replace: (s: string) => { lines.length = 0; lines.push(s); },
      show: () => undefined,
      hide: () => undefined,
      clear: () => { lines.length = 0; },
      dispose: () => undefined,
      _lines: lines,
    };
  };
  createLogOutputChannel = (name: string, _opts?: { log?: boolean }) => {
    const ch = this.createOutputChannel(name) as ReturnType<WindowMock["createOutputChannel"]> & {
      trace: (m: string) => void; debug: (m: string) => void; info: (m: string) => void;
      warn: (m: string) => void; error: (m: string) => void;
      logLevel: number; onDidChangeLogLevel: () => { dispose: () => void };
    };
    ch.trace = (m: string) => ch.appendLine(m);
    ch.debug = (m: string) => ch.appendLine(m);
    ch.info = (m: string) => ch.appendLine(m);
    ch.warn = (m: string) => ch.appendLine(m);
    ch.error = (m: string) => ch.appendLine(m);
    ch.logLevel = 2;
    ch.onDidChangeLogLevel = () => ({ dispose: () => undefined });
    return ch;
  };
  registerTreeDataProvider = (_id: string, _provider: unknown) => ({ dispose: () => undefined });

  webviewPanels: Array<{
    viewType: string;
    title: string;
    webview: {
      html: string;
      cspSource: string;
      onDidReceiveMessage: (cb: (msg: unknown) => void) => { dispose: () => void };
      _emit: (msg: unknown) => void;
    };
    onDidDispose: (cb: () => void) => { dispose: () => void };
    dispose: () => void;
    _disposed: boolean;
  }> = [];

  createWebviewPanel = (viewType: string, title: string, _col: unknown, _opts?: unknown) => {
    const messageListeners: Array<(msg: unknown) => void> = [];
    const disposeListeners: Array<() => void> = [];
    const panel = {
      viewType,
      title,
      webview: {
        html: "",
        cspSource: "vscode-webview://test",
        onDidReceiveMessage: (cb: (msg: unknown) => void) => {
          messageListeners.push(cb);
          return { dispose: () => undefined };
        },
        _emit: (msg: unknown) => messageListeners.forEach((cb) => cb(msg)),
        // Captured outbound messages (extension → webview).
        postedMessages: [] as unknown[],
        postMessage: function (msg: unknown) { this.postedMessages.push(msg); return Promise.resolve(true); },
      },
      onDidDispose: (cb: () => void) => {
        disposeListeners.push(cb);
        return { dispose: () => undefined };
      },
      dispose: () => {
        if (panel._disposed) return;
        panel._disposed = true;
        disposeListeners.forEach((cb) => cb());
      },
      _disposed: false,
    };
    this.webviewPanels.push(panel);
    return panel;
  };
}

export enum ViewColumn {
  Active = -1,
  Beside = -2,
  One = 1,
  Two = 2,
}

const windowMock = new WindowMock();

export const window = {
  showOpenDialog: (opts?: unknown) => windowMock.showOpenDialog_call(opts),
  showSaveDialog: (opts?: unknown) => windowMock.showSaveDialog_call(opts),
  showInformationMessage: (msg: string, ..._items: string[]) => {
    windowMock.infos.push(msg);
    return windowMock._show(windowMock.showInformationMessage, msg);
  },
  showWarningMessage: (msg: string, ..._items: string[]) => {
    windowMock.warnings.push(msg);
    return windowMock._show(windowMock.showWarningMessage, msg);
  },
  showErrorMessage: (msg: string, ..._items: string[]) => {
    windowMock.errors.push(msg);
    return windowMock._show(windowMock.showErrorMessage, msg);
  },
  showInputBox: (opts?: Record<string, unknown>) => {
    windowMock.inputBoxCalls.push(opts ?? {});
    return windowMock._show(windowMock.showInputBox, opts);
  },
  showQuickPick: (items: unknown, opts?: unknown) => windowMock._show(windowMock.showQuickPick, { items, opts }),
  withProgress: windowMock.withProgress,
  createOutputChannel: (name: string, opts?: unknown) => {
    if (opts && typeof opts === "object" && (opts as { log?: boolean }).log) {
      return windowMock.createLogOutputChannel(name, opts as { log?: boolean });
    }
    return windowMock.createOutputChannel(name);
  },
  createLogOutputChannel: (n: string, o?: { log?: boolean }) => windowMock.createLogOutputChannel(n, o),
  registerTreeDataProvider: windowMock.registerTreeDataProvider,
  createWebviewPanel: (vt: string, t: string, c: unknown, o?: unknown) => windowMock.createWebviewPanel(vt, t, c, o),
  _mock: windowMock,
};

class WorkspaceMock {
  workspaceFolders: Array<{ uri: { fsPath: string }; name: string; index: number }> | undefined;
  configValues: Record<string, unknown> = {};
  getConfiguration(_section?: string) {
    const values = this.configValues;
    return {
      get<T>(key: string, dflt?: T): T | undefined {
        return (values[key] as T | undefined) ?? dflt;
      },
    };
  }
}

const workspaceMock = new WorkspaceMock();

export const workspace = {
  get workspaceFolders() {
    return workspaceMock.workspaceFolders;
  },
  set workspaceFolders(v: WorkspaceMock["workspaceFolders"]) {
    workspaceMock.workspaceFolders = v;
  },
  getConfiguration: (s?: string) => workspaceMock.getConfiguration(s),
  onDidChangeConfiguration: (_cb: (e: unknown) => void) => ({ dispose: () => undefined }),
  onDidSaveTextDocument: (_cb: (doc: unknown) => void) => ({ dispose: () => undefined }),
  _mock: workspaceMock,
};

class CommandsMock {
  registered = new Map<string, (...args: unknown[]) => unknown>();
  executed: Array<{ name: string; args: unknown[] }> = [];
}
const commandsMock = new CommandsMock();
export const commands = {
  registerCommand: (name: string, cb: (...args: unknown[]) => unknown) => {
    commandsMock.registered.set(name, cb);
    return { dispose: () => commandsMock.registered.delete(name) };
  },
  executeCommand: async (name: string, ...args: unknown[]) => {
    commandsMock.executed.push({ name, args });
    const cb = commandsMock.registered.get(name);
    return cb ? cb(...args) : undefined;
  },
  _mock: commandsMock,
};

class DebugMock {
  startCalls: unknown[] = [];
}
const debugMock = new DebugMock();
export const debug = {
  startDebugging: async (_folder: unknown, cfg: unknown) => {
    debugMock.startCalls.push(cfg);
    return true;
  },
  _mock: debugMock,
};

export const languages = {
  registerCodeLensProvider: (_selector: unknown, _provider: unknown) => ({ dispose: () => undefined }),
  createDiagnosticCollection: (_name?: string) => {
    const map = new Map<string, Diagnostic[]>();
    return {
      set: (uri: { fsPath: string }, diags: Diagnostic[]) => map.set(uri.fsPath, diags),
      delete: (uri: { fsPath: string }) => map.delete(uri.fsPath),
      clear: () => map.clear(),
      dispose: () => map.clear(),
      _entries: () => Array.from(map.entries()),
      _get: (fsPath: string) => map.get(fsPath) ?? [],
    };
  },
};

export const extensions = {
  getExtension: (_id: string) => undefined as unknown,
};

export function _resetMocks(): void {
  windowMock.webviewPanels.length = 0;
  windowMock.errors.length = 0;
  windowMock.warnings.length = 0;
  windowMock.infos.length = 0;
  windowMock.inputBoxCalls.length = 0;
  windowMock.showOpenDialog = { queue: [] };
  windowMock.showSaveDialog = { queue: [] };
  windowMock.showInformationMessage = { queue: [] };
  windowMock.showWarningMessage = { queue: [] };
  windowMock.showErrorMessage = { queue: [] };
  windowMock.showInputBox = { queue: [] };
  windowMock.showQuickPick = { queue: [] };
  workspaceMock.workspaceFolders = undefined;
  workspaceMock.configValues = {};
  commandsMock.registered.clear();
  commandsMock.executed.length = 0;
  debugMock.startCalls.length = 0;
}

export const _mocks = {
  window: windowMock,
  workspace: workspaceMock,
  commands: commandsMock,
  debug: debugMock,
};
