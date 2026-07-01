"""Shared bootstrap for the Hello World unittest sample.

Adds the repo root to sys.path so the connector package (whose folder name
contains a dash) is importable from tests via importlib. Loaded by every
test module via `from _bootstrap import ...`.
"""
import os
import sys

from dotenv import load_dotenv

TESTS_DIR = os.path.dirname(__file__)
REPO_ROOT = os.path.abspath(os.path.join(TESTS_DIR, os.pardir))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

load_dotenv(os.path.join(TESTS_DIR, ".env"))

CONNECTOR_FOLDER = "hello-world"


def real_config():
    """Real config loaded from .env — used by live tests."""
    return {
        "default_greeting": os.environ.get("DEFAULT_GREETING", ""),
    }


def mocked_config():
    """Stable placeholder config — used by mocked tests."""
    return {
        "default_greeting": "Hello",
    }
