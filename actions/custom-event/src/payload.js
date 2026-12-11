import { Buffer } from "node:buffer";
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
  // A name that only starts with two dots, such as "..data.json", is a normal name inside the base.
  const leaves = relative === ".." || relative.startsWith(`..${path.sep}`);
  return !leaves && !path.isAbsolute(relative);
}

// The raw text is checked before it is normalized, because normalizing hides what was written:
// an absolute path (in either style, also a drive path), a ".." segment (with / or \) and a NUL byte
// are rejected whatever they resolve to.
function checkPathFormat(input) {
  const invalid =
    input.includes("\0") ||
    path.posix.isAbsolute(input) ||
    path.win32.isAbsolute(input) ||
    /^[A-Za-z]:/.test(input) ||
    input.split(/[\\/]/).includes("..");
  if (invalid) {
    throw new Error(MESSAGE_OUTSIDE);
  }
}

const MESSAGE_OUTSIDE = "payload-file must be a relative path inside the workspace";
const MESSAGE_UNREADABLE = "payload-file was not found or is not readable";

// The real path of an open file, where the platform can tell it from the descriptor (Linux).
function realPathOfOpenFile(fd) {
  try {
    return fs.realpathSync(`/proc/self/fd/${fd}`);
  } catch {
    return null;
  }
}

function isOpenFileInside(resolved, opened, realWorkspace) {
  try {
    const real = fs.realpathSync(resolved);
    const realStat = fs.statSync(real, { bigint: true });
    return isInside(realWorkspace, real) && opened.dev === realStat.dev && opened.ino === realStat.ino;
  } catch {
    return false;
  }
}

// Reads at most MAX_FILE_BYTES + 1 bytes from the open file, so a huge file is never loaded.
function readLimited(fd) {
  const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
  let total = 0;
  while (total < buffer.length) {
    const read = fs.readSync(fd, buffer, total, buffer.length - total, null);
    if (read === 0) break;
    total += read;
  }
  return buffer.subarray(0, total);
}

export function loadPayloadFile(input, env = process.env) {
  checkPathFormat(input);
  const workspace = path.resolve(env.GITHUB_WORKSPACE || process.cwd());
  const resolved = path.resolve(workspace, input);
  if (!isInside(workspace, resolved)) {
    throw new Error(MESSAGE_OUTSIDE);
  }

  // All checks below apply to the file that is actually open, not to a path that can change under them.
  // O_NONBLOCK keeps the open from waiting on a named pipe or a device; those are rejected below as not regular.
  const realWorkspace = fs.realpathSync(workspace);
  let fd;
  try {
    fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch {
    throw new Error(MESSAGE_UNREADABLE);
  }
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile()) {
      throw new Error("payload-file must be a regular file");
    }
    const real = realPathOfOpenFile(fd);
    if (real !== null) {
      // The path comes from the open descriptor itself, so nothing can be swapped between the check and the read.
      if (!isInside(realWorkspace, real)) {
        throw new Error(MESSAGE_OUTSIDE);
      }
    } else if (!isOpenFileInside(resolved, opened, realWorkspace)) {
      // No procfs (not Linux): the open file must be the one the real path points to, and that path must be inside.
      // This is a best-effort guard there: it catches a mistake or a link, not a process that swaps paths in the job.
      throw new Error(MESSAGE_OUTSIDE);
    }
    if (opened.size > BigInt(MAX_FILE_BYTES)) {
      throw new Error(`payload-file is larger than ${MAX_FILE_BYTES / 1024} KiB`);
    }
    const content = readLimited(fd);
    if (content.length > MAX_FILE_BYTES) {
      throw new Error(`payload-file is larger than ${MAX_FILE_BYTES / 1024} KiB`);
    }
    try {
      return JSON.parse(content.toString("utf8"));
    } catch {
      // The JSON.parse message quotes a fragment of the input, so it must not be reported.
      throw new Error("payload-file does not contain valid JSON");
    }
  } finally {
    fs.closeSync(fd);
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
