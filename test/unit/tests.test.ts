import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import {
  buildConftest,
  buildLiveTest,
  buildMockTest,
  buildPytestIni,
  buildTestsRequirements,
  buildCiWorkflow,
  findTestsDir,
  runTestsCommand,
  scaffoldTests,
} from "../../src/commands/tests";
import { InfoJson } from "../../src/types";
import { Store } from "../../src/store";
import { makeTmpDir, rmrf, resetVscodeMock, setWorkspaceRoot } from "../helpers";
const vscodeMock = require("../mocks/vscode");

function info(overrides: Partial<InfoJson> = {}): InfoJson {
  return {
    name: "acme-firewall",
    label: "Acme Firewall",
    version: "1.0.0",
    configuration: {
      fields: [
        { name: "server_url", title: "Server URL", type: "text", required: true, tooltip: "Base URL." },
        { name: "api_key", title: "API Key", type: "password", required: true },
        { name: "verify_ssl", title: "Verify SSL", type: "checkbox", value: true },
        { name: "port", title: "Port", type: "integer", value: 443 },
      ],
    },
    operations: [{ operation: "check_health", title: "Check Health" }],
    ...overrides,
  };
}

describe("tests -- pure builders", () => {
  it("pytest.ini declares the live marker", () => {
    expect(buildPytestIni()).to.match(/markers\s*=/);
    expect(buildPytestIni()).to.match(/live:/);
  });

  it("pytest requirements.txt includes pytest and responses, no dotenv", () => {
    const r = buildTestsRequirements("pytest");
    expect(r).to.match(/pytest/);
    expect(r).to.match(/responses/);
    expect(r).not.to.match(/dotenv/);
  });

  it("unittest requirements.txt omits pytest and dotenv", () => {
    const r = buildTestsRequirements("unittest");
    expect(r).not.to.match(/^pytest/m);
    expect(r).to.match(/responses/);
    expect(r).not.to.match(/dotenv/);
  });

  it("conftest.py puts the connector folder's PARENT on sys.path and exposes both fixtures", () => {
    const c = buildConftest("acme-firewall", info());
    // The package is imported by folder name, so sys.path must hold the folder's
    // parent. The previous version inserted tests/'s parent -- which is the
    // connector folder itself in the default scaffold layout -- and every
    // scaffolded test died at collection with ModuleNotFoundError.
    expect(c).to.include("sys.path.insert(0, IMPORT_ROOT)");
    expect(c).to.include("os.path.isdir(os.path.join(d, CONNECTOR_FOLDER))");
    expect(c).to.include("CONNECTOR_FOLDER = \"acme-firewall\"");
    expect(c).to.include("def config():");
    expect(c).to.include("def mocked_config():");
    expect(c).not.to.include("dotenv");
    // key-mapping comment shows field → env var
    expect(c).to.include("server_url");
    expect(c).to.include("SERVER_URL");
    // docstring mentions extension injection
    expect(c).to.include("extension");
  });

  it("conftest mocked_config gives stable placeholders, real config reads env", () => {
    const c = buildConftest("acme-firewall", info());
    expect(c).to.include("\"server_url\": \"https://example.test\"");
    expect(c).to.include("os.environ.get(\"SERVER_URL\"");
    // checkbox coerced to bool, integer coerced to int
    expect(c).to.match(/lower\(\) in \("1", "true", "yes"\)/);
    expect(c).to.match(/int\(.*\) if .* else 0/);
  });

  it("mock test imports via importlib using the dashed folder name", () => {
    const t = buildMockTest("acme-firewall");
    expect(t).to.include("from conftest import CONNECTOR_FOLDER");
    expect(t).to.include("importlib.import_module(f\"{CONNECTOR_FOLDER}.operations\")");
    expect(t).to.include("@responses.activate");
  });

  it("live test is gated behind @pytest.mark.live and mentions extension config", () => {
    const t = buildLiveTest("acme-firewall");
    expect(t).to.include("@pytest.mark.live");
    expect(t).to.include("pytest.skip");
    expect(t).to.include("extension");
  });

  it("pytest CI workflow runs only mocked tests", () => {
    const ci = buildCiWorkflow("pytest");
    expect(ci).to.include("pytest -m \"not live\"");
    expect(ci).not.to.include("pytest -m live");
  });

  it("unittest CI workflow uses unittest discover with the mock pattern", () => {
    const ci = buildCiWorkflow("unittest");
    expect(ci).to.include("python -m unittest discover");
    expect(ci).to.include("test_*_mock.py");
    expect(ci).not.to.include("pytest");
  });
});

