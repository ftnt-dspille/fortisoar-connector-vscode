import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import { ConnectorDepsManager, hashRequirements } from "../../src/python/connectorDeps";
import { makeTmpDir, rmrf } from "../helpers";

function fakeContext(globalStorage: string): any {
  return { globalStorageUri: { fsPath: globalStorage } };
}

function fakeOutput(): any {
  return { appendLine: () => undefined, append: () => undefined, show: () => undefined };
}

describe("ConnectorDepsManager", () => {
  let tmp: string;
  let storage: string;
  beforeEach(() => {
    tmp = makeTmpDir();
    storage = makeTmpDir();
  });
  afterEach(() => { rmrf(tmp); rmrf(storage); });

  it("is a no-op when the connector has no requirements.txt", async () => {
    const dir = path.join(tmp, "alpha");
    fs.mkdirSync(dir);
    let installCalled = false;
    const mgr = new ConnectorDepsManager(fakeContext(storage), fakeOutput());
    // No requirements: should resolve without invoking pip. We don't have
    // pip stubbed, so the only way this passes without crashing is the
    // early return path.
    await mgr.ensureInstalled("alpha", dir, "/nonexistent/python");
    expect(installCalled).to.equal(false);
  });

  it("clears the marker when requirements.txt is removed", async () => {
    const dir = path.join(tmp, "alpha");
    fs.mkdirSync(dir);
    const markerDir = path.join(storage, "connector-deps");
    fs.mkdirSync(markerDir, { recursive: true });
    const marker = path.join(markerDir, "alpha.marker");
    fs.writeFileSync(marker, "stale");
    expect(fs.existsSync(marker)).to.equal(true);

    const mgr = new ConnectorDepsManager(fakeContext(storage), fakeOutput());
    await mgr.ensureInstalled("alpha", dir, "/nonexistent/python");
    expect(fs.existsSync(marker)).to.equal(false);
  });

  it("hashRequirements is stable for identical content and changes for different content", () => {
    const a = path.join(tmp, "a.txt");
    const b = path.join(tmp, "b.txt");
    fs.writeFileSync(a, "requests==2.31\n");
    fs.writeFileSync(b, "requests==2.31\n");
    expect(hashRequirements(a)).to.equal(hashRequirements(b));
    fs.writeFileSync(b, "requests==2.32\n");
    expect(hashRequirements(a)).to.not.equal(hashRequirements(b));
  });

  it("invalidate() removes only that connector's marker", () => {
    const markerDir = path.join(storage, "connector-deps");
    fs.mkdirSync(markerDir, { recursive: true });
    fs.writeFileSync(path.join(markerDir, "alpha.marker"), "x");
    fs.writeFileSync(path.join(markerDir, "beta.marker"), "y");

    const mgr = new ConnectorDepsManager(fakeContext(storage), fakeOutput());
    mgr.invalidate("alpha");
    expect(fs.existsSync(path.join(markerDir, "alpha.marker"))).to.equal(false);
    expect(fs.existsSync(path.join(markerDir, "beta.marker"))).to.equal(true);
  });

  it("invalidateAll() drops every marker", () => {
    const markerDir = path.join(storage, "connector-deps");
    fs.mkdirSync(markerDir, { recursive: true });
    fs.writeFileSync(path.join(markerDir, "alpha.marker"), "x");
    fs.writeFileSync(path.join(markerDir, "beta.marker"), "y");

    const mgr = new ConnectorDepsManager(fakeContext(storage), fakeOutput());
    mgr.invalidateAll();
    expect(fs.existsSync(markerDir)).to.equal(false);
  });

  it("handles connector names with spaces and non-ASCII without throwing", async () => {
    const name = "コネクタ alpha";
    const dir = path.join(tmp, "konnektor");
    fs.mkdirSync(dir);
    // No requirements: early-return path; just verifies marker filename
    // assembly with non-ASCII doesn't blow up.
    const mgr = new ConnectorDepsManager(fakeContext(storage), fakeOutput());
    await mgr.ensureInstalled(name, dir, "/nonexistent/python");
    mgr.invalidate(name);
    mgr.invalidateAll();
  });

  it("skips reinstall when the marker matches the current hash", async () => {
    const dir = path.join(tmp, "alpha");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "requirements.txt"), "requests==2.31\n");

    const expectedHash = hashRequirements(path.join(dir, "requirements.txt"));
    const markerDir = path.join(storage, "connector-deps");
    fs.mkdirSync(markerDir, { recursive: true });
    fs.writeFileSync(path.join(markerDir, "alpha.marker"), `req:${expectedHash}`);

    const mgr = new ConnectorDepsManager(fakeContext(storage), fakeOutput());
    // If the marker check works, no pip spawn is attempted, so a bogus
    // python path is fine. If the check is broken, this throws ENOENT.
    await mgr.ensureInstalled("alpha", dir, "/nonexistent/python");
  });
});
