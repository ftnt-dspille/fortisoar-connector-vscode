// Golden path -- the Day-3 workshop build, executed end to end.
//
// This walks the exact sequence a workshop attendee follows when they build the
// Dad Jokes connector with this extension:
//
//   New Connector → edit info.json config → API helper → health check →
//   3 operations via Add Operation → run each one → Run Tests (Mocked) → Export
//
// Every stage asserts the artifact it is supposed to produce. Stages that the
// workshop describes but the extension does differently are asserted against
// what the extension ACTUALLY does, with a comment naming the divergence -- the
// docs are the thing that has to move, and the assertion is what pins it.
//
// Requires network: the connector talks to https://icanhazdadjoke.com, and the
// managed venv pip-installs requests + debugpy on first run.

import { spawnSync } from "child_process";
import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import * as sinon from "sinon";
import * as vscode from "vscode";

const CONNECTOR = "dad-jokes";
const DISPLAY = "Dad Jokes";
const DESCRIPTION = "Fetches dad jokes from the icanhazdadjoke.com API.";
const SERVER_URL = "https://icanhazdadjoke.com";
const USER_AGENT = "FortiSOAR Dad Jokes Connector (workshop)";

const workspace = process.env.FORTISOAR_ITEST_WORKSPACE;
const localDataPath = workspace ? path.join(workspace, ".fortisoar", "local_data.json") : undefined;

function connectorPath(): string {
  return path.join(workspace!, CONNECTOR);
}

function readInfo(): {
  name: string;
  label?: string;
  version: string;
  description?: string;
  configuration?: { fields?: Array<Record<string, unknown>> };
  operations?: Array<{ operation: string; title?: string; parameters?: Array<Record<string, unknown>> }>;
} {
  return JSON.parse(fs.readFileSync(path.join(connectorPath(), "info.json"), "utf8"));
}

function writeInfo(info: unknown): void {
  fs.writeFileSync(path.join(connectorPath(), "info.json"), JSON.stringify(info, null, 2) + "\n");
}

function readOps(): string {
  return fs.readFileSync(path.join(connectorPath(), "operations.py"), "utf8");
}

function writeOps(text: string): void {
  fs.writeFileSync(path.join(connectorPath(), "operations.py"), text);
}

function readLocalData(): { connectors: Array<{ name: string; path: string; config?: Record<string, unknown> }> } {
  return JSON.parse(fs.readFileSync(localDataPath!, "utf8"));
}

async function activateExtension(): Promise<void> {
  const ext = vscode.extensions.getExtension("fortisoar.fortisoar-connector");
  expect(ext, "extension manifest not loaded").to.exist;
  if (!ext!.isActive) await ext!.activate();
}

// Same shape as extension.itest's helper, plus a record of everything the
// extension posts back to the webview -- that's how we read the configure
// form's Test Connection / Save result, which is otherwise UI-only.
function fakeWebviewPanel(): {
  panel: vscode.WebviewPanel;
  fire: (msg: unknown) => void;
  posted: unknown[];
  dispose: () => void;
} {
  const messageListeners: Array<(m: unknown) => void> = [];
  const disposeListeners: Array<() => void> = [];
  const posted: unknown[] = [];
  const webview = {
    html: "",
    cspSource: "",
    options: {},
    asWebviewUri: (u: vscode.Uri) => u,
    onDidReceiveMessage: (cb: (m: unknown) => void) => {
      messageListeners.push(cb);
      return { dispose: () => undefined };
    },
    postMessage: async (m: unknown) => {
      posted.push(m);
      return true;
    },
  } as unknown as vscode.Webview;
  const panel: vscode.WebviewPanel = {
    webview,
    title: "test",
    viewType: "test",
    visible: true,
    active: true,
    viewColumn: vscode.ViewColumn.Active,
    options: { retainContextWhenHidden: false, enableFindWidget: false },
    onDidDispose: (cb: () => void) => {
      disposeListeners.push(cb);
      return { dispose: () => undefined };
    },
    onDidChangeViewState: () => ({ dispose: () => undefined }),
    reveal: () => undefined,
    dispose: () => disposeListeners.forEach((d) => d()),
  } as unknown as vscode.WebviewPanel;
  return {
    panel,
    fire: (m) => messageListeners.forEach((l) => l(m)),
    posted,
    dispose: () => disposeListeners.forEach((d) => d()),
  };
}

