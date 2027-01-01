"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { listRunJobs } = require("./list-run-jobs");

describe("workflow job listing", () => {
  it("reads every page instead of stopping at the first 100 jobs", async () => {
    const pages = [];
    const jobs = await listRunJobs({
      api: "https://api.github.com",
      repo: "example/repo",
      runId: "1",
      token: "token",
      fetchImpl: async (url) => {
        pages.push(String(url));
        const page = new URL(String(url)).searchParams.get("page");
        if (page === "1") {
          return {
            ok: true,
            json: async () => ({
              jobs: Array.from({ length: 100 }, (_, index) => ({ name: `job-${index}` })),
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({ jobs: [{ name: "job-100" }, { name: "ci-gate" }] }),
        };
      },
    });
    assert.equal(pages.length, 2);
    assert.match(pages[0], /page=1/);
    assert.match(pages[1], /page=2/);
    assert.equal(jobs.length, 102);
    assert.equal(jobs[101].name, "ci-gate");
  });
});
