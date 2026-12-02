import { describe, expect, test } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as loadYaml } from "js-yaml";

import { DEFAULT_MAX_TAG_LENGTH, DEFAULT_REPLACE_SYMBOL, DEFAULT_SHORT_SHA_LENGTH } from "../src/defaults.js";

const actionPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../action.yml");
const action = loadYaml(fs.readFileSync(actionPath, "utf8"));

describe("defaults", () => {
  test.each([
    { input: "short-sha", fallback: DEFAULT_SHORT_SHA_LENGTH },
    { input: "tag-max-length", fallback: DEFAULT_MAX_TAG_LENGTH },
    { input: "replace-symbol", fallback: DEFAULT_REPLACE_SYMBOL },
  ])("the fallback for $input matches the default in action.yml", ({ input, fallback }) => {
    expect(String(fallback)).toBe(String(action.inputs[input].default));
  });
});
