import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import { Store } from "../../src/store";
import { makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock, readJson } from "../helpers";

describe("Store", () => {
  let tmp: string;

  beforeEach(() => {
    resetVscodeMock();
    tmp = makeTmpDir();
    setWorkspaceRoot(tmp);
  });
  afterEach(() => rmrf(tmp));

  it("starts empty when no file exists", () => {
    const s = new Store();
    s.load();
    expect(s.list()).to.deep.equal([]);
  });

  it("upsert writes local_data.json under .fortisoar/", () => {
    const s = new Store();
    s.load();
    s.upsert({ name: "alpha", version: "1.0.0", path: "/x/alpha" });

    const written = path.join(tmp, ".fortisoar", "local_data.json");
    expect(fs.existsSync(written)).to.equal(true);
    expect(readJson<{ connectors: unknown[] }>(written).connectors).to.have.length(1);
  });

  it("upsert merges by name (not duplicate)", () => {
    const s = new Store();
    s.load();
    s.upsert({ name: "alpha", version: "1.0.0", path: "/x/alpha" });
    s.upsert({ name: "alpha", version: "1.0.1", path: "/x/alpha" });
    expect(s.list()).to.have.length(1);
    expect(s.find("alpha")?.version).to.equal("1.0.1");
  });

  it("findByPath normalizes", () => {
    const s = new Store();
    s.load();
    s.upsert({ name: "alpha", version: "1.0.0", path: "/x/alpha" });
    expect(s.findByPath("/x/alpha/")?.name).to.equal("alpha");
    expect(s.findByPath("/x/alpha/.")?.name).to.equal("alpha");
    expect(s.findByPath("/x/beta")).to.equal(undefined);
  });

  it("remove deletes by name", () => {
    const s = new Store();
    s.load();
    s.upsert({ name: "alpha", version: "1.0.0", path: "/x/alpha" });
    s.upsert({ name: "beta", version: "1.0.0", path: "/x/beta" });
    s.remove("alpha");
    expect(s.list().map((c) => c.name)).to.deep.equal(["beta"]);
  });

  it("recordRun stores per-operation params and lastRunOperation", () => {
    const s = new Store();
    s.load();
    s.upsert({ name: "alpha", version: "1.0.0", path: "/x/alpha" });
    s.recordRun("alpha", "ping", { host: "example.com" });
    s.recordRun("alpha", "lookup", { id: 42 });
    expect(s.find("alpha")?.lastRunOperation).to.equal("lookup");
    expect(s.paramsFor("alpha", "ping")).to.deep.equal({ host: "example.com" });
    expect(s.paramsFor("alpha", "lookup")).to.deep.equal({ id: 42 });
    expect(s.paramsFor("alpha", "missing")).to.equal(undefined);
  });

  it("load() reads back persisted state in a fresh instance", () => {
    const s1 = new Store();
    s1.load();
    s1.upsert({ name: "alpha", version: "2.0.0", path: "/x/alpha" });
    s1.recordRun("alpha", "ping", { host: "h" });

    const s2 = new Store();
    s2.load();
    expect(s2.find("alpha")?.version).to.equal("2.0.0");
    expect(s2.paramsFor("alpha", "ping")).to.deep.equal({ host: "h" });
  });

  it("load() recovers gracefully from a corrupt file", () => {
    fs.mkdirSync(path.join(tmp, ".fortisoar"));
    fs.writeFileSync(path.join(tmp, ".fortisoar", "local_data.json"), "{not json");
    const s = new Store();
    s.load();
    expect(s.list()).to.deep.equal([]);
  });

  it("onDidChange fires on save", () => {
    const s = new Store();
    s.load();
    let fired = 0;
    s.onDidChange(() => fired++);
    s.upsert({ name: "a", version: "1", path: "/p" });
    s.remove("a");
    expect(fired).to.be.greaterThanOrEqual(2);
  });

  it("no-op on recordRun for unknown connector", () => {
    const s = new Store();
    s.load();
    s.recordRun("ghost", "x", {}); // should not throw
    expect(s.list()).to.deep.equal([]);
  });

  it("setLastRun / getLastRun roundtrip", () => {
    const s = new Store();
    s.load();
    s.upsert({ name: "alpha", version: "1", path: "/p" });
    s.setLastRun("alpha", "ping");
    const s2 = new Store();
    s2.load();
    expect(s2.getLastRun()).to.deep.equal({ connectorName: "alpha", operationName: "ping" });
  });

  it("auto-creates .fortisoar/.gitignore on first save", () => {
    const s = new Store();
    s.load();
    s.upsert({ name: "alpha", version: "1", path: "/p" });
    expect(fs.existsSync(path.join(tmp, ".fortisoar", ".gitignore"))).to.equal(true);
  });

  it("does not overwrite an existing .gitignore", () => {
    fs.mkdirSync(path.join(tmp, ".fortisoar"), { recursive: true });
    const gi = path.join(tmp, ".fortisoar", ".gitignore");
    fs.writeFileSync(gi, "custom-content");
    const s = new Store();
    s.load();
    s.upsert({ name: "alpha", version: "1", path: "/p" });
    expect(fs.readFileSync(gi, "utf8")).to.equal("custom-content");
  });
});
