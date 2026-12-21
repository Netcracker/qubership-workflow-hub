import { describe, expect, test } from "@jest/globals";
import { MAX_ASSIGNEES, parseBoolean, parseCount, readInputs } from "../src/inputs.js";

const base = { shuffle: "", "self-assign": "false", "dry-run": "false", "skip-drafts": "false", "request-review": "false", "skip-bots": "false" };
const reader = values => name => ({ ...base, ...values })[name] ?? "";

describe("parseBoolean", () => {
  test.each([["true", true], ["TRUE", true], ["True", true], ["false", false], ["FALSE", false], ["False", false]])("%p", (value, expected) => {
    expect(parseBoolean(value)).toBe(expected);
  });
  test.each(["yes", "no", "0", "1", "off", "", " true"])("%p is not a boolean", value => {
    expect(parseBoolean(value)).toBeNull();
  });
});

describe("parseCount", () => {
  test.each([["1", 1], ["10", 10], [" 3 ", 3]])("%p", (value, expected) => expect(parseCount(value)).toBe(expected));
  test.each(["0", "11", "-1", "1.5", "abc", ""])("%p is rejected", value => expect(parseCount(value)).toBeNull());
  test("the upper bound is 10", () => expect(MAX_ASSIGNEES).toBe(10));
});

describe("readInputs", () => {
  test("returns the values", () => {
    const { values, error } = readInputs(reader({ assignees: " alice, bob ", shuffle: "2", "self-assign": "TRUE", "skip-bots": "true" }));
    expect(error).toBeUndefined();
    expect(values).toEqual({
      assigneesInput: "alice, bob", inputPath: "", inputCount: 2,
      selfAssign: true, dryRun: false, skipDrafts: false, requestReview: false, skipBots: true,
      ghTimeout: 60, retries: 0,
    });
  });

  test.each([["5", 5], ["600", 600], [" 90 ", 90], ["", 60]])("gh-timeout %p is %p seconds", (value, expected) => {
    expect(readInputs(reader({ "gh-timeout": value })).values.ghTimeout).toBe(expected);
  });

  test.each(["4", "601", "-1", "1.5", "abc", "60s"])("gh-timeout %p is rejected", value => {
    expect(readInputs(reader({ "gh-timeout": value })).error).toContain('"gh-timeout"');
  });

  test.each([["0", 0], ["3", 3], ["", 0], [" 2 ", 2]])("retries %p is %p", (value, expected) => {
    expect(readInputs(reader({ retries: value })).values.retries).toBe(expected);
  });

  test.each(["4", "-1", "1.5", "abc", "yes"])("retries %p is rejected", value => {
    expect(readInputs(reader({ retries: value })).error).toContain('"retries"');
  });

  test("gh-timeout and retries are checked after the other inputs", () => {
    expect(readInputs(reader({ "skip-bots": "x", "gh-timeout": "1", retries: "9" })).error).toContain('"skip-bots"');
    expect(readInputs(reader({ "gh-timeout": "1", retries: "9" })).error).toContain('"gh-timeout"');
  });

  test("an empty shuffle is undefined, not an error", () => {
    expect(readInputs(reader({})).values.inputCount).toBeUndefined();
  });

  test("the conflict of the sources is reported first, before any other problem", () => {
    const { error } = readInputs(reader({ assignees: "a", "configuration-path": "c.yml", shuffle: "abc", "dry-run": "x" }));
    expect(error).toBe('Inputs "assignees" and "configuration-path" cannot be used together.');
  });

  test("the first invalid value wins, in the fixed order", () => {
    const order = ["shuffle", "self-assign", "dry-run", "skip-drafts", "request-review", "skip-bots"];
    const invalid = { shuffle: "abc", "self-assign": "x", "dry-run": "x", "skip-drafts": "x", "request-review": "x", "skip-bots": "x" };
    for (let i = 0; i < order.length; i++) {
      const values = Object.fromEntries(order.slice(i).map(name => [name, invalid[name]]));
      const { error } = readInputs(reader(values));
      expect(error).toContain(`"${order[i]}"`);
    }
  });

  test.each([
    ["shuffle", { shuffle: "11" }, 'Input "shuffle" must be a whole number from 1 to 10.'],
    ["self-assign", { "self-assign": "no" }, 'Input "self-assign" must be "true" or "false".'],
    ["dry-run", { "dry-run": "" }, 'Input "dry-run" must be "true" or "false".'],
    ["skip-drafts", { "skip-drafts": "1" }, 'Input "skip-drafts" must be "true" or "false".'],
    ["request-review", { "request-review": "off" }, 'Input "request-review" must be "true" or "false".'],
    ["skip-bots", { "skip-bots": "yes" }, 'Input "skip-bots" must be "true" or "false".'],
    ["gh-timeout", { "gh-timeout": "4" }, 'Input "gh-timeout" must be a whole number of seconds from 5 to 600.'],
    ["retries", { retries: "4" }, 'Input "retries" must be a whole number from 0 to 3.'],
  ])("%s is checked", (_name, values, message) => {
    expect(readInputs(reader(values)).error).toBe(message);
  });
});
