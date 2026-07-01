# FortiSOAR Connector — VSCode Extension

Develop, run, debug, and package FortiSOAR connectors from inside VSCode.

## Requirements

- VSCode 1.85+
- Python 3.9+ on `PATH` (or selectable via the Python extension)
- An OS keychain (macOS Keychain / Windows Credential Manager / Linux libsecret) for credential storage

## Install

1. Install the extension. The marketplace listing is coming with v1.0; until then, install from a `.vsix` file:
   - **From a built `.vsix`:** open the **Extensions** view (`Cmd+Shift+X` / `Ctrl+Shift+X`) → click the `…` menu at the top → **Install from VSIX…** → pick `fortisoar-connector.vsix` → reload when prompted.
   - **Building one yourself from source:** clone the repo, run `pnpm install`, then either press `Cmd+Shift+B` (the default build task is **Build VSIX**) or run `pnpm run package`. The output `fortisoar-connector.vsix` lands at the project root, ready to install with the step above. See [DEV.md](DEV.md) for the full development workflow.
   - **From a GitHub Release:** each tagged release (`v*`) publishes a `.vsix` to the [Releases page](https://github.com/ftnt-dspille/fortisoar-connector-vscode/releases). Download it and install from VSIX as above.
2. **Install the Python tooling.** The extension declares the [Microsoft Python extension](https://marketplace.visualstudio.com/items?itemName=ms-python.python) and [debugpy](https://marketplace.visualstudio.com/items?itemName=ms-python.debugpy) as hard dependencies (needed for run/debug). If you don't have them, VSCode prompts on first activation:
   > "Cannot activate the 'FortiSOAR Connector' extension because it depends on the 'Python' extension … Would you like to install the extension and reload the window?"

   Click **Install and Reload** — VSCode handles the install + reload in one go. No manual marketplace trip needed.
3. Make sure Python 3.9+ is on your `PATH` (or selected via the Python extension). If it isn't, the extension's preflight surfaces a modal with **Select Interpreter / Open Settings / Install Python** the first time you Run / Debug / Check Health.
4. Open a folder in VSCode that contains (or will contain) one or more connectors. **A folder must be open** — the connector registry lives at `<workspace>/.fortisoar/local_data.json`.
5. **Trust the workspace** when prompted. The extension runs Python from connector source folders, which Restricted Mode blocks. Click **Trust** in VSCode's banner, or open the command palette and run `Workspaces: Manage Workspace Trust`.

On first run of any operation, the extension creates a managed venv at its
global storage path and installs the bundled `fortisoar_connector_engine`
wheel. This takes ~5–15 seconds and shows a progress notification. Subsequent
runs reuse it.

## Walkthrough (recommended starting point)

The extension ships with a guided tour that walks you through the entire
inner loop — Python setup → connector → configure → run → debug → export.
It opens automatically the first time you install the extension.

If you closed it and want to come back:

- Click the **book icon** (📖) in the **FortiSOAR Connectors** view title bar, **or**
- Open an empty workspace and click **Open the walkthrough** in the welcome view, **or**
- Command palette → `FortiSOAR: Open Walkthrough`.

Already-completed steps stay ticked across reloads, so you can resume
wherever you left off.

## TL;DR

Open the **FortiSOAR Connectors** view → `+` to import a `.tgz` (or scaffold a new one) → right-click an operation → **Run**. Or open the in-extension walkthrough for the guided version.

## Usage

The **FortiSOAR Connectors** view appears in its own activity-bar entry (look
for the plug icon on the left).

### Importing a connector

- **From a tarball (primary)** — Click the `+` button on the FortiSOAR Connectors view, or run `FortiSOAR: Import Connector (from tgz)`. Pick the `.tgz` (typically exported from FortiSOAR) and a target directory; the extension extracts and registers it.
- **From a folder** — `FortiSOAR: Import Connector from Folder`. Use when the connector source is already unpacked (e.g. cloned from git, or migrating from another IDE setup).
- **Auto-discovery** — when the workspace opens, top-level folders containing `info.json` are surfaced for one-click import.

Imported connectors are tracked in `<workspace>/.fortisoar/local_data.json`.
The extension auto-creates `.fortisoar/.gitignore` so this file (which holds
last-run parameters) won't accidentally get committed.

### Configuring a connector

Many connectors require connector-level configuration to do anything useful —
base URLs, credentials, verify-TLS toggles, etc. (declared in
`info.json.configuration.fields`).

Right-click a connector in the tree → **Configure Connector**, or run
`FortiSOAR: Configure Connector`. A form opens with one input per declared
field (text/password/checkbox/select); Save persists the values. Non-secret
fields (URLs, usernames, toggles) are written to
`<workspace>/.fortisoar/local_data.json`; **password fields are stored in your
OS keychain via VSCode's SecretStorage** (Keychain on macOS, Credential Manager
on Windows, libsecret on Linux) and never touch disk in plaintext. At run
time the two halves are merged and injected as the `config.default` block.

When re-opening the form, password fields whose value is already saved show
`(saved – leave blank to keep)` — leave them empty to keep the existing
secret, or type a new value to overwrite. Removing the connector also
deletes its stored secrets.

> **v1 limitation:** only one named config (`default`) per connector is
> supported. Multi-config (e.g. dev/staging/prod profiles) is a v2 feature
> tracked alongside Deploy / Test Connection.

If a connector declares config fields and none are saved, **Run Operation**
warns once and offers to open the configure form first.

### Running an operation

Right-click an operation in the tree → **Run Operation** (or **Debug Operation**
to attach `debugpy`). A parameter form opens in a new editor tab with one
control per declared parameter — text fields, number inputs, checkboxes,
password fields, dropdowns for fields with `options[]`, and JSON-validated
textareas for object/array params. Values are pre-filled from the last run and
remembered per-operation across reloads. Output streams to the **FortiSOAR**
Output channel.

`FortiSOAR: Run Last Operation` re-runs the most recent operation with its
saved parameters (persisted across window reloads).

#### Debug

**Debug Operation** generates a `debugpy` launch on the fly and starts a
VSCode debug session — set breakpoints in `operations.py` and they'll hit
normally. The connector's stdout/stderr is mirrored from the debug session
into the **FortiSOAR** Output channel so you can see results in the same
place as Run.

### Health check

Right-click a connector → **Check Health**. The extension invokes the
connector's `check_health(config)` via the engine (the same path FortiSOAR
itself uses) and surfaces a pass/fail notification. On failure, the
extracted `ConnectorError` message or last traceback line is shown; full
output streams to the **FortiSOAR** channel. Useful as a smoke test after
configuring credentials.

