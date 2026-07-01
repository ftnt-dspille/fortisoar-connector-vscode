import { expect } from "chai";
import { SecretStore, SecretStoreError } from "../../src/secretStore";
import { resetVscodeMock } from "../helpers";

function makeStorage(opts: { failOn?: "get" | "store" | "delete" } = {}) {
  const mem = new Map<string, string>();
  return {
    get: async (k: string) => {
      if (opts.failOn === "get") throw new Error("keychain locked");
      return mem.get(k);
    },
    store: async (k: string, v: string) => {
      if (opts.failOn === "store") throw new Error("keychain locked");
      mem.set(k, v);
    },
    delete: async (k: string) => {
      if (opts.failOn === "delete") throw new Error("keychain locked");
      mem.delete(k);
    },
    onDidChange: () => ({ dispose: () => undefined }),
  } as unknown as import("vscode").SecretStorage;
}

function makeOutput() {
  const lines: string[] = [];
  return {
    output: { appendLine: (s: string) => lines.push(s) } as unknown as import("vscode").OutputChannel,
    lines,
  };
}

describe("SecretStore error handling", () => {
  beforeEach(() => resetVscodeMock());

  it("get returns undefined and warns when keychain throws", async () => {
    const { output, lines } = makeOutput();
    const s = new SecretStore(makeStorage({ failOn: "get" }), output);
    const v = await s.get("c", "password");
    expect(v).to.equal(undefined);
    expect(lines.join("\n")).to.match(/secrets.*get failed/);
  });

  it("set throws SecretStoreError when keychain throws", async () => {
    const { output } = makeOutput();
    const s = new SecretStore(makeStorage({ failOn: "store" }), output);
    let caught: unknown;
    try { await s.set("c", "password", "v"); } catch (e) { caught = e; }
    expect(caught).to.be.instanceOf(SecretStoreError);
  });

  it("delete swallows errors (best-effort cleanup)", async () => {
    const { output } = makeOutput();
    const s = new SecretStore(makeStorage({ failOn: "delete" }), output);
    await s.delete("c", "password"); // must not throw
  });

  it("warns at most once across multiple failures", async () => {
    const { output, lines } = makeOutput();
    const s = new SecretStore(makeStorage({ failOn: "get" }), output);
    await s.get("c", "f1");
    await s.get("c", "f2");
    await s.get("c", "f3");
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    expect(vscode._mocks.window.warnings.length).to.equal(1);
    // Output channel still logs each failure for debugging.
    expect(lines.length).to.equal(3);
  });
});
