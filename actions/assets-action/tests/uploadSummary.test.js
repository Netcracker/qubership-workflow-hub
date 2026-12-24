import process from "node:process";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const execFileSync = jest.fn();
const summary = { addRaw: jest.fn(), addTable: jest.fn(), write: jest.fn(async () => {}) };

jest.unstable_mockModule("node:child_process", () => ({ execFileSync }));
jest.unstable_mockModule("@actions/core", () => ({ info: jest.fn(), summary }));
jest.unstable_mockModule("@qubership/action-logger", () => ({ default: { warn: jest.fn() } }));

const { default: AssetUploader } = await import("../src/assetsUploader.js");
const { retryAsync } = await import("../src/retry.js");
const { default: Report } = await import("../src/report.js");

const TOKEN = "ghs_abcdefghijklmnopqrstuvwxyz0123456789";

describe("the failure of an upload in the job summary", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    execFileSync.mockImplementation(() => { throw Object.assign(new Error("Command failed"), { stderr: `HTTP 502 for ${TOKEN}` }); });
  });

  test("holds no token", async () => {
    const uploader = new AssetUploader(TOKEN, "v1", "owner", "repo", { baseEnv: {} });
    const error = await retryAsync(() => uploader.upload("a.zip"), { retries: 2, delay: 1, factor: 1 }).catch(caught => caught);
    const entries = [{ fileName: "a.zip", itemPath: "a", success: "Failed", error: `Failed to upload asset: a.zip. ${error.message}` }];
    await new Report().writeSummary(entries, "owner", "repo", "v1");
    const written = JSON.stringify([summary.addRaw.mock.calls, summary.addTable.mock.calls]);
    expect(written).toContain("HTTP 502 for ***");
    expect(written).not.toContain(TOKEN);
    expect(process.env.GH_TOKEN).not.toBe(TOKEN);
  });
});

describe("the job summary of a dry run", () => {
  beforeEach(() => jest.clearAllMocks());

  test("says what would be done and never that it was", async () => {
    await new Report().writeSummary([
      { fileName: "app.jar", itemPath: "dist/app.jar", success: "DryRun", archived: false, error: "" },
      { fileName: "web.zip", itemPath: "dist/web", success: "DryRun", archived: true, error: "" },
    ], "owner", "repo", "v1", { dryRun: true });
    const written = JSON.stringify([summary.addRaw.mock.calls, summary.addTable.mock.calls]);
    expect(written).toContain("Dry Run");
    expect(written).toContain("🔎 Would upload");
    expect(written).toContain("🔎 Would archive and upload");
    expect(written).not.toMatch(/Uploaded|unknown/);
  });
});

describe("the job summary of a name conflict", () => {
  beforeEach(() => jest.clearAllMocks());

  test("names both statuses and never says uploaded", async () => {
    await new Report().writeSummary([
      { fileName: "app.jar", itemPath: "a/app.jar", success: "Duplicate", error: "" },
      { fileName: null, itemPath: "docs/readme.txt", success: "Skipped", error: "" },
    ], "owner", "repo", "v1");
    const written = JSON.stringify([summary.addRaw.mock.calls, summary.addTable.mock.calls]);
    expect(written).toContain("Duplicate asset name");
    expect(written).toContain("Skipped due to conflicts");
    expect(written).not.toMatch(/Uploaded|unknown/);
  });
});
