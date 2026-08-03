# Developer Guide

How to build, debug, and test the FortiSOAR Connector VSCode extension.

## Prerequisites

- Node 22+ and npm (`@vscode/test-electron` 3.x requires `node >=22`; CI pins 22)
- VSCode 1.85+
- Python 3.9+ on `PATH` (for actually running connector code; not needed for unit tests)

## First-time setup

```bash
git clone <this-repo>
cd connector-vscode-extension
npm install
npm run compile
```

The bundled `fortisoar_connector_engine-*.whl` lives in
`resources/wheels/`. To refresh it from the PyCharm repo's Gradle build:

```bash
cp ../connector-pycharm-plugin-release.3.0.0/build/python-wheel/fortisoar_connector_engine-*.whl resources/wheels/
```

## Running the extension locally

1. Open this folder in VSCode.
2. Press **F5** (Run → Start Debugging) -- a launch config of "Run Extension"
   loads. An Extension Development Host window opens with the extension
   sideloaded.
3. In the new window, open a folder containing one or more connectors and use
   the **FortiSOAR Connectors** view in the Explorer.

If you don't have a launch config yet, use this `.vscode/launch.json`:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Run Extension",
      "type": "extensionHost",
      "request": "launch",
      "runtimeExecutable": "${execPath}",
      "args": ["--extensionDevelopmentPath=${workspaceFolder}"],
      "outFiles": ["${workspaceFolder}/out/**/*.js"],
      "preLaunchTask": "npm: compile"
    }
  ]
}
```

`npm run watch` keeps `out/` in sync as you edit.

## Architecture (one-paragraph version)

`src/extension.ts` activates → wires a `Store` (workspace
`.fortisoar/local_data.json`), a `SecretStore` (VSCode `SecretStorage` =
OS keychain), a `ConnectorTreeProvider`, an output channel, and a
`VenvManager`. A background task migrates legacy plaintext password fields
out of `local_data.json` into SecretStorage, runs auto-discover, computes
per-connector config-readiness, then sets `fortisoar.ready` so the tree
swaps from a loading spinner to live content. Commands live under
`src/commands/`. The venv is created lazily at the extension's
`globalStorageUri` on the first run/debug/check-health invocation.
Run/Debug/Check-Health all shell out to `python -m
connectors.scripts.execute_operation` with the arg shape PyCharm uses; debug
routes through `vscode.debug.startDebugging` with a `debugpy` config and
mirrors the session's stdout/stderr into the FortiSOAR channel via a
`DebugAdapterTracker`.

### Module map (what lives where)

| Module | Responsibility |
|---|---|
| `extension.ts` | Activation, DI wiring, command registration, legacy-secret migration, ready-flag handshake |
| `store.ts` | Read/write `<workspace>/.fortisoar/local_data.json`. Holds connector registry, per-op last-run params, last-run pointer, non-secret config values. Auto-creates `.fortisoar/.gitignore`. |
| `secretStore.ts` | Thin wrapper over `vscode.SecretStorage` keyed by `fortisoar:secret:<connector>:<configName>:<field>`. `hasAllRequired` powers tree readiness. |
| `tree.ts` | `ConnectorTreeProvider` + node classes (`ConnectorNode`, `OperationNode`, `ConfigureCallToActionNode`, `MessageNode`). `refreshConfigReady` computes which connectors are fully configured (sync `Set` for `getChildren`); `markReady` flips out of the spinner state. Custom `fortisoar-connector://` URI scheme on items dodges git-decoration coloring. |
| `commands/import.ts` | Import from folder / tarball (single-folder unwrap), `removeConnector` (also wipes secrets), `autoDiscover`. |
| `commands/config.ts` | Configure Connector webview. Splits submission: non-secret → `Store.setConfig`, password → `SecretStore.set`. |
| `commands/run.ts` | `runOperation` (Run/Debug), `runLast`, `checkHealth`. `loadMergedConfig` merges SecretStorage values onto `Store.getConfig` at run time. `--keys-to-mask` populated from `passwordFieldNames`. Debug stdout mirroring lives here (`mirrorDebugStdout`). Check-Health success/failure detection parses the engine's `Result:` block. |
| `commands/runForm.ts` | Webview HTML for both Run and Configure forms (`mode: "run" \| "config"`). Type-aware controls, prefill, JSON validation, CSP + nonce, theme-aware CSS, saved-secret placeholder. `fieldKind` is the canonical type-classification helper used everywhere. |
| `python/venv.ts` | `VenvManager.ensureReady`. Creates a venv at `globalStorageUri/fortisoar-venv`, installs the bundled wheel, marker-file invalidation when the wheel filename changes. |
| `types.ts` | `InfoJson`, `InfoJsonOperation`, `InfoJsonParam`, `RegisteredConnector`, `LocalData`. |

