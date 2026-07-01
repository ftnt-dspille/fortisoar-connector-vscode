import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import { GateCanceled, PythonPreflight } from "../../src/python/preflight";
import { makeTmpDir, rmrf, resetVscodeMock } from "../helpers";

function makeOutput() {
  const vscode = require("vscode") as typeof import("../mocks/vscode");
  return vscode.window.createOutputChannel("FortiSOAR") as unknown as import("vscode").OutputChannel;
}

function setConfigPath(p: string | undefined): void {
  const vscode = require("vscode") as typeof import("../mocks/vscode");
  vscode._mocks.workspace.configValues = p === undefined ? {} : { pythonPath: p };
}

describe("PythonPreflight — resolve()", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("throws 'missing' when fortisoar.pythonPath points at a nonexistent file", async () => {
    setConfigPath(path.join(tmp, "no-such-python"));
    const pre = new PythonPreflight(makeOutput());
    let err: Error | undefined;
    try { await pre.resolve(); } catch (e) { err = e as Error; }
    expect(err?.message).to.match(/doesn't exist|cannot be executed/i);
    pre.dispose();
  });

  it("throws 'missing' when configured path exists but is not a working python", async () => {
    const fake = path.join(tmp, "fake-python");
    fs.writeFileSync(fake, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    setConfigPath(fake);
    const pre = new PythonPreflight(makeOutput());
    let err: Error | undefined;
    try { await pre.resolve(); } catch (e) { err = e as Error; }
    expect(err).to.be.instanceOf(Error);
    pre.dispose();
  });

  it("throws 'too-old' when configured python reports < 3.9", async () => {
    if (process.platform === "win32") return; // shell-script shim is unix-only
    const fake = path.join(tmp, "old-python");
    fs.writeFileSync(fake, "#!/bin/sh\necho 'Python 3.7.10'\n", { mode: 0o755 });
    setConfigPath(fake);
    const pre = new PythonPreflight(makeOutput());
    let err: Error | undefined;
    try { await pre.resolve(); } catch (e) { err = e as Error; }
    expect(err?.message).to.match(/3\.9/);
    pre.dispose();
  });

  it("succeeds for a configured python that reports >= 3.9", async () => {
    if (process.platform === "win32") return;
    const fake = path.join(tmp, "new-python");
    fs.writeFileSync(fake, "#!/bin/sh\necho 'Python 3.11.4'\n", { mode: 0o755 });
    setConfigPath(fake);
    const pre = new PythonPreflight(makeOutput());
    const r = await pre.resolve();
    expect(r.python).to.equal(fake);
    expect(r.version).to.equal("3.11.4");
    expect(r.source).to.equal("setting");
    pre.dispose();
  });

  it("caches the resolved interpreter (re-resolve doesn't re-probe)", async () => {
    if (process.platform === "win32") return;
    const fake = path.join(tmp, "py");
    fs.writeFileSync(fake, "#!/bin/sh\necho 'Python 3.10.0'\n", { mode: 0o755 });
    setConfigPath(fake);
    const pre = new PythonPreflight(makeOutput());
    const a = await pre.resolve();
    // Mutate the underlying script to print a too-old version. If the cache is
    // honored, resolve() returns the original result; if not, it would throw.
    fs.writeFileSync(fake, "#!/bin/sh\necho 'Python 2.7.0'\n", { mode: 0o755 });
    const b = await pre.resolve();
    expect(b).to.deep.equal(a);
    pre.dispose();
  });

  it("invalidate() forces re-probe", async () => {
    if (process.platform === "win32") return;
    const fake = path.join(tmp, "py");
    fs.writeFileSync(fake, "#!/bin/sh\necho 'Python 3.10.0'\n", { mode: 0o755 });
    setConfigPath(fake);
    const pre = new PythonPreflight(makeOutput());
    await pre.resolve();
    fs.writeFileSync(fake, "#!/bin/sh\necho 'Python 2.7.0'\n", { mode: 0o755 });
    pre.invalidate();
    let err: Error | undefined;
    try { await pre.resolve(); } catch (e) { err = e as Error; }
    expect(err?.message).to.match(/3\.9/);
    pre.dispose();
  });
});

describe("PythonPreflight — ensure()", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("throws GateCanceled when the user dismisses the failure modal", async () => {
    setConfigPath(path.join(tmp, "no-such-python"));
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    // Modal returns undefined → user dismissed.
    vscode._mocks.window.showErrorMessage.queue.push(undefined);
    const pre = new PythonPreflight(makeOutput());
    let err: Error | undefined;
    try { await pre.ensure(); } catch (e) { err = e as Error; }
    expect(err).to.be.instanceOf(GateCanceled);
    pre.dispose();
  });

  it("returns the resolved interpreter on the happy path without prompting", async () => {
    if (process.platform === "win32") return;
    const fake = path.join(tmp, "py");
    fs.writeFileSync(fake, "#!/bin/sh\necho 'Python 3.12.0'\n", { mode: 0o755 });
    setConfigPath(fake);
    const pre = new PythonPreflight(makeOutput());
    const r = await pre.ensure();
    expect(r.python).to.equal(fake);
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    expect(vscode._mocks.window.errors).to.deep.equal([]);
    pre.dispose();
  });
});
