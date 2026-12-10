import { Buffer } from "node:buffer";
import * as core from "@actions/core";
import * as github from "@actions/github";
import log from "@qubership/action-logger";
import { describeError } from "./errors.js";
import { parseBooleanInput, parseClientPayload, resolveToken } from "./inputs.js";
import { validateClientPayload, validateEventType } from "./validation.js";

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

    const octokit = github.getOctokit(resolveToken(core.getInput("github-token")));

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
