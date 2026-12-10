import { Buffer } from "node:buffer";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockCreateDispatchEvent = jest.fn();
const mockGetInput = jest.fn();
const mockSetOutput = jest.fn();
const mockGetOctokit = jest.fn();
const mockLog = { info: jest.fn(), success: jest.fn(), fail: jest.fn() };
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
        Object.assign(new Error("Server text with s3cr3t-value\nsecond line"), { status })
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

      expect(outputsOf()).toEqual({ "payload-size": Buffer.byteLength('{"key":"value"}'), target: "test-owner/test-repo", status: 204 });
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
      process.env.GITHUB_RUN_ID = "98765";

      await executeAction();

      const sent = mockCreateDispatchEvent.mock.calls[0][0].client_payload;
      expect(outputsOf()["payload-size"]).toBe(Buffer.byteLength(JSON.stringify(sent)));
      expect(sent.context).toBeDefined();
      delete process.env.GITHUB_RUN_ID;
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
      expect(outputsOf()).toEqual({ "payload-size": Buffer.byteLength('{"key":"value"}'), target: "test-owner/test-repo" });
    });

    test("no output holds a value of the payload", async () => {
      inputs["client-payload"] = '{"key":"s3cr3t-value"}';

      await executeAction();

      expect(JSON.stringify(mockSetOutput.mock.calls)).not.toContain("s3cr3t");
    });
  });
});
