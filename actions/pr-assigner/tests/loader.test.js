import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";

const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), fail: jest.fn(), success: jest.fn() };
jest.unstable_mockModule("@qubership/action-logger", () => ({ default: log }));

const { default: ConfigLoader } = await import("../src/loader.js");

describe("ConfigLoader count bounds", () => {
  let dir;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-assigner-"));
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  function loadConfig(text) {
    const file = path.join(dir, "config.yml");
    fs.writeFileSync(file, text);
    return new ConfigLoader().load(file);
  }

  test.each([1, 10])("accepts count %p", count => {
    expect(loadConfig(`assignees: [alice]\ncount: ${count}\n`)).toEqual({ assignees: ["alice"], count });
  });

  test.each([0, 11, -1, 1.5])("rejects count %p", count => {
    expect(loadConfig(`assignees: [alice]\ncount: ${count}\n`)).toBeUndefined();
    expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("validation error"));
  });

  test("a file with only assignees is valid", () => {
    expect(loadConfig("assignees: [alice]\n")).toEqual({ assignees: ["alice"] });
  });

  test.each(["selfAssign: true", "selfAssign: false", "self-assign: true", "unknown: 1"])("rejects the key %p", line => {
    expect(loadConfig(`assignees: [alice]\n${line}\n`)).toBeUndefined();
    expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("validation error"));
  });

  test("the shuffle key is accepted by the schema, even above 10", () => {
    expect(loadConfig("assignees: [alice]\nshuffle: 15\n")).toEqual({ assignees: ["alice"], shuffle: 15 });
  });

  test.each(["assignees: [alice]\nunknown: 1\n", "assignees: [\n"])("an optional file that is unusable only warns", text => {
    log.fail.mockClear();
    log.warn.mockClear();
    const file = path.join(dir, "optional.yml");
    fs.writeFileSync(file, text);
    expect(new ConfigLoader().load(file, { optional: true })).toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("is ignored"));
    expect(log.fail).not.toHaveBeenCalled();
  });

  test.each([[true], [false]])("a file that cannot be read is reported, optional: %p", optional => {
    log.fail.mockClear();
    log.warn.mockClear();
    const unreadable = path.join(dir, `folder-${optional}`);
    fs.mkdirSync(unreadable);
    expect(new ConfigLoader().load(unreadable, { optional })).toBeUndefined();
    const [used, unused] = optional ? [log.warn, log.fail] : [log.fail, log.warn];
    expect(used).toHaveBeenCalledWith(expect.stringContaining("Error reading configuration file"));
    expect(unused).not.toHaveBeenCalled();
  });
});