// ── Workshop source snippets ────────────────────────────────────────────────
// Copied from content/04-create-connector/ in the workshop repo. When a page
// changes, change these -- a divergence here means the docs and the shipped
// flow have drifted apart.

// 02-add-configuration §3 "Verify in info.json"
const CONFIG_FIELDS = [
  {
    title: "Server URL",
    type: "text",
    name: "server_url",
    required: true,
    editable: true,
    visible: true,
    value: SERVER_URL,
    tooltip: "Base URL of the Dad Joke API. Do not include a trailing slash.",
  },
  {
    title: "User-Agent",
    type: "text",
    name: "user_agent",
    required: true,
    editable: true,
    visible: true,
    value: USER_AGENT,
    tooltip:
      "Custom User-Agent header sent with every request. The API asks all clients to identify themselves.",
  },
];

// 02-add-configuration §4 "Build the API helper function" + §6 health check.
// The VSCode tip on that page says to paste this ABOVE the operation_map dict
// rather than replacing the file, so that's what we do.
const HELPER_AND_HEALTH = `

def _make_request(config, endpoint="", params=None):
    """Reusable helper for all Dad Joke API calls."""
    url = f"{config['server_url']}{endpoint}"
    headers = {
        "Accept": "application/json",
        "User-Agent": config.get("user_agent", "FortiSOAR Connector")
    }

    try:
        response = requests.get(url, headers=headers, params=params, timeout=30)
        response.raise_for_status()
        return response.json()
    except requests.exceptions.ConnectionError:
        raise ConnectorError(
            f"Cannot connect to {url}. Verify the Server URL in the connector configuration."
        )
    except requests.exceptions.Timeout:
        raise ConnectorError(f"Request to {url} timed out after 30 seconds.")
    except requests.exceptions.HTTPError as e:
        raise ConnectorError(
            f"API error: {e.response.status_code} {e.response.reason}"
        )
    except Exception as e:
        raise ConnectorError(f"Unexpected error: {str(e)}")

`;

// 03-add-operations -- the three handler bodies the attendee types in.
const OPERATION_BODIES: Record<string, string> = {
  get_random_joke: `def get_random_joke(config, params):
    """Fetch a random dad joke."""
    return _make_request(config)
`,
  get_joke_by_id: `def get_joke_by_id(config, params):
    """Fetch a specific joke by its ID."""
    joke_id = params.get("joke_id")
    if not joke_id:
        raise ConnectorError("Joke ID is required.")
    return _make_request(config, endpoint=f"/j/{joke_id}")
`,
  search_jokes: `def search_jokes(config, params):
    """Search for jokes matching a keyword."""
    search_term = params.get("search_term")
    if not search_term:
        raise ConnectorError("Search Term is required.")

    query_params = {"term": search_term}

    limit = params.get("limit")
    if limit:
        query_params["limit"] = limit

    return _make_request(config, endpoint="/search", params=query_params)
`,
};

// Replaces the `def <name>(config, params):` stub Add Operation inserted (body
// runs to the next top-level `def ` or the operation_map header) with the
// workshop's implementation. Mirrors "replace the pass body with…".
function fillOperationBody(text: string, name: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`def ${name}(`));
  expect(start, `stub for ${name} not found in operations.py`).to.be.greaterThan(-1);
  let end = start + 1;
  while (end < lines.length && !/^def /.test(lines[end]) && !/^operation_map\s*=/.test(lines[end])) {
    end++;
  }
  const body = OPERATION_BODIES[name].split("\n");
  return [...lines.slice(0, start), ...body, ...lines.slice(end)].join("\n");
}

