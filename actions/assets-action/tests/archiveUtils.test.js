import { Buffer } from "node:buffer";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

jest.unstable_mockModule("@actions/core", () => ({ info: jest.fn() }));
const { addToArchive } = await import("../src/archiveUtils.js");
let root;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "assets-archive-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("archive creation", () => {
  test.each(["zip", "tar", "tar.gz"])("creates a non-empty %s archive from a directory", async (type) => {
    const folder = path.join(root, "files");
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, "example.txt"), "archive content");

    const archive = await addToArchive(folder, type, 9, path.dirname(folder));
    const data = await fs.readFile(archive);

    expect(archive).toBe(path.join(root, "files." + type));
    if (type === "zip") {
      expect(data.subarray(0, 2).toString()).toBe("PK");
    } else {
      const tar = type === "tar.gz" ? gunzipSync(data) : data;
      expect(tar.includes(Buffer.from("example.txt"))).toBe(true);
      expect(tar.includes(Buffer.from("archive content"))).toBe(true);
    }
    expect(data.length).toBeGreaterThan(0);
  });

  test("returns a file unchanged", async () => {
    const file = path.join(root, "plain.txt");
    await fs.writeFile(file, "unchanged");
    expect(await addToArchive(file, "zip", 9, root)).toBe(file);
    expect(await fs.readFile(file, "utf8")).toBe("unchanged");
  });

  test("rejects an unsupported archive format", async () => {
    await expect(addToArchive(root, "unknown", 9, root)).rejects.toThrow("Unsupported archive type");
  });
});

describe("compression level", () => {
  test.each(["zip", "tar.gz"])("%s: level 0 gives a larger archive than level 9", async (type) => {
    const size = async (level) => {
      const dir = path.join(root, String(level), "data");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "a.txt"), "a".repeat(200000));
      return (await fs.stat(await addToArchive(dir, type, level, path.dirname(dir)))).size;
    };
    const stored = await size(0);
    expect(stored).toBeGreaterThan(200000);
    expect(await size(9)).toBeLessThan(stored / 10);
  });
});

describe("the output directory", () => {
  const folder = async (...parts) => {
    const dir = path.join(root, ...parts);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "a.txt"), "a");
    return dir;
  };

  test("holds the archive, and nothing is written beside the directory", async () => {
    const data = await folder("work", "data");
    const out = await folder("out");
    expect(await addToArchive(data, "zip", 9, out)).toBe(path.join(out, "data.zip"));
    expect(await fs.readdir(path.join(root, "work"))).toEqual(["data"]);
  });

  test.each([["itself"], ["inside"]])("that is %s the directory to archive fails and writes nothing", async where => {
    const data = await folder("data");
    const out = where === "itself" ? data : await folder("data", "tmp");
    await expect(addToArchive(data, "zip", 9, out)).rejects.toThrow("inside the directory to archive");
    expect(await fs.readdir(out)).toEqual(["a.txt"]);
  });

  test("beside a directory whose name is a prefix of it is not inside", async () => {
    const data = await folder("data");
    const out = await folder("data-tmp");
    await expect(addToArchive(data, "zip", 9, out)).resolves.toBe(path.join(out, "data.zip"));
  });

  test("that does not exist fails the archive", async () => {
    const data = await folder("data");
    await expect(addToArchive(data, "zip", 9, path.join(root, "missing"))).rejects.toThrow();
  });
});