### Packaging

Right-click a connector → **Export Connector as Tarball**. The output is a
`.tgz` matching FortiSOAR's expected layout, with the standard exclusions
(`__pycache__`, `*.pyc`, `.git`, `local_data.json`, IDE dirs). Default
output path is `<connector>/build/<name>-<version>.tgz`.

**New Version** copies the connector folder, bumps `info.json.version`, and
registers the new version.

Before the tarball is written, the extension runs a pre-export validation
pass: missing/invalid `info.json` fields, operations declared in `info.json`
but missing from `operation_map`, handlers in `operation_map` not declared
in `info.json`, missing icon files, malformed lines in `requirements.txt`,
hardcoded credentials in `connector.py`/`operations.py`, and folder-name vs
`info.json.name` mismatch. **Errors block** the export with a picker listing
each issue; **warnings prompt** with an "Export Anyway" option.

### Connector requirements

Each connector's own `requirements.txt` is automatically `pip install`-ed
into the managed engine venv before the first Run / Debug / Check Health,
and re-installed whenever the file changes. Tracked per-connector by a
`sha256` of `requirements.txt` so unchanged files don't reinstall.

If you edit `requirements.txt`, the next Run picks it up automatically. To
force a clean reinstall, run **FortiSOAR: Reset Python Environment** — that
wipes the engine venv and clears every connector's install marker.

### Adding an operation

Right-click a connector → **FortiSOAR: Add Operation** to extend an existing
connector. A multi-step prompt collects the operation name (snake_case),
display title, description, and any parameters; the extension then makes
matching atomic edits to **both** `info.json` (appends to `operations[]`)
and `operations.py` (inserts a `def <name>(config, params):` stub and
registers it in `operation_map`). The new function opens in the editor with
your cursor on the `def` line, ready for you to fill in the body.

If the edit fails partway through (rare — disk full, race with an external
editor) neither file is left in a half-written state.

### CodeLenses on `operations.py`

Open any registered connector's `operations.py` and you'll see inline
**▶ Run · 🐞 Debug · 🧪 Test** lenses above each handler function. They run
the same flows as the tree-view right-click menu, just without leaving the
file you're working in. The 🧪 Test lens only appears once a `tests/`
scaffold exists; clicking it runs `pytest -k <operation_name>` against the
connector's test venv to filter to that operation's tests.

### Tests

The extension scaffolds and runs pytest-based tests against each connector
in its **own** virtual environment, kept separate from the engine venv so
heavyweight live-test deps (vendor SDKs, etc.) can't pollute Run/Debug.

- **Scaffold:** right-click a connector → **FortiSOAR: Scaffold Tests** (also
  offered as a checkbox during **New Connector**, default Yes). Generates
  `tests/{pytest.ini, requirements.txt, .env.example, .gitignore, conftest.py,
  test_check_health_mock.py, test_check_health_live.py, README.md}` and
  optionally a `.github/workflows/tests.yml` that runs the **mocked** tests
  in CI. The `conftest.py` puts the connector folder on `sys.path` and
  exposes `config` (loads `.env`) and `mocked_config` (stable placeholders)
  fixtures; the generated tests use `importlib.import_module` so dashed
  connector folder names work.
- **Run Tests (Mocked)** — `pytest -m "not live"` against the mocked
  fixtures. No credentials needed; this is what CI runs.
- **Run Tests (Live)** — `pytest -m live` against the real service. Requires
  `tests/.env`; if missing, the extension offers to copy `.env.example` →
  `.env` and open it in the editor for you to fill in.
