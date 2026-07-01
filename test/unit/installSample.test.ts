import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import { installSample, installSampleCommand, SAMPLES } from "../../src/commands/installSample";
import { Store } from "../../src/store";
import { makeTmpDir, rmrf, resetVscodeMock, setWorkspaceRoot } from "../helpers";

const EXTENSION_PATH = path.resolve(__dirname, "..", "..", "..");

describe("installSample — bundled sample sources", () => {
  it("ships both samples on disk", () => {
    for (const s of SAMPLES) {
      const dir = path.join(EXTENSION_PATH, "resources", "sample-connectors", s.source);
      expect(fs.existsSync(dir), s.id).to.equal(true);
      expect(fs.existsSync(path.join(dir, "info.json")), `${s.id}/info.json`).to.equal(true);
      expect(fs.existsSync(path.join(dir, "connector.py")), `${s.id}/connector.py`).to.equal(true);
      expect(fs.existsSync(path.join(dir, "operations.py")), `${s.id}/operations.py`).to.equal(true);
    }
  });

  it("hello-world sample has no required configuration", () => {
    const info = JSON.parse(
      fs.readFileSync(
        path.join(EXTENSION_PATH, "resources", "sample-connectors", "hello-world", "info.json"),
        "utf8",
      ),
    );
    // Hello World only declares default_greeting which has a baked-in value;
    // it's required but pre-filled, so the user can run it without configuring.
    expect(info.name).to.equal("hello-world");
    const fields = info.configuration?.fields ?? [];
    for (const f of fields) {
      if (f.required) {
        expect(f.value, `${f.name} should ship with a default value`).to.not.equal(undefined);
      }
    }
  });

  it("dad-joke sample requires server_url with no default value", () => {
    const info = JSON.parse(
      fs.readFileSync(
        path.join(EXTENSION_PATH, "resources", "sample-connectors", "dad-joke", "info.json"),
        "utf8",
      ),
    );
    expect(info.name).to.equal("dad-joke");
    const serverUrl = info.configuration.fields.find(
      (f: { name: string }) => f.name === "server_url",
    );
    expect(serverUrl.required).to.equal(true);
    // The user explicitly wants the URL prompt to be unfilled so they have to
    // configure something — guard against accidentally adding a default.
    expect(serverUrl.value).to.equal(undefined);
  });

  it("dad-joke sample requires user_agent (icanhazdadjoke.com policy)", () => {
    const info = JSON.parse(
      fs.readFileSync(
        path.join(EXTENSION_PATH, "resources", "sample-connectors", "dad-joke", "info.json"),
        "utf8",
      ),
    );
    const ua = info.configuration.fields.find(
      (f: { name: string }) => f.name === "user_agent",
    );
    expect(ua.required).to.equal(true);
  });

  it("dad-joke connector wires three operations through operation_map", () => {
    const ops = fs.readFileSync(
      path.join(EXTENSION_PATH, "resources", "sample-connectors", "dad-joke", "operations.py"),
      "utf8",
    );
    expect(ops).to.match(/def random_joke\(/);
    expect(ops).to.match(/def joke_by_id\(/);
    expect(ops).to.match(/def search_jokes\(/);
    expect(ops).to.match(/def check_health\(/);
    // User-Agent header is non-negotiable for icanhazdadjoke.com.
    expect(ops).to.include("User-Agent");
  });
});

describe("installSample — copy", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("copies the hello-world sample into the target dir", async () => {
    const sample = SAMPLES.find((s) => s.id === "hello-world")!;
    const dest = await installSample(EXTENSION_PATH, sample, tmp);
    expect(dest).to.equal(path.join(tmp, "hello-world"));
    for (const f of ["info.json", "connector.py", "operations.py", "requirements.txt"]) {
      expect(fs.existsSync(path.join(dest, f)), f).to.equal(true);
    }
  });

  it("copies the dad-joke sample into the target dir", async () => {
    const sample = SAMPLES.find((s) => s.id === "dad-joke")!;
    const dest = await installSample(EXTENSION_PATH, sample, tmp);
    expect(dest).to.equal(path.join(tmp, "dad-joke"));
    expect(fs.existsSync(path.join(dest, "info.json"))).to.equal(true);
  });

  it("refuses to overwrite an existing folder", async () => {
    fs.mkdirSync(path.join(tmp, "hello-world"));
    const sample = SAMPLES.find((s) => s.id === "hello-world")!;
    let err: Error | undefined;
    try { await installSample(EXTENSION_PATH, sample, tmp); } catch (e) { err = e as Error; }
    expect(err?.message).to.match(/already exists/);
  });

  it("leaves no .tmp.* dir on success", async () => {
    const sample = SAMPLES.find((s) => s.id === "hello-world")!;
    await installSample(EXTENSION_PATH, sample, tmp);
    const stragglers = fs.readdirSync(tmp).filter((f) => f.includes(".tmp."));
    expect(stragglers).to.deep.equal([]);
  });
});

describe("installSampleCommand — UI cancellation", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  function makeContext() {
    return {
      extensionPath: EXTENSION_PATH,
      subscriptions: [],
    } as unknown as import("vscode").ExtensionContext;
  }

  it("does nothing when no folder is open (no workspace)", async () => {
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    vscode._mocks.workspace.workspaceFolders = undefined;
    const store = new Store(); store.load();
    await installSampleCommand(makeContext(), store);
    expect(store.list()).to.have.length(0);
    expect(vscode._mocks.window.errors.some((e) => /open a folder/i.test(e))).to.equal(true);
  });

  it("does nothing when the user dismisses the sample picker", async () => {
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    vscode._mocks.window.showQuickPick.queue.push(undefined);
    const store = new Store(); store.load();
    await installSampleCommand(makeContext(), store);
    expect(store.list()).to.have.length(0);
    expect(fs.readdirSync(tmp), "no folder copied").to.deep.equal([]);
  });
});
