"use strict";

/**
 * @param {{
 *   api: string,
 *   repo: string,
 *   runId: string,
 *   token: string,
 *   fetchImpl?: typeof fetch
 * }} input
 * @returns {Promise<{ name: string, conclusion?: string, id?: number, steps?: { name?: string, conclusion?: string }[] }[]>}
 */
async function listRunJobs(input) {
  const fetchImpl = input.fetchImpl || fetch;
  /** @type {{ name: string, conclusion?: string, id?: number, steps?: { name?: string, conclusion?: string }[] }[]} */
  const all = [];
  for (let page = 1; page <= 50; page += 1) {
    const response = await fetchImpl(
      `${input.api}/repos/${input.repo}/actions/runs/${input.runId}/jobs?per_page=100&page=${page}`,
      {
        headers: {
          authorization: `Bearer ${input.token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      },
    );
    if (!response.ok) {
      throw new Error(`listing workflow jobs failed: ${response.status}`);
    }
    const body = await response.json();
    const batch = body.jobs || [];
    all.push(...batch);
    if (batch.length < 100) {
      return all;
    }
  }
  throw new Error("listing workflow jobs exceeded 50 pages");
}

module.exports = { listRunJobs };
