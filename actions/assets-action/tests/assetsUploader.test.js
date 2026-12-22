import process from "node:process";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const execFileSync = jest.fn();
const execSync = jest.fn();
const info = jest.fn();

jest.unstable_mockModule("node:child_process", () => ({ execFileSync, execSync }));
jest.unstable_mockModule("@actions/core", () => ({ info }));

const warn = jest.fn();
jest.unstable_mockModule("@qubership/action-logger", () => ({ default: { warn } }));

const { default: AssetUploader } = await import("../src/assetsUploader.js");
const { retryAsync } = await import("../src/retry.js");

const TOKEN = "ghs_abcdefghijklmnopqrstuvwxyz0123456789";
const OTHER = "ghp_zyxwvutsrqponmlkjihgfedcba9876543210";
const make = (overrides = {}) => new AssetUploader(TOKEN, "v1.0.0", "owner", "repo", { baseEnv: { PATH: "/bin" }, ...overrides });
const failure = (props = {}) => Object.assign(new Error("Command failed: gh release upload"), props);

describe("AssetUploader.upload", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    execFileSync.mockReturnValue("");
  });

  test("runs gh with an array of arguments, no shell", async () => {
    await make().upload("dist/app.zip");
    expect(execFileSync).toHaveBeenCalledTimes(1);
    const [file, args] = execFileSync.mock.calls[0];
    expect(file).toBe("gh");
    expect(args[0]).toBe("release");
    expect(args[1]).toBe("upload");
    expect(args[2]).toBe("v1.0.0");
    expect(args[3]).toMatch(/app\.zip$/);
    expect(args.slice(4)).toEqual(["--repo", "owner/repo", "--clobber"]);
    expect(execSync).not.toHaveBeenCalled();
  });

  test.each([
    ["a semicolon", "v1;id"],
    ["a command substitution", "$(id)"],
    ["backticks", "`id`"],
    ["a space and a pipe", "v1 | sh"],
    ["a double quote", 'v1"; id; "'],
  ])("a tag with %s stays one argument", async (_name, tag) => {
    await new AssetUploader(TOKEN, tag, "owner", "repo", { baseEnv: {} }).upload("a.zip");
    expect(execFileSync.mock.calls[0][1][2]).toBe(tag);
    expect(execFileSync.mock.calls[0][1]).toHaveLength(7);
    expect(execSync).not.toHaveBeenCalled();
  });

  test.each([['a"b.zip'], ["$(id).zip"], ["a b; id.zip"], ["`id`.zip"]])("a path %p stays one argument", async file => {
    await make().upload(file);
    const args = execFileSync.mock.calls[0][1];
    expect(args).toHaveLength(7);
    expect(args[3].endsWith(file)).toBe(true);
  });

  test("the token goes only to the environment of the child, the environment of the process is not changed", async () => {
    const before = { ...process.env };
    await make().upload("a.zip");
    const options = execFileSync.mock.calls[0][2];
    expect(options.env).toEqual({ PATH: "/bin", GH_TOKEN: TOKEN });
    expect(process.env.GH_TOKEN).toBe(before.GH_TOKEN);
  });

  test("the timeout, the kill signal, a buffer limit and no inherited output", async () => {
    await make({ timeoutMs: 90000 }).upload("a.zip");
    const options = execFileSync.mock.calls[0][2];
    expect(options.timeout).toBe(90000);
    expect(options.killSignal).toBe("SIGKILL");
    expect(options.maxBuffer).toBeGreaterThan(0);
    expect(options.stdio).toEqual(["ignore", "pipe", "pipe"]);
  });

  test("the default timeout is 600 s", async () => {
    await new AssetUploader(TOKEN, "v1", "owner", "repo", { baseEnv: {} }).upload("a.zip");
    expect(execFileSync.mock.calls[0][2].timeout).toBe(600000);
  });

  test("the output of gh goes to the log without a token", async () => {
    execFileSync.mockReturnValue(`uploaded with ${TOKEN}\n`);
    await make().upload("a.zip");
    const logged = info.mock.calls.map(([text]) => text).join("\n");
    expect(logged).toContain("uploaded with ***");
    expect(logged).not.toContain(TOKEN);
  });

  test("a failure: the message holds the stderr of gh without a token, and the original error is not attached", async () => {
    execFileSync.mockImplementation(() => { throw failure({ stderr: `HTTP 404: Not Found (token ${TOKEN})\n` }); });
    const error = await make().upload("a.zip").catch(caught => caught);
    expect(error.message).toContain("gh release upload failed for a.zip: HTTP 404: Not Found (token ***)");
    expect(error.message).not.toContain(TOKEN);
    expect(error.cause).toBeUndefined();
  });

  test("a failure without stderr falls back to the message, cleaned", async () => {
    execFileSync.mockImplementation(() => { throw failure({ message: `spawnSync gh ENOENT ${TOKEN}` }); });
    const error = await make().upload("a.zip").catch(caught => caught);
    expect(error.message).toContain("spawnSync gh ENOENT ***");
    expect(error.message).not.toContain(TOKEN);
  });

  test("the stored part of a long output is limited", async () => {
    execFileSync.mockImplementation(() => { throw failure({ stderr: `${"x".repeat(50000)}END` }); });
    const error = await make().upload("a.zip").catch(caught => caught);
    expect(error.message.length).toBeLessThan(5000);
    expect(error.message.endsWith("END")).toBe(true);
  });

  test("a timeout has its own message and the time of the attempt", async () => {
    execFileSync.mockImplementation(() => { throw failure({ code: "ETIMEDOUT", message: `spawnSync gh ETIMEDOUT ${TOKEN}` }); });
    const error = await make({ timeoutMs: 30000 }).upload("a.zip").catch(caught => caught);
    expect(error.message).toBe("The upload of a.zip did not end in 30 s and was stopped");
  });

  test.each([
    [{ owner: "", repo: "repo", tag: "v1" }],
    [{ owner: "owner", repo: "", tag: "v1" }],
    [{ owner: "owner", repo: "repo", tag: "" }],
  ])("an incorrect initialization %j fails before gh", async ({ owner, repo, tag }) => {
    await expect(new AssetUploader(TOKEN, tag, owner, repo, { baseEnv: {} }).upload("a.zip")).rejects.toThrow("Incorrect initialization");
    expect(execFileSync).not.toHaveBeenCalled();
  });

  test("with two failed attempts the warnings of the retry hold no token either", async () => {
    execFileSync.mockImplementation(() => { throw failure({ stderr: `HTTP 502 for ${TOKEN}` }); });
    const uploader = make();
    await expect(retryAsync(() => uploader.upload("a.zip"), { retries: 3, delay: 1, factor: 1 })).rejects.toThrow("HTTP 502 for ***");
    expect(execFileSync).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN);
    expect(JSON.stringify(warn.mock.calls)).toContain("HTTP 502 for ***");
  });

  test("a token on the border of the stored part of an output leaves no piece", async () => {
    const long = `${"x".repeat(10)}${TOKEN}${"y".repeat(4070)}`;
    execFileSync.mockReturnValue(long);
    await make().upload("a.zip");
    const second = info.mock.calls.map(([text]) => text).join("\n");
    expect(second).not.toMatch(/ghs_|abcdefghijklmnop|qrstuvwxyz0123456789/);
    expect(second).toContain("***");
  });

  test("a failure with a long stderr and a token on the border of the cut leaves no piece", async () => {
    execFileSync.mockImplementation(() => { throw failure({ stderr: `${"x".repeat(10)}${TOKEN}${"y".repeat(4070)}` }); });
    const error = await make().upload("a.zip").catch(caught => caught);
    expect(error.message).not.toMatch(/ghs_|abcdefghijklmnop|qrstuvwxyz0123456789/);
  });

  test("both tokens of the environment are removed, and the one in use", async () => {
    const uploader = new AssetUploader(TOKEN, "v1", "owner", "repo", { baseEnv: { GITHUB_TOKEN: "env-github-token-1", GH_TOKEN: OTHER } });
    execFileSync.mockImplementation(() => { throw failure({ stderr: `a env-github-token-1 b ${OTHER} c ${TOKEN}` }); });
    const error = await uploader.upload("a.zip").catch(caught => caught);
    expect(error.message).toContain("a *** b *** c ***");
  });

  test("an output over the limit has its own message", async () => {
    execFileSync.mockImplementation(() => { throw failure({ code: "ENOBUFS", stderr: "partial output" }); });
    const error = await make().upload("a.zip").catch(caught => caught);
    expect(error.message).toBe("The output of gh for a.zip is over 10 MB and the upload was stopped");
  });

  test("a failure with only a long message is cut like the rest", async () => {
    execFileSync.mockImplementation(() => { throw failure({ message: `${"m".repeat(50000)}END ${TOKEN}` }); });
    const error = await make().upload("a.zip").catch(caught => caught);
    expect(error.message.length).toBeLessThan(5000);
    expect(error.message).not.toContain(TOKEN);
    expect(error.message.endsWith("END ***")).toBe(true);
  });

  test("a failure with nothing in it still has a message", async () => {
    execFileSync.mockImplementation(() => { throw "plain"; });
    const error = await make().upload("a.zip").catch(caught => caught);
    expect(error.message).toBe("gh release upload failed for a.zip: plain");
  });
});
