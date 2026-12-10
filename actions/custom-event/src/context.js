import process from "node:process";
import * as github from "@actions/github";

const CONTEXT_KEY = "context";

// Adds the identity of the sending run under one "context" key and returns a new payload.
// An existing "context" (even null) is never overwritten, because it is a value chosen by the user.
// The message does not quote the value, because client-payload must stay out of the logs.
export function injectContext(payload) {
  if (Object.hasOwn(payload, CONTEXT_KEY)) {
    throw new Error(`client-payload already has a "${CONTEXT_KEY}" property, which inject-context would overwrite`);
  }
  const { owner, repo } = github.context.repo;
  return {
    ...payload,
    [CONTEXT_KEY]: {
      sha: github.context.sha,
      ref: github.context.ref,
      // A string, so that the receiver always gets the same type.
      "run-id": process.env.GITHUB_RUN_ID ?? "",
      actor: github.context.actor,
      // The sending repository, not the target one.
      repository: `${owner}/${repo}`,
    },
  };
}
