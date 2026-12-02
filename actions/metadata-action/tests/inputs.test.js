import { beforeEach, describe, expect, jest, test } from "@jest/globals";

jest.unstable_mockModule("@actions/core", () => ({
  getInput: jest.fn(),
}));
jest.unstable_mockModule("@qubership/action-logger", () => ({
  default: { warn: jest.fn() },
}));

const core = await import("@actions/core");
const { default: log } = await import("@qubership/action-logger");
const { parseIntInRange, readInputs, resolveShortShaLength, resolveTagMaxLength } = await import("../src/inputs.js");

describe("inputs", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test.each([
    { raw: "5", options: undefined, expected: 5 },
    { raw: "0", options: undefined, expected: null },
    { raw: "abc", options: undefined, expected: null },
    { raw: "", options: undefined, expected: null },
    { raw: "40", options: { min: 1, max: 40 }, expected: 40 },
    { raw: "41", options: { min: 1, max: 40 }, expected: null },
    { raw: "12abc", options: undefined, expected: 12 },
  ])("parseIntInRange($raw) = $expected", ({ raw, options, expected }) => {
    expect(parseIntInRange(raw, options)).toBe(expected);
  });

  test("resolveTagMaxLength uses a valid value without warnings", () => {
    expect(resolveTagMaxLength("64")).toBe(64);
    expect(log.warn).not.toHaveBeenCalled();
  });

  test("resolveTagMaxLength falls back silently for an empty value and with a warning for an invalid one", () => {
    expect(resolveTagMaxLength("")).toBe(128);
    expect(resolveTagMaxLength(undefined)).toBe(128);
    expect(log.warn).not.toHaveBeenCalled();

    expect(resolveTagMaxLength("0")).toBe(128);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("Invalid tag-max-length value: 0"));
  });

  test("resolveShortShaLength accepts 1-40 and warns with the original input otherwise", () => {
    expect(resolveShortShaLength("11")).toBe(11);
    expect(log.warn).not.toHaveBeenCalled();

    expect(resolveShortShaLength("41")).toBe(7);
    expect(resolveShortShaLength("abc")).toBe(7);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("Invalid short-sha value: abc, fallback to 7"));
  });

  test("readInputs applies defaults and boolean parsing", () => {
    core.getInput.mockImplementation((name) => ({ debug: "YES", "show-report": "true", "merge-tags": "false" })[name]);

    expect(readInputs()).toEqual({
      ref: undefined,
      debug: true,
      dryRun: false,
      showReport: true,
      replaceSymbol: "-",
      mergeTags: false,
      extraTags: "",
      configPath: "./.github/metadata-action-config.yml",
      defaultTemplate: undefined,
      defaultTag: undefined,
      tagMaxLength: undefined,
      failOnUnknownPlaceholder: false,
    });
  });
});