### Key flows

- **Configure → Run**: Configure form submits → `Store.setConfig(non-secrets)` + `SecretStore.set(...)` per password field → `Store.onDidChange` fires → tree calls `refreshConfigReady` → ⚠ badge clears. On Run, `loadMergedConfig` rehydrates the full config and passes it to the engine.
- **Legacy migration**: On every activate, `migrateLegacyPasswordFields` walks every registered connector, finds password-typed fields whose values are still in `local_data.json`, moves them to SecretStorage, and strips them from the JSON. Logs to the FortiSOAR channel. Idempotent.
- **Tree readiness**: `getChildren` is sync (VSCode requires this); the async readiness check writes into a `Set` and fires `onDidChangeTreeData` when done. Until the first refresh resolves, the tree shows a `loading~spin` placeholder so the welcome view doesn't flash.
- **Check Health**: Special-cased operation name -- engine's `execute_operation.py` knows `check_health` and calls the connector's `check_health(config)`. The engine exits 0 even on `ConnectorError`, so the command parses the captured stdout for `Traceback`/`ConnectorError`/truthy `Result:` body to decide pass/fail.

## Project layout

```
src/
  extension.ts          activation, DI wiring, legacy-secret migration
  store.ts              local_data.json registry + non-secret config
  secretStore.ts        VSCode SecretStorage wrapper (OS keychain)
  tree.ts               TreeDataProvider + node classes + readiness state
  types.ts              info.json + registry types
  commands/
    import.ts           import-from-folder, import-from-tarball, removeConnector, auto-discover
    config.ts           Configure Connector webview + split storage
    run.ts              run/debug operation, runLast, checkHealth, debug stdout mirror
    runForm.ts          shared webview HTML for Run + Configure forms
    export.ts           tgz packaging, new version
  python/
    venv.ts             managed venv + wheel install
resources/
  wheels/               bundled engine wheel
  info.schema.json      JSON schema for info.json validation
test/
  mocks/vscode.ts       stub of the vscode API for unit tests
  setup.ts              registers the mock via mock-require
  helpers.ts            tmpdir, workspace setup, fixture access
  unit/                 mocha unit tests (10 suites: extension, import, run,
                        run-fallback, runForm, runForm-lifecycle, store,
                        tree, export, venv)
  e2e/                  real-Python engine smoke (engine.e2e.test.ts)
  integration/          @vscode/test-electron runner + extension.itest.ts
```

## Testing

### Unit tests (fast, no VSCode boot)

```bash
npm run test:unit
```

Unit tests run in plain Node + Mocha. The `vscode` module is replaced with a
mock at `test/mocks/vscode.ts` (registered via `mock-require` in
`test/setup.ts`). Source modules are unmodified -- they `import * as vscode`
normally, and the mock satisfies that import at test time.

The mock surfaces test hooks under `vscode._mocks` for queueing dialog
responses, asserting on shown messages, etc. Example:

```ts
const vscode = require("vscode") as typeof import("../mocks/vscode");
vscode._mocks.window.showOpenDialog.queue.push([{ fsPath: "/some/path" }]);
vscode._mocks.window.showInputBox.queue.push("user-typed-value");
```

Reset state between tests with `resetVscodeMock()` (already wired into
`beforeEach` in every suite).

#### tgz parity test

`test/unit/export.test.ts` includes a parity test that re-exports the
`hello-world-1.0.1.tgz` fixture and asserts the new tarball's file set matches
the original (after stripping excluded paths). This guards the packaging
contract against drift. The test auto-skips if the fixture isn't available,
which happens if the PyCharm repo isn't a sibling directory.

To force-fail rather than skip on a missing fixture, set
`FORTISOAR_REQUIRE_FIXTURES=1` (TODO: not yet wired; the current behavior is
soft-skip).

### E2E tests (real Python + bundled wheel)

```bash
npm run test:e2e
```

