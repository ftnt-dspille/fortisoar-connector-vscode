import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import { VenvManager, findBundledWheel, venvPython } from "../../src/python/venv";
import { makeTmpDir, rmrf } from "../helpers";

describe("Venv — venvPython", () => {
  it("returns platform-appropriate path", () => {
    const root = "/tmp/v";
    const got = venvPython(root);
    if (process.platform === "win32") {
      expect(got).to.equal(path.join(root, "Scripts", "python.exe"));
    } else {
      expect(got).to.equal(path.join(root, "bin", "python"));
    }
  });

  it("handles roots with spaces and non-ASCII characters", () => {
    const root = "/tmp/My Connectors/コネクタ";
    const got = venvPython(root);
    // path.join preserves the segments; spawn is called with this as a single
    // argv element so no shell quoting issues.
    expect(got.startsWith(root)).to.equal(true);
    expect(got.endsWith(process.platform === "win32" ? "python.exe" : "python")).to.equal(true);
  });
});

describe("Venv — findBundledWheel", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); fs.mkdirSync(path.join(tmp, "resources", "wheels"), { recursive: true }); });
  afterEach(() => rmrf(tmp));

  it("throws when no wheels are present", () => {
    expect(() => findBundledWheel(tmp)).to.throw(/No bundled wheel/);
  });

  it("picks the highest-versioned wheel", () => {
    const dir = path.join(tmp, "resources", "wheels");
    fs.writeFileSync(path.join(dir, "fortisoar_connector_engine-3.0.0.1-py3-none-any.whl"), "");
    fs.writeFileSync(path.join(dir, "fortisoar_connector_engine-4.0.0.1-py3-none-any.whl"), "");
    fs.writeFileSync(path.join(dir, "irrelevant.txt"), "");
    const got = findBundledWheel(tmp);
    expect(path.basename(got)).to.equal("fortisoar_connector_engine-4.0.0.1-py3-none-any.whl");
  });
});

describe("Venv — reset", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  function makeManager() {
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const output = vscode.window.createOutputChannel("FortiSOAR") as unknown as import("vscode").OutputChannel;
    const ctx = {
      extensionPath: tmp,
      globalStorageUri: { fsPath: tmp },
      subscriptions: [],
    } as unknown as import("vscode").ExtensionContext;
    return new VenvManager(ctx, output);
  }

  it("removes an existing venv directory", async () => {
    const venvDir = path.join(tmp, "fortisoar-venv");
    fs.mkdirSync(path.join(venvDir, "bin"), { recursive: true });
    fs.writeFileSync(path.join(venvDir, "bin", "python"), "");
    const v = makeManager();
    await v.reset();
    expect(fs.existsSync(venvDir)).to.equal(false);
  });

  it("is a no-op when the venv doesn't exist", async () => {
    const v = makeManager();
    await v.reset();
    // No throw is the assertion.
    expect(fs.existsSync(path.join(tmp, "fortisoar-venv"))).to.equal(false);
  });
});
