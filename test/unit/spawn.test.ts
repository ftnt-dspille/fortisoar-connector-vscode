import { expect } from "chai";
import { categorizePipFailure, describeFsError, spawnAndCollect } from "../../src/python/spawn";

describe("spawn — categorizePipFailure", () => {
  it("recognizes network DNS failures", () => {
    expect(categorizePipFailure("Could not resolve host: pypi.org")).to.match(/network/i);
    expect(categorizePipFailure("Temporary failure in name resolution")).to.match(/network/i);
  });
  it("recognizes timeout / SSL / permission / disk-full / read-only", () => {
    expect(categorizePipFailure("read timed out")).to.match(/timeout/i);
    expect(categorizePipFailure("SSL: CERTIFICATE_VERIFY_FAILED")).to.match(/ssl/i);
    expect(categorizePipFailure("Permission denied: '/tmp/x'")).to.match(/permission/i);
    expect(categorizePipFailure("OSError: [Errno 28] No space left on device")).to.match(/disk space/i);
    expect(categorizePipFailure("Read-only file system")).to.match(/read-only/i);
  });
  it("recognizes resolver failure", () => {
    expect(categorizePipFailure("ERROR: Could not find a version that satisfies the requirement foo")).to.match(/no matching/i);
  });
  it("returns undefined for unrecognized stderr", () => {
    expect(categorizePipFailure("something else exploded")).to.equal(undefined);
  });
});

describe("spawn — describeFsError", () => {
  it("translates EACCES / ENOSPC / EROFS", () => {
    const acc: NodeJS.ErrnoException = Object.assign(new Error("denied"), { code: "EACCES" });
    expect(describeFsError(acc, "/x")).to.match(/permission/i);
    const sp: NodeJS.ErrnoException = Object.assign(new Error("full"), { code: "ENOSPC" });
    expect(describeFsError(sp, "/x")).to.match(/disk space/i);
    const ro: NodeJS.ErrnoException = Object.assign(new Error("ro"), { code: "EROFS" });
    expect(describeFsError(ro, "/x")).to.match(/read-only/i);
  });
});

describe("spawn — spawnAndCollect timeout", () => {
  it("kills a hung child and returns code -1 with timeout marker", async function () {
    this.timeout(5000);
    // sleep 30 should be alive long past the 200ms timeout on POSIX. On
    // Windows runners we substitute a comparable command.
    const isWin = process.platform === "win32";
    const cmd = isWin ? "powershell" : "sleep";
    const args = isWin ? ["-Command", "Start-Sleep -Seconds 30"] : ["30"];
    const r = await spawnAndCollect(cmd, args, { timeoutMs: 200 });
    expect(r.code).to.equal(-1);
    expect(r.stderr).to.match(/timed out/i);
  });
});
