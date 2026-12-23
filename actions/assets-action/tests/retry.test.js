import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

jest.unstable_mockModule("@qubership/action-logger", () => ({
  default: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

const { retryAsync } = await import("../src/retry.js");
const { default: log } = await import("@qubership/action-logger");

describe("retryAsync", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("returns result on first successful call", async () => {
    const fn = jest.fn().mockResolvedValue("ok");
    const result = await retryAsync(fn);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("retries on failure and succeeds on second attempt", async () => {
    const fn = jest.fn()
      .mockRejectedValueOnce(new Error("fail"))
      .mockResolvedValue("ok");
    const result = await retryAsync(fn, { retries: 2, delay: 0 });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  test("throws last error after all retries exhausted", async () => {
    const fn = jest.fn().mockRejectedValue(new Error("always fails"));
    await expect(retryAsync(fn, { retries: 3, delay: 0 })).rejects.toThrow("always fails");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  test("respects custom retries count", async () => {
    const fn = jest.fn().mockRejectedValue(new Error("fail"));
    await expect(retryAsync(fn, { retries: 5, delay: 0 })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(5);
  });

  test.each([[1, [100, 100]], [2, [100, 200]], [0.5, [100, 50]]])("factor %p waits %p ms and logs the same numbers", async (factor, expected) => {
    const delays = [];
    const originalSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (callback, ms) => {
      delays.push(ms);
      return originalSetTimeout(callback, 0);
    };

    const fn = jest.fn()
      .mockRejectedValueOnce(new Error("fail"))
      .mockRejectedValueOnce(new Error("fail"))
      .mockResolvedValue("ok");

    try {
      await retryAsync(fn, { retries: 3, delay: 100, factor });
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }

    expect(delays).toEqual(expected);
    expect(log.warn.mock.calls.map(([message]) => Number(/Delay: ([0-9.]+)ms/.exec(message)[1]))).toEqual(expected);
  });

  test.each([[0], [1], [-2]])("retries %p makes one attempt and reports its error", async retries => {
    const fn = jest.fn(async () => { throw new Error("denied"); });
    await expect(retryAsync(fn, { retries, delay: 0 })).rejects.toThrow("denied");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
