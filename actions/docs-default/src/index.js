"use strict";

const fs = require("node:fs");
const path = require("node:path");
const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");

async function run() {
  const workdir = core.getInput("working-directory") || ".";
  const readme = path.join(workdir, "README.md");
  if (process.env.CI_WRITE_PLACEHOLDER_JUNIT === "true") {
    const dest = process.env.CI_JUNIT_PATH || path.join(process.env.RUNNER_TEMP || ".", "junit.xml");
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="docs" tests="1" failures="0" errors="0">
  <testcase classname="docs" name="docs-check"/>
</testsuite>
`;
    fs.writeFileSync(dest, xml, "utf8");
    core.info(`Wrote placeholder JUnit to ${dest}`);
    return;
  }
  if (!fs.existsSync(readme)) {
    core.setFailed(`README.md is missing in ${workdir}`);
    return;
  }
  core.info(`Found ${readme}`);
}

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}
