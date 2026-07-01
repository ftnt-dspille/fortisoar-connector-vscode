import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import * as tar from "tar";
import { readInfo, importFromFolder, importFromTarball, autoDiscover } from "../../src/commands/import";
import { Store } from "../../src/store";
import { makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock, makeConnectorDir, helloWorldTgz } from "../helpers";

describe("Import — readInfo", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("throws when info.json is missing", () => {
    expect(() => readInfo(tmp)).to.throw(/info\.json not found/);
  });

  it("throws when name or version are missing", () => {
    fs.writeFileSync(path.join(tmp, "info.json"), JSON.stringify({ name: "x" }));
    expect(() => readInfo(tmp)).to.throw(/missing required fields/);
  });

  it("parses a valid info.json", () => {
    fs.writeFileSync(path.join(tmp, "info.json"), JSON.stringify({ name: "x", version: "1.0.0" }));
    const info = readInfo(tmp);
    expect(info.name).to.equal("x");
    expect(info.version).to.equal("1.0.0");
  });
});

describe("Import — importFromFolder", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("registers a valid connector", async () => {
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1.0.0" });
    const store = new Store(); store.load();
    await importFromFolder(store, dir);
    expect(store.find("alpha")?.path).to.equal(dir);
  });

  it("surfaces an error to the user when info.json is invalid", async () => {
    const dir = path.join(tmp, "broken");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "info.json"), "{}");
    const store = new Store(); store.load();
    await importFromFolder(store, dir);
    expect(store.list()).to.have.length(0);
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    expect(vscode._mocks.window.errors.some((e) => /import failed/.test(e))).to.equal(true);
  });
});

describe("Import — importFromTarball", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("extracts hello-world fixture and registers it", async function () {
    const tgz = helloWorldTgz();
    if (!fs.existsSync(tgz)) {
      this.skip(); // fixture not available in this checkout
    }
    const target = path.join(tmp, "extract-here");
    fs.mkdirSync(target);

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    vscode._mocks.window.showOpenDialog.queue.push([{ fsPath: tgz }]); // pick tgz
    vscode._mocks.window.showOpenDialog.queue.push([{ fsPath: target }]); // pick target dir

    const store = new Store(); store.load();
    await importFromTarball(store);

    expect(store.list()).to.have.length(1);
    const reg = store.list()[0];
    expect(fs.existsSync(path.join(reg.path, "info.json"))).to.equal(true);
  });

  it("unwraps a single-folder tar", async () => {
    // Build our own tarball with a top-level directory.
    const inner = path.join(tmp, "wrapper", "myconn");
    fs.mkdirSync(inner, { recursive: true });
    fs.writeFileSync(path.join(inner, "info.json"), JSON.stringify({ name: "myconn", version: "0.1.0" }));
    const tgz = path.join(tmp, "myconn-0.1.0.tgz");
    await tar.c({ gzip: true, file: tgz, cwd: path.join(tmp, "wrapper") }, ["myconn"]);

    const target = path.join(tmp, "out");
    fs.mkdirSync(target);

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    vscode._mocks.window.showOpenDialog.queue.push([{ fsPath: tgz }]);
    vscode._mocks.window.showOpenDialog.queue.push([{ fsPath: target }]);

    const store = new Store(); store.load();
    await importFromTarball(store);

    expect(store.find("myconn")?.path).to.match(/myconn$/);
  });
});

describe("Import — autoDiscover", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("does nothing when no candidates exist", async () => {
    const store = new Store(); store.load();
    await autoDiscover(store);
    expect(store.list()).to.have.length(0);
  });

  it("offers Import All for unimported candidates", async () => {
    makeConnectorDir(tmp, { name: "a", version: "1.0.0" });
    makeConnectorDir(tmp, { name: "b", version: "1.0.0" });
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    vscode._mocks.window.showInformationMessage.queue.push("Import All");

    const store = new Store(); store.load();
    await autoDiscover(store);
    expect(store.list().map((c) => c.name).sort()).to.deep.equal(["a", "b"]);
  });

  it("skips already-registered connectors", async () => {
    const a = makeConnectorDir(tmp, { name: "a", version: "1.0.0" });
    makeConnectorDir(tmp, { name: "b", version: "1.0.0" });
    const store = new Store(); store.load();
    store.upsert({ name: "a", version: "1.0.0", path: a });

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    vscode._mocks.window.showInformationMessage.queue.push("Import All");

    await autoDiscover(store);
    expect(store.list().map((c) => c.name).sort()).to.deep.equal(["a", "b"]);
  });
});
