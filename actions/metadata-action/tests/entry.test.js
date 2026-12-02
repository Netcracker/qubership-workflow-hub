import { beforeEach, describe, expect, jest, test } from "@jest/globals";

jest.unstable_mockModule("../src/run.js", () => ({
  default: jest.fn().mockResolvedValue(undefined),
}));

const { default: run } = await import("../src/run.js");

describe("entry point", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("index.js starts the action by calling run() once", async () => {
    expect(run).not.toHaveBeenCalled();

    await import("../src/index.js");

    expect(run).toHaveBeenCalledTimes(1);
  });
});