describe("Golden path -- Day-3 Dad Jokes build (integration)", function () {
  this.timeout(300000);

  let sandbox: sinon.SinonSandbox;

  before(async function () {
    if (!workspace || !localDataPath) this.skip();
    await activateExtension();
    // Start from a clean slate: a leftover dad-jokes folder from a previous run
    // would make New Connector refuse to scaffold.
    fs.rmSync(connectorPath(), { recursive: true, force: true });
    await vscode.commands.executeCommand("fortisoar.refreshTree");
  });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });
  afterEach(() => sandbox.restore());

  // ── Stage 1 -- New Connector ──────────────────────────────────────────────
  it("New Connector scaffolds and registers dad-jokes with a tests/ folder", async () => {
    const input = sandbox.stub(vscode.window, "showInputBox");
    input.onCall(0).resolves(CONNECTOR);
    input.onCall(1).resolves(DISPLAY);
    input.onCall(2).resolves(DESCRIPTION);

    // The workshop's parameter table lists Display Name / API Name / Version /
    // Description. The wizard never asks for a version (it hardcodes 1.0.0) and
    // does ask for three things the table omits: category, auth template, and
    // starter operations. Answering as the workshop implies = Utilities, no
    // auth, no starter operations (its final info.json has only the three Dad
    // Joke operations).
    const pick = sandbox.stub(vscode.window, "showQuickPick");
    pick.onCall(0).resolves("Utilities" as never);
    pick.onCall(1).resolves({ label: "None", id: "none" } as never);
    pick.onCall(2).resolves([] as never);
    pick.onCall(3).resolves({ label: "Yes -- scaffold tests/ (recommended)", id: "yes" } as never);
    sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);

    await vscode.commands.executeCommand("fortisoar.newConnector");

    const info = readInfo();
    expect(info.name).to.equal(CONNECTOR);
    expect(info.label).to.equal(DISPLAY);
    expect(info.version).to.equal("1.0.0");
    expect(info.description).to.equal(DESCRIPTION);

    const registered = readLocalData().connectors.find((c) => c.name === CONNECTOR);
    expect(registered, "dad-jokes not registered in local_data.json").to.exist;
    expect(registered!.path).to.equal(connectorPath());

    for (const f of ["connector.py", "operations.py", "requirements.txt", "__init__.py"]) {
      expect(fs.existsSync(path.join(connectorPath(), f)), `${f} not scaffolded`).to.equal(true);
    }
    // "Scaffold tests? Yes" is documented -- assert the folder is really there.
    expect(fs.existsSync(path.join(connectorPath(), "tests", "conftest.py"))).to.equal(true);
    expect(fs.existsSync(path.join(connectorPath(), "tests", "test_check_health_mock.py"))).to.equal(true);
  });

  // ── Stage 2 -- configuration fields ───────────────────────────────────────
  it("info.json accepts the workshop's two configuration fields", () => {
    const info = readInfo();
    // The scaffold is NOT `"configuration": {}` as page 01 claims -- the auth
    // template already put server_url + verify_ssl there. Replacing wholesale
    // is what page 02 tells the attendee to do.
    info.configuration = { fields: CONFIG_FIELDS };
    writeInfo(info);

    const names = (readInfo().configuration?.fields ?? []).map((f) => f.name);
    expect(names).to.deep.equal(["server_url", "user_agent"]);
  });

  // ── Stage 3 -- API helper + health check ──────────────────────────────────
  it("operations.py takes the _make_request helper without losing operation_map", () => {
    let text = readOps();
    expect(text, "scaffold should ship an operation_map for Add Operation to extend").to.include(
      "operation_map = {",
    );

    // Paste the helper above operation_map, then point check_health at it (the
    // scaffold's check_health uses make_session, which the workshop replaces).
    text = text.replace(/\noperation_map = \{/, `${HELPER_AND_HEALTH}\noperation_map = {`);
    text = text.replace(
      /def check_health\(config\):[\s\S]*?(?=\ndef |\n_make_request|\noperation_map)/,
      `def check_health(config):
    """Health check - fetch a random joke to verify connectivity."""
    result = _make_request(config)
    if result.get("id") and result.get("joke"):
        return True
    raise ConnectorError("Unexpected response from the API. Check the Server URL.")

`,
    );
    writeOps(text);

    const after = readOps();
    expect(after).to.include("def _make_request(config");
    expect(after).to.include("operation_map = {");
    expect(after).to.include('"check_health": check_health,');
  });

  // ── Stage 4 -- Add Operation × 3 ──────────────────────────────────────────
  it("Add Operation appends get_random_joke to info.json and operations.py", async () => {
    const input = sandbox.stub(vscode.window, "showInputBox");
    input.onCall(0).resolves("get_random_joke");
    input.onCall(1).resolves("Get Random Joke");
    input.onCall(2).resolves("Fetches a random dad joke from the API.");
    const pick = sandbox.stub(vscode.window, "showQuickPick");
    pick.onCall(0).resolves({ label: "No parameters", id: "no" } as never);
    sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);

    await vscode.commands.executeCommand("fortisoar.addOperation", { connectorName: CONNECTOR });

    const op = (readInfo().operations ?? []).find((o) => o.operation === "get_random_joke");
    expect(op, "get_random_joke missing from info.json").to.exist;
    expect(op!.title).to.equal("Get Random Joke");
    expect(readOps()).to.include('"get_random_joke": get_random_joke,');

    writeOps(fillOperationBody(readOps(), "get_random_joke"));
    expect(readOps()).to.include("return _make_request(config)");
  });

  it("Add Operation appends get_joke_by_id with its joke_id parameter", async () => {
    const input = sandbox.stub(vscode.window, "showInputBox");
    input.onCall(0).resolves("get_joke_by_id");
    input.onCall(1).resolves("Get Joke by ID");
    input.onCall(2).resolves("Fetches a specific dad joke by its unique ID.");
    input.onCall(3).resolves("joke_id");
    const pick = sandbox.stub(vscode.window, "showQuickPick");
    pick.onCall(0).resolves({ label: "Add a parameter", id: "yes" } as never);
    pick.onCall(1).resolves({ label: "text", id: "text" } as never);
    pick.onCall(2).resolves({ label: "Required", id: "yes" } as never);
    pick.onCall(3).resolves({ label: "Done -- finish operation", id: "no" } as never);
    sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);

    await vscode.commands.executeCommand("fortisoar.addOperation", { connectorName: CONNECTOR });

    const op = (readInfo().operations ?? []).find((o) => o.operation === "get_joke_by_id");
    expect(op, "get_joke_by_id missing from info.json").to.exist;
    expect(op!.parameters).to.have.length(1);
    const p = op!.parameters![0];
    expect(p.name).to.equal("joke_id");
    expect(p.type).to.equal("text");
    expect(p.required).to.equal(true);
    // The command derives the parameter title from the snake_case name and
    // never prompts for a tooltip. The workshop's table promises "Joke ID" and
    // a tooltip; neither is reachable through Add Operation.
    expect(p.title).to.equal("Joke Id");
    expect(p.tooltip, "Add Operation cannot set a parameter tooltip").to.equal(undefined);

    writeOps(fillOperationBody(readOps(), "get_joke_by_id"));
  });

  it("Add Operation appends search_jokes with search_term + limit", async () => {
    const input = sandbox.stub(vscode.window, "showInputBox");
    input.onCall(0).resolves("search_jokes");
    input.onCall(1).resolves("Search Jokes");
    input
      .onCall(2)
      .resolves("Searches for dad jokes matching a keyword. Returns a paginated list of results.");
    input.onCall(3).resolves("search_term");
    input.onCall(4).resolves("limit");
    const pick = sandbox.stub(vscode.window, "showQuickPick");
    pick.onCall(0).resolves({ label: "Add a parameter", id: "yes" } as never);
    pick.onCall(1).resolves({ label: "text", id: "text" } as never);
    pick.onCall(2).resolves({ label: "Required", id: "yes" } as never);
    pick.onCall(3).resolves({ label: "Add another parameter", id: "yes" } as never);
    pick.onCall(4).resolves({ label: "integer", id: "integer" } as never);
    pick.onCall(5).resolves({ label: "Optional", id: "no" } as never);
    pick.onCall(6).resolves({ label: "Done -- finish operation", id: "no" } as never);
    sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);

    await vscode.commands.executeCommand("fortisoar.addOperation", { connectorName: CONNECTOR });

    const op = (readInfo().operations ?? []).find((o) => o.operation === "search_jokes");
    expect(op, "search_jokes missing from info.json").to.exist;
    expect((op!.parameters ?? []).map((p) => p.name)).to.deep.equal(["search_term", "limit"]);
    const limit = op!.parameters![1];
    expect(limit.type).to.equal("integer");
    expect(limit.required).to.equal(false);
    // The workshop's table gives Limit a default value of 20. Add Operation has
    // no default-value prompt, so the field is simply absent.
    expect(limit.value, "Add Operation cannot set a parameter default").to.equal(undefined);

    writeOps(fillOperationBody(readOps(), "search_jokes"));

    // All three declared operations are registered -- this is what pre-export
    // validation checks.
    const ops = readOps();
    for (const name of ["get_random_joke", "get_joke_by_id", "search_jokes"]) {
      expect(ops, `${name} not registered in operation_map`).to.include(`"${name}": ${name},`);
    }
  });

  // ── Stage 5 -- Configure Connector (saves config + runs the health check) ──
  it("Configure Connector saves the config and the health check passes", async () => {
    const fake = fakeWebviewPanel();
    sandbox.stub(vscode.window, "createWebviewPanel").returns(fake.panel);
    setImmediate(() =>
      fake.fire({ type: "submit", params: { server_url: SERVER_URL, user_agent: USER_AGENT } }),
    );

    // configureConnector's promise only settles on cancel/dispose, so close the
    // form once the save result has come back.
    const saved = new Promise<void>((resolve) => {
      const poll = setInterval(() => {
        if (fake.posted.some((m) => (m as { type?: string }).type === "saveResult")) {
          clearInterval(poll);
          fake.dispose();
          resolve();
        }
      }, 250);
      setTimeout(() => {
        clearInterval(poll);
        fake.dispose();
        resolve();
      }, 240000);
    });

    await vscode.commands.executeCommand("fortisoar.configureConnector", { connectorName: CONNECTOR });
    await saved;

    const result = fake.posted.find((m) => (m as { type?: string }).type === "saveResult") as
      | { ok: boolean; reason?: string }
      | undefined;
    expect(result, "configure form never reported a save result").to.exist;
    expect(result!.ok, `health check failed on save: ${result!.reason}`).to.equal(true);

    const cfg = readLocalData().connectors.find((c) => c.name === CONNECTOR)?.config;
    expect(cfg).to.deep.equal({ server_url: SERVER_URL, user_agent: USER_AGENT });
  });

  it("Check Health reports a pass against the live API", async () => {
    const info = sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);
    const err = sandbox.stub(vscode.window, "showErrorMessage").resolves(undefined as never);

    await vscode.commands.executeCommand("fortisoar.checkHealth", { connectorName: CONNECTOR });

    expect(err.called, `check health surfaced an error: ${err.firstCall?.args[0]}`).to.equal(false);
    expect(
      info.getCalls().some((c) => String(c.args[0]).includes("health check passed")),
      "no 'health check passed' notification",
    ).to.equal(true);
  });

  // ── Stage 6 -- run each operation for real ────────────────────────────────
  // runOperation streams to the output channel and returns nothing, and the
  // engine swallows connector exceptions (execute_operation prints and exits
  // 0), so neither a return value nor an exit code can tell us whether a joke
  // came back. Instead we capture the engine invocation the extension builds
  // (via the debug config, which is the same argv) and run it directly so the
  // stdout is assertable.
  function engineInvocation(operationName: string, params: Record<string, unknown>) {
    return async (): Promise<{ stdout: string; status: number | null }> => {
      const fake = fakeWebviewPanel();
      const local = sinon.createSandbox();
      local.stub(vscode.window, "createWebviewPanel").returns(fake.panel);
      local.stub(vscode.window, "showWarningMessage").resolves("Run Anyway" as never);
      const start = local.stub(vscode.debug, "startDebugging").resolves(true);
      setImmediate(() => fake.fire({ type: "submit", params, debug: true }));
      try {
        await vscode.commands.executeCommand("fortisoar.debugOperation", {
          connectorName: CONNECTOR,
          operationName,
        });
        expect(start.calledOnce, "startDebugging not invoked").to.equal(true);
        const cfg = start.firstCall.args[1] as vscode.DebugConfiguration;
        const r = spawnSync(cfg.python as string, ["-m", cfg.module as string, ...(cfg.args as string[])], {
          cwd: cfg.cwd as string,
          encoding: "utf8",
        });
        return { stdout: `${r.stdout ?? ""}${r.stderr ?? ""}`, status: r.status };
      } finally {
        local.restore();
      }
    };
  }

  it("Run Operation → get_random_joke returns a joke", async () => {
    // Exercise the real (non-debug) run path once so the command itself is
    // covered, then capture the output through the engine.
    const fake = fakeWebviewPanel();
    sandbox.stub(vscode.window, "createWebviewPanel").returns(fake.panel);
    sandbox.stub(vscode.window, "showWarningMessage").resolves("Run Anyway" as never);
    setImmediate(() => fake.fire({ type: "submit", params: {}, debug: false }));
    await vscode.commands.executeCommand("fortisoar.runOperation", {
      connectorName: CONNECTOR,
      operationName: "get_random_joke",
    });
    sandbox.restore();
    sandbox = sinon.createSandbox();

    const { stdout } = await engineInvocation("get_random_joke", {})();
    expect(stdout, `engine output had no joke:\n${stdout}`).to.match(/"joke":/);
    expect(stdout).to.not.match(/ConnectorError/);
  });

  it("Run Operation → get_joke_by_id returns the requested joke", async () => {
    const { stdout } = await engineInvocation("get_joke_by_id", { joke_id: "R7UfaahVfFd" })();
    expect(stdout, `engine output:\n${stdout}`).to.include("R7UfaahVfFd");
    expect(stdout).to.match(/"joke":/);
  });

  it("Run Operation → get_joke_by_id on an unknown id returns a 404 body, not an HTTP error", async () => {
    const { stdout } = await engineInvocation("get_joke_by_id", { joke_id: "this-id-is-fake" })();
    // icanhazdadjoke answers an unknown id with HTTP *200* carrying
    // {"message": "...not found", "status": 404}. raise_for_status() therefore
    // never fires, so the workshop's promised `API error: 404 Not Found` -- and
    // the whole "Debug an error scenario" walkthrough on page 04 (§3 and §6:
    // response.status_code == 404 → HTTPError → except block → ConnectorError)
    // -- cannot happen as written. Pin the real behaviour here so the docs have
    // to move rather than this assertion.
    expect(stdout, `engine output:\n${stdout}`).to.include('"status": 404');
    expect(stdout).to.include("not found");
    expect(stdout, "the API returned a real HTTP error -- the docs' narrative may now be correct").to.not.include(
      "API error: 404 Not Found",
    );
  });

  it("Run Operation → search_jokes returns matching results", async () => {
    const { stdout } = await engineInvocation("search_jokes", { search_term: "cat", limit: 5 })();
    expect(stdout, `engine output:\n${stdout}`).to.include('"search_term": "cat"');
    expect(stdout).to.match(/"results":/);
  });

  // ── Stage 6b -- Debug Operation, for real ─────────────────────────────────
  // Page 04 §5 tells attendees to break on `search_term = params.get(...)` in
  // search_jokes and then walks a 12-step table of what each F10 shows. The
  // other run tests stub startDebugging; this one starts a real debugpy session
  // against the connector they built and checks the table's claims from the
  // paused frame.
  it("Debug Operation pauses at the documented breakpoint and sees the documented values", async function () {
    this.timeout(120000);
    const fake = fakeWebviewPanel();
    sandbox.stub(vscode.window, "createWebviewPanel").returns(fake.panel);
    sandbox.stub(vscode.window, "showWarningMessage").resolves("Run Anyway" as never);
    setImmediate(() => fake.fire({ type: "submit", params: { search_term: "dog", limit: 3 }, debug: true }));

    const opsPath = path.join(connectorPath(), "operations.py");
    const lines = fs.readFileSync(opsPath, "utf8").split("\n");
    const bpLine = lines.findIndex((l) => l.includes('search_term = params.get("search_term")'));
    expect(bpLine, "the line the workshop tells you to break on is gone").to.be.greaterThan(-1);
    const bp = new vscode.SourceBreakpoint(
      new vscode.Location(vscode.Uri.file(opsPath), new vscode.Position(bpLine, 0)),
      true,
    );
    vscode.debug.addBreakpoints([bp]);

    let paused = false;
    let evaluatedTerm: string | undefined;
    let evaluatedLimit: string | undefined;
    let evalError: unknown;
    let tracker: vscode.Disposable | undefined;

    const done = new Promise<void>((resolve) => {
      tracker = vscode.debug.registerDebugAdapterTrackerFactory("debugpy", {
        createDebugAdapterTracker(session: vscode.DebugSession) {
          if (!session.name.startsWith("FortiSOAR:")) return undefined;
          return {
            async onDidSendMessage(m: {
              type?: string;
              event?: string;
              body?: { reason?: string; threadId?: number };
            }) {
              if (m.type === "event" && m.event === "stopped" && m.body?.reason === "breakpoint") {
                paused = true;
                try {
                  const st = await session.customRequest("stackTrace", {
                    threadId: m.body.threadId,
                    levels: 1,
                  });
                  const frameId = st.stackFrames[0].id;
                  // Table rows 1 and 4: the submitted parameters arrive intact.
                  const term = await session.customRequest("evaluate", {
                    expression: "params.get('search_term')",
                    frameId,
                    context: "watch",
                  });
                  evaluatedTerm = term.result;
                  const lim = await session.customRequest("evaluate", {
                    expression: "params.get('limit')",
                    frameId,
                    context: "watch",
                  });
                  evaluatedLimit = lim.result;
                  await session.customRequest("continue", { threadId: m.body.threadId });
                } catch (e) {
                  evalError = e;
                }
              }
              if (m.type === "event" && m.event === "terminated") resolve();
            },
          };
        },
      });
      setTimeout(resolve, 90000);
    });

    try {
      await vscode.commands.executeCommand("fortisoar.debugOperation", {
        connectorName: CONNECTOR,
        operationName: "search_jokes",
      });
      await done;
    } finally {
      tracker?.dispose();
      vscode.debug.removeBreakpoints([bp]);
      if (vscode.debug.activeDebugSession) {
        await vscode.commands.executeCommand("workbench.action.debug.stop").then(undefined, () => undefined);
      }
    }

    if (evalError) throw evalError;
    expect(paused, "debugger never paused at the documented line in search_jokes").to.equal(true);
    expect(evaluatedTerm, "step 1 of the docs' table: search_term should be 'dog'").to.match(/dog/);
    expect(evaluatedLimit, "step 4 of the docs' table: limit should be 3").to.match(/3/);
  });

  // ── Stage 7 -- Run Tests (Mocked) ─────────────────────────────────────────
  it("Run Tests (Mocked) goes green", async () => {
    // The scaffolded mock fakes `{"ok": True}`, which no real check_health can
    // accept -- Dad Jokes' asks for id + joke. Adapting the fixture to the
    // connector's own contract is a step the workshop does not currently
    // document; page 04 §8 implies Run Tests (Mocked) is green out of the box.
    const mockPath = path.join(connectorPath(), "tests", "test_check_health_mock.py");
    const mock = fs.readFileSync(mockPath, "utf8");
    expect(mock, "scaffolded mock no longer fakes {'ok': True}").to.include('json={"ok": True},');
    fs.writeFileSync(
      mockPath,
      mock.replace('json={"ok": True},', 'json={"id": "abc123", "joke": "A mocked joke.", "status": 200},'),
    );

    const info = sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);
    const warn = sandbox.stub(vscode.window, "showWarningMessage").resolves(undefined as never);
    const err = sandbox.stub(vscode.window, "showErrorMessage").resolves(undefined as never);

    await vscode.commands.executeCommand("fortisoar.runTestsMocked", { connectorName: CONNECTOR });

    const failure = err.firstCall?.args[0] ?? warn.firstCall?.args[0];
    expect(
      info.getCalls().some((c) => String(c.args[0]).includes("tests passed")),
      `mocked tests did not pass: ${failure ?? "no notification at all"}`,
    ).to.equal(true);
  });

  // ── Stage 8 -- Export ─────────────────────────────────────────────────────
  it("Export writes a tarball after pre-export validation", async () => {
    const outFile = path.join(workspace!, `${CONNECTOR}-1.0.0.tgz`);
    fs.rmSync(outFile, { force: true });

    // The scaffold declares icon_small_name / icon_large_name but ships no icon
    // files, so validation returns two warnings and opens a QuickPick before
    // the save dialog. Leaving it unstubbed hangs the export.
    sandbox.stub(vscode.window, "showQuickPick").resolves(undefined as never);
    sandbox.stub(vscode.window, "showWarningMessage").resolves("Export Anyway" as never);
    sandbox.stub(vscode.window, "showSaveDialog").resolves(vscode.Uri.file(outFile));
    sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);

    await vscode.commands.executeCommand("fortisoar.exportTarball", { connectorName: CONNECTOR });

    expect(fs.existsSync(outFile), "export produced no tarball").to.equal(true);
    expect(fs.statSync(outFile).size).to.be.greaterThan(0);

    // The workshop's last claim is that this .tgz "can be uploaded directly to
    // FortiSOAR under Content Hub → Connectors → Import". The importer requires
    // exactly ONE top-level directory named for the connector; a flat archive
    // is rejected -- live-verified on 8.0.0, and with a misleading error at that
    // ("Connector with same name is already active", for a name the appliance
    // has never seen). Assert the shape here so the payoff step stays true.
    const tar = await import("tar");
    const entries: string[] = [];
    await tar.t({
      file: outFile,
      onentry: (e) => {
        if (e.type === "File") entries.push(String(e.path).replace(/^\.\//, ""));
      },
    });
    expect(entries.length, "tarball has no files").to.be.greaterThan(0);
    const topLevel = [...new Set(entries.map((p) => p.split("/")[0]))];
    expect(topLevel, "FortiSOAR needs exactly one top-level dir named for the connector").to.deep.equal([
      CONNECTOR,
    ]);
    for (const required of ["info.json", "connector.py", "operations.py", "requirements.txt"]) {
      expect(entries, `tarball is missing ${required}`).to.include(`${CONNECTOR}/${required}`);
    }
    // Build output and caches must not ride along.
    expect(entries.some((p) => p.includes("__pycache__") || p.startsWith(`${CONNECTOR}/build/`))).to.equal(
      false,
    );
  });
});
