import { describe, expect, test } from "@jest/globals";
import fs from "node:fs";
import { load as loadYaml } from "js-yaml";

import { DEFAULT_MAX_TAG_LENGTH, DEFAULT_REPLACE_SYMBOL, DEFAULT_SHORT_SHA_LENGTH } from "../src/defaults.js";

const action = loadYaml(fs.readFileSync(new URL("../action.yml", import.meta.url), "utf8"));

describe("defaults", () => {
  test.each([
    { input: "short-sha", fallback: DEFAULT_SHORT_SHA_LENGTH },
    { input: "tag-max-length", fallback: DEFAULT_MAX_TAG_LENGTH },
    { input: "replace-symbol", fallback: DEFAULT_REPLACE_SYMBOL },
  ])("the fallback for $input matches the default in action.yml", ({ input, fallback }) => {
    expect(String(fallback)).toBe(String(action.inputs[input].default));
  });
});
