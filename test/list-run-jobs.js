"use strict";

/**
 * SELF_TEST_ALIASES maps an original job name to the consolidated job that
 * now carries it.
 * @param {{ name: string, conclusion?: string }[]} jobs
 */
function withAliases(jobs) {
  const aliases = JSON.parse(process.env.SELF_TEST_ALIASES || "{}");
  /** @type {any[]} */
  const out = [...jobs];
  for (const [original, target] of Object.entries(aliases)) {
    for (const job of jobs) {
      if (job.name === target || job.name.startsWith(`${target} / `)) {
        out.push({ ...job, name: original + job.name.slice(String(target).length) });
      }
    }
  }
  return out;
}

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
  return withAliases(await fetchRunJobs(input));
}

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
async function fetchRunJobs(input) {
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
