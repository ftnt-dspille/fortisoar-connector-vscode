"""Live unittest example for the Hello World connector.

Hello World is offline — there's no remote service to hit. The "live" test
here just demonstrates the convention: gate live work on RUN_LIVE=1 and read
config from tests/.env. The FortiSOAR "Run Tests (Live)" command sets
RUN_LIVE=1 for you; otherwise this class is skipped.
"""
import importlib
import os
import unittest

from _bootstrap import CONNECTOR_FOLDER, real_config

_operations = importlib.import_module(f"{CONNECTOR_FOLDER}.operations")


@unittest.skipUnless(os.environ.get("RUN_LIVE") == "1", "live tests gated on RUN_LIVE=1")
class CheckHealthLiveTest(unittest.TestCase):
    def test_check_health_with_env_greeting(self):
        cfg = real_config()
        if not cfg.get("default_greeting"):
            self.skipTest("DEFAULT_GREETING not set in tests/.env")
        self.assertTrue(_operations.check_health(cfg))


if __name__ == "__main__":
    unittest.main()
