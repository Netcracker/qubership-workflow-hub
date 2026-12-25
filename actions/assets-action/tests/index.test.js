import process from "node:process";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

const getInput = jest.fn();
const setFailed = jest.fn();
const stat = jest.fn();
const existsSync = jest.fn();
const statSync = jest.fn();
const createGlob = jest.fn();
const mkdtemp = jest.fn();
const rm = jest.fn();
const archive = jest.fn();
const upload = jest.fn();
const Uploader = jest.fn();
const writeSummary = jest.fn();

jest.unstable_mockModule("@actions/core", () => ({
  getInput, setFailed, info: jest.fn(), warning: jest.fn(), error: jest.fn(),
}));
jest.unstable_mockModule("node:fs", () => ({
  default: { promises: { stat, mkdtemp, rm }, existsSync, statSync },
}));
// assetName.js takes the archive types from archiver, which needs the real node:fs.
jest.unstable_mockModule("archiver", () => ({ JsonArchive: class {}, TarArchive: class {}, ZipArchive: class {} }));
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
  // The runner of the tests has its own value: it is put back after each test.
  const ownRepository = process.env.GITHUB_REPOSITORY;

  afterEach(() => {
    if (ownRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = ownRepository;
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
  });

  beforeEach(() => {
    jest.resetModules();
    jest.resetAllMocks();
    Uploader.mockImplementation(() => ({ upload }));
    process.env.GITHUB_TOKEN = "test-token";
    process.env.GITHUB_REPOSITORY = "owner/repo";
    delete process.env.GH_TOKEN;
    getInput.mockImplementation(name => ({
      tag: "test-release", "item-path": "files", retries: "1", "dry-run": "false",
    })[name] || "");
    existsSync.mockReturnValue(true);
    stat.mockResolvedValue({ isDirectory: () => false, isFile: () => true });
    statSync.mockReturnValue({ isDirectory: () => false });
    createGlob.mockResolvedValue({
      async *globGenerator() { yield "file.txt"; },
    });
    archive.mockResolvedValue("files.zip");
    mkdtemp.mockResolvedValue("temporary");
    rm.mockResolvedValue(undefined);
    upload.mockResolvedValue(undefined);
    writeSummary.mockResolvedValue(undefined);
  });

  test("0 in the numeric inputs is passed on, not replaced by the default", async () => {
    getInput.mockImplementation(name => ({
      tag: "test-release", "item-path": "files", retries: "0", "retry-delay-ms": "0", factor: "0", "compression-level": "0", "dry-run": "false",
    })[name] || "");
    stat.mockResolvedValue({ isDirectory: () => true, isFile: () => false });
    statSync.mockReturnValue({ isDirectory: () => true });
    await executeAction();
    expect(archive).toHaveBeenCalledWith("file.txt", "zip", 0, "temporary");
    expect(retryOptions).toHaveBeenCalledWith({ retries: 0, delay: 0, factor: 0 });
  });

  test.each([[undefined], [""], ["owner"], ["owner/"], ["/repo"], ["a/b/c"], [" /repo"], ["owner/ "], ["owner/my repo"]])("GITHUB_REPOSITORY %p fails before the files are matched", async value => {
    if (value === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = value;
    await executeAction();
    expect(createGlob).not.toHaveBeenCalled();
    expect(setFailed).toHaveBeenCalledWith(expect.stringContaining("Failed to get owner/repo"));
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
    expect(archive).toHaveBeenCalledWith("file.txt", "zip", 9, "temporary");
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
    const withInputs = extra => getInput.mockImplementation(name => ({ tag: "test-release", "item-path": "files", retries: "1", "dry-run": "false", ...extra })[name] || "");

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

  describe("dry run", () => {
    const withInputs = extra => getInput.mockImplementation(name => ({
      tag: "test-release", "item-path": "files", "dry-run": "true", ...extra,
    })[name] ?? "");
    const matching = byPattern => createGlob.mockImplementation(async pattern => ({
      async *globGenerator() { yield* byPattern[pattern] ?? []; },
    }));
    const directories = (...paths) => {
      stat.mockImplementation(async item => ({ isDirectory: () => paths.includes(item), isFile: () => !paths.includes(item) }));
      statSync.mockImplementation(item => ({ isDirectory: () => paths.includes(item) }));
    };
    const entries = () => writeSummary.mock.calls[0][0].map(({ itemPath, fileName, success }) => [itemPath, fileName, success]);
    const nothingDone = () => {
      expect(upload).not.toHaveBeenCalled();
      expect(Uploader).not.toHaveBeenCalled();
      expect(archive).not.toHaveBeenCalled();
    };

    test.each([["with a token", "test-token"], ["without a token", undefined]])("%s succeeds and changes nothing", async (_, token) => {
      if (!token) delete process.env.GITHUB_TOKEN;
      withInputs({});
      await executeAction();
      nothingDone();
      expect(setFailed).not.toHaveBeenCalled();
      expect(entries()).toEqual([["file.txt", "file.txt", "DryRun"]]);
      expect(writeSummary.mock.calls[0][4]).toEqual({ dryRun: true });
    });

    test.each([["zip"], ["tar.gz"]])("names a directory <name>.%s", async type => {
      withInputs({ "archive-type": type });
      directories("file.txt");
      await executeAction();
      nothingDone();
      expect(entries()).toEqual([["file.txt", `file.txt.${type}`, "DryRun"]]);
    });

    test("lists several patterns without repeats, and a pattern with no match does not fail it", async () => {
      withInputs({ "item-path": "a,b,missing" });
      matching({ a: ["dist/app.jar"], b: ["dist/app.jar", "dist/lib.jar"] });
      await executeAction();
      expect(setFailed).not.toHaveBeenCalled();
      expect(entries()).toEqual([["dist/app.jar", "app.jar", "DryRun"], ["dist/lib.jar", "lib.jar", "DryRun"]]);
    });

    test("fails when no pattern matches", async () => {
      withInputs({ "item-path": "missing,other" });
      matching({});
      await executeAction();
      expect(setFailed).toHaveBeenCalledWith(expect.stringContaining("No files or directories matched"));
    });

    test("fails for a directory with an unsupported archive type, and not for a file", async () => {
      withInputs({ "archive-type": "rar", "item-path": "a" });
      matching({ a: ["dist", "app.jar"] });
      directories("dist");
      await executeAction();
      nothingDone();
      expect(entries()).toEqual([["dist", null, "Failed"], ["app.jar", "app.jar", "DryRun"]]);
      expect(setFailed).toHaveBeenCalledWith("One or more release assets could not be prepared.");
    });

    test.each([["True"], ["TRUE"]])("%s is a dry run too", async value => {
      withInputs({ "dry-run": value });
      await executeAction();
      nothingDone();
      expect(setFailed).not.toHaveBeenCalled();
    });

    test.each([["yes"], ["1"], ["ture"], [""]])("dry-run %p fails before the files are matched", async value => {
      withInputs({ "dry-run": value });
      await executeAction();
      nothingDone();
      expect(createGlob).not.toHaveBeenCalled();
      expect(setFailed).toHaveBeenCalledWith(expect.stringContaining('Input "dry-run" must be'));
    });

    test("an invalid gh-timeout fails a dry run", async () => {
      withInputs({ "gh-timeout": "1" });
      await executeAction();
      expect(createGlob).not.toHaveBeenCalled();
      expect(setFailed).toHaveBeenCalledWith(expect.stringContaining("gh-timeout"));
    });

    test("dry-run False uploads", async () => {
      withInputs({ "dry-run": "False", retries: "1" });
      await executeAction();
      expect(upload).toHaveBeenCalledWith("file.txt");
    });
  });

  describe("items with the same asset name", () => {
    const withInputs = extra => getInput.mockImplementation(name => ({
      tag: "test-release", "item-path": "files", retries: "1", "dry-run": "false", ...extra,
    })[name] ?? "");
    const matched = (items, directories = []) => {
      createGlob.mockResolvedValue({ async *globGenerator() { yield* items; } });
      stat.mockImplementation(async item => ({ isDirectory: () => directories.includes(item), isFile: () => !directories.includes(item) }));
      statSync.mockImplementation(item => ({ isDirectory: () => directories.includes(item) }));
    };
    const statuses = () => writeSummary.mock.calls[0][0].map(({ itemPath, success }) => [itemPath, success]);
    const nothingDone = () => {
      expect(upload).not.toHaveBeenCalled();
      expect(archive).not.toHaveBeenCalled();
      expect(Uploader).not.toHaveBeenCalled();
    };

    test.each([["a real run", "false"], ["a dry run without a token", "true"]])("%s fails and uploads nothing, unique items neither", async (_, dryRun) => {
      if (dryRun === "true") delete process.env.GITHUB_TOKEN;
      withInputs({ "dry-run": dryRun });
      matched(["docs/readme.txt", "a/app.jar", "b/app.jar", "f/dist", "g/dist"], ["f/dist", "g/dist"]);
      await executeAction();
      nothingDone();
      expect(statuses()).toEqual([
        ["docs/readme.txt", "Skipped"], ["a/app.jar", "Duplicate"], ["b/app.jar", "Duplicate"], ["f/dist", "Duplicate"], ["g/dist", "Duplicate"],
      ]);
      expect(setFailed).toHaveBeenCalledTimes(1);
      expect(setFailed.mock.calls[0][0]).toContain("app.jar:\n  - a/app.jar\n  - b/app.jar");
      expect(setFailed.mock.calls[0][0]).toContain("dist.zip:\n  - f/dist\n  - g/dist");
    });

    test("a conflict together with an unsupported archive type writes nothing", async () => {
      withInputs({ "archive-type": "rar" });
      matched(["a/app.jar", "b/app.jar", "dist"], ["dist"]);
      await executeAction();
      nothingDone();
      expect(statuses()).toEqual([["a/app.jar", "Duplicate"], ["b/app.jar", "Duplicate"], ["dist", "Skipped"]]);
    });

    test("a job summary that cannot be written does not hide the names", async () => {
      writeSummary.mockRejectedValue(new Error("no summary file"));
      matched(["a/app.jar", "b/app.jar"]);
      await executeAction();
      nothingDone();
      expect(setFailed).toHaveBeenCalledTimes(1);
      expect(setFailed.mock.calls[0][0]).toContain("app.jar:\n  - a/app.jar\n  - b/app.jar");
    });

    test("different names are uploaded", async () => {
      matched(["a/app.jar", "b/lib.jar"]);
      await executeAction();
      expect(upload).toHaveBeenCalledTimes(2);
      expect(setFailed).not.toHaveBeenCalled();
    });
  });
});
