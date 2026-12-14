import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { setImmediate as nextTick } from "node:timers";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockCreateDispatchEvent = jest.fn();
const mockGetInput = jest.fn();
const mockSetOutput = jest.fn();
const mockGetOctokit = jest.fn();
const mockLog = { info: jest.fn(), success: jest.fn(), fail: jest.fn(), warn: jest.fn() };
let inputs;
const originalGithubToken = process.env.GITHUB_TOKEN;

jest.unstable_mockModule("@actions/core", () => ({
  getInput: mockGetInput,
  setOutput: mockSetOutput,
}));
jest.unstable_mockModule("@actions/github", () => ({
  getOctokit: mockGetOctokit,
  context: {
    repo: { owner: "test-owner", repo: "test-repo" },
    sha: "abc123",
    ref: "refs/heads/main",
    actor: "octocat",
  },
}));
const mockSleep = jest.fn();
jest.unstable_mockModule("node:timers/promises", () => ({ setTimeout: mockSleep }));
jest.unstable_mockModule("@qubership/action-logger", () => ({
  default: mockLog,
}));

async function executeAction() {
  const { default: execution } = await import("../src/index.js");
  await execution;
}

describe("custom-event", () => {
  afterEach(() => {
    if (originalGithubToken === undefined) {
      delete process.env.GITHUB_TOKEN;
    } else {
      process.env.GITHUB_TOKEN = originalGithubToken;
    }
  });

  beforeEach(() => {
    delete process.env.GITHUB_TOKEN;
    jest.resetModules();
    jest.resetAllMocks();
    inputs = {
      "event-type": "my-event",
      "github-token": "fake-token",
      "client-payload": '{"key":"value"}',
    };
    // Mirrors @actions/core: "required" is checked on the raw value, which is trimmed afterwards.
    mockGetInput.mockImplementation((name, options) => {
      const value = inputs[name] || "";
      if (options?.required && !value) {
        throw new Error("Input required and not supplied: " + name);
      }
      return value.trim();
    });
    mockGetOctokit.mockReturnValue({
      rest: { repos: { createDispatchEvent: mockCreateDispatchEvent } },
    });
    mockCreateDispatchEvent.mockResolvedValue({ status: 204 });
    mockSleep.mockResolvedValue(undefined);
  });

  test("dispatches once with the configured token and payload and publishes the status", async () => {
    await executeAction();

    expect(mockGetOctokit).toHaveBeenCalledWith("fake-token");
    expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
    expect(mockCreateDispatchEvent).toHaveBeenCalledWith({
      owner: "test-owner",
      repo: "test-repo",
      event_type: "my-event",
      client_payload: { key: "value" },
    });
    expect(mockSetOutput).toHaveBeenCalledWith("status", 204);
    expect(mockLog.success).toHaveBeenCalledWith(expect.stringContaining("my-event"));
    expect(mockLog.fail).not.toHaveBeenCalled();
  });

  test("dispatches an empty object when client-payload is empty", async () => {
    inputs["client-payload"] = "";

    await executeAction();

    expect(mockCreateDispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ client_payload: {} })
    );
    expect(mockSetOutput).toHaveBeenCalledWith("status", 204);
    expect(mockLog.fail).not.toHaveBeenCalled();
  });

  test.each([
    { overrides: { owner: "other-owner" }, owner: "other-owner", repo: "test-repo" },
    { overrides: { repo: "other-repo" }, owner: "test-owner", repo: "other-repo" },
    { overrides: { owner: "other-owner", repo: "other-repo" }, owner: "other-owner", repo: "other-repo" },
  ])("dispatches to the requested repository for $overrides", async ({ overrides, owner, repo }) => {
    Object.assign(inputs, overrides);

    await executeAction();

    expect(mockCreateDispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ owner, repo })
    );
    expect(mockSetOutput).toHaveBeenCalledWith("status", 204);
    expect(mockLog.fail).not.toHaveBeenCalled();
  });

  test("reports invalid JSON and stops before dispatch", async () => {
    inputs["client-payload"] = "not-valid-json{";

    await executeAction();

    expect(mockLog.fail).toHaveBeenCalledTimes(1);
    expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("Failed to parse client_payload"));
    expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
    expect(mockSetOutput).not.toHaveBeenCalled();
    expect(mockLog.success).not.toHaveBeenCalled();
  });

  describe("input validation before dispatch", () => {
    const expectRejectedBeforeApi = (message) => {
      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining(message));
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockSetOutput).not.toHaveBeenCalled();
      expect(mockLog.success).not.toHaveBeenCalled();
    };

    test.each([
      { name: "an array", value: '["s3cr3t-value"]' },
      { name: "a string", value: '"s3cr3t-value"' },
      { name: "a number", value: "42" },
      { name: "a boolean", value: "true" },
      { name: "null", value: "null" },
    ])("rejects a payload that is $name", async ({ value }) => {
      inputs["client-payload"] = value;

      await executeAction();

      expectRejectedBeforeApi("client-payload must be a JSON object");
      expect(mockLog.fail).not.toHaveBeenCalledWith(expect.stringContaining("s3cr3t-value"));
    });

    const payloadWith = (count) =>
      JSON.stringify(Object.fromEntries(Array.from({ length: count }, (_, i) => [`key${i}`, "s3cr3t-value"])));

    test("accepts a payload with exactly 10 top-level properties", async () => {
      inputs["client-payload"] = payloadWith(10);

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("rejects a payload with 11 top-level properties without echoing it", async () => {
      inputs["client-payload"] = payloadWith(11);

      await executeAction();

      expectRejectedBeforeApi("client-payload has 11 top-level properties, GitHub allows at most 10");
      expect(mockLog.fail).not.toHaveBeenCalledWith(expect.stringContaining("s3cr3t-value"));
    });

    test("counts only top-level properties", async () => {
      inputs["client-payload"] = JSON.stringify({
        nested: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`key${i}`, i])),
      });

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test.each([
      { name: "spaces", value: "   " },
      { name: "a tab", value: "\t" },
      { name: "a new line and a space", value: "\n " },
    ])("rejects an event-type made of $name even when a token is set", async ({ value }) => {
      inputs["event-type"] = value;
      expect(inputs["github-token"]).toBe("fake-token");

      await executeAction();

      expectRejectedBeforeApi("event-type must not be empty");
    });

    test("trims the surrounding whitespace of an event-type", async () => {
      inputs["event-type"] = "  my-event  ";

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ event_type: "my-event" }));
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("accepts an event-type of exactly 100 characters", async () => {
      inputs["event-type"] = "e".repeat(100);

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ event_type: "e".repeat(100) }));
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("counts an event-type in characters, not UTF-16 units", async () => {
      inputs["event-type"] = "😀".repeat(100);

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ event_type: "😀".repeat(100) }));
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("rejects 101 multibyte characters in the event-type", async () => {
      inputs["event-type"] = "😀".repeat(101);

      await executeAction();

      expectRejectedBeforeApi("event-type is 101 characters long, GitHub allows at most 100");
    });

    test("rejects an event-type longer than 100 characters without echoing it", async () => {
      inputs["event-type"] = "e".repeat(101);

      await executeAction();

      expectRejectedBeforeApi("event-type is 101 characters long, GitHub allows at most 100");
      expect(mockLog.fail).not.toHaveBeenCalledWith(expect.stringContaining("e".repeat(101)));
    });
  });

  test("reports a rejected API request without publishing a successful status", async () => {
    mockCreateDispatchEvent.mockRejectedValue(new Error("Resource not accessible by integration"));

    await executeAction();

    expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
    expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("Resource not accessible by integration"));
    expect(mockSetOutput).not.toHaveBeenCalledWith("status", expect.anything());
    expect(mockLog.success).not.toHaveBeenCalled();
  });

  describe("payload content is kept out of the logs", () => {
    const loggedText = () =>
      Object.values(mockLog)
        .flatMap((fn) => fn.mock.calls.flat())
        .join("\n");

    test("does not log the payload on a successful dispatch", async () => {
      inputs["client-payload"] = '{"secret":"s3cr3t-value","nested":{"token":"t0ken-value"}}';

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      const logged = loggedText();
      expect(logged).not.toContain("s3cr3t-value");
      expect(logged).not.toContain("t0ken-value");
      expect(logged).not.toContain("nested");
    });

    test("logs the event type, the target repository and the payload size", async () => {
      inputs["client-payload"] = '{"key":"value"}';

      await executeAction();

      expect(mockLog.info).toHaveBeenCalledWith("Event name: my-event");
      expect(mockLog.info).toHaveBeenCalledWith("Target repository: test-owner/test-repo");
      expect(mockLog.info).toHaveBeenCalledWith("Client payload size: 15 bytes");
    });

    test("reports the payload size in bytes, not characters", async () => {
      inputs["client-payload"] = '{"k":"é"}';

      await executeAction();

      expect(mockLog.info).toHaveBeenCalledWith("Client payload size: 10 bytes");
    });

    test("does not echo the body of a 422 API response in the error", async () => {
      inputs["client-payload"] = '{"secret":"s3cr3t-value"}';
      mockCreateDispatchEvent.mockRejectedValue(
        Object.assign(new Error("Invalid request.\n\nFor 'properties/client_payload', \"s3cr3t-value\" is not an object."), {
          status: 422,
        })
      );

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("HTTP 422"));
      expect(loggedText()).not.toContain("s3cr3t-value");
    });

    test.each([
      { status: 401, hint: "check github-token" },
      { status: 403, hint: "check the token permissions" },
      { status: 404, hint: "not found or is not accessible" },
      { status: 500, hint: "GitHub API request failed" },
    ])("reports a fixed message instead of the API text for HTTP $status", async ({ status, hint }) => {
      mockCreateDispatchEvent.mockRejectedValue(
        Object.assign(new Error("Server text with s3cr3t-value\nsecond line"), { status, response: { headers: {} } })
      );

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining(hint));
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining(`(HTTP ${status})`));
      expect(loggedText()).not.toContain("s3cr3t-value");
      expect(loggedText()).not.toContain("Server text");
    });

    test("does not echo a fragment of invalid JSON in the error", async () => {
      inputs["client-payload"] = "s3cr3t-fragment{";

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(
        expect.stringContaining("Failed to parse client_payload: the value is not valid JSON")
      );
      expect(loggedText()).not.toContain("s3cr3t-fragment");
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
    });
  });

  test("rejects a missing required event-type input", async () => {
    inputs["event-type"] = "";

    await executeAction();

    expect(mockGetInput).toHaveBeenCalledWith("event-type", { required: true });
    expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("Input required and not supplied: event-type"));
    expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
    expect(mockSetOutput).not.toHaveBeenCalled();
    expect(mockLog.success).not.toHaveBeenCalled();
  });

  describe("dry run", () => {
    const expectNothingSent = () => {
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockSetOutput).not.toHaveBeenCalledWith("status", expect.anything());
      expect(mockLog.success).not.toHaveBeenCalled();
    };

    test.each([undefined, "", "false", "FALSE", " False "])("sends the event when dry-run is %j", async (value) => {
      if (value !== undefined) inputs["dry-run"] = value;

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockSetOutput).toHaveBeenCalledWith("status", 204);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test.each(["true", "TRUE", "True", " true "])("sends nothing when dry-run is %j", async (value) => {
      inputs["dry-run"] = value;

      await executeAction();

      expectNothingSent();
      expect(mockLog.fail).not.toHaveBeenCalled();
      expect(mockLog.info).toHaveBeenCalledWith(expect.stringContaining("Nothing was sent"));
    });

    test("needs no token and creates no client", async () => {
      inputs["dry-run"] = "true";
      inputs["github-token"] = "";

      await executeAction();

      expectNothingSent();
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("does not set the status output, so 204 always means a real response", async () => {
      inputs["dry-run"] = "true";

      await executeAction();

      expect(mockSetOutput).not.toHaveBeenCalledWith("status", expect.anything());
    });

    test("reports the event type, the resolved target and the payload size, not the payload", async () => {
      inputs["dry-run"] = "true";
      inputs.owner = "other-owner";
      inputs["client-payload"] = '{"secret":"s3cr3t-value"}';

      await executeAction();

      expect(mockLog.info).toHaveBeenCalledWith("Event name: my-event");
      expect(mockLog.info).toHaveBeenCalledWith("Target repository: other-owner/test-repo");
      expect(mockLog.info).toHaveBeenCalledWith(expect.stringContaining("Client payload size:"));
      const logged = Object.values(mockLog)
        .flatMap((fn) => fn.mock.calls.flat())
        .join("\n");
      expect(logged).not.toContain("s3cr3t-value");
    });

    test.each(["yes", "ture", "1", "on", "tru e"])("fails on the invalid value %j before anything else", async (value) => {
      inputs["dry-run"] = value;

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("dry-run must be true or false"));
      expectNothingSent();
    });

    test.each([
      { name: "a payload that is not an object", overrides: { "client-payload": "[]" }, message: "client-payload must be a JSON object" },
      { name: "an event-type that is too long", overrides: { "event-type": "e".repeat(101) }, message: "event-type is 101 characters long" },
      { name: "an event-type made of spaces", overrides: { "event-type": "   " }, message: "event-type must not be empty" },
    ])("still rejects $name", async ({ overrides, message }) => {
      inputs["dry-run"] = "true";
      Object.assign(inputs, overrides);

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining(message));
      expectNothingSent();
    });
  });

  describe("github token", () => {
    test("an explicit github-token input takes priority over GITHUB_TOKEN", async () => {
      process.env.GITHUB_TOKEN = "env-token";

      await executeAction();

      expect(mockGetOctokit).toHaveBeenCalledTimes(1);
      expect(mockGetOctokit).toHaveBeenCalledWith("fake-token");
      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("falls back to GITHUB_TOKEN when the github-token input is not set", async () => {
      inputs["github-token"] = "";
      process.env.GITHUB_TOKEN = "env-token";

      await executeAction();

      expect(mockGetOctokit).toHaveBeenCalledWith("env-token");
      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockSetOutput).toHaveBeenCalledWith("status", 204);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("does not demand github-token as a required input", async () => {
      inputs["github-token"] = "";
      process.env.GITHUB_TOKEN = "env-token";

      await executeAction();

      expect(mockGetInput).not.toHaveBeenCalledWith("github-token", { required: true });
    });

    test("fails once with a clear message before creating the client when there is no token", async () => {
      inputs["github-token"] = "";

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("GitHub token is required"));
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockSetOutput).not.toHaveBeenCalledWith("status", expect.anything());
      expect(mockLog.success).not.toHaveBeenCalled();
    });
  });

  describe("inject-context", () => {
    const originalRunId = process.env.GITHUB_RUN_ID;
    const expectedContext = {
      sha: "abc123",
      ref: "refs/heads/main",
      "run-id": "98765",
      actor: "octocat",
      repository: "test-owner/test-repo",
    };
    const payloadWith = (count) =>
      JSON.stringify(Object.fromEntries(Array.from({ length: count }, (_, i) => [`key${i}`, "s3cr3t-value"])));
    const expectRejectedBeforeApi = (message) => {
      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining(message));
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockSetOutput).not.toHaveBeenCalled();
    };

    beforeEach(() => {
      process.env.GITHUB_RUN_ID = "98765";
    });

    afterEach(() => {
      if (originalRunId === undefined) {
        delete process.env.GITHUB_RUN_ID;
      } else {
        process.env.GITHUB_RUN_ID = originalRunId;
      }
    });

    test.each([undefined, "", "false", "FALSE", " False "])(
      "sends the payload unchanged when inject-context is %j",
      async (value) => {
        if (value !== undefined) inputs["inject-context"] = value;
        inputs["client-payload"] = '{"key":"value","context":{"own":1}}';

        await executeAction();

        expect(mockCreateDispatchEvent).toHaveBeenCalledWith(
          expect.objectContaining({ client_payload: { key: "value", context: { own: 1 } } })
        );
        expect(mockLog.fail).not.toHaveBeenCalled();
      }
    );

    test.each(["true", "TRUE", " True "])("adds the run context when inject-context is %j", async (value) => {
      inputs["inject-context"] = value;

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockCreateDispatchEvent).toHaveBeenCalledWith(
        expect.objectContaining({ client_payload: { key: "value", context: expectedContext } })
      );
      expect(typeof mockCreateDispatchEvent.mock.calls[0][0].client_payload.context["run-id"]).toBe("string");
      expect(mockSetOutput).toHaveBeenCalledWith("status", 204);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("adds the context to an empty payload", async () => {
      inputs["inject-context"] = "true";
      inputs["client-payload"] = "";

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledWith(
        expect.objectContaining({ client_payload: { context: expectedContext } })
      );
    });

    test("reports the sending repository, not the target one", async () => {
      inputs["inject-context"] = "true";
      inputs.owner = "other-owner";
      inputs.repo = "other-repo";

      await executeAction();

      const sent = mockCreateDispatchEvent.mock.calls[0][0];
      expect(sent.owner).toBe("other-owner");
      expect(sent.repo).toBe("other-repo");
      expect(sent.client_payload.context.repository).toBe("test-owner/test-repo");
    });

    test.each(["yes", "ture", "1", "on", "tru e"])("fails on the invalid value %j before anything else", async (value) => {
      inputs["inject-context"] = value;

      await executeAction();

      expectRejectedBeforeApi("inject-context must be true or false");
    });

    test.each([
      { name: "an object", value: '{"s3cr3t-key":1,"context":{"own":"s3cr3t-value"}}' },
      { name: "null", value: '{"context":null}' },
    ])("fails without overwriting when the payload already has context as $name", async ({ value }) => {
      inputs["inject-context"] = "true";
      inputs["client-payload"] = value;

      await executeAction();

      expectRejectedBeforeApi('client-payload already has a "context" property');
      expect(mockLog.fail).not.toHaveBeenCalledWith(expect.stringContaining("s3cr3t"));
    });

    test("checks that the payload is an object before adding the context", async () => {
      inputs["inject-context"] = "true";
      inputs["client-payload"] = '["s3cr3t-value"]';

      await executeAction();

      expectRejectedBeforeApi("client-payload must be a JSON object");
    });

    test("accepts 9 user properties, because the context makes the tenth", async () => {
      inputs["inject-context"] = "true";
      inputs["client-payload"] = payloadWith(9);

      await executeAction();

      const sent = mockCreateDispatchEvent.mock.calls[0][0].client_payload;
      expect(Object.keys(sent)).toHaveLength(10);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("rejects 10 user properties and names the injected context", async () => {
      inputs["inject-context"] = "true";
      inputs["client-payload"] = payloadWith(10);

      await executeAction();

      expectRejectedBeforeApi("11 top-level properties including the injected context");
      expect(mockLog.fail).not.toHaveBeenCalledWith(expect.stringContaining("s3cr3t-value"));
    });

    test("still accepts 10 user properties without the option", async () => {
      inputs["client-payload"] = payloadWith(10);

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("a dry run adds the context, reports the final size and sends nothing", async () => {
      inputs["inject-context"] = "true";
      inputs["dry-run"] = "true";
      inputs["client-payload"] = '{"note":"s3cr3t-значение"}';

      await executeAction();

      const finalPayload = { note: "s3cr3t-значение", context: expectedContext };
      const bytes = Buffer.byteLength(JSON.stringify(finalPayload));
      expect(mockLog.info).toHaveBeenCalledWith(`Client payload size: ${bytes} bytes`);
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockSetOutput).not.toHaveBeenCalledWith("status", expect.anything());
      expect(mockLog.fail).not.toHaveBeenCalled();
      const logged = Object.values(mockLog)
        .flatMap((fn) => fn.mock.calls.flat())
        .join("\n");
      for (const secret of ["s3cr3t", "abc123", "octocat", "98765", "refs/heads/main"]) {
        expect(logged).not.toContain(secret);
      }
    });
  });

  describe("payload-size and target outputs", () => {
    const outputsOf = () => Object.fromEntries(mockSetOutput.mock.calls);

    test("a real run sets both outputs together with the status", async () => {
      await executeAction();

      expect(outputsOf()).toEqual({ "payload-size": Buffer.byteLength('{"key":"value"}'), target: "test-owner/test-repo", status: 204, attempts: 1 });
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("target uses the owner and repo inputs", async () => {
      inputs.owner = "other-owner";
      inputs.repo = "other-repo";

      await executeAction();

      expect(outputsOf().target).toBe("other-owner/other-repo");
    });

    test("payload-size counts multibyte characters in bytes and matches the log", async () => {
      inputs["client-payload"] = '{"note":"значение"}';

      await executeAction();

      const bytes = Buffer.byteLength('{"note":"значение"}');
      expect(bytes).toBeGreaterThan('{"note":"значение"}'.length);
      expect(outputsOf()["payload-size"]).toBe(bytes);
      expect(mockLog.info).toHaveBeenCalledWith(`Client payload size: ${bytes} bytes`);
    });

    test("payload-size includes the injected context", async () => {
      inputs["inject-context"] = "true";

      await executeAction();

      const sent = mockCreateDispatchEvent.mock.calls[0][0].client_payload;
      expect(outputsOf()["payload-size"]).toBe(Buffer.byteLength(JSON.stringify(sent)));
      expect(sent.context).toBeDefined();
    });

    test("a dry run sets payload-size and target but not status", async () => {
      inputs["dry-run"] = "true";
      inputs.owner = "other-owner";

      await executeAction();

      expect(outputsOf()).toEqual({ "payload-size": Buffer.byteLength('{"key":"value"}'), target: "other-owner/test-repo" });
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
    });

    test.each([
      { name: "invalid JSON", value: "{s3cr3t" },
      { name: "a payload that is not an object", value: '["s3cr3t-value"]' },
    ])("sets no output when the input is rejected: $name", async ({ value }) => {
      inputs["client-payload"] = value;

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockSetOutput).not.toHaveBeenCalled();
    });

    test("keeps both outputs but not the status when the request fails", async () => {
      mockCreateDispatchEvent.mockRejectedValue(Object.assign(new Error("denied"), { status: 403 }));

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(outputsOf()).toEqual({ "payload-size": Buffer.byteLength('{"key":"value"}'), target: "test-owner/test-repo", attempts: 1 });
    });

    test("no output holds a value of the payload", async () => {
      inputs["client-payload"] = '{"key":"s3cr3t-value"}';

      await executeAction();

      expect(JSON.stringify(mockSetOutput.mock.calls)).not.toContain("s3cr3t");
    });
  });

  describe("payload-file and payload-vars", () => {
    const savedEnv = {};
    const touched = ["GITHUB_WORKSPACE", "GITHUB_RUN_ID", "VAR_A", "VAR_B", "VAR_EMPTY", "VAR_SECRET", "key0"];
    let workspace;
    let outside;

    const writeFile = (name, content) => {
      const file = path.join(workspace, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
      return file;
    };
    const sentPayload = () => mockCreateDispatchEvent.mock.calls[0][0].client_payload;
    const expectRejectedBeforeApi = (message) => {
      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining(message));
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockSetOutput).not.toHaveBeenCalled();
    };
    const allLogged = () =>
      Object.values(mockLog)
        .flatMap((fn) => fn.mock.calls.flat())
        .join("\n");

    beforeEach(() => {
      for (const name of touched) savedEnv[name] = process.env[name];
      workspace = fs.mkdtempSync(path.join(os.tmpdir(), "custom-event-ws-"));
      outside = fs.mkdtempSync(path.join(os.tmpdir(), "custom-event-out-"));
      process.env.GITHUB_WORKSPACE = workspace;
      inputs["client-payload"] = "";
    });

    afterEach(() => {
      for (const name of touched) {
        if (savedEnv[name] === undefined) delete process.env[name];
        else process.env[name] = savedEnv[name];
      }
      fs.rmSync(workspace, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    });

    test("an unset client-payload and payload-file still send an empty object", async () => {
      await executeAction();

      expect(sentPayload()).toEqual({});
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("sends the object of payload-file", async () => {
      writeFile("data/payload.json", '{"version":"1.2.3","environment":"staging"}');
      inputs["payload-file"] = "data/payload.json";

      await executeAction();

      expect(sentPayload()).toEqual({ version: "1.2.3", environment: "staging" });
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("fails when client-payload and payload-file are both set", async () => {
      writeFile("payload.json", '{"a":1}');
      inputs["payload-file"] = "payload.json";
      inputs["client-payload"] = '{"b":2}';

      await executeAction();

      expectRejectedBeforeApi("client-payload and payload-file cannot be used together");
    });

    test("fails when the file is missing", async () => {
      inputs["payload-file"] = "missing.json";

      await executeAction();

      expectRejectedBeforeApi("payload-file was not found or is not readable");
    });

    test("fails on a directory", async () => {
      fs.mkdirSync(path.join(workspace, "dir"));
      inputs["payload-file"] = "dir";

      await executeAction();

      expectRejectedBeforeApi("payload-file must be a regular file");
    });

    test("fails on invalid JSON without quoting the content", async () => {
      writeFile("payload.json", "{s3cr3t-value");
      inputs["payload-file"] = "payload.json";

      await executeAction();

      expectRejectedBeforeApi("payload-file does not contain valid JSON");
      expect(allLogged()).not.toContain("s3cr3t");
    });

    test("fails on an empty file", async () => {
      writeFile("payload.json", "");
      inputs["payload-file"] = "payload.json";

      await executeAction();

      expectRejectedBeforeApi("payload-file does not contain valid JSON");
    });

    test("fails when the file does not hold an object", async () => {
      writeFile("payload.json", '["s3cr3t-value"]');
      inputs["payload-file"] = "payload.json";

      await executeAction();

      expectRejectedBeforeApi("client-payload must be a JSON object");
      expect(allLogged()).not.toContain("s3cr3t");
    });

    const fileOfSize = (size) => '{"k":"' + "a".repeat(size - 8) + '"}';

    test("accepts a file of exactly 64 KiB", async () => {
      writeFile("exact.json", fileOfSize(64 * 1024));
      inputs["payload-file"] = "exact.json";

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("rejects a file larger than 64 KiB", async () => {
      writeFile("big.json", fileOfSize(64 * 1024 + 1));
      inputs["payload-file"] = "big.json";

      await executeAction();

      expectRejectedBeforeApi("payload-file is larger than 64 KiB");
    });

    test("rejects a path that leaves the workspace with ..", async () => {
      fs.writeFileSync(path.join(outside, "secret.json"), '{"a":1}');
      inputs["payload-file"] = path.join("..", path.basename(outside), "secret.json");

      await executeAction();

      expectRejectedBeforeApi("payload-file must be a relative path inside the workspace");
    });

    test("rejects an absolute path outside the workspace", async () => {
      const file = path.join(outside, "secret.json");
      fs.writeFileSync(file, '{"a":1}');
      inputs["payload-file"] = file;

      await executeAction();

      expectRejectedBeforeApi("payload-file must be a relative path inside the workspace");
    });

    test.each([
      { name: "a .. segment that stays inside", value: "data/../payload.json" },
      { name: "a backslash .. segment", value: "data\\..\\payload.json" },
      { name: "a drive path", value: "C:payload.json" },
      { name: "a NUL byte", value: "payload.json\0.txt" },
    ])("rejects the raw path with $name", async ({ value }) => {
      writeFile("payload.json", '{"a":1}');
      fs.mkdirSync(path.join(workspace, "data"), { recursive: true });
      inputs["payload-file"] = value;

      await executeAction();

      expectRejectedBeforeApi("payload-file must be a relative path inside the workspace");
    });

    test.each(["dry-run", "inject-context"])("reports an invalid %s before the conflict of the sources", async (name) => {
      writeFile("payload.json", '{"a":1}');
      inputs["payload-file"] = "payload.json";
      inputs["client-payload"] = '{"b":2}';
      inputs[name] = "ture";

      await executeAction();

      expectRejectedBeforeApi(`${name} must be true or false`);
    });

    test("rejects an absolute path even when it points inside the workspace", async () => {
      inputs["payload-file"] = writeFile("payload.json", '{"a":1}');

      await executeAction();

      expectRejectedBeforeApi("payload-file must be a relative path inside the workspace");
    });

    test("reports the conflict of the sources before a missing event-type and an invalid payload-vars", async () => {
      writeFile("payload.json", '{"a":1}');
      inputs["payload-file"] = "payload.json";
      inputs["client-payload"] = '{"b":2}';
      inputs["payload-vars"] = "1BAD";
      inputs["event-type"] = "";

      await executeAction();

      expectRejectedBeforeApi("client-payload and payload-file cannot be used together");
    });

    test("accepts names that only start with two dots", async () => {
      writeFile("..data/..payload.json", '{"a":1}');
      inputs["payload-file"] = "..data/..payload.json";

      await executeAction();

      expect(sentPayload()).toEqual({ a: 1 });
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    const fifoTest = process.platform === "win32" ? test.skip : test;
    fifoTest("rejects a named pipe without waiting for a writer", async () => {
      execFileSync("mkfifo", [path.join(workspace, "pipe.json")]);
      inputs["payload-file"] = "pipe.json";

      await executeAction();

      expectRejectedBeforeApi("payload-file must be a regular file");
    });

    test("rejects a link that leaves the workspace", async () => {
      fs.writeFileSync(path.join(outside, "secret.json"), '{"a":1}');
      fs.symlinkSync(outside, path.join(workspace, "link"), "junction");
      inputs["payload-file"] = "link/secret.json";

      await executeAction();

      expectRejectedBeforeApi("payload-file must be a relative path inside the workspace");
    });

    test("payload-vars adds the variables as strings, split by commas, spaces and new lines", async () => {
      process.env.VAR_A = "1.2.3";
      process.env.VAR_B = "42";
      process.env.VAR_EMPTY = "";
      inputs["client-payload"] = '{"key":"value"}';
      inputs["payload-vars"] = "VAR_A, VAR_B\nVAR_EMPTY VAR_A";

      await executeAction();

      expect(sentPayload()).toEqual({ key: "value", VAR_A: "1.2.3", VAR_B: "42", VAR_EMPTY: "" });
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("payload-vars works together with payload-file", async () => {
      writeFile("payload.json", '{"a":1}');
      process.env.VAR_A = "x";
      inputs["payload-file"] = "payload.json";
      inputs["payload-vars"] = "VAR_A";

      await executeAction();

      expect(sentPayload()).toEqual({ a: 1, VAR_A: "x" });
    });

    test.each(["1BAD", "has-dash", "a.b", "VAR_A;rm"])("rejects the invalid variable name %j", async (name) => {
      inputs["payload-vars"] = name;

      await executeAction();

      expectRejectedBeforeApi("payload-vars has an invalid variable name");
    });

    test("fails on a variable that is not set, naming it but never a value", async () => {
      process.env.VAR_A = "s3cr3t-value";
      delete process.env.VAR_B;
      inputs["payload-vars"] = "VAR_A VAR_B";

      await executeAction();

      expectRejectedBeforeApi("the variable VAR_B listed in payload-vars is not set");
      expect(allLogged()).not.toContain("s3cr3t");
    });

    test("fails when a variable name is already a property and does not overwrite it", async () => {
      process.env.VAR_A = "from-env";
      inputs["client-payload"] = '{"VAR_A":"from-payload"}';
      inputs["payload-vars"] = "VAR_A";

      await executeAction();

      expectRejectedBeforeApi("the variable VAR_A listed in payload-vars is already a property of the payload");
    });

    test("builds the payload in the order payload, variables, context", async () => {
      process.env.VAR_A = "x";
      process.env.GITHUB_RUN_ID = "98765";
      inputs["client-payload"] = '{"first":1}';
      inputs["payload-vars"] = "VAR_A";
      inputs["inject-context"] = "true";

      await executeAction();

      expect(Object.keys(sentPayload())).toEqual(["first", "VAR_A", "context"]);
    });

    test("checks the limit on the final payload and names payload-vars", async () => {
      process.env.VAR_A = "x";
      process.env.VAR_B = "y";
      inputs["client-payload"] = JSON.stringify(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`key${i}`, 1])));
      inputs["payload-vars"] = "VAR_A VAR_B";

      await executeAction();

      expectRejectedBeforeApi("11 top-level properties including the properties added by payload-vars");
    });

    test("names both payload-vars and the context when together they overflow the limit", async () => {
      process.env.VAR_A = "x";
      process.env.GITHUB_RUN_ID = "98765";
      inputs["client-payload"] = JSON.stringify(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`key${i}`, 1])));
      inputs["payload-vars"] = "VAR_A";
      inputs["inject-context"] = "true";

      await executeAction();

      expectRejectedBeforeApi("including the properties added by payload-vars and the injected context");
    });

    test("a dry run reads the file and the variables, reports the real size and logs no values", async () => {
      writeFile("payload.json", '{"note":"s3cr3t-значение"}');
      process.env.VAR_SECRET = "s3cr3t-from-env";
      inputs["payload-file"] = "payload.json";
      inputs["payload-vars"] = "VAR_SECRET";
      inputs["dry-run"] = "true";

      await executeAction();

      const bytes = Buffer.byteLength(JSON.stringify({ note: "s3cr3t-значение", VAR_SECRET: "s3cr3t-from-env" }));
      expect(mockLog.info).toHaveBeenCalledWith(`Client payload size: ${bytes} bytes`);
      expect(mockSetOutput).toHaveBeenCalledWith("payload-size", bytes);
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockLog.fail).not.toHaveBeenCalled();
      expect(allLogged()).not.toContain("s3cr3t");
    });

    test("a dry run fails on the same errors", async () => {
      inputs["payload-file"] = "missing.json";
      inputs["dry-run"] = "true";

      await executeAction();

      expectRejectedBeforeApi("payload-file was not found or is not readable");
    });
  });

  describe("retry", () => {
    const apiError = (status, headers) => Object.assign(new Error("s3cr3t-response-text"), { status, response: { headers } });
    const outputsOf = () => Object.fromEntries(mockSetOutput.mock.calls);
    const pauses = () => mockSleep.mock.calls.map(([ms]) => ms / 1000);
    const expectRejectedBeforeApi = (message) => {
      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining(message));
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockSetOutput).not.toHaveBeenCalled();
    };

    test("makes a single attempt by default, also after a retryable failure", async () => {
      mockCreateDispatchEvent.mockRejectedValue(apiError(503));

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockSleep).not.toHaveBeenCalled();
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("(HTTP 503)"));
      expect(outputsOf().attempts).toBe(1);
    });

    test.each([
      { name: "a network error", error: new Error("fetch failed") },
      { name: "HTTP 500", error: apiError(500) },
      { name: "HTTP 502", error: apiError(502) },
      { name: "HTTP 503", error: apiError(503) },
      { name: "HTTP 504", error: apiError(504) },
      { name: "HTTP 429", error: apiError(429) },
      { name: "HTTP 403 with retry-after", error: apiError(403, { "retry-after": "3" }) },
    ])("repeats after $name and reports the success", async ({ error }) => {
      inputs.retries = "2";
      mockCreateDispatchEvent.mockRejectedValueOnce(error).mockResolvedValueOnce({ status: 204 });

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(2);
      expect(mockSleep).toHaveBeenCalledTimes(1);
      expect(outputsOf()).toMatchObject({ status: 204, attempts: 2 });
      expect(mockLog.fail).not.toHaveBeenCalled();
      expect(mockLog.success).toHaveBeenCalledTimes(1);
    });

    test.each([
      { name: "HTTP 401", error: apiError(401) },
      { name: "HTTP 404", error: apiError(404) },
      { name: "HTTP 422", error: apiError(422) },
      { name: "a plain HTTP 403", error: apiError(403, {}) },
    ])("does not repeat after $name", async ({ error }) => {
      inputs.retries = "3";
      mockCreateDispatchEvent.mockRejectedValue(error);

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockSleep).not.toHaveBeenCalled();
      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(outputsOf()).toMatchObject({ attempts: 1 });
      expect(outputsOf().status).toBeUndefined();
    });

    test("doubles the pause and caps it at 60 seconds", async () => {
      inputs.retries = "5";
      inputs["retry-delay"] = "10";
      mockCreateDispatchEvent.mockRejectedValue(apiError(503));

      await executeAction();

      expect(pauses()).toEqual([10, 20, 40, 60, 60]);
      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(6);
      expect(outputsOf()).toMatchObject({ attempts: 6 });
      expect(outputsOf().status).toBeUndefined();
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("(HTTP 503)"));
      expect(mockLog.info).toHaveBeenCalledWith("Giving up after 6 attempts");
    });

    test("uses the default pause of 2 seconds", async () => {
      inputs.retries = "2";
      mockCreateDispatchEvent.mockRejectedValue(apiError(500));

      await executeAction();

      expect(pauses()).toEqual([2, 4]);
    });

    test("honours a longer retry-after and ignores a shorter one", async () => {
      inputs.retries = "2";
      inputs["retry-delay"] = "5";
      mockCreateDispatchEvent
        .mockRejectedValueOnce(apiError(429, { "retry-after": "30" }))
        .mockRejectedValueOnce(apiError(429, { "retry-after": "1" }))
        .mockResolvedValueOnce({ status: 204 });

      await executeAction();

      expect(pauses()).toEqual([30, 10]);
      expect(outputsOf()).toMatchObject({ status: 204, attempts: 3 });
    });

    test("stops repeating when retry-after is longer than 60 seconds", async () => {
      inputs.retries = "3";
      mockCreateDispatchEvent.mockRejectedValue(apiError(429, { "retry-after": "61" }));

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockSleep).not.toHaveBeenCalled();
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("(HTTP 429)"));
    });

    test("logs the attempt, the status and the pause, never the response text or the payload", async () => {
      inputs.retries = "1";
      inputs["client-payload"] = '{"note":"s3cr3t-value"}';
      mockCreateDispatchEvent.mockRejectedValueOnce(apiError(502)).mockResolvedValueOnce({ status: 204 });

      await executeAction();

      expect(mockLog.info).toHaveBeenCalledWith("Attempt 1 of 2 failed (HTTP 502), retrying in 2 s");
      const logged = Object.values(mockLog)
        .flatMap((fn) => fn.mock.calls.flat())
        .join("\n");
      expect(logged).not.toContain("s3cr3t");
    });

    const networkError = () => Object.assign(new Error("connect ETIMEDOUT 140.82.112.5:443"), { status: 500 });

    test("tells a network failure (status 500, no response) from an HTTP 500", async () => {
      inputs.retries = "2";
      mockCreateDispatchEvent
        .mockRejectedValueOnce(networkError())
        .mockRejectedValueOnce(apiError(500))
        .mockResolvedValueOnce({ status: 204 });

      await executeAction();

      expect(mockLog.info).toHaveBeenCalledWith("Attempt 1 of 3 failed (no response), retrying in 2 s");
      expect(mockLog.info).toHaveBeenCalledWith("Attempt 2 of 3 failed (HTTP 500), retrying in 4 s");
    });

    test("reports a final network failure as no response, not as an HTTP 500", async () => {
      mockCreateDispatchEvent.mockRejectedValue(networkError());

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledWith(
        "❗ Action failed with error: no response from GitHub, check the network and try again"
      );
      expect(mockLog.fail).not.toHaveBeenCalledWith(expect.stringContaining("HTTP 500"));
      expect(mockLog.fail).not.toHaveBeenCalledWith(expect.stringContaining("ETIMEDOUT"));
    });

    describe("rate limit without retry-after", () => {
      const NOW_SECONDS = 1_700_000_000;
      let nowSpy;

      beforeEach(() => {
        nowSpy = jest.spyOn(Date, "now").mockReturnValue(NOW_SECONDS * 1000);
      });

      afterEach(() => {
        nowSpy.mockRestore();
      });

      test("waits at least a minute after a 429 that carries no header", async () => {
        inputs.retries = "1";
        mockCreateDispatchEvent.mockRejectedValueOnce(apiError(429, {})).mockResolvedValueOnce({ status: 204 });

        await executeAction();

        expect(pauses()).toEqual([60]);
        expect(outputsOf()).toMatchObject({ status: 204, attempts: 2 });
      });

      test.each([403, 429])("waits until x-ratelimit-reset after a %s with no requests left", async (status) => {
        inputs.retries = "1";
        const headers = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW_SECONDS + 12) };
        mockCreateDispatchEvent.mockRejectedValueOnce(apiError(status, headers)).mockResolvedValueOnce({ status: 204 });

        await executeAction();

        expect(pauses()).toEqual([12]);
        expect(outputsOf()).toMatchObject({ status: 204, attempts: 2 });
      });

      test.each([
        { name: "the reset is later", retryAfter: "5", reset: NOW_SECONDS + 30, pause: 30 },
        { name: "retry-after is later", retryAfter: "45", reset: NOW_SECONDS + 10, pause: 45 },
      ])("takes the longer wait when both headers are present and $name", async ({ retryAfter, reset, pause }) => {
        inputs.retries = "1";
        const headers = {
          "retry-after": retryAfter,
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(reset),
        };
        mockCreateDispatchEvent.mockRejectedValueOnce(apiError(429, headers)).mockResolvedValueOnce({ status: 204 });

        await executeAction();

        expect(pauses()).toEqual([pause]);
      });

      test("stops repeating when the reset is too far even if retry-after is short", async () => {
        inputs.retries = "2";
        const headers = {
          "retry-after": "5",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(NOW_SECONDS + 600),
        };
        mockCreateDispatchEvent.mockRejectedValue(apiError(429, headers));

        await executeAction();

        expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
        expect(mockSleep).not.toHaveBeenCalled();
      });

      test("uses the base pause when the reset is sooner than it", async () => {
        inputs.retries = "1";
        inputs["retry-delay"] = "20";
        const headers = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW_SECONDS + 3) };
        mockCreateDispatchEvent.mockRejectedValueOnce(apiError(403, headers)).mockResolvedValueOnce({ status: 204 });

        await executeAction();

        expect(pauses()).toEqual([20]);
      });

      test("stops repeating when the reset is more than 60 seconds away", async () => {
        inputs.retries = "3";
        const headers = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW_SECONDS + 600) };
        mockCreateDispatchEvent.mockRejectedValue(apiError(403, headers));

        await executeAction();

        expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
        expect(mockSleep).not.toHaveBeenCalled();
      });

      test("does not repeat a 403 that still has requests left", async () => {
        inputs.retries = "3";
        mockCreateDispatchEvent.mockRejectedValue(apiError(403, { "x-ratelimit-remaining": "42" }));

        await executeAction();

        expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(1);
        expect(mockSleep).not.toHaveBeenCalled();
      });
    });

    test("reports a network error as no response", async () => {
      inputs.retries = "1";
      mockCreateDispatchEvent.mockRejectedValueOnce(new Error("fetch failed")).mockResolvedValueOnce({ status: 204 });

      await executeAction();

      expect(mockLog.info).toHaveBeenCalledWith("Attempt 1 of 2 failed (no response), retrying in 2 s");
    });

    test.each([
      { name: "retries", value: "6" },
      { name: "retries", value: "-1" },
      { name: "retries", value: "1.5" },
      { name: "retries", value: "two" },
      { name: "retry-delay", value: "0" },
      { name: "retry-delay", value: "61" },
      { name: "retry-delay", value: "x" },
    ])("fails on $name $value before anything else", async ({ name, value }) => {
      inputs[name] = value;

      await executeAction();

      expectRejectedBeforeApi(`${name} must be an integer from`);
    });

    test("a dry run sends and repeats nothing and does not set attempts", async () => {
      inputs["dry-run"] = "true";
      inputs.retries = "3";

      await executeAction();

      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockSleep).not.toHaveBeenCalled();
      expect(outputsOf().attempts).toBeUndefined();
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("a dry run still checks the retry inputs", async () => {
      inputs["dry-run"] = "true";
      inputs.retries = "9";

      await executeAction();

      expectRejectedBeforeApi("retries must be an integer from 0 to 5");
    });

    test("does not set attempts when the token is missing", async () => {
      inputs["github-token"] = "";
      inputs.retries = "2";

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("GitHub token is required"));
      expect(outputsOf().attempts).toBeUndefined();
    });
  });

  describe("targets", () => {
    const apiError = (status, headers = {}) =>
      Object.assign(new Error("s3cr3t-response-text"), { status, response: { headers } });
    const outputsOf = () => Object.fromEntries(mockSetOutput.mock.calls);
    const sentTo = () => mockCreateDispatchEvent.mock.calls.map(([args]) => `${args.owner}/${args.repo}`);
    const loggedText = () =>
      Object.values(mockLog)
        .flatMap((fn) => fn.mock.calls.flat())
        .join("\n");
    const expectRejectedBeforeApi = (message) => {
      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining(message));
      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(mockSetOutput).not.toHaveBeenCalled();
    };

    test("sends the same event to every target in order and reports all of them", async () => {
      inputs.targets = "org-a/one, org-b/two\norg-a/three";
      inputs["client-payload"] = '{"key":"value"}';

      await executeAction();

      expect(sentTo()).toEqual(["org-a/one", "org-b/two", "org-a/three"]);
      for (const [args] of mockCreateDispatchEvent.mock.calls) {
        expect(args).toMatchObject({ event_type: "my-event", client_payload: { key: "value" } });
      }
      expect(mockGetOctokit).toHaveBeenCalledTimes(1);
      expect(mockGetOctokit).toHaveBeenCalledWith("fake-token");
      expect(JSON.parse(outputsOf().results)).toEqual([
        { target: "org-a/one", status: 204, attempts: 1 },
        { target: "org-b/two", status: 204, attempts: 1 },
        { target: "org-a/three", status: 204, attempts: 1 },
      ]);
      expect(outputsOf()).toMatchObject({ status: 204, attempts: 3, target: "org-a/one,org-b/two,org-a/three" });
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("ignores duplicates and keeps the order", async () => {
      inputs.targets = "a/one a/two,a/one\n\na/two";

      await executeAction();

      expect(sentTo()).toEqual(["a/one", "a/two"]);
    });

    test("sends the injected context to every target", async () => {
      inputs.targets = "a/one a/two";
      inputs["inject-context"] = "true";

      await executeAction();

      const [first, second] = mockCreateDispatchEvent.mock.calls.map(([args]) => args.client_payload);
      expect(first.context).toBeDefined();
      expect(second).toEqual(first);
    });

    test("sends the requests one after another, never in parallel", async () => {
      inputs.targets = "a/one a/two a/three";
      let inFlight = 0;
      let maxInFlight = 0;
      mockCreateDispatchEvent.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => nextTick(resolve));
        inFlight -= 1;
        return { status: 204 };
      });

      await executeAction();

      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(3);
      expect(maxInFlight).toBe(1);
    });

    test("accepts exactly 20 targets", async () => {
      inputs.targets = Array.from({ length: 20 }, (_, i) => `o/r${i}`).join(" ");
      await executeAction();
      expect(mockCreateDispatchEvent).toHaveBeenCalledTimes(20);
    });

    test("rejects more than 20 targets before any request", async () => {
      inputs.targets = Array.from({ length: 21 }, (_, i) => `o/r${i}`).join(" ");

      await executeAction();

      expectRejectedBeforeApi("targets lists 21 repositories, at most 20 are allowed");
    });

    test.each([
      "owner",
      "a/b/c",
      "/repo",
      "owner/",
      "../repo",
      "owner/..",
      "./repo",
      "owner/re;po",
      "ow ner/repo/x",
      "s3cr3t:token@host/repo",
    ])("rejects the malformed entry %j without quoting it", async (entry) => {
      inputs.targets = `good/one ${entry}`;

      await executeAction();

      expectRejectedBeforeApi("targets must list repositories as owner/repo");
      expect(loggedText()).not.toContain("s3cr3t");
    });

    test("checks every entry as written before removing duplicates", async () => {
      // The Kelvin sign (U+212A) is lower-cased to the ASCII letter k, but it is not a valid name character.
      inputs.targets = "a/k a/\u212A";

      await executeAction();

      expectRejectedBeforeApi("targets must list repositories as owner/repo");
    });

    test("reports that GitHub accepted the event for every target", async () => {
      inputs.targets = "a/one a/two";

      await executeAction();

      expect(mockLog.success).toHaveBeenCalledWith('✅ GitHub accepted custom event "my-event" for all 2 targets');
    });

    test("rejects a list that has no entry", async () => {
      inputs.targets = " , ,";

      await executeAction();

      expectRejectedBeforeApi("targets must list at least one repository");
    });

    test.each(["owner", "repo"])("cannot be combined with %s", async (name) => {
      inputs.targets = "a/one";
      inputs[name] = "x";

      await executeAction();

      expectRejectedBeforeApi("targets cannot be used together with owner or repo");
    });

    test("a failing target does not stop the others and the step fails at the end", async () => {
      inputs.targets = "a/one a/missing a/three a/lost";
      mockCreateDispatchEvent.mockImplementation(async ({ repo }) => {
        if (repo === "missing") throw apiError(404);
        if (repo === "lost") throw Object.assign(new Error("connect ETIMEDOUT"), { status: 500 });
        return { status: 204 };
      });

      await executeAction();

      expect(sentTo()).toEqual(["a/one", "a/missing", "a/three", "a/lost"]);
      expect(JSON.parse(outputsOf().results)).toEqual([
        { target: "a/one", status: 204, attempts: 1 },
        { target: "a/missing", status: 404, attempts: 1 },
        { target: "a/three", status: 204, attempts: 1 },
        { target: "a/lost", status: null, attempts: 1 },
      ]);
      expect(outputsOf().attempts).toBe(4);
      expect(outputsOf().status).toBeUndefined();
      expect(mockLog.fail).toHaveBeenCalledTimes(1);
      expect(mockLog.fail).toHaveBeenCalledWith(
        "❗ Action failed with error: GitHub acceptance was not confirmed for 2 of 4 targets (2 accepted): a/missing (HTTP 404), a/lost (no response, unknown whether the event was delivered)"
      );
      expect(mockLog.warn).toHaveBeenCalledTimes(2);
      expect(loggedText()).not.toContain("s3cr3t");
      expect(loggedText()).not.toContain("ETIMEDOUT");
    });

    test("treats a repeated owner or repo in another case as a duplicate and keeps the first spelling", async () => {
      inputs.targets = "My-Org/Repo-A my-org/repo-a MY-ORG/REPO-A my-org/repo-b";

      await executeAction();

      expect(sentTo()).toEqual(["My-Org/Repo-A", "my-org/repo-b"]);
    });

    test.each([
      { name: "HTTP 429", error: apiError(429, {}) },
      { name: "HTTP 403 with no requests left", error: apiError(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "9999999999" }) },
    ])("skips the remaining targets after $name and makes no request for them", async ({ error }) => {
      inputs.targets = "a/one a/two a/three a/four";
      mockCreateDispatchEvent.mockResolvedValueOnce({ status: 204 }).mockRejectedValueOnce(error);

      await executeAction();

      expect(sentTo()).toEqual(["a/one", "a/two"]);
      expect(JSON.parse(outputsOf().results)).toEqual([
        { target: "a/one", status: 204, attempts: 1 },
        { target: "a/two", status: error.status, attempts: 1 },
        { target: "a/three", status: null, attempts: 0 },
        { target: "a/four", status: null, attempts: 0 },
      ]);
      expect(outputsOf().attempts).toBe(2);
      expect(outputsOf().status).toBeUndefined();
      expect(mockLog.fail).toHaveBeenCalledWith(
        expect.stringContaining("3 of 4 targets (1 accepted): a/two (HTTP"),
      );
      expect(mockLog.fail).toHaveBeenCalledWith(
        expect.stringContaining("a/three (skipped after a rate limit), a/four (skipped after a rate limit)")
      );
      expect(mockLog.warn).toHaveBeenCalledWith(expect.stringContaining("remaining targets are skipped"));
    });

    test("continues after a failure that is not a rate limit", async () => {
      inputs.targets = "a/one a/two a/three";
      mockCreateDispatchEvent
        .mockRejectedValueOnce(apiError(403, { "x-ratelimit-remaining": "42" }))
        .mockResolvedValueOnce({ status: 204 })
        .mockResolvedValueOnce({ status: 204 });

      await executeAction();

      expect(sentTo()).toEqual(["a/one", "a/two", "a/three"]);
    });

    test("applies retries to each target on its own", async () => {
      inputs.targets = "a/one a/two";
      inputs.retries = "2";
      mockCreateDispatchEvent
        .mockRejectedValueOnce(apiError(503))
        .mockResolvedValueOnce({ status: 204 })
        .mockResolvedValueOnce({ status: 204 });

      await executeAction();

      expect(sentTo()).toEqual(["a/one", "a/one", "a/two"]);
      expect(JSON.parse(outputsOf().results)).toEqual([
        { target: "a/one", status: 204, attempts: 2 },
        { target: "a/two", status: 204, attempts: 1 },
      ]);
      expect(outputsOf().attempts).toBe(3);
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("a target that runs out of retries keeps its attempts and the others still run", async () => {
      inputs.targets = "a/one a/two";
      inputs.retries = "1";
      mockCreateDispatchEvent.mockImplementation(async ({ repo }) => {
        if (repo === "one") throw apiError(503);
        return { status: 204 };
      });

      await executeAction();

      expect(JSON.parse(outputsOf().results)).toEqual([
        { target: "a/one", status: 503, attempts: 2 },
        { target: "a/two", status: 204, attempts: 1 },
      ]);
      expect(outputsOf().attempts).toBe(3);
      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("1 of 2 targets (1 accepted): a/one (HTTP 503)"));
    });

    test("a dry run validates the list, sends nothing and does not set results", async () => {
      inputs.targets = "a/one a/two";
      inputs["dry-run"] = "true";

      await executeAction();

      expect(mockGetOctokit).not.toHaveBeenCalled();
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(outputsOf().results).toBeUndefined();
      expect(outputsOf().status).toBeUndefined();
      expect(outputsOf().target).toBe("a/one,a/two");
      expect(mockLog.info).toHaveBeenCalledWith(expect.stringContaining("would be dispatched to a/one, a/two"));
      expect(mockLog.fail).not.toHaveBeenCalled();
    });

    test("a dry run fails on a malformed list", async () => {
      inputs.targets = "a/one bad";
      inputs["dry-run"] = "true";

      await executeAction();

      expectRejectedBeforeApi("targets must list repositories as owner/repo");
    });

    test("fails before any request when there is no token", async () => {
      inputs.targets = "a/one a/two";
      inputs["github-token"] = "";

      await executeAction();

      expect(mockLog.fail).toHaveBeenCalledWith(expect.stringContaining("GitHub token is required"));
      expect(mockCreateDispatchEvent).not.toHaveBeenCalled();
      expect(outputsOf().results).toBeUndefined();
    });

    test("results never hold the response text or a value of the payload", async () => {
      inputs.targets = "a/one a/two";
      inputs["client-payload"] = '{"note":"s3cr3t-value"}';
      mockCreateDispatchEvent.mockRejectedValueOnce(apiError(422)).mockResolvedValueOnce({ status: 204 });

      await executeAction();

      expect(outputsOf().results).not.toContain("s3cr3t");
      expect(loggedText()).not.toContain("s3cr3t");
    });

    test("without targets the outputs and messages stay as they are", async () => {
      await executeAction();

      expect(outputsOf().results).toBeUndefined();
      expect(outputsOf()).toMatchObject({ status: 204, attempts: 1, target: "test-owner/test-repo" });
      expect(mockLog.info).toHaveBeenCalledWith("Target repository: test-owner/test-repo");
    });
  });
});
