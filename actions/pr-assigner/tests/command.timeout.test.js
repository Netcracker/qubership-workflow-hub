import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import GhCommand from "../src/command.js";
import { classifyError } from "../src/errors.js";

// A real child process that never ends: node preloaded with a script that blocks it for a minute, before it reads its arguments.
// The executable is node, so the test runs the same on every platform; the arguments are those of a gh call.
describe("a gh call that hangs", () => {
  let dir;
  let env;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "gh-hang-"));
    writeFileSync(path.join(dir, "hang.cjs"), "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);\n");
    env = { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(path.join(dir, "hang.cjs").replace(/\\/g, "/"))}` };
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("returns a timeout error in time and the process is killed", () => {
    const cmd = new GhCommand({ timeoutMs: 700, executable: process.execPath, env });
    const started = Date.now();
    let error;
    try {
      cmd.getStateCommand(1);
    } catch (caught) {
      error = caught;
    }
    const took = Date.now() - started;
    expect(error).toBeDefined();
    expect(error.code).toBe("ETIMEDOUT");
    expect(classifyError(error).kind).toBe("temporary");
    expect(took).toBeGreaterThanOrEqual(600);
    expect(took).toBeLessThan(8000);
  });

  test("a write hangs the same way", () => {
    const cmd = new GhCommand({ timeoutMs: 500, executable: process.execPath, env });
    expect(() => cmd.addAssigneesCommand(1, ["alice"])).toThrow(/ETIMEDOUT/);
  });
});