Creates a real venv in a tmpdir, installs `resources/wheels/*.whl`, extracts the
`hello-world-1.0.1.tgz` fixture, and invokes `python -m
connectors.scripts.execute_operation` with the same arg shape the extension
constructs. Asserts the engine returns the expected result for `add_numbers`
(2 + 3 = 5), `say_hello`, and an error path (`reverse_text` with no input).

Auto-skips if `python3` isn't on `PATH` or the fixture is missing.

This is the gate that catches wheel/Python interop bugs no unit test can -- for
example, the spike caught that the bundled 4.0.0.1 engine wheel had duplicate
`.dist-info` directories and was unusable; this suite would have caught the
same issue before any user hit it.

### Integration tests (boots a real VSCode)

```bash
npm run test:integration
```

`test/integration/runner.ts`:

1. Downloads a clean VSCode build via `@vscode/test-electron` (~200MB, cached
   under `.vscode-test/` after first run).
2. **Pre-installs `ms-python.python`** into that VSCode (required because the
   extension declares it as a hard `extensionDependency` for debug support).
   This pulls debugpy + pylance + envs as transitive deps.
3. Builds a tmp workspace: extracts `hello-world-1.0.1.tgz` and pre-seeds
   `.fortisoar/local_data.json` with the connector registered.
4. Launches VSCode opened on that workspace, exposing the path via
   `FORTISOAR_ITEST_WORKSPACE`, and runs `test/integration/*.itest.ts` inside.

#### What's covered

- Activation + every contributed command registered.
- Tree view contribution declared.
- `removeConnector` round-trip (pre-seed → command → assert `local_data.json`
  mutated on disk).
- `importFromTarball`, `exportTarball`, `newVersion` driven through
  `vscode.commands.executeCommand` with **sinon stubs on `vscode.window`**
  short-circuiting the modal dialogs (`showOpenDialog`, `showSaveDialog`,
  `showInputBox`, `showInformationMessage`).
- **The docs contract** (`contract.itest.ts`) -- `docs-contract.json` is in sync
  with `package.json` `contributes`, every contract command id is registered in
  the live host, every menu entry resolves to a known command, every settings
  key has a real configuration schema, the `getStarted` walkthrough ships the
  documented eight steps in order, and no walkthrough button wears a different
  command's label. See [The docs contract](#the-docs-contract).

#### What's NOT covered (and why)

- **Run / Debug operations through the UI**. `runOperation` collects parameters via a
  webview panel -- `panel.webview.postMessage` from outside the panel isn't
  cleanly drivable from `@vscode/test-electron`, and webview rendering itself
  runs in a sandboxed browser context the runner can't inspect. Run is
  exercised end-to-end by `test/e2e/engine.e2e.test.ts` (real venv + wheel +
  hello-world); the webview message handler is unit-tested separately.

#### Test pattern: sinon stubs in integration

We follow the pattern used by `vscode-pull-request-github`, `vscode-jupyter`,
and the VSCode core repo itself: thin command handlers stay as-is, and
integration tests stub `vscode.window.show*` per test inside a sinon sandbox.

```ts
let sandbox: sinon.SinonSandbox;
beforeEach(() => { sandbox = sinon.createSandbox(); reseed(); });
afterEach(() => sandbox.restore());

it("exports a tarball", async () => {
  sandbox.stub(vscode.window, "showSaveDialog").resolves(vscode.Uri.file(out));
  sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);
  await vscode.commands.executeCommand("fortisoar.exportTarball", { connectorName });
  expect(fs.existsSync(out)).to.equal(true);
});
```

Critical gotchas (learned the hard way -- keep these in mind):

- **Stub before `executeCommand`.** The dialog blocks the awaited promise; if
  the stub is installed even one tick late, the test hangs until timeout.
- **Always restore.** The extension stays alive across the suite; without
  `sandbox.restore()` in `afterEach`, stubs leak into later tests.
- **Re-seed `local_data.json` between tests.** Each test mutates the file;
  `beforeEach` rewrites it from a snapshot taken in `before()` and fires
  `fortisoar.refreshTree` so `Store.load()` picks up the reset.
- **`vscode.env` is frozen.** You can't `sinon.stub` it. Wrap any future
  `vscode.env.*` calls behind an injectable collaborator if you need to test
  them. (`vscode.window` is fine -- it's a live mutable object inside the
  Electron test host.)

Integration runs are slower (~10-30s after the first VSCode download) and
require a display server (or `xvfb-run` on headless Linux).

### Running everything

```bash
npm test
```

Compiles, runs unit tests, then integration tests.

