import { expect } from "chai";
import { collectParamsViaWebview } from "../../src/commands/runForm";
import { ResolvedTarget } from "../../src/commands/run";
import { resetVscodeMock } from "../helpers";

function target(): ResolvedTarget {
  return {
    connectorPath: "/tmp/x",
    connectorFolderName: "x",
    info: { name: "x", version: "1", operations: [{ operation: "ping" }] },
    operation: { operation: "ping", title: "Ping", parameters: [{ name: "host", type: "text", required: true }] },
  };
}

describe("runForm — collectParamsViaWebview lifecycle", () => {
  beforeEach(() => resetVscodeMock());

  it("resolves with submitted params and disposes the panel", async () => {
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const promise = collectParamsViaWebview(target(), undefined);
    // The panel is created synchronously inside the call; let microtasks flush.
    await new Promise((r) => setImmediate(r));
    const panel = vscode._mocks.window.webviewPanels[0];
    expect(panel, "panel not created").to.exist;
    expect(panel.webview.html).to.match(/<form id="form">/);

    panel.webview._emit({ type: "submit", params: { host: "example.com" } });
    const result = await promise;
    expect(result).to.deep.equal({ params: { host: "example.com" }, debug: false });
    expect(panel._disposed).to.equal(true);
  });

  it("flags debug=true when the Debug button is used", async () => {
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const promise = collectParamsViaWebview(target(), undefined);
    await new Promise((r) => setImmediate(r));
    const panel = vscode._mocks.window.webviewPanels[0];
    panel.webview._emit({ type: "submit", params: { host: "example.com" }, debug: true });
    expect(await promise).to.deep.equal({ params: { host: "example.com" }, debug: true });
  });

  it("resolves with undefined on cancel", async () => {
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const promise = collectParamsViaWebview(target(), undefined);
    await new Promise((r) => setImmediate(r));
    const panel = vscode._mocks.window.webviewPanels[0];
    panel.webview._emit({ type: "cancel" });
    expect(await promise).to.equal(undefined);
    expect(panel._disposed).to.equal(true);
  });

  it("resolves with undefined when the user closes the panel", async () => {
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const promise = collectParamsViaWebview(target(), undefined);
    await new Promise((r) => setImmediate(r));
    const panel = vscode._mocks.window.webviewPanels[0];
    panel.dispose();
    expect(await promise).to.equal(undefined);
  });

  it("ignores duplicate messages after first resolution", async () => {
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const promise = collectParamsViaWebview(target(), undefined);
    await new Promise((r) => setImmediate(r));
    const panel = vscode._mocks.window.webviewPanels[0];
    panel.webview._emit({ type: "submit", params: { host: "first" } });
    panel.webview._emit({ type: "submit", params: { host: "second" } });
    expect(await promise).to.deep.equal({ params: { host: "first" }, debug: false });
  });

  it("passes cspSource and a nonce into the rendered HTML", async () => {
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const promise = collectParamsViaWebview(target(), undefined);
    await new Promise((r) => setImmediate(r));
    const panel = vscode._mocks.window.webviewPanels[0];
    expect(panel.webview.html).to.match(/Content-Security-Policy/);
    expect(panel.webview.html).to.match(/nonce-/);
    panel.webview._emit({ type: "cancel" });
    await promise;
  });
});
