# Set up Python

Connectors run real Python, so the extension needs a working interpreter
(Python 3.9+) to build its managed environment from.

Run **FortiSOAR: Check Python Setup** to validate or pick one. If Python isn't
installed, the same prompt offers an **Install Python** link.

The first time you run an operation, the extension creates a managed virtual
environment under your global storage path and installs the bundled
`fortisoar_connector_engine` wheel — that takes a few seconds and only
happens once.