describe("tests -- scaffoldTests", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = makeTmpDir();
  });
  afterEach(() => rmrf(tmp));

  it("creates the full layout inside the connector folder", () => {
    const connectorPath = path.join(tmp, "acme-firewall");
    fs.mkdirSync(connectorPath);
    const result = scaffoldTests({
      connectorPath,
      connectorFolderName: "acme-firewall",
      info: info(),
      framework: "pytest",
    });
    expect(result.testsDir).to.equal(path.join(connectorPath, "tests"));
    for (const rel of [
      "pytest.ini",
      "requirements.txt",
      ".gitignore",
      "conftest.py",
      "test_check_health_mock.py",
      "test_check_health_live.py",
      "README.md",
    ]) {
      expect(fs.existsSync(path.join(result.testsDir, rel)), rel).to.equal(true);
    }
  });

  it("refuses to overwrite an existing tests/", () => {
    const connectorPath = path.join(tmp, "acme-firewall");
    fs.mkdirSync(path.join(connectorPath, "tests"), { recursive: true });
    let err: Error | undefined;
    try {
      scaffoldTests({ connectorPath, connectorFolderName: "acme-firewall", info: info(), framework: "pytest" });
    } catch (e) {
      err = e as Error;
    }
    expect(err?.message).to.match(/already exists/);
  });

  it("writes CI workflow only when ciWorkspaceRoot is provided and missing", () => {
    const connectorPath = path.join(tmp, "acme-firewall");
    fs.mkdirSync(connectorPath);
    const result = scaffoldTests({
      connectorPath,
      connectorFolderName: "acme-firewall",
      info: info(),
      framework: "pytest",
      ciWorkspaceRoot: tmp,
    });
    expect(result.ciWritten).to.equal(path.join(tmp, ".github", "workflows", "tests.yml"));
    expect(fs.existsSync(result.ciWritten!)).to.equal(true);
  });

  it("does not overwrite an existing CI workflow", () => {
    const connectorPath = path.join(tmp, "acme-firewall");
    fs.mkdirSync(connectorPath);
    const ciPath = path.join(tmp, ".github", "workflows", "tests.yml");
    fs.mkdirSync(path.dirname(ciPath), { recursive: true });
    fs.writeFileSync(ciPath, "preexisting");
    const result = scaffoldTests({
      connectorPath,
      connectorFolderName: "acme-firewall",
      info: info(),
      framework: "pytest",
      ciWorkspaceRoot: tmp,
    });
    expect(result.ciWritten).to.equal(undefined);
    expect(fs.readFileSync(ciPath, "utf8")).to.equal("preexisting");
  });

  it("unittest scaffold writes _bootstrap.py instead of conftest/pytest.ini", () => {
    const connectorPath = path.join(tmp, "acme-firewall");
    fs.mkdirSync(connectorPath);
    const result = scaffoldTests({
      connectorPath,
      connectorFolderName: "acme-firewall",
      info: info(),
      framework: "unittest",
    });
    expect(fs.existsSync(path.join(result.testsDir, "_bootstrap.py"))).to.equal(true);
    expect(fs.existsSync(path.join(result.testsDir, "conftest.py"))).to.equal(false);
    expect(fs.existsSync(path.join(result.testsDir, "pytest.ini"))).to.equal(false);
    const mock = fs.readFileSync(path.join(result.testsDir, "test_check_health_mock.py"), "utf8");
    expect(mock).to.include("import unittest");
    expect(mock).to.include("from _bootstrap import");
    const live = fs.readFileSync(path.join(result.testsDir, "test_check_health_live.py"), "utf8");
    expect(live).to.include("@unittest.skipUnless");
    expect(live).to.include("RUN_LIVE");
    const reqs = fs.readFileSync(path.join(result.testsDir, "requirements.txt"), "utf8");
    expect(reqs).not.to.match(/^pytest/m);
  });

  it("leaves no .tests.tmp.* dir on success", () => {
    const connectorPath = path.join(tmp, "acme-firewall");
    fs.mkdirSync(connectorPath);
    scaffoldTests({ connectorPath, connectorFolderName: "acme-firewall", info: info(), framework: "pytest" });
    const stragglers = fs.readdirSync(connectorPath).filter((f) => f.startsWith(".tests.tmp."));
    expect(stragglers).to.deep.equal([]);
  });
});

