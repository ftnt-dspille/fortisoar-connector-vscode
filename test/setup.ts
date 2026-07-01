import * as path from "path";
import mockRequire from "mock-require";

// Register the vscode mock BEFORE any test imports the source modules.
mockRequire("vscode", require(path.join(__dirname, "mocks", "vscode.js")));
