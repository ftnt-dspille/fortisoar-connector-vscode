/**
 * Verifies the PythonPreflight gate wiring in runOperation / checkHealth:
 * - GateCanceled → silent bail, no error toast, no engine spawn
 * - other Error → propagates so the caller sees it
 * - happy path marks fortisoar.walkthrough.pythonReady (covered indirectly)
 */
import { expect } from "chai";
import * as path from "path";
import { runOperation, checkHealth } from "../../src/commands/run";
import { Store } from "../../src/store";
import { SecretStore } from "../../src/secretStore";
import { VenvManager } from "../../src/python/venv";
import { GateCanceled, PythonPreflight, PreflightResult } from "../../src/python/preflight";
import { WalkthroughState } from "../../src/walkthrough";
import { makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock, makeConnectorDir } from "../helpers";

interface PreflightStub {
  ensure: () => Promise<PreflightResult>;
}

function makeCtx(workspaceRoot: string, preflight: PreflightStub) {
  const vscode = require("vscode") as typeof import("../mocks/vscode");
  const output = vscode.window.createOutputChannel("FortiSOAR") as unknown as import("vscode").OutputChannel;
  const context = {
    subscriptions: [] as Array<{ dispose: () => void }>,
    extensionPath: workspaceRoot,
    globalStorageUri: { fsPath: path.join(workspaceRoot, "_global") },
  } as unknown as import("vscode").ExtensionContext;
  const store = new Store(); store.load();
  const venv = new VenvManager(context, output);
  const memMap = new Map<string, unknown>();
  const memento = {
    get: <T>(k: string, dflt?: T) => (memMap.has(k) ? (memMap.get(k) as T) : dflt) as T,
    update: async (k: string, v: unknown) => { memMap.set(k, v); },
    keys: () => Array.from(memMap.keys()),
  } as unknown as import("vscode").Memento;
  const walkthrough = new WalkthroughState(memento);
  const memSecrets = new Map<string, string>();
  const secrets = new SecretStore({
    get: async (k: string) => memSecrets.get(k),
    store: async (k: string, v: string) => { memSecrets.set(k, v); },
    delete: async (k: string) => { memSecrets.delete(k); },
    onDidChange: (() => ({ dispose: () => undefined })),
  } as unknown as import("vscode").SecretStorage);
  const deps = { ensureInstalled: async () => undefined } as any;
  return {
    store, secrets, venv, deps,
    preflight: preflight as unknown as PythonPreflight,
    walkthrough, output, context,
  };
}

function setupConnector(tmp: string) {
  const dir = makeConnectorDir(tmp, {
    name: "alpha", version: "1",
    operations: [{ operation: "ping", parameters: [{ name: "host", type: "text" }] }],
  });
  const vscode = require("vscode") as typeof import("../mocks/vscode");
  // Force input-box path (simpler to drive than webview).
  (vscode.window as unknown as { createWebviewPanel: unknown }).createWebviewPanel = undefined;
  // Provide a value so param collection succeeds and we reach the gate.
  vscode._mocks.window.showInputBox.queue.push("example.com");
  return dir;
}

describe("Run gate — preflight wiring", () => {
  let tmp: string;
  let savedWebview: unknown;
  beforeEach(() => {
    resetVscodeMock();
    tmp = makeTmpDir();
    setWorkspaceRoot(tmp);
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    savedWebview = vscode.window.createWebviewPanel;
  });
  afterEach(() => {
    rmrf(tmp);
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    (vscode.window as unknown as { createWebviewPanel: unknown }).createWebviewPanel = savedWebview;
  });

  it("runOperation bails silently when preflight throws GateCanceled", async () => {
    const dir = setupConnector(tmp);
    const ctx = makeCtx(tmp, {
      ensure: async () => { throw new GateCanceled(); },
    });
    ctx.store.upsert({ name: "alpha", version: "1", path: dir });

    await runOperation(ctx, { connectorName: "alpha", operationName: "ping" }, false);

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    expect(vscode._mocks.window.errors, "no error toast on cancel").to.deep.equal([]);
  });

  it("runOperation propagates non-Cancel errors from preflight", async () => {
    const dir = setupConnector(tmp);
    const ctx = makeCtx(tmp, {
      ensure: async () => { throw new Error("boom"); },
    });
    ctx.store.upsert({ name: "alpha", version: "1", path: dir });

    let err: Error | undefined;
    try {
      await runOperation(ctx, { connectorName: "alpha", operationName: "ping" }, false);
    } catch (e) { err = e as Error; }
    expect(err?.message).to.equal("boom");
  });

  it("checkHealth bails silently when preflight throws GateCanceled", async () => {
    makeConnectorDir(tmp, { name: "alpha", version: "1", operations: [] });
    const ctx = makeCtx(tmp, {
      ensure: async () => { throw new GateCanceled(); },
    });
    ctx.store.upsert({ name: "alpha", version: "1", path: path.join(tmp, "alpha") });

    await checkHealth(ctx, "alpha");

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    expect(vscode._mocks.window.errors).to.deep.equal([]);
  });
});
