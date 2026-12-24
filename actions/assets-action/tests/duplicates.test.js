import { describe, expect, test } from "@jest/globals";
import { duplicatesMessage, findDuplicateAssetNames } from "../src/duplicates.js";

const find = (items, directories = [], type = "zip") => findDuplicateAssetNames(items, new Set(directories), type);

describe("findDuplicateAssetNames", () => {
  test("two files of one name", () => {
    expect(find(["a/app.jar", "b/app.jar"])).toEqual([["app.jar", ["a/app.jar", "b/app.jar"]]]);
  });

  test("two directories of one name", () => {
    expect(find(["a/dist", "b/dist"], ["a/dist", "b/dist"])).toEqual([["dist.zip", ["a/dist", "b/dist"]]]);
  });

  test.each([["zip"], ["tar.gz"]])("a directory and a file with its archive name, %s", type => {
    const items = ["dist", `dist.${type}`];
    expect(find(items, ["dist"], type)).toEqual([[`dist.${type}`, items]]);
  });

  test("every group, groups of three among them", () => {
    const items = ["a/app.jar", "f/dist", "b/app.jar", "docs/readme.txt", "g/dist", "c/app.jar"];
    expect(find(items, ["f/dist", "g/dist"])).toEqual([
      ["app.jar", ["a/app.jar", "b/app.jar", "c/app.jar"]],
      ["dist.zip", ["f/dist", "g/dist"]],
    ]);
  });

  test("different names, letter case included", () => {
    expect(find(["a/app.jar", "b/App.jar", "dist", "dist.jar"], ["dist"])).toEqual([]);
  });

  test("an item with an unsupported archive type has no name and is not grouped", () => {
    expect(find(["a/dist", "b/dist"], ["a/dist", "b/dist"], "rar")).toEqual([]);
  });
});

test("the message lists each name with its paths", () => {
  expect(duplicatesMessage([["app.jar", ["a/app.jar", "b/app.jar"]], ["dist.zip", ["f/dist", "g/dist"]]])).toBe(
    "Duplicate release asset names detected:\n\napp.jar:\n  - a/app.jar\n  - b/app.jar\n\ndist.zip:\n  - f/dist\n  - g/dist\n\nNo assets were archived or uploaded."
  );
});