> **Note:** **This repo uses pnpm, and pnpm does not run `pre*`/`post*` scripts**
(`enable-pre-post-scripts` defaults to false). A `pretest` hook here is silently
skipped, so every script states its own dependencies explicitly -- `test:unit`
runs `compile:test` itself, `test:integration` runs `bundle && compile:test`.
Don't reintroduce `pretest`: it looks like it works under npm and quietly does
nothing under pnpm. The symptom is stale `out-test/` output or
`Cannot find module dist/extension.js`.

## Adding a new test

### Unit test
1. Drop a `*.test.ts` under `test/unit/`.
2. Use `helpers.ts` for tmpdir + workspace setup.
3. For anything that calls `vscode.window.showXxx`, queue responses on
   `vscode._mocks.window.show<Xxx>.queue` *before* calling the code under test.
4. Run `npm run test:unit` -- Mocha picks up the new file via the recursive
   glob.

### Integration test
1. Drop a `*.itest.ts` under `test/integration/`.
2. Read the workspace path from `process.env.FORTISOAR_ITEST_WORKSPACE`. The
   runner extracts the hello-world fixture into it and pre-seeds
   `.fortisoar/local_data.json` -- the test should re-seed in `beforeEach` if
   it mutates that file.
3. Use a `sinon.createSandbox()` per test to stub `vscode.window.show*`. Stub
   *before* calling `vscode.commands.executeCommand`, restore in `afterEach`.
4. Run `npm run test:integration`. First run downloads VSCode (~200MB) and
   `ms-python.python` (~50MB); subsequent runs reuse them.

## The docs contract

