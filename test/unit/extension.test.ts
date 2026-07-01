import { expect } from "chai";
import * as path from "path";
import { activate } from "../../src/extension";
import {
  makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock, makeConnectorDir,
} from "../helpers";

function fakeContext(extensionPath: string, globalStorage: string) {
  const mem = new Map<string, string>();
  return {
    subscriptions: [] as Array<{ dispose: () => void }>,
    extensionPath,
    globalStorageUri: { fsPath: globalStorage },
    secrets: {
      get: async (k: string) => mem.get(k),
      store: async (k: string, v: string) => { mem.set(k, v); },
      delete: async (k: string) => { mem.delete(k); },
      onDidChange: () => ({ dispose: () => undefined }),
    },
  } as unknown as Parameters<typeof activate>[0];
}

describe("Extension activation (unit)", () => {
  let tmp: string;

  beforeEach(() => {
    resetVscodeMock();
    tmp = makeTmpDir();
    setWorkspaceRoot(tmp);
  });
  afterEach(() => rmrf(tmp));

  it("registers every contributed command", () => {
    const ctx = fakeContext(tmp, path.join(tmp, "global"));
    activate(ctx);

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const names = Array.from(vscode._mocks.commands.registered.keys());
    for (const cmd of [
      "fortisoar.refreshTree",
      "fortisoar.importFromFolder",
      "fortisoar.importFromTarball",
      "fortisoar.runOperation",
      "fortisoar.debugOperation",
      "fortisoar.runLast",
      "fortisoar.exportTarball",
      "fortisoar.newVersion",
      "fortisoar.removeConnector",
      "fortisoar.revealInOS",
      "fortisoar.checkHealth",
    ]) {
      expect(names, `missing ${cmd}`).to.include(cmd);
    }
  });

  it("revealInOS forwards to revealFileInOS with the connector's Uri", async () => {
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1.0.0" });
    activate(fakeContext(tmp, path.join(tmp, "global")));

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    // Seed store via importFromFolder command
    await vscode._mocks.commands.registered.get("fortisoar.importFromFolder")!.call(null);
    // Manually upsert via store-backed import (simpler): use the registered handler with a spy alternative —
    // here the importFromFolder handler shows a folder dialog; queue the response.
    // Reset and re-run properly:
    resetVscodeMock();
    setWorkspaceRoot(tmp);
    const ctx2 = fakeContext(tmp, path.join(tmp, "global"));
    activate(ctx2);
    vscode._mocks.window.showOpenDialog.queue.push([{ fsPath: dir }]);
    await vscode._mocks.commands.registered.get("fortisoar.importFromFolder")!.call(null);

    await vscode._mocks.commands.registered.get("fortisoar.revealInOS")!.call(null, { connectorName: "alpha" });
    const call = vscode._mocks.commands.executed.find((c) => c.name === "revealFileInOS");
    expect(call, "revealFileInOS not executed").to.exist;
    expect((call!.args[0] as { fsPath: string }).fsPath).to.equal(dir);
  });

  it("revealInOS is a no-op for unknown connectors", async () => {
    activate(fakeContext(tmp, path.join(tmp, "global")));
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    await vscode._mocks.commands.registered.get("fortisoar.revealInOS")!.call(null, { connectorName: "ghost" });
    expect(vscode._mocks.commands.executed.find((c) => c.name === "revealFileInOS")).to.equal(undefined);
  });
});
