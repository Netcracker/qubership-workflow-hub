import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";

// The logger of the repository needs @actions/core installed next to it, which the CI does not do for packages/.
jest.unstable_mockModule("@qubership/action-logger", () => ({ default: { warn: () => {} } }));

const { default: AssetUploader } = await import("../src/assetsUploader.js");
const { retryAsync } = await import("../src/retry.js");

// A real child process that never ends: node preloaded with a script that blocks it for a minute,
// before it reads its arguments. The executable is node, so the test runs the same on every platform.
describe("an upload that hangs", () => {
  let dir;
  let baseEnv;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "upload-hang-"));
    writeFileSync(path.join(dir, "hang.cjs"), "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);\n");
    baseEnv = { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(path.join(dir, "hang.cjs").replace(/\\/g, "/"))}` };
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("is stopped in time with the message of a timeout", async () => {
    const uploader = new AssetUploader("token-value", "v1", "owner", "repo", { timeoutMs: 700, executable: process.execPath, baseEnv });
    const started = Date.now();
    const error = await uploader.upload("a.zip").catch(caught => caught);
    const took = Date.now() - started;
    expect(error.message).toBe("The upload of a.zip did not end in 0.7 s and was stopped");
    expect(took).toBeGreaterThanOrEqual(600);
    expect(took).toBeLessThan(8000);
  });

  test("the timeout is for each attempt: two attempts take two timeouts", async () => {
    const uploader = new AssetUploader("token-value", "v1", "owner", "repo", { timeoutMs: 500, executable: process.execPath, baseEnv });
    const started = Date.now();
    const error = await retryAsync(() => uploader.upload("a.zip"), { retries: 2, delay: 1, factor: 1 }).catch(caught => caught);
    const took = Date.now() - started;
    expect(error.message).toBe("The upload of a.zip did not end in 0.5 s and was stopped");
    expect(took).toBeGreaterThanOrEqual(900);
    expect(took).toBeLessThan(8000);
  });
});