The connector workshop (`TEC/fsr-connector-workshop`, a Hugo site) instructs
attendees to run commands by name -- "Command Palette → `FortiSOAR: Check Python
Setup`", "right-click the connector → Export Connector as Tarball". Renaming a
command here silently makes those pages wrong, and nobody finds out until a
room full of people is stuck.

`docs-contract.json` (generated, committed) is the machine-readable surface the
docs are allowed to cite: command ids, the on-screen label each renders with,
settings keys, view ids, and walkthrough step ids/titles.

```bash
npm run contract        # regenerate after touching `contributes`
npm run contract:check  # fail if stale -- runs as part of `pretest`
```

The workshop repo vendors a copy and lints its markdown against it:

```bash
# in TEC/fsr-connector-workshop
python3 scripts/lint-docs-contract.py --refresh ~/IdeaProjects/fortisoar-connector-vscode
python3 scripts/lint-docs-contract.py --coverage
```

So the loop when you rename a command is: `npm run contract` → commit → refresh
the vendored copy in the workshop repo → fix whatever the linter flags.

## Adding a command

1. Declare it under `contributes.commands` in `package.json` (and
   `contributes.menus` → `view/item/context` if it should appear on tree
   nodes -- match an existing `viewItem == connector|operation` clause).
2. Implement it in `src/commands/`. If it touches the tree, accept either a
   `ConnectorNode`/`OperationNode` (when invoked from a context menu) or a
   `{connectorName}` / `{connectorName, operationName}` shape (when invoked
   programmatically). The `connectorNameOf` / `normalizeRunArg` helpers in
   `extension.ts` already do this normalization.
3. Register it in `src/extension.ts` inside `activate()`.
4. Run `npm run contract` and commit `docs-contract.json` -- `pretest` fails
   otherwise. See [The docs contract](#the-docs-contract).
5. Add unit coverage in `test/unit/`. If it changes config-readiness (e.g.
   touches `Store.setConfig` or `SecretStore.set`), call
   `tree.refreshConfigReady()` afterwards in the registration so the ⚠
   badge clears live.

### Adding a new field type / argument kind

`fieldKind()` in `runForm.ts` is the single source of truth -- extend it
there and add a render branch in `renderForm`. Then update `coerce()` in
`run.ts` so the submitted value is converted to the right JS type before
being passed to the engine. Add a `runForm.test.ts` case covering both
classification and rendering.

### Adding a new tree decoration

`ConnectorTreeProvider.getChildren` is sync -- any new decoration that needs
async data (e.g. "is reachable", "has stale config") should follow the
`configReady` pattern: maintain a sync `Set` / `Map` populated by an async
refresh method, fire `onDidChangeTreeData` when it updates.

## Refreshing the engine wheel

The bundled wheel pins the engine version users get. To bump:

1. Build the new wheel from the PyCharm repo (`./gradlew :pythonWheel`).
2. **Verify the wheel is well-formed**:
   ```bash
   unzip -l resources/wheels/<new>.whl | grep dist-info
   ```
   You should see exactly one `*.dist-info/` directory. The original 4.0.0.1
   build of the engine wheel shipped with two (3.0.0.1 + 4.0.0.1) and was
   rejected by pip -- the e2e suite will catch this.
3. Drop the new `.whl` into `resources/wheels/` and remove the old one.
4. Bump the extension's `version` in `package.json`.
5. The venv manager detects the wheel filename change via a marker file and
   force-reinstalls on next run. The marker also encodes an `INSTALL_REVISION`
   constant -- bump that string in `venv.ts` if you change the install recipe
   (e.g. add another pip dependency) so existing user venvs get rebuilt.
6. Run `npm run test:e2e` to confirm the new wheel actually works against the
   hello-world fixture.

The managed venv installs **two** things: the bundled engine wheel and
`debugpy` (from PyPI). `debugpy` is required for `vscode.debug.startDebugging`
to attach -- without it the session terminates silently with a cryptic error.
The e2e suite asserts `import debugpy` succeeds in the venv as a regression
guard; it soft-skips that check when PyPI is unreachable.

## Debugging the venv install

Watch the **FortiSOAR** Output channel. Every `pip` and `venv` invocation logs
its stdout/stderr there, prefixed with `[venv]` for the base interpreter
selection.

If the venv ends up wedged, delete the `globalStorageUri` directory and re-run.
On macOS that's typically:

```
~/Library/Application Support/Code/User/globalStorage/fortisoar.fortisoar-connector/fortisoar-venv
```

## Sideloading into your daily VSCode (dogfooding)

Option 1 (F5 above) is the fastest iteration loop. To run the extension inside
your normal VSCode without the dev-host:

```bash
npm install -g @vscode/vsce
npm run compile
vsce package --allow-missing-repository
code --install-extension fortisoar-connector-0.0.1.vsix
```

Uninstall when done:

```bash
code --uninstall-extension fortisoar.fortisoar-connector
```

`vsce` may warn about missing publisher metadata -- fine for local installs;
must be filled in before marketplace publishing.

## Packaging for the marketplace

Not yet wired. The `vsce package` flow above produces a valid `.vsix`; the
remaining work is filling in `publisher`, `repository`, `icon`, and a
`LICENSE` file in `package.json` / repo root, then `vsce publish` against a
real publisher account.

## Inspecting state at runtime

When debugging a live extension:

- **Registry**: `cat <workspace>/.fortisoar/local_data.json` (non-secret config + connector list + last-run pointer).
- **Secrets**: macOS Keychain Access → search `fortisoar:secret` (Windows: Credential Manager; Linux: `secret-tool search`). Keys are `fortisoar:secret:<connector>:<configName>:<field>`.
- **Managed venv**: `~/Library/Application Support/Code/User/globalStorage/fortisoar.fortisoar-connector/fortisoar-venv/` (macOS path).
- **Engine invocations**: every spawn echoes `$ python -m connectors.scripts.execute_operation …` to the FortiSOAR channel, with `--connector-data` redacted.
- **Tree state**: `Developer: Toggle Developer Tools` → Console -- the tree provider doesn't log, but `vscode.window.showInformationMessage` calls show in the host's notification stream.

## Known limitations / v1 gaps

- tgz parity is structural (file set), not byte-identical against PyCharm output.
- `local_data.json` schema diverges from the PyCharm plugin (simpler shape, single hardcoded `"default"` config name). Multi-config is v2.
- No `onchange` field dynamics in the Configure form -- fields render flat regardless of declared `onchange` blocks.
- Integration runner not yet wired into CI; first local run downloads VSCode (~200MB) and `ms-python.python` (~50MB).
- No `vsce` marketplace config wired yet (publisher/repo/icon/LICENSE missing).

Closed since the original plan: password masking/encryption (now SecretStorage + populated `--keys-to-mask`), Configure Connector form, Check Health, tree config-readiness UX, debug stdout mirroring.

See
[`../connector-pycharm-plugin-release.3.0.0/docs/VSCODE_PORT_PLAN.md`](../connector-pycharm-plugin-release.3.0.0/docs/VSCODE_PORT_PLAN.md)
for the full roadmap and §9 PyCharm-vs-VSCode feature gap matrix.
