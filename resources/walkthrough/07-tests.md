# Write tests

Right-click your connector → **Scaffold Tests** to drop in a `tests/` folder
with two starter tests:

- **Mocked** (`test_check_health_mock.py`) — runs offline using the
  [`responses`](https://github.com/getsentry/responses) library, no
  credentials needed. This is what CI runs.
- **Live** (`test_check_health_live.py`) — hits the real service. Gated
  behind `@pytest.mark.live` so it doesn't run by accident; reads
  credentials from `tests/.env` (gitignored).

Run them right-click → **Run Tests (Mocked)** or **Run Tests (Live)**, or
click the **🧪 Test** CodeLens above any handler in `operations.py` to run
just that operation's tests. Use **Debug Tests** to attach `debugpy` and
break inside both tests and `operations.py`.

The first test run builds a per-connector test venv from
`tests/requirements.txt` (kept separate from the engine venv). It auto-
rebuilds when you edit the requirements file.
