import process from "node:process";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// The real matcher, archiver and file system: only the runner and gh are replaced.
const inputs = {};
const setFailed = jest.fn();
const Uploader = jest.fn();
jest.unstable_mockModule("@actions/core", () => ({
  getInput: name => inputs[name] ?? "",
  setFailed, info: jest.fn(), warning: jest.fn(), error: jest.fn(), debug: jest.fn(),
  summary: { addRaw: jest.fn(), addTable: jest.fn(), write: jest.fn(async () => {}) },
}));
jest.unstable_mockModule("@qubership/action-logger", () => ({ default: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.unstable_mockModule("../src/assetsUploader.js", () => ({ default: Uploader }));

let root;
let cwd;
const ownRepository = process.env.GITHUB_REPOSITORY;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "assets-duplicates-"));
  cwd = process.cwd();
  process.chdir(root);
  process.env.GITHUB_TOKEN = "test-token";
  process.env.GITHUB_REPOSITORY = "owner/repo";
});

afterEach(async () => {
  process.chdir(cwd);
  delete process.env.GITHUB_TOKEN;
  if (ownRepository === undefined) delete process.env.GITHUB_REPOSITORY;
  else process.env.GITHUB_REPOSITORY = ownRepository;
  await fs.rm(root, { recursive: true, force: true });
});

test("a conflict leaves the archive that is already on disk as it was", async () => {
  await fs.mkdir("dist");
  await fs.writeFile("dist/app.jar", "jar");
  await fs.writeFile("dist.zip", "made before");
  Object.assign(inputs, { tag: "v1", "item-path": "dist,dist.zip", "dry-run": "false" });

  const { default: execution } = await import("../src/index.js");
  await execution;

  expect(setFailed).toHaveBeenCalledWith(expect.stringContaining("dist.zip:"));
  expect(await fs.readFile("dist.zip", "utf8")).toBe("made before");
  expect(Uploader).not.toHaveBeenCalled();
});
