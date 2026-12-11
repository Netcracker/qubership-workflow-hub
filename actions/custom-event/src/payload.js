import fs from "node:fs";
import path from "node:path";
import process from "node:process";

// A sanity limit for the file the action reads, not a check of the GitHub size limit.
const MAX_FILE_BYTES = 64 * 1024;
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// The messages below never quote the content of the file or the value of a variable,
// because the payload must stay out of the logs.
function isInside(base, target) {
  const relative = path.relative(base, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function loadPayloadFile(input, env = process.env) {
  const workspace = path.resolve(env.GITHUB_WORKSPACE || process.cwd());
  const resolved = path.resolve(workspace, input);
  if (!isInside(workspace, resolved)) {
    throw new Error("payload-file must be a path inside the workspace");
  }

  let real;
  try {
    real = fs.realpathSync(resolved);
    // A link that leaves the workspace is rejected as well.
    if (!isInside(fs.realpathSync(workspace), real)) {
      throw new Error("payload-file must be a path inside the workspace");
    }
  } catch (error) {
    if (error.message.startsWith("payload-file")) throw error;
    throw new Error("payload-file was not found or is not readable");
  }

  let text;
  try {
    const stat = fs.statSync(real);
    if (!stat.isFile()) {
      throw new Error("payload-file must be a regular file");
    }
    if (stat.size > MAX_FILE_BYTES) {
      throw new Error(`payload-file is larger than ${MAX_FILE_BYTES / 1024} KiB`);
    }
    text = fs.readFileSync(real, "utf8");
  } catch (error) {
    if (error.message.startsWith("payload-file")) throw error;
    throw new Error("payload-file was not found or is not readable");
  }

  try {
    return JSON.parse(text);
  } catch {
    // The JSON.parse message quotes a fragment of the input, so it must not be reported.
    throw new Error("payload-file does not contain valid JSON");
  }
}

export function parseVarNames(input) {
  const names = Array.from(new Set(input.split(/[\s,]+/).filter(Boolean)));
  for (const name of names) {
    if (!VAR_NAME.test(name)) {
      throw new Error("payload-vars has an invalid variable name");
    }
  }
  return names;
}

// Adds the listed variables as top-level properties and returns a new payload.
// A name that is already a property is never overwritten.
export function addPayloadVars(payload, names, env = process.env) {
  const added = [];
  for (const name of names) {
    if (env[name] === undefined) {
      throw new Error(`the variable ${name} listed in payload-vars is not set`);
    }
    if (Object.hasOwn(payload, name)) {
      throw new Error(`the variable ${name} listed in payload-vars is already a property of the payload`);
    }
    added.push([name, env[name]]);
  }
  return { ...payload, ...Object.fromEntries(added) };
}