describe("tests -- runTestsCommand debug", () => {
  let tmp: string;
  beforeEach(() => {
    resetVscodeMock();
    tmp = makeTmpDir();
    setWorkspaceRoot(tmp);
  });
  afterEach(() => rmrf(tmp));

  it("launches a debugpy session for pytest with the right marker", async () => {
    const connectorPath = path.join(tmp, "acme-firewall");
    fs.mkdirSync(connectorPath);
    fs.writeFileSync(path.join(connectorPath, "info.json"), JSON.stringify(info()));
    scaffoldTests({ connectorPath, connectorFolderName: "acme-firewall", info: info(), framework: "pytest" });

    const store = new Store(); store.load();
    store.upsert({ name: "acme-firewall", version: "1.0.0", path: connectorPath });

    // Stub: pretend a venv already exists at a fake path so ensureReady is a no-op.
    const fakePy = "/fake/python";
    const ctx = {
      store,
      secrets: { getAll: async () => ({}) } as any,
      output: { show: () => {}, append: () => {}, appendLine: () => {} } as any,
      preflight: { ensure: async () => ({ python: "/fake/base", version: "3.11", source: "path" }) } as any,
      testVenv: { ensureReady: async () => fakePy } as any,
    };

    await runTestsCommand(ctx, "acme-firewall", "mocked", true);
    const calls = vscodeMock._mocks.debug.startCalls;
    expect(calls).to.have.length(1);
    const cfg = calls[0] as any;
    expect(cfg.type).to.equal("debugpy");
    expect(cfg.module).to.equal("pytest");
    expect(cfg.python).to.equal(fakePy);
    expect(cfg.args).to.deep.equal(["-m", "not live", "-v", path.join(connectorPath, "tests")]);
    expect(cfg.cwd).to.equal(connectorPath);
  });

  it("uses the live marker when mode=live", async () => {
    const connectorPath = path.join(tmp, "acme-firewall");
    fs.mkdirSync(connectorPath);
    scaffoldTests({ connectorPath, connectorFolderName: "acme-firewall", info: info(), framework: "pytest" });

    const store = new Store(); store.load();
    store.upsert({ name: "acme-firewall", version: "1.0.0", path: connectorPath });
    store.setConfig("acme-firewall", { server_url: "https://x" });
    const ctx = {
      store,
      secrets: { getAll: async () => ({}) } as any,
      output: { show: () => {}, append: () => {}, appendLine: () => {} } as any,
      preflight: { ensure: async () => ({ python: "/b", version: "3.11", source: "path" }) } as any,
      testVenv: { ensureReady: async () => "/p" } as any,
    };
    await runTestsCommand(ctx, "acme-firewall", "live", true);
    const cfg = vscodeMock._mocks.debug.startCalls[0] as any;
    expect(cfg.args[1]).to.equal("live");
  });
});

describe("tests -- findTestsDir", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = makeTmpDir();
  });
  afterEach(() => rmrf(tmp));

  it("returns undefined when no tests/ exists", () => {
    const c = path.join(tmp, "acme");
    fs.mkdirSync(c);
    expect(findTestsDir(c)).to.equal(undefined);
  });

  it("prefers in-folder layout (Pattern A)", () => {
    const c = path.join(tmp, "acme");
    fs.mkdirSync(path.join(c, "tests"), { recursive: true });
    fs.writeFileSync(path.join(c, "tests", "pytest.ini"), "[pytest]\n");
    expect(findTestsDir(c)).to.equal(path.join(c, "tests"));
  });

  it("falls back to sibling layout (Pattern B)", () => {
    const c = path.join(tmp, "acme");
    fs.mkdirSync(c);
    const sibling = path.join(tmp, "tests");
    fs.mkdirSync(sibling);
    fs.writeFileSync(path.join(sibling, "conftest.py"), "");
    expect(findTestsDir(c)).to.equal(sibling);
  });

  it("accepts a tests/ folder that has only test_*.py (no pytest.ini/conftest)", () => {
    const c = path.join(tmp, "acme");
    fs.mkdirSync(path.join(c, "tests"), { recursive: true });
    fs.writeFileSync(path.join(c, "tests", "test_thing.py"), "");
    expect(findTestsDir(c)).to.equal(path.join(c, "tests"));
  });
});
