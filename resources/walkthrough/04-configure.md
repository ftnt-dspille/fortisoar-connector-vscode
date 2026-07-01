# Configure credentials

Most connectors need configuration — base URLs, API keys, OAuth secrets — to
do anything useful.

Right-click your connector in the tree and pick **Configure Connector**. A
form opens with one input per field declared in `info.json`. Save persists
non-secret values to `<workspace>/.fortisoar/local_data.json`; **password
fields go to your OS keychain** (Keychain on macOS, Credential Manager on
Windows, libsecret on Linux) and never touch disk in plaintext.

A yellow ⚠ badge on the connector means it has unsaved required fields.
