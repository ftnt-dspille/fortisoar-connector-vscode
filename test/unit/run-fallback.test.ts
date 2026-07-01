/**
 * Asserts runOperation chooses the webview when createWebviewPanel exists,
 * and falls back to input boxes otherwise. We don't actually spawn Python here
 * — we let the venv install attempt fail (no extensionPath wired) and assert
 * on the param-collection mechanism that ran first.
 */
import { expect } from "chai";
import { runOperation } from "../../src/commands/run";
import { Store } from "../../src/store";
import { SecretStore } from "../../src/secretStore";
import { VenvManager } from "../../src/python/venv";
import { PythonPreflight } from "../../src/python/preflight";
import { WalkthroughState } from "../../src/walkthrough";
import { makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock, makeConnectorDir } from "../helpers";
import * as path from "path";

function makeCtx(workspaceRoot: string) {
  const vscode = require("vscode") as typeof import("../mocks/vscode");
  const output = vscode.window.createOutputChannel("FortiSOAR") as unknown as import("vscode").OutputChannel;
  const context = {
    subscriptions: [] as Array<{ dispose: () => void }>,
    extensionPath: workspaceRoot,
    globalStorageUri: { fsPath: path.join(workspaceRoot, "_global") },
  } as unknown as import("vscode").ExtensionContext;
  const store = new Store(); store.load();
  const venv = new VenvManager(context, output);
  const preflight = new PythonPreflight(output);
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
  return { store, secrets, venv, deps, preflight, walkthrough, output, context };
}

describe("Run — webview vs input-box selection", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("uses the webview when createWebviewPanel is available", async () => {
    const dir = makeConnectorDir(tmp, {
      name: "alpha", version: "1",
      operations: [{ operation: "ping", parameters: [{ name: "host", type: "text" }] }],
    });
    const ctx = makeCtx(tmp);
    ctx.store.upsert({ name: "alpha", version: "1", path: dir });

    const vscode = require("vscode") as typeof import("../mocks/vscode");

    // Cancel the webview right after it opens — that resolves params=undefined,
    // which short-circuits runOperation before any Python work is attempted.
    setImmediate(() => {
      const panel = vscode._mocks.window.webviewPanels[0];
      if (panel) panel.webview._emit({ type: "cancel" });
    });

    await runOperation(ctx, { connectorName: "alpha", operationName: "ping" }, false);

    expect(vscode._mocks.window.webviewPanels.length, "expected one webview panel").to.equal(1);
    expect(vscode._mocks.window.inputBoxCalls.length, "input box should not be used").to.equal(0);
  });

  it("falls back to input boxes when createWebviewPanel is unavailable", async () => {
    const dir = makeConnectorDir(tmp, {
      name: "alpha", version: "1",
      operations: [{ operation: "ping", parameters: [{ name: "host", type: "text" }] }],
    });
    const ctx = makeCtx(tmp);
    ctx.store.upsert({ name: "alpha", version: "1", path: dir });

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const original = vscode.window.createWebviewPanel;
    // Simulate an environment where webview API isn't a function.
    (vscode.window as unknown as { createWebviewPanel: unknown }).createWebviewPanel = undefined;

    try {
      // Cancel the input box (returns undefined) — short-circuits before Python.
      vscode._mocks.window.showInputBox.queue.push(undefined);
      await runOperation(ctx, { connectorName: "alpha", operationName: "ping" }, false);

      expect(vscode._mocks.window.webviewPanels.length).to.equal(0);
      expect(vscode._mocks.window.inputBoxCalls.length).to.be.greaterThan(0);
    } finally {
      (vscode.window as unknown as { createWebviewPanel: unknown }).createWebviewPanel = original;
    }
  });
});
