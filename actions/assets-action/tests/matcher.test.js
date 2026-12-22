import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { collectMatchedItems, takenAncestor } from "../src/matcher.js";

const quiet = () => ({ info: jest.fn(), warning: jest.fn() });
const touch = (root, ...parts) => {
  const file = path.join(root, ...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "x");
};

describe("takenAncestor", () => {
  const taken = directories => new Map(directories.map(directory => [directory, 0]));

  test.each([
    ["a file inside", "/d/app", "/d/app/x.txt", "/d/app"],
    ["a nested file", "/d/app", "/d/app/a/b/c.txt", "/d/app"],
    ["a name that starts with two dots", "/d/app", "/d/app/..config", "/d/app"],
    ["the directory itself", "/d/app", "/d/app", undefined],
    ["the parent", "/d/app", "/d", undefined],
    ["a sibling with the same prefix", "/d/app", "/d/app-backup/x.txt", undefined],
    ["a file with the same prefix", "/d/app", "/d/app.jar", undefined],
    ["a path outside", "/d/app", "/other/x.txt", undefined],
  ])("%s", (_name, directory, file, expected) => {
    expect(takenAncestor(taken([directory]), file, path.posix)).toBe(expected);
  });

  test.each([
    ["a file inside", "C:\\d\\app", "C:\\d\\app\\x.txt", "C:\\d\\app"],
    ["a name that starts with two dots", "C:\\d\\app", "C:\\d\\app\\..config", "C:\\d\\app"],
    ["a sibling with the same prefix", "C:\\d\\app", "C:\\d\\app-backup\\x.txt", undefined],
    ["another drive", "C:\\d\\app", "D:\\d\\app\\x.txt", undefined],
    ["the directory itself", "C:\\d\\app", "C:\\d\\app", undefined],
  ])("Windows: %s", (_name, directory, file, expected) => {
    expect(takenAncestor(taken([directory]), file, path.win32)).toBe(expected);
  });

  test("the nearest taken parent is found among many, and a root path ends the walk", () => {
    expect(takenAncestor(taken(["/d/a", "/d/a/b"]), "/d/a/b/c/x.txt", path.posix)).toBe("/d/a/b");
    expect(takenAncestor(taken(["/d/a"]), "/x.txt", path.posix)).toBeUndefined();
    expect(takenAncestor(taken([]), "C:\\x.txt", path.win32)).toBeUndefined();
  });
});

describe("collectMatchedItems with the real file system and the real glob", () => {
  let root;
  let rel;
  let collect;

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "matcher-")));
    touch(root, "dist", "a.txt");
    touch(root, "dist", "sub", "deep", "f.txt");
    touch(root, "dist", "z.txt");
    touch(root, "jars", "x.jar");
    touch(root, "jars", "sub", "y.jar");
    touch(root, "boundary", "app", "internal.txt");
    touch(root, "boundary", "app-backup", "backup.txt");
    touch(root, "boundary", "app.jar");
    touch(root, "boundary", "z.txt");
    touch(root, "last", "a.txt");
    touch(root, "last", "zdir", "q.txt");
    rel = result => result.items.map(item => path.relative(root, item).split(path.sep).join("/"));
    const posix = text => `${root.split(path.sep).join("/")}/${text}`;
    collect = async (...patterns) => collectMatchedItems(patterns.map(posix), { log: quiet() });
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("dist/*: the file after the first directory is not lost, the contents of the directory are not taken", async () => {
    expect(rel(await collect("dist/*")).sort()).toEqual(["dist/a.txt", "dist/sub", "dist/z.txt"]);
  });

  test("a single directory is taken whole", async () => {
    expect(rel(await collect("dist"))).toEqual(["dist"]);
  });

  test("dist/** keeps the old meaning: the directory, nothing from inside it", async () => {
    expect(rel(await collect("dist/**"))).toEqual(["dist"]);
  });

  test("a pattern of files gives the files, also from nested directories", async () => {
    expect(rel(await collect("jars/**/*.jar")).sort()).toEqual(["jars/sub/y.jar", "jars/x.jar"]);
  });

  test("a pattern with no directory in it", async () => {
    expect(rel(await collect("dist/*.txt")).sort()).toEqual(["dist/a.txt", "dist/z.txt"]);
  });

  test("a directory that is the last entry", async () => {
    expect(rel(await collect("last/*")).sort()).toEqual(["last/a.txt", "last/zdir"]);
  });

  test("the border of a directory: app-backup and app.jar are not inside app", async () => {
    expect(rel(await collect("boundary/*")).sort()).toEqual(["boundary/app", "boundary/app-backup", "boundary/app.jar", "boundary/z.txt"]);
  });

  test("a pattern that matches nothing gives nothing", async () => {
    expect(rel(await collect("dist/*.nothing"))).toEqual([]);
  });

  describe("the patterns are independent, the paths are unique for the whole run", () => {
    test("dist, dist/a.txt", async () => {
      expect(rel(await collect("dist", "dist/a.txt"))).toEqual(["dist", "dist/a.txt"]);
    });

    test("dist/a.txt, dist", async () => {
      expect(rel(await collect("dist/a.txt", "dist"))).toEqual(["dist/a.txt", "dist"]);
    });

    test("dist/*, dist/*: every path once", async () => {
      expect(rel(await collect("dist/*", "dist/*")).sort()).toEqual(["dist/a.txt", "dist/sub", "dist/z.txt"]);
    });

    test("dist, dist: one dist", async () => {
      expect(rel(await collect("dist", "dist"))).toEqual(["dist"]);
    });

    test("dist/*, dist/sub/deep/f.txt: the archive of sub and, on its own, the file chosen by name", async () => {
      expect(rel(await collect("dist/*", "dist/sub/deep/f.txt")).sort()).toEqual(["dist/a.txt", "dist/sub", "dist/sub/deep/f.txt", "dist/z.txt"]);
    });
  });

  test("the log says which directory was taken whole and how many entries were left out", async () => {
    const log = quiet();
    await collectMatchedItems([`${root.split(path.sep).join("/")}/dist/**`], { log });
    const text = log.info.mock.calls.map(([line]) => line).join("\n");
    expect(text).toContain("taken whole");
    expect(text).toMatch(/\d+ (entry|entries) inside left out/);
  });

  test("the log names a directory taken whole also when nothing inside it was returned", async () => {
    const log = quiet();
    await collectMatchedItems([`${root.split(path.sep).join("/")}/dist/*`], { log });
    const text = log.info.mock.calls.map(([line]) => line).join("\n");
    expect(text).toContain("Directory taken whole");
    expect(text).toContain("nothing inside to leave out");
  });
});

