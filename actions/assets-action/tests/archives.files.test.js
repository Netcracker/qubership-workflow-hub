import process from "node:process";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// The real matcher, archiver and file system: only the runner and gh are replaced.
let inputs;
let uploads; // what gh would find at each attempt
let upload;
const setFailed = jest.fn();
const warning = jest.fn();
const summary = { addRaw: jest.fn(), addTable: jest.fn(), write: jest.fn(async () => {}) };
jest.unstable_mockModule("@actions/core", () => ({
  getInput: name => inputs[name] ?? "",
  setFailed, warning, info: jest.fn(), error: jest.fn(), debug: jest.fn(), summary,
}));
jest.unstable_mockModule("@qubership/action-logger", () => ({ default: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.unstable_mockModule("../src/assetsUploader.js", () => ({
  default: jest.fn(() => ({ upload: asset => upload(asset) })),
}));

const own = { RUNNER_TEMP: process.env.RUNNER_TEMP, GITHUB_TOKEN: process.env.GITHUB_TOKEN, GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY };
let cwd;
let root;
let temporary;

const record = asset => {
  const resolved = path.resolve(asset);
  uploads.push({ name: path.basename(resolved), path: resolved, there: fsSync.existsSync(resolved) });
};

const file = async (name, content = name) => {
  await fs.mkdir(path.dirname(name), { recursive: true });
  await fs.writeFile(name, content);
};

// Every file of the workspace, to see that a run adds and changes nothing there.
const workspace = async (directory = ".") => {
  const found = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const name = `${directory}/${entry.name}`;
    if (entry.isDirectory()) found.push(...await workspace(name));
    else found.push(`${name}=${await fs.readFile(name, "utf8")}`);
  }
  return found.sort();
};

const run = async items => {
  jest.resetModules();
  Object.assign(inputs, { tag: "v1", "item-path": items });
  const { default: execution } = await import("../src/index.js");
  await execution;
};

const written = () => JSON.stringify(summary.addTable.mock.calls);

beforeEach(async () => {
  jest.clearAllMocks();
  inputs = { "dry-run": "false", retries: "1", "retry-delay-ms": "0" };
  uploads = [];
  upload = record;
  root = await fs.mkdtemp(path.join(os.tmpdir(), "assets-files-"));
  temporary = path.join(root, "temporary");
  await fs.mkdir(path.join(root, "work"), { recursive: true });
  await fs.mkdir(temporary);
  await fs.writeFile(path.join(temporary, "other"), "not ours");
  cwd = process.cwd();
  process.chdir(path.join(root, "work"));
  Object.assign(process.env, { RUNNER_TEMP: temporary, GITHUB_TOKEN: "test-token", GITHUB_REPOSITORY: "owner/repo" });
});

afterEach(async () => {
  jest.restoreAllMocks();
  process.chdir(cwd);
  for (const [name, value] of Object.entries(own)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await fs.rm(root, { recursive: true, force: true });
});

const leftBehind = () => fs.readdir(temporary);

describe("the archives of a run", () => {
  test("are built under RUNNER_TEMP and removed; a file of the same name in the workspace stays", async () => {
    await file("dist/app.jar");
    await file("dist.zip", "made before");
    const before = await workspace();

    await run("dist");

    expect(setFailed).not.toHaveBeenCalled();
    expect(uploads).toEqual([expect.objectContaining({ name: "dist.zip", there: true })]);
    expect(path.dirname(path.dirname(uploads[0].path))).toBe(temporary);
    expect(await workspace()).toEqual(before);
    expect(await leftBehind()).toEqual(["other"]);
  });

  test("a second run over the same workspace does the same, in another directory", async () => {
    await file("out/web/index.html");

    await run("out/*");
    await run("out/*");

    expect(setFailed).not.toHaveBeenCalled();
    expect(uploads.map(({ name }) => name)).toEqual(["web.zip", "web.zip"]);
    expect(uploads[0].path).not.toBe(uploads[1].path);
  });

  test("nested directories: no archive gets into another", async () => {
    await file("dist/sub/a.txt");
    await file("dist/b.txt");
    const sizes = [];
    upload = asset => sizes.push(fsSync.readFileSync(asset).includes("sub.zip"));
    const before = await workspace();

    await run("dist/sub,dist");

    expect(sizes).toEqual([false, false]);
    expect(await workspace()).toEqual(before);
  });

  test("are there at every attempt, the last one too, and removed after a failure", async () => {
    await file("dist/a.txt");
    inputs.retries = "3";
    upload = asset => {
      record(asset);
      throw new Error(`open ${path.resolve(asset)}: denied`);
    };

    await run("dist");

    expect(uploads.map(({ there }) => there)).toEqual([true, true, true]);
    expect(await leftBehind()).toEqual(["other"]);
    expect(written()).toContain("Failed to upload asset: dist.zip. open dist.zip: denied");
    expect(written()).not.toContain("assets-action-");
  });

  test("a failed archive leaves nothing, and its reason has no temporary path", async () => {
    await file("dist/a.txt");
    process.env.RUNNER_TEMP = path.resolve("dist");

    await run("dist");

    expect(uploads).toEqual([]);
    expect(await workspace()).toEqual(["./dist/a.txt=dist/a.txt"]);
    expect(await fs.readdir("dist")).toEqual(["a.txt"]);
    expect(written()).toContain("inside the directory to archive");
    expect(written()).not.toContain("assets-action-");
  });

  test("an archiver that fails after the output is open: the stream is closed and the partial file removed", async () => {
    await file("dist/a.txt");
    jest.resetModules();
    const { ARCHIVERS } = await import("../src/assetName.js");
    const Zip = ARCHIVERS.get("zip");
    const { default: realFs } = await import("node:fs");
    const opened = jest.spyOn(realFs, "createWriteStream");
    let partial;
    ARCHIVERS.set("zip", class extends Zip {
      async finalize() {
        const [[target]] = opened.mock.calls;
        await new Promise(resolve => opened.mock.results[0].value.once("open", resolve));
        partial = { target, there: fsSync.existsSync(target) };
        throw new Error("disk full");
      }
    });
    Object.assign(inputs, { tag: "v1", "item-path": "dist" });

    const { default: execution } = await import("../src/index.js");
    await execution;

    expect(partial.there).toBe(true);
    expect(opened.mock.results[0].value.closed).toBe(true);
    expect(fsSync.existsSync(partial.target)).toBe(false);
    expect(await leftBehind()).toEqual(["other"]);
    expect(written()).toContain("disk full");
  });

  test.each([["files only", "a.txt", "false"], ["a dry run", "dist", "true"]])("%s: no directory is made", async (_, items, dryRun) => {
    await file("a.txt");
    await file("dist/a.txt");
    inputs["dry-run"] = dryRun;
    const { default: realFs } = await import("node:fs");
    const made = jest.spyOn(realFs.promises, "mkdtemp");

    await run(items);

    expect(setFailed).not.toHaveBeenCalled();
    expect(made).not.toHaveBeenCalled();
  });

  test("a temporary directory that cannot be made: the summary has the reason and no path", async () => {
    await file("dist/a.txt");
    process.env.RUNNER_TEMP = path.join(root, "missing");

    await run("dist");

    expect(uploads).toEqual([]);
    expect(setFailed).toHaveBeenCalled();
    expect(written()).toContain("Could not create the temporary directory for the archive (ENOENT)");
    expect(written()).not.toContain("assets-action-");
    expect(written()).not.toContain("missing");
  });

  test("a removal that fails gives a warning and the same result", async () => {
    await file("dist/a.txt");
    const { default: realFs } = await import("node:fs");
    jest.spyOn(realFs.promises, "rm").mockRejectedValueOnce(new Error("busy"));

    await run("dist");

    expect(setFailed).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("busy"));
  });

  test("without RUNNER_TEMP the temporary directory of the system is used", async () => {
    await file("dist/a.txt");
    delete process.env.RUNNER_TEMP;

    await run("dist");

    expect(path.dirname(path.dirname(uploads[0].path))).toBe(path.resolve(os.tmpdir()));
    expect(fsSync.existsSync(path.dirname(uploads[0].path))).toBe(false);
  });
});
