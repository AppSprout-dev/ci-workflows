"use strict";

const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");

async function run() {
  const title = core.getInput("title") || "job";
  const status = core.getInput("status") || "";
  const extra = core.getInput("extra") || "";
  const writer = core.summary.addHeading(title, 2).addRaw(`Status: ${status || "(unknown)"}\n`);
  if (extra) {
    writer.addRaw(`${extra}\n`);
  }
  await writer.write();
}

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}