describe("collectMatchedItems with a generator that returns a fixed order", () => {
  const dir = path.join(path.sep, "w", "dist");
  const order = [path.join(dir, "a.txt"), path.join(dir, "sub"), path.join(dir, "sub", "deep", "f.txt"), path.join(dir, "z.txt")];
  const make = () => {
    const stat = jest.fn(async file => ({ isDirectory: () => file === path.join(dir, "sub"), isFile: () => file !== path.join(dir, "sub") }));
    const createGlob = jest.fn(async () => ({ async *globGenerator() { yield* order; } }));
    return { stat, createGlob };
  };

  test("a.txt, sub, sub/deep/f.txt, z.txt: z.txt after the directory is kept (the defect of the break)", async () => {
    const { stat, createGlob } = make();
    const result = await collectMatchedItems(["dist/*"], { log: quiet(), stat, createGlob });
    expect(result.items).toEqual([order[0], order[1], order[3]]);
  });

  test("the entries inside a taken directory are not stat-ed", async () => {
    const { stat, createGlob } = make();
    await collectMatchedItems(["dist/*"], { log: quiet(), stat, createGlob });
    expect(stat.mock.calls.map(([file]) => file)).toEqual([order[0], order[1], order[3]]);
  });

  test("implicitDescendants is off and symbolic links are not followed", async () => {
    const { stat, createGlob } = make();
    await collectMatchedItems(["dist/*"], { log: quiet(), stat, createGlob });
    expect(createGlob).toHaveBeenCalledWith("dist/*", { followSymbolicLinks: false, implicitDescendants: false });
  });

  test("many sibling directories do not slow the search down: the cost follows the depth, not the count", async () => {
    const many = Array.from({ length: 20000 }, (_, index) => path.join(dir, `d${index}`));
    const stat = jest.fn(async () => ({ isDirectory: () => true, isFile: () => false }));
    const createGlob = jest.fn(async () => ({ async *globGenerator() { yield* many; } }));
    const started = Date.now();
    const result = await collectMatchedItems(["dist/*"], { log: quiet(), stat, createGlob });
    expect(result.items).toHaveLength(20000);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("an entry that cannot be read is a warning and the others go on", async () => {
    const log = quiet();
    const stat = jest.fn(async file => {
      if (file === order[0]) throw new Error("EACCES");
      return { isDirectory: () => false, isFile: () => true };
    });
    const result = await collectMatchedItems(["dist/*"], { log, stat, createGlob: make().createGlob });
    expect(log.warning).toHaveBeenCalledWith(expect.stringContaining("Could not access file"));
    expect(result.items).toEqual([order[1], order[2], order[3]]);
  });

  test("something that is neither a file nor a directory is skipped with a warning", async () => {
    const log = quiet();
    const stat = jest.fn(async () => ({ isDirectory: () => false, isFile: () => false }));
    const result = await collectMatchedItems(["dist/*"], { log, stat, createGlob: make().createGlob });
    expect(result.items).toEqual([]);
    expect(log.warning).toHaveBeenCalledWith(expect.stringContaining("Skipping non-file/non-directory"));
  });
});
