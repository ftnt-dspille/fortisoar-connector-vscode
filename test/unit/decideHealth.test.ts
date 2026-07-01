import { expect } from "chai";
import { decideHealth } from "../../src/commands/run";

describe("decideHealth", () => {
  it("ok when exit 0 and Result: contains truthy JSON", () => {
    const r = decideHealth(0, "log line\nResult: true\n");
    expect(r.ok).to.equal(true);
    expect(r.exitCode).to.equal(0);
  });

  it("fails on non-zero exit (falls back to exit-N when stdout is empty)", () => {
    const r = decideHealth(1, "");
    expect(r.ok).to.equal(false);
    expect(r.reason).to.match(/exit 1/);
  });

  it("fails on Python traceback even with exit 0", () => {
    const out = "Traceback (most recent call last):\n  File ...\nValueError: bad\nResult: false";
    const r = decideHealth(0, out);
    expect(r.ok).to.equal(false);
  });

  it("fails on ConnectorError marker even with exit 0", () => {
    const r = decideHealth(0, 'ConnectorError("auth failed")');
    expect(r.ok).to.equal(false);
    expect(r.reason).to.equal("auth failed");
  });

  it("fails when Result: body is falsy", () => {
    const r = decideHealth(0, "Result: false");
    expect(r.ok).to.equal(false);
  });

  it("fails when there is no Result: marker", () => {
    const r = decideHealth(0, "no result here");
    expect(r.ok).to.equal(false);
  });

  it("ok for non-empty string Result body", () => {
    const r = decideHealth(0, 'Result: "hello"');
    expect(r.ok).to.equal(true);
  });

  it("ok for non-empty object Result body", () => {
    const r = decideHealth(0, 'Result: {"status": "good"}');
    expect(r.ok).to.equal(true);
  });
});
