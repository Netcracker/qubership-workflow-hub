import process from "node:process";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

const getInput = jest.fn();
const setFailed = jest.fn();
const stat = jest.fn();
const existsSync = jest.fn();
const statSync = jest.fn();
const createGlob = jest.fn();
const archive = jest.fn();
const upload = jest.fn();
const Uploader = jest.fn();
const writeSummary = jest.fn();

jest.unstable_mockModule("@actions/core", () => ({
  getInput, setFailed, info: jest.fn(), warning: jest.fn(), error: jest.fn(),
}));
jest.unstable_mockModule("@actions/github", () => ({
  context: { repo: { owner: "owner", repo: "repo" } },
}));
jest.unstable_mockModule("node:fs", () => ({
  default: { promises: { stat }, existsSync, statSync },
}));
jest.unstable_mockModule("@actions/glob", () => ({ create: createGlob }));
jest.unstable_mockModule("../src/archiveUtils.js", () => ({ addToArchive: archive }));
jest.unstable_mockModule("../src/assetsUploader.js", () => ({
  default: Uploader,
}));
jest.unstable_mockModule("../src/report.js", () => ({
  default: jest.fn().mockImplementation(() => ({ writeSummary })),
}));
const retryOptions = jest.fn();
jest.unstable_mockModule("../src/retry.js", () => ({
  retryAsync: (fn, options) => {
    retryOptions(options);
    return fn();
  },
}));

async function executeAction() {
  const { default: execution } = await import("../src/index.js");
  await execution;
}

describe("assets action execution", () => {
  afterEach(() => {
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
  });

  beforeEach(() => {
    jest.resetModules();
    jest.resetAllMocks();
    Uploader.mockImplementation(() => ({ upload }));
    process.env.GITHUB_TOKEN = "test-token";
    delete process.env.GH_TOKEN;
    getInput.mockImplementation(name => ({
      tag: "test-release", "item-path": "files", retries: "1",
    })[name] || "");
    existsSync.mockReturnValue(true);
    stat.mockResolvedValue({ isDirectory: () => false, isFile: () => true });
    statSync.mockReturnValue({ isDirectory: () => false });
    createGlob.mockResolvedValue({
      async *globGenerator() { yield "file.txt"; },
    });
    archive.mockResolvedValue("files.zip");
    upload.mockResolvedValue(undefined);
    writeSummary.mockResolvedValue(undefined);
  });

  test("0 in the numeric inputs is passed on, not replaced by the default", async () => {
    getInput.mockImplementation(name => ({
      tag: "test-release", "item-path": "files", retries: "0", "retry-delay-ms": "0", factor: "0", "compression-level": "0",
    })[name] || "");
    stat.mockResolvedValue({ isDirectory: () => true, isFile: () => false });
    statSync.mockReturnValue({ isDirectory: () => true });
    await executeAction();
    expect(archive).toHaveBeenCalledWith("file.txt", "zip", 0);
    expect(retryOptions).toHaveBeenCalledWith({ retries: 0, delay: 0, factor: 0 });
  });

  test("uploads a matching file and reports success", async () => {
    await executeAction();
    expect(upload).toHaveBeenCalledWith("file.txt");
    expect(archive).not.toHaveBeenCalled();
    expect(writeSummary).toHaveBeenCalledWith(
      [expect.objectContaining({ fileName: "file.txt", success: "Success" })],
      "owner", "repo", "test-release"
    );
    expect(setFailed).not.toHaveBeenCalled();
  });

  test("archives a directory before uploading", async () => {
    stat.mockResolvedValue({ isDirectory: () => true });
    statSync.mockReturnValue({ isDirectory: () => true });
    await executeAction();
    expect(archive).toHaveBeenCalledWith("file.txt", "zip", 9);
    expect(upload).toHaveBeenCalledWith("files.zip");
    expect(setFailed).not.toHaveBeenCalled();
  });

  test("fails when no input paths match", async () => {
    createGlob.mockResolvedValue({ async *globGenerator() {} });
    await executeAction();
    expect(setFailed).toHaveBeenCalledWith(expect.stringContaining("No files or directories matched"));
    expect(upload).not.toHaveBeenCalled();
  });

  test("fails and reports an exhausted upload error", async () => {
    upload.mockRejectedValue(new Error("Upload denied"));
    await executeAction();
    expect(writeSummary).toHaveBeenCalledWith(
      [expect.objectContaining({ success: "Failed", error: expect.stringContaining("Upload denied") })],
      "owner", "repo", "test-release"
    );
    expect(setFailed).toHaveBeenCalledWith(expect.stringContaining("could not be prepared or uploaded"));
  });

  test("fails and reports an archive error without uploading", async () => {
    stat.mockResolvedValue({ isDirectory: () => true });
    statSync.mockReturnValue({ isDirectory: () => true });
    archive.mockRejectedValue(new Error("Archive failed"));
    await executeAction();
    expect(upload).not.toHaveBeenCalled();
    expect(setFailed).toHaveBeenCalledWith(expect.stringContaining("could not be prepared or uploaded"));
  });

  describe("gh-timeout and the token", () => {
    const withInputs = extra => getInput.mockImplementation(name => ({ tag: "test-release", "item-path": "files", retries: "1", ...extra })[name] || "");

    test("the default timeout is 600 s and is passed to the uploader for each attempt", async () => {
      await executeAction();
      expect(Uploader).toHaveBeenCalledWith("test-token", "test-release", "owner", "repo", { timeoutMs: 600000 });
    });

    test("the given number of seconds is passed", async () => {
      withInputs({ "gh-timeout": "30" });
      await executeAction();
      expect(Uploader).toHaveBeenCalledWith("test-token", "test-release", "owner", "repo", { timeoutMs: 30000 });
    });

    test.each(["4", "3601", "1.5", "-1", "10abc", "1e2", "abc"])("an invalid gh-timeout %p fails before the glob", async value => {
      withInputs({ "gh-timeout": value });
      await executeAction();
      expect(setFailed).toHaveBeenCalledWith(expect.stringContaining('Input "gh-timeout" must be a whole number of seconds from 5 to 3600.'));
      expect(createGlob).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
    });

    test("no token fails before any file is processed", async () => {
      delete process.env.GITHUB_TOKEN;
      await executeAction();
      expect(setFailed).toHaveBeenCalledWith(expect.stringContaining("No token"));
      expect(createGlob).not.toHaveBeenCalled();
    });

    test("GH_TOKEN is used when GITHUB_TOKEN is not set, and GITHUB_TOKEN wins when both are", async () => {
      delete process.env.GITHUB_TOKEN;
      process.env.GH_TOKEN = "gh-token";
      await executeAction();
      expect(Uploader.mock.calls.at(-1)[0]).toBe("gh-token");
      jest.resetModules();
      process.env.GITHUB_TOKEN = "github-token";
      await executeAction();
      expect(Uploader.mock.calls.at(-1)[0]).toBe("github-token");
    });
  });
});
