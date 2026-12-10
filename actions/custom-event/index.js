import { Buffer } from "node:buffer";
import process from "node:process";
import * as core from "@actions/core";
import * as github from "@actions/github";
import log from "@qubership/action-logger";

function parseClientPayload(input) {
  try {
    return JSON.parse(input);
  } catch {
    // The JSON.parse message quotes a fragment of the input, so it must not be reported.
    throw new Error("Failed to parse client_payload: the value is not valid JSON");
  }
}

// Limits of the repository_dispatch API that can be checked without ambiguity.
const MAX_EVENT_TYPE_LENGTH = 100;
const MAX_PAYLOAD_PROPERTIES = 10;

// The messages below never quote the values, because client-payload must stay out of the logs.
function validateEventType(eventType) {
  // core.getInput checks "required" before it trims the value, so a value made only of whitespace
  // passes that check and arrives here as an empty string.
  // Count characters (code points), not UTF-16 units, so that an emoji is one character.
  const length = Array.from(eventType).length;
  if (length === 0) {
    throw new Error("event-type must not be empty");
  }
  if (length > MAX_EVENT_TYPE_LENGTH) {
    throw new Error(`event-type is ${length} characters long, GitHub allows at most ${MAX_EVENT_TYPE_LENGTH}`);
  }
}

function validateClientPayload(payload) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("client-payload must be a JSON object");
  }
  const properties = Object.keys(payload).length;
  if (properties > MAX_PAYLOAD_PROPERTIES) {
    throw new Error(
      `client-payload has ${properties} top-level properties, GitHub allows at most ${MAX_PAYLOAD_PROPERTIES}`
    );
  }
}

// A GitHub API error message can quote the rejected value, which may come from client-payload,
// so the text of an API response is never reported: only a fixed message chosen by the HTTP status.
const API_ERRORS = {
  401: "GitHub rejected the token, check github-token",
  403: "GitHub denied access or limited the request rate, check the token permissions on the target repository",
  404: "the target repository was not found or is not accessible with this token, check owner, repo and the token",
  422: "GitHub rejected the request, check event-type and client-payload",
};

function describeError(error) {
  const status = error?.status;
  if (status) {
    return `${API_ERRORS[status] ?? "GitHub API request failed"} (HTTP ${status})`;
  }
  return error.message;
}

// Strict on purpose: a mistyped value must never be read as false, because that would turn a dry run
// into a real dispatch. An empty value selects the default (false).
function parseBooleanInput(value, name) {
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return false;
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(`${name} must be true or false`);
}

async function run() {
  try {
    const dryRun = parseBooleanInput(core.getInput("dry-run"), "dry-run");
    const eventType = core.getInput("event-type", { required: true });
    const clientPayloadInput = core.getInput("client-payload") || "{}";
    const clientPayload = parseClientPayload(clientPayloadInput);

    validateEventType(eventType);
    validateClientPayload(clientPayload);

    const { owner: defaultOwner, repo: defaultRepo } = github.context.repo;
    const owner = core.getInput("owner") || defaultOwner;
    const repo = core.getInput("repo") || defaultRepo;

    log.info(`Event name: ${eventType}`);
    log.info(`Client payload size: ${Buffer.byteLength(JSON.stringify(clientPayload))} bytes`);
    log.info(`Target repository: ${owner}/${repo}`);

    if (dryRun) {
      // No token, no client and no request: the "status" output is only ever a real GitHub response.
      log.info(`Dry run: event "${eventType}" would be dispatched to ${owner}/${repo}. Nothing was sent.`);
      return;
    }

    const token = core.getInput("github-token") || process.env.GITHUB_TOKEN;
    if (!token) {
      throw new Error("GitHub token is required: set the github-token input or the GITHUB_TOKEN environment variable");
    }

    const octokit = github.getOctokit(token);

    const { status } = await octokit.rest.repos.createDispatchEvent({
      owner,
      repo,
      event_type: eventType,
      client_payload: clientPayload,
    });

    log.success(`✅ Custom event "${eventType}" triggered on ${owner}/${repo} with status: ${status}`);
    core.setOutput("status", status);
  } catch (error) {
    log.fail(`❗ Action failed with error: ${describeError(error)}`);
  }
}

export default run();
