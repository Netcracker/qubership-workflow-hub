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
  source: { label: "configuration file: .qubership/pr-assigner-config.yml" },
  candidates: ["alice", "bob"],
  skipped: ["org/team (a team, not a user)"],
  excluded: true,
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
    expect(rowOf("Excluded")).toContain("author");
    expect(rowOf("Result")).toBe("assigned alice");
    expect(write).toHaveBeenCalledTimes(1);
  });

  test("a dry run, an empty source and nothing excluded", async () => {
    await writeSummary({ ...base, dryRun: true, source: null, candidates: [], skipped: [], excluded: false, result: "already assigned: bob" });
    expect(rowOf("Mode")).toBe("dry run");
    expect(rowOf("Source")).toBe("not read");
    expect(rowOf("Candidates")).toBe("none");
    expect(rowOf("Skipped")).toBe("none");
    expect(rowOf("Excluded")).toBe("none");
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
    await writeSummary({ ...base, skipped: ['<img src=x onerror=1> & "q"\n|pipe'] });
    const cell = rowOf("Skipped");
    expect(cell).toBe("&lt;img src=x onerror=1&gt; &amp; &quot;q&quot; |pipe");
    expect(cell).not.toMatch(/[<>\n]/);
  });

  test("cuts a long entry and a long list", async () => {
    await writeSummary({ ...base, skipped: Array.from({ length: 25 }, (_, i) => `entry${i}`) });
    expect(rowOf("Skipped")).toContain("and 5 more");
    expect(escapeCell("x".repeat(500))).toHaveLength(201);
  });
});
