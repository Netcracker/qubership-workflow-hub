import process from "node:process";
import * as core from "@actions/core";
import * as github from "@actions/github";
import log from "@qubership/action-logger";

function parseClientPayload(input) {
  try {
    return JSON.parse(input);
  } catch (error) {
    throw new Error(`Failed to parse client_payload: ${error.message}`);
  }
}

async function run() {
  try {
    const eventType = core.getInput("event-type", { required: true });
    const clientPayloadInput = core.getInput("client-payload") || "{}";
    const clientPayload = parseClientPayload(clientPayloadInput);

    log.info(`Event name: ${eventType}`);
    log.info(`Client Payload: ${JSON.stringify(clientPayload)}`);

    const token = core.getInput("github-token") || process.env.GITHUB_TOKEN;
    if (!token) {
      throw new Error("GitHub token is required: set the github-token input or the GITHUB_TOKEN environment variable");
    }

    const octokit = github.getOctokit(token);
    const { owner: defaultOwner, repo: defaultRepo } = github.context.repo;
    const owner = core.getInput('owner') || defaultOwner;
    const repo = core.getInput('repo') || defaultRepo;

    const { status } = await octokit.rest.repos.createDispatchEvent({
      owner,
      repo,
      event_type: eventType,
      client_payload: clientPayload,
    });

    log.success(`✅ Custom event "${eventType}" triggered on ${owner}/${repo} with status: ${status}`);
    core.setOutput("status", status);
  } catch (error) {
    log.fail(`❗ Action failed with error: ${error.message}`);
  }
}

export default run();
