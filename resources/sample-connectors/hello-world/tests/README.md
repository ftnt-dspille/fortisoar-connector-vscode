# Tests — unittest example

This sample uses **stdlib `unittest`** (no `pytest` dependency). The mocked vs
live split is by **filename pattern**, not markers:

- **Mocked** (default, offline): `python -m unittest discover -s tests -p "test_*_mock.py"`
- **Live**: `RUN_LIVE=1 python -m unittest discover -s tests -p "test_*_live.py"`

From VSCode: right-click the connector → **Run Tests (Mocked)** or **Run Tests (Live)**.
Set `fortisoar.testFramework` to `unittest` in settings to make the runner pick this layout.

## Layout

- `_bootstrap.py` — adds the repo root to `sys.path` and exposes `real_config()` /
  `mocked_config()` helpers. Loaded by every test module.
- Connector package is imported via `importlib.import_module("hello-world.operations")`
  because Python doesn't allow dashes in module names.
- Live tests are gated on `@unittest.skipUnless(RUN_LIVE=="1")` so a stray run
  doesn't accidentally hit a remote service.
- `.env` is gitignored — real credentials never get committed.
