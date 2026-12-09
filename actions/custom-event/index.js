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

async function run() {
  try {
    const eventType = core.getInput("event-type", { required: true });
    const clientPayloadInput = core.getInput("client-payload") || "{}";
    const clientPayload = parseClientPayload(clientPayloadInput);

    log.info(`Event name: ${eventType}`);
    log.info(`Client payload size: ${Buffer.byteLength(JSON.stringify(clientPayload))} bytes`);

    const token = core.getInput("github-token") || process.env.GITHUB_TOKEN;
    if (!token) {
      throw new Error("GitHub token is required: set the github-token input or the GITHUB_TOKEN environment variable");
    }

    const octokit = github.getOctokit(token);
    const { owner: defaultOwner, repo: defaultRepo } = github.context.repo;
    const owner = core.getInput('owner') || defaultOwner;
    const repo = core.getInput('repo') || defaultRepo;
    log.info(`Target repository: ${owner}/${repo}`);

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
