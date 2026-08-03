import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import * as tar from "tar";
import { shouldExclude, collectEntries, bump, copyDir, exportTarball, newVersion } from "../../src/commands/export";
import { Store } from "../../src/store";
import {
  makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock,
  makeConnectorDir, helloWorldTgz, writeFile,
} from "../helpers";

describe("Export -- shouldExclude", () => {
  it("excludes pycache, .git, build, etc.", () => {
    expect(shouldExclude("__pycache__/foo.pyc", false)).to.equal(true);
    expect(shouldExclude(".git/HEAD", false)).to.equal(true);
    expect(shouldExclude("build/foo.tgz", false)).to.equal(true);
    expect(shouldExclude(".idea/x", false)).to.equal(true);
    expect(shouldExclude(".vscode/settings.json", false)).to.equal(true);
  });

  it("excludes local_data.json and DS_Store and *.pyc", () => {
    expect(shouldExclude("local_data.json", false)).to.equal(true);
    expect(shouldExclude(".DS_Store", false)).to.equal(true);
    expect(shouldExclude("foo.pyc", false)).to.equal(true);
    expect(shouldExclude("foo.pyo", false)).to.equal(true);
  });

  it("includes normal connector files", () => {
    expect(shouldExclude("info.json", false)).to.equal(false);
    expect(shouldExclude("operations.py", false)).to.equal(false);
    expect(shouldExclude("connector.py", false)).to.equal(false);
    expect(shouldExclude("requirements.txt", false)).to.equal(false);
  });
});

describe("Export -- bump", () => {
  it("increments the trailing numeric segment", () => {
    expect(bump("1.0.0")).to.equal("1.0.1");
    expect(bump("1.0.0.5")).to.equal("1.0.0.6");
  });
  it("returns input unchanged when last segment is non-numeric", () => {
    expect(bump("1.0.0-beta")).to.equal("1.0.0-beta");
  });
});

describe("Export -- collectEntries", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("walks a connector folder applying exclusions", () => {
    writeFile(path.join(tmp, "info.json"), "{}");
    writeFile(path.join(tmp, "operations.py"), "x=1");
    writeFile(path.join(tmp, "__pycache__", "x.pyc"), "");
    writeFile(path.join(tmp, "build", "old.tgz"), "");
    writeFile(path.join(tmp, ".DS_Store"), "");
    writeFile(path.join(tmp, "subdir", "more.py"), "y=2");
    writeFile(path.join(tmp, "subdir", "__pycache__", "z.pyc"), "");

    const entries = collectEntries(tmp).sort();
    expect(entries).to.deep.equal(["info.json", "operations.py", path.join("subdir", "more.py")]);
  });
});

describe("Export -- copyDir", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("copies recursively, skipping excluded dirs/files", () => {
    const src = path.join(tmp, "src");
    writeFile(path.join(src, "info.json"), "{}");
    writeFile(path.join(src, "__pycache__", "x.pyc"), "");
    writeFile(path.join(src, "local_data.json"), "{}");
    writeFile(path.join(src, "operations.py"), "x");
    const dst = path.join(tmp, "dst");
    copyDir(src, dst);
    expect(fs.existsSync(path.join(dst, "info.json"))).to.equal(true);
    expect(fs.existsSync(path.join(dst, "operations.py"))).to.equal(true);
    expect(fs.existsSync(path.join(dst, "__pycache__"))).to.equal(false);
    expect(fs.existsSync(path.join(dst, "local_data.json"))).to.equal(false);
  });
});

describe("Export -- tgz parity vs hello-world fixture", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("re-exporting the hello-world fixture produces the same file set", async function () {
    const tgz = helloWorldTgz();
    if (!fs.existsSync(tgz)) {
      this.skip();
    }
    // Read original entry list
    const originalEntries: string[] = [];
    await tar.t({
      file: tgz,
      onentry: (e) => {
        if (e.type === "File") {
          originalEntries.push(e.path.replace(/^\.\//, ""));
        }
      },
    });

    // Extract, register, re-export via the extension's export command.
    const extractDir = path.join(tmp, "src");
    fs.mkdirSync(extractDir, { recursive: true });
    await tar.x({ file: tgz, cwd: extractDir });
    // Detect possible top-level wrapper dir
    const topEntries = fs.readdirSync(extractDir);
    let connectorRoot = extractDir;
    if (topEntries.length === 1 && fs.statSync(path.join(extractDir, topEntries[0])).isDirectory()) {
      const inner = path.join(extractDir, topEntries[0]);
      if (fs.existsSync(path.join(inner, "info.json"))) {
        connectorRoot = inner;
      }
    }
    const info = JSON.parse(fs.readFileSync(path.join(connectorRoot, "info.json"), "utf8")) as { name: string; version: string };

    const store = new Store(); store.load();
    store.upsert({ name: info.name, version: info.version, path: connectorRoot });

    const outTgz = path.join(tmp, `${info.name}-${info.version}.tgz`);
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    // Pre-export validation may surface warnings (e.g. icon files declared
    // in info.json but not bundled in the fixture). Queue responses to
    // walk through the QuickPick + "Export Anyway" prompts headlessly.
    vscode._mocks.window.showQuickPick.queue.push(undefined);
    vscode._mocks.window.showWarningMessage.queue.push("Export Anyway");
    vscode._mocks.window.showSaveDialog.queue.push({ fsPath: outTgz });

    await exportTarball(store, info.name);

    const newEntries: string[] = [];
    await tar.t({
      file: outTgz,
      onentry: (e) => {
        if (e.type === "File") {
          newEntries.push(e.path.replace(/^\.\//, ""));
        }
      },
    });

    // Both archives must carry the SAME single top-level directory, named for
    // the connector -- that is what FortiSOAR's importer requires. This test used
    // to normalize the difference away ("new tgz is flat from connectorRoot"),
    // which is exactly how the flat-archive bug shipped.
    const topLevelDirs = (entries: string[]): string[] =>
      [...new Set(entries.map((p) => p.split("/")[0]))].sort();
    expect(topLevelDirs(newEntries), "export must have exactly one top-level dir").to.deep.equal([
      info.name,
    ]);
    expect(topLevelDirs(newEntries)).to.deep.equal(topLevelDirs(originalEntries));

    const stripPrefix = (entries: string[]): string[] =>
      entries
        .map((p) => p.split("/").slice(1).join("/"))
        .filter(Boolean)
        .sort();

    const normalizedOriginal = stripPrefix(originalEntries);
    const normalizedNew = stripPrefix(newEntries);

    // Allow new tar to omit excluded files we strip on re-export. Original *should not* contain them either.
    const excluded = (p: string) =>
      p.includes("__pycache__") || p.endsWith(".pyc") || p.endsWith(".pyo") ||
      p === "local_data.json" || p === ".DS_Store" || p.startsWith(".git/");
    const filteredOriginal = normalizedOriginal.filter((p) => !excluded(p));

    expect(normalizedNew).to.deep.equal(filteredOriginal);
  });
});

describe("Export -- newVersion", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("copies the connector folder and bumps info.json", async () => {
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1.0.0" }, {
      "operations.py": "def x(): pass\n",
    });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    vscode._mocks.window.showInputBox.queue.push("1.0.1");

    await newVersion(store, "alpha");

    const updated = store.find("alpha");
    expect(updated?.version).to.equal("1.0.1");
    expect(fs.existsSync(path.join(updated!.path, "operations.py"))).to.equal(true);
    const info = JSON.parse(fs.readFileSync(path.join(updated!.path, "info.json"), "utf8"));
    expect(info.version).to.equal("1.0.1");
  });
});
