/**
 * Test Connection wiring in the configure webview:
 * - "test" message → tester invoked with merged values → "testResult" posted back
 * - tester throwing → testResult.ok=false with the error message
 * - blank password fields fall back to the saved secret value
 * - "test" does not persist values
 */
import { expect } from "chai";
import * as path from "path";
import { configureConnector } from "../../src/commands/config";
import { Store } from "../../src/store";
import { SecretStore } from "../../src/secretStore";
import { makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock, makeConnectorDir } from "../helpers";

interface Panel {
  webview: {
    onDidReceiveMessage: (cb: (msg: unknown) => void) => { dispose: () => void };
    _emit: (msg: unknown) => void;
    postedMessages: unknown[];
  };
  dispose: () => void;
}

function setupConnector(tmp: string) {
  return makeConnectorDir(tmp, {
    name: "alpha",
    version: "1.0",
    label: "Alpha",
    operations: [],
    configuration: {
      fields: [
        { name: "url", title: "URL", type: "text", required: true },
        { name: "token", title: "Token", type: "password", required: true },
      ],
    },
  });
}

function makeSecrets() {
  const m = new Map<string, string>();
  return {
    secrets: new SecretStore({
      get: async (k: string) => m.get(k),
      store: async (k: string, v: string) => { m.set(k, v); },
      delete: async (k: string) => { m.delete(k); },
      onDidChange: (() => ({ dispose: () => undefined })),
    } as unknown as import("vscode").SecretStorage),
    raw: m,
  };
}

describe("Test Connection — webview wiring", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("invokes tester with form values and posts back testResult.ok=true", async () => {
    const dir = setupConnector(tmp);
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0", path: dir });
    const { secrets } = makeSecrets();

    const testCalls: Record<string, unknown>[] = [];
    const tester = () => async (values: Record<string, unknown>) => {
      testCalls.push(values);
      return { ok: true };
    };

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    // Drive the webview: emit test, then cancel to resolve the promise.
    setImmediate(async () => {
      const panel = vscode._mocks.window.webviewPanels[0] as unknown as Panel;
      panel.webview._emit({
        type: "test",
        params: { url: "https://example.com", token: "abc" },
      });
      // Wait a tick for async tester to resolve and postMessage to land.
      await new Promise((r) => setImmediate(r));
      panel.webview._emit({ type: "cancel" });
    });

    await configureConnector(store, secrets, "alpha", tester);

    expect(testCalls).to.have.length(1);
    expect(testCalls[0]).to.deep.equal({ url: "https://example.com", token: "abc" });
    const panel = vscode._mocks.window.webviewPanels[0] as unknown as Panel;
    const result = panel.webview.postedMessages.find(
      (m) => (m as { type?: string }).type === "testResult",
    ) as { ok: boolean };
    expect(result?.ok).to.equal(true);
    // Test must not persist values.
    expect(store.getConfig("alpha")).to.equal(undefined);
  });

  it("posts testResult.ok=false with reason when tester returns failure", async () => {
    const dir = setupConnector(tmp);
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0", path: dir });
    const { secrets } = makeSecrets();
    const tester = () => async () => ({ ok: false, reason: "auth failed" });

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    setImmediate(async () => {
      const panel = vscode._mocks.window.webviewPanels[0] as unknown as Panel;
      panel.webview._emit({ type: "test", params: { url: "x", token: "y" } });
      await new Promise((r) => setImmediate(r));
      panel.webview._emit({ type: "cancel" });
    });

    await configureConnector(store, secrets, "alpha", tester);

    const panel = vscode._mocks.window.webviewPanels[0] as unknown as Panel;
    const result = panel.webview.postedMessages.find(
      (m) => (m as { type?: string }).type === "testResult",
    ) as { ok: boolean; reason?: string };
    expect(result?.ok).to.equal(false);
    expect(result?.reason).to.equal("auth failed");
  });

  it("captures tester exceptions and posts ok=false with the error message", async () => {
    const dir = setupConnector(tmp);
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0", path: dir });
    const { secrets } = makeSecrets();
    const tester = () => async () => { throw new Error("network down"); };

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    setImmediate(async () => {
      const panel = vscode._mocks.window.webviewPanels[0] as unknown as Panel;
      panel.webview._emit({ type: "test", params: { url: "x", token: "y" } });
      await new Promise((r) => setImmediate(r));
      panel.webview._emit({ type: "cancel" });
    });

    await configureConnector(store, secrets, "alpha", tester);

    const panel = vscode._mocks.window.webviewPanels[0] as unknown as Panel;
    const result = panel.webview.postedMessages.find(
      (m) => (m as { type?: string }).type === "testResult",
    ) as { ok: boolean; reason?: string };
    expect(result?.ok).to.equal(false);
    expect(result?.reason).to.equal("network down");
  });

  it("merges saved secrets into blank password fields before calling tester", async () => {
    const dir = setupConnector(tmp);
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0", path: dir });
    const { secrets, raw } = makeSecrets();
    // Pre-seed a saved token. Form will leave it blank → tester should still
    // receive the saved value.
    raw.set("fortisoar:secret:alpha:default:token", "saved-token");

    const seenValues: Record<string, unknown>[] = [];
    const tester = () => async (values: Record<string, unknown>) => {
      seenValues.push(values);
      return { ok: true };
    };

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    setImmediate(async () => {
      const panel = vscode._mocks.window.webviewPanels[0] as unknown as Panel;
      panel.webview._emit({
        type: "test",
        params: { url: "https://example.com" }, // token deliberately omitted
      });
      await new Promise((r) => setImmediate(r));
      panel.webview._emit({ type: "cancel" });
    });

    await configureConnector(store, secrets, "alpha", tester);

    expect(seenValues[0]?.token).to.equal("saved-token");
  });

  it("renderForm emits the Test button only when supportsTestConnection is true", () => {
    // Cheap render-shape assertion to catch accidental removal of the button
    // in config mode.
    const { renderForm } = require("../../src/commands/runForm");
    const html = renderForm({
      title: "x", params: [], prefill: undefined, mode: "config", supportsTestConnection: true,
    });
    expect(html).to.match(/id="test"[^>]*>Test Connection</);
    const html2 = renderForm({
      title: "x", params: [], prefill: undefined, mode: "config", supportsTestConnection: false,
    });
    expect(html2).to.not.match(/Test Connection</);
  });
});

// Suppress unused import warning if the helper happens to be unreferenced
// after a refactor.
void path;
