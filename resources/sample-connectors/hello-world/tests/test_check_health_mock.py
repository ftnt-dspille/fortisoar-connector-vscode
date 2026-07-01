"""Mocked unittest example for the Hello World connector.

Hello World is purely offline — there's no HTTP to mock. These tests just
exercise the connector's pure-Python operation handlers directly.
"""
import importlib
import unittest

from _bootstrap import CONNECTOR_FOLDER, mocked_config

# Dashes are illegal in Python module names, so the connector folder must be
# loaded via importlib rather than `import hello-world.operations`.
_operations = importlib.import_module(f"{CONNECTOR_FOLDER}.operations")
_ConnectorError = importlib.import_module("connectors.core.connector").ConnectorError


class CheckHealthMockTest(unittest.TestCase):
    def test_check_health_passes_with_default_greeting(self):
        self.assertTrue(_operations.check_health(mocked_config()))

    def test_check_health_rejects_empty_greeting(self):
        with self.assertRaises(_ConnectorError):
            _operations.check_health({"default_greeting": "   "})


class SayHelloMockTest(unittest.TestCase):
    def test_say_hello_uses_config_greeting(self):
        result = _operations.say_hello(mocked_config(), {"name": "Sam"})
        self.assertEqual(result, {"message": "Hello, Sam!"})

    def test_say_hello_falls_back_to_world_when_name_missing(self):
        result = _operations.say_hello(mocked_config(), {})
        self.assertEqual(result["message"], "Hello, World!")


class AddNumbersMockTest(unittest.TestCase):
    def test_add_numbers_sums_integers(self):
        result = _operations.add_numbers(mocked_config(), {"number_a": 3, "number_b": 7})
        self.assertEqual(result["result"], 10)

    def test_add_numbers_rejects_missing_argument(self):
        with self.assertRaises(_ConnectorError):
            _operations.add_numbers(mocked_config(), {"number_a": 1})

    def test_add_numbers_rejects_non_integer(self):
        with self.assertRaises(_ConnectorError):
            _operations.add_numbers(mocked_config(), {"number_a": "abc", "number_b": 2})


class ReverseTextMockTest(unittest.TestCase):
    def test_reverse_text_reverses_input(self):
        result = _operations.reverse_text(mocked_config(), {"input_text": "hello"})
        self.assertEqual(result, {"original": "hello", "reversed": "olleh"})

    def test_reverse_text_requires_input(self):
        with self.assertRaises(_ConnectorError):
            _operations.reverse_text(mocked_config(), {"input_text": ""})


if __name__ == "__main__":
    unittest.main()
