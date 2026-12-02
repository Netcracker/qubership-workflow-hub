import log from "@qubership/action-logger";

export function generateSnapshotVersionParts() {
  const now = new Date();
  const iso = now.toISOString();
  const date = iso.slice(0, 10).replace(/-/g, "");
  const time = iso.slice(11, 19).replace(/:/g, "");
  return { date, time, timestamp: `${date}${time}` };
}

export function extractSemverParts(versionString) {
  const normalized = versionString.replace(/^v/i, "");
  const match = normalized.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!match) {
    log.dim(`Not a valid semver string (skip): ${versionString}`);
    return { major: "", minor: "", patch: "" };
  }
  const [, major, minor, patch] = match;
  return { major, minor, patch };
}
