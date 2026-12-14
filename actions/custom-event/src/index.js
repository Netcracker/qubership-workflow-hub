import { Buffer } from "node:buffer";
import * as core from "@actions/core";
import * as github from "@actions/github";
import log from "@qubership/action-logger";
import { injectContext } from "./context.js";
import { describeError } from "./errors.js";
import { parseBooleanInput, parseClientPayload, parseIntegerInput, resolveToken } from "./inputs.js";
import { addPayloadVars, loadPayloadFile, parseVarNames } from "./payload.js";
import { MAX_RETRIES, MAX_RETRY_DELAY, sendWithRetry } from "./retry.js";
import { dispatchToTargets, parseTargets } from "./targets.js";
import { validateEventType, validatePayloadIsObject, validatePayloadProperties } from "./validation.js";

async function run() {
  try {
    const dryRun = parseBooleanInput(core.getInput("dry-run"), "dry-run");
    const shouldInjectContext = parseBooleanInput(core.getInput("inject-context"), "inject-context");
    const retries = parseIntegerInput(core.getInput("retries"), "retries", { min: 0, max: MAX_RETRIES, fallback: 0 });
    const retryDelay = parseIntegerInput(core.getInput("retry-delay"), "retry-delay", {
      min: 1,
      max: MAX_RETRY_DELAY,
      fallback: 2,
    });
    // Right after the boolean and number inputs, so that no other problem hides the conflict of the two payload sources.
    const clientPayloadInput = core.getInput("client-payload");
    const payloadFile = core.getInput("payload-file");
    if (clientPayloadInput && payloadFile) {
      throw new Error("client-payload and payload-file cannot be used together, set only one of them");
    }
    const targets = parseTargets(core.getInput("targets"));
    if (targets && (core.getInput("owner") || core.getInput("repo"))) {
      throw new Error("targets cannot be used together with owner or repo, set only one of them");
    }
    const eventType = core.getInput("event-type", { required: true });
    const varNames = parseVarNames(core.getInput("payload-vars"));
    const parsedPayload = payloadFile ? loadPayloadFile(payloadFile) : parseClientPayload(clientPayloadInput || "{}");

    validateEventType(eventType);
    validatePayloadIsObject(parsedPayload);
    // The sources are added in a fixed order: the payload or the file, then the variables, then the context.
    // The limit applies to the payload that is sent, so it is checked on the final payload.
    const withVars = varNames.length > 0 ? addPayloadVars(parsedPayload, varNames) : parsedPayload;
    const clientPayload = shouldInjectContext ? injectContext(withVars) : withVars;
    validatePayloadProperties(clientPayload, { addedByVars: varNames.length > 0, injected: shouldInjectContext });

    const { owner: defaultOwner, repo: defaultRepo } = github.context.repo;
    const owner = core.getInput("owner") || defaultOwner;
    const repo = core.getInput("repo") || defaultRepo;

    log.info(`Event name: ${eventType}`);
    const payloadSize = Buffer.byteLength(JSON.stringify(clientPayload));
    log.info(`Client payload size: ${payloadSize} bytes`);
    const targetList = targets ?? [`${owner}/${repo}`];
    log.info(targets ? `Target repositories (${targets.length}): ${targets.join(", ")}` : `Target repository: ${owner}/${repo}`);
    if (shouldInjectContext) {
      log.info("The run context is added to the payload under the context key");
    }

    // Known before any request, so they are set in a dry run too and stay set if the request fails.
    // "status" is different: it is only ever a real GitHub response.
    core.setOutput("payload-size", payloadSize);
    core.setOutput("target", targetList.join(","));

    if (dryRun) {
      // No token, no client and no request.
      log.info(`Dry run: event "${eventType}" would be dispatched to ${targetList.join(", ")}. Nothing was sent.`);
      return;
    }

    const octokit = github.getOctokit(resolveToken(core.getInput("github-token")));

    const send = (targetOwner, targetRepo) =>
      octokit.rest.repos.createDispatchEvent({
        owner: targetOwner,
        repo: targetRepo,
        event_type: eventType,
        client_payload: clientPayload,
      });

    if (targets) {
      const { results, failed } = await dispatchToTargets({ send, targets, retries, retryDelay, log });
      core.setOutput("results", JSON.stringify(results));
      core.setOutput(
        "attempts",
        results.reduce((sum, result) => sum + result.attempts, 0)
      );
      if (failed.length > 0) {
        const accepted = targets.length - failed.length;
        throw new Error(
          `GitHub acceptance was not confirmed for ${failed.length} of ${targets.length} targets (${accepted} accepted): ${failed.join(", ")}`
        );
      }
      log.success(`✅ GitHub accepted custom event "${eventType}" for all ${targets.length} targets`);
      core.setOutput("status", results.at(-1).status);
      return;
    }

    const progress = { attempts: 0 };
    try {
      const { status } = await sendWithRetry(() => send(owner, repo), { retries, delaySeconds: retryDelay, log, progress });

      log.success(`✅ Custom event "${eventType}" triggered on ${owner}/${repo} with status: ${status}`);
      core.setOutput("status", status);
    } finally {
      // Set after the last attempt, whether it succeeded or failed.
      core.setOutput("attempts", progress.attempts);
    }
  } catch (error) {
    log.fail(`❗ Action failed with error: ${describeError(error)}`);
  }
}

export default run();