- **Debug Tests (Mocked / Live)** — same as Run, but launched under
  `debugpy` so breakpoints in tests _and_ in `operations.py` hit normally.
- **Reset Test Environment** — wipes the per-connector test venv. Useful
  after editing `tests/requirements.txt`; the next test run reinstalls.

Per-connector test venvs live under VSCode's global storage, keyed by
`sha256(tests/requirements.txt)` so editing the requirements file forces a
clean reinstall.

### `info.json` editing

`info.json` files get JSON schema validation in the editor — autocomplete and
inline errors for the standard fields. A rich form-based editor is on the v2
roadmap; for now, edit the JSON directly.

### Other connector actions

| Action | Where | What it does |
|---|---|---|
| Add Operation | right-click connector | Atomically appends an operation to `info.json` and a stub + `operation_map` entry in `operations.py`. |
| Scaffold Tests | right-click connector | Generates a `tests/` folder with mocked + live test stubs. Optional CI workflow. |
| Run Tests (Mocked / Live) | right-click connector | Runs pytest in a per-connector test venv. Live mode prompts for `tests/.env` if missing. |
| Debug Tests (Mocked / Live) | right-click connector | Same as Run Tests, but under `debugpy` — breakpoints in tests and `operations.py` both work. |
| Reset Test Environment | command palette | Wipes the per-connector test venv. Reinstalls on next test run. |
| Reveal in Finder/Explorer | right-click connector | Opens the connector folder in the OS file browser. |
| Remove from List | right-click connector | Unregisters the connector from `local_data.json` and **deletes its stored secrets** from the OS keychain. The folder on disk is untouched. |
| Refresh | view title bar | Re-reads `local_data.json` and re-runs config-readiness checks. Use after editing `info.json` outside VSCode or moving secrets manually. |
| Run Last Operation | command palette | Re-runs the most recent operation with its saved parameters. |

## Settings

Set `fortisoar.pythonPath` to override the Python interpreter used for the managed venv's base. Empty (default) uses the Python extension's selected interpreter, falling back to system Python.

## Troubleshooting

| Symptom | Try |
|---|---|
| Yellow banner: "Python not found / too old / missing — click to fix" | Click the banner — it opens the same modal as **Check Python Setup** with one-click actions to pick an interpreter, edit settings, or install Python. |
| Debug session never starts | Ensure both `ms-python.python` **and** `ms-python.debugpy` are installed in this VSCode window, and a Python interpreter is selected for the workspace (⇧⌘P → "Python: Select Interpreter"). |
| "Configure Now / Run Anyway" warning every run | The connector declares config fields and you haven't saved any. Click Configure Now and fill them in once — the warning won't fire again. |
| Tree shows ⚠ "needs configuration" after configuring | Hit the Refresh button on the view title bar; readiness recomputes. |

<details>
<summary>Advanced / less common</summary>

| Symptom | Try |
|---|---|
| Tree shows "Loading…" forever | Reload window (⇧⌘P → "Developer: Reload Window"). The tree waits for auto-discover + config-readiness on activate; if that hangs, check the **FortiSOAR** Output channel. |
| Run fails with `ModuleNotFoundError: connectors.scripts.execute_operation` | The managed venv is wedged. Delete it (see DEV.md → "Debugging the venv install") and re-run; the wheel will reinstall. |
| Run fails with `ModuleNotFoundError` for a package in `requirements.txt` | The connector's deps installed but maybe to the wrong env. Run **FortiSOAR: Reset Python Environment** to wipe the engine venv and clear all install markers; the next Run reinstalls from scratch. |
| Live tests fail with `KeyError` / empty values | `tests/.env` is missing required values. Open it (the extension can bootstrap from `.env.example`) and fill in credentials. Run **Run Tests (Mocked)** first to confirm the import path works. |
| Test venv install loops every run | Confirm `tests/requirements.txt` is stable — the venv is keyed by its sha256, so any change forces a reinstall. **FortiSOAR: Reset Test Environment** force-rebuilds. |
| Add Operation says "operation_map missing" | Your `operations.py` doesn't have an `operation_map = {…}` dict. Either add one (the runtime requires it for dispatch) or hand-edit the file. |
| Export blocked with a list of errors | Pre-export validation found problems. Fix them and try again — common ones: an operation declared in `info.json` without a matching `operation_map` entry, or the folder name doesn't match `info.json.name`. |
| Configured fields don't show up in the form | Right-click → Configure Connector again — your existing values pre-fill the form. Password fields render as empty with `(saved – leave blank to keep)` because the value is in the OS keychain, not in the JSON. |

</details>

## What's not in v1

Deploy-to-FortiSOAR, output-schema capture, multi-config (dev/staging/prod
profiles), the rich connector/operations editor, `onchange` field dynamics,
and the remaining connector-side codegen actions (Generate Playbook / Docs /
Inspect / Install Requirements) are deferred to v2.

## Reporting bugs

File an issue with:
1. The contents of the **FortiSOAR** Output channel (redact secrets if needed — the engine echo line redacts `--connector-data` automatically, but stack traces won't).
2. The `info.json` of the connector you were running.
3. VSCode version and OS.
