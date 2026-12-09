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

// A GitHub API validation error can quote the rejected value, which may come from client-payload.
// For HTTP 422 the server text is not reported; for other API errors only its first line is.
function describeError(error) {
  const status = error?.status;
  if (status === 422) {
    return "GitHub rejected the request (HTTP 422), check event-type and client-payload";
  }
  if (status) {
    return `${String(error.message).split("\n")[0]} (HTTP ${status})`;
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

    const token = core.getInput("github-token", { required: true }) || process.env.GITHUB_TOKEN;
    if (!token) log.fail("❗ GitHub token is required");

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
