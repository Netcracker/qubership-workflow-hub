import process from "node:process";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

const tables = [];
const write = jest.fn();
const chain = {
  addHeading: jest.fn(() => chain),
  addTable: jest.fn(rows => { tables.push(rows); return chain; }),
  write,
};
const log = { warn: jest.fn() };

jest.unstable_mockModule("@actions/core", () => ({ summary: chain }));
jest.unstable_mockModule("@qubership/action-logger", () => ({ default: log }));

const { writeSummary, escapeCell } = await import("../src/summary.js");

const base = {
  dryRun: false,
  source: { name: "configuration file", path: ".qubership/pr-assigner-config.yml" },
  candidates: ["alice", "bob"],
  skippedEntries: [{ value: "org/team", reason: "a team, not a user" }],
  excluded: "nookyo",
  short: false,
  result: "assigned alice",
};
const rowOf = (item, table = tables.at(-1)) => table.slice(1).find(row => row[0] === item)[1];

describe("writeSummary", () => {
  beforeEach(() => {
    tables.length = 0;
    jest.clearAllMocks();
    process.env.GITHUB_STEP_SUMMARY = "/tmp/summary.md";
    write.mockResolvedValue(undefined);
  });

  afterEach(() => { delete process.env.GITHUB_STEP_SUMMARY; });

  test("shows the mode, the source, the candidates, the skipped, the excluded and the result", async () => {
    await writeSummary(base);
    expect(chain.addHeading).toHaveBeenCalledWith("PR Assigner", 2);
    expect(rowOf("Mode")).toBe("assignment");
    expect(rowOf("Source")).toContain(".qubership/pr-assigner-config.yml");
    expect(rowOf("Candidates")).toBe("alice, bob");
    expect(rowOf("Skipped")).toBe("org/team (a team, not a user)");
    expect(rowOf("Excluded")).toBe("nookyo (PR author, self-assign is off)");
    expect(rowOf("Result")).toBe("assigned alice");
    expect(write).toHaveBeenCalledTimes(1);
  });

  test("a dry run, an empty source and nothing excluded", async () => {
    await writeSummary({ ...base, dryRun: true, source: null, candidates: [], skippedEntries: [], excluded: "", result: "already assigned: bob" });
    expect(rowOf("Mode")).toBe("dry run");
    expect(rowOf("Source")).toBe("not read");
    expect(rowOf("Candidates")).toBe("none");
    expect(rowOf("Skipped")).toBe("none");
    expect(rowOf("Excluded")).toBe("none");
  });

  test("the short form for an assigned pull request has only the mode and the result", async () => {
    await writeSummary({ ...base, short: true, result: "already assigned: bob" });
    expect(tables.at(-1).slice(1).map(row => row[0])).toEqual(["Mode", "Result"]);
  });

  test("a long result keeps every assigned login", async () => {
    const logins = Array.from({ length: 10 }, (_, i) => `${"u".repeat(36)}${String(i).padStart(3, "0")}`);
    await writeSummary({ ...base, result: `assigned ${logins.join(", ")}` });
    for (const login of logins) expect(rowOf("Result")).toContain(login);
  });

  test("the Reviewers row is shown only with request-review", async () => {
    await writeSummary({ ...base, requestReview: true, reviewers: ["bob", "carol"] });
    expect(rowOf("Reviewers")).toBe("bob, carol");
    await writeSummary({ ...base, requestReview: false, reviewers: [] });
    expect(tables.at(-1).slice(1).map(row => row[0])).not.toContain("Reviewers");
  });

  test("does nothing without GITHUB_STEP_SUMMARY", async () => {
    delete process.env.GITHUB_STEP_SUMMARY;
    await writeSummary(base);
    expect(chain.addHeading).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  test("a failing write only warns", async () => {
    write.mockRejectedValue(new Error("disk full"));
    await expect(writeSummary(base)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });

  test("escapes HTML, quotes and line breaks of the entries", async () => {
    await writeSummary({ ...base, skippedEntries: [{ value: '<img src=x onerror=1> & "q"\n|pipe', reason: "a team" }] });
    const cell = rowOf("Skipped");
    expect(cell).toBe("&lt;img src=x onerror=1&gt; &amp; &quot;q&quot; |pipe (a team)");
    expect(cell).not.toMatch(/[<>\n]/);
  });

  test("a long skipped value is cut and keeps its reason", async () => {
    await writeSummary({ ...base, skippedEntries: [{ value: "x".repeat(500), reason: "contains a double quote" }] });
    expect(rowOf("Skipped")).toMatch(/^x{100}… \(contains a double quote\)$/);
  });

  test("cuts a long entry and a long list", async () => {
    await writeSummary({ ...base, skippedEntries: Array.from({ length: 25 }, (_, i) => ({ value: `entry${i}`, reason: "a team" })) });
    expect(rowOf("Skipped")).toContain("and 5 more");
    expect(escapeCell("x".repeat(500))).toHaveLength(201);
  });
});
