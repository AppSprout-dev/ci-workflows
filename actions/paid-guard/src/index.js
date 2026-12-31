"use strict";

const core = require("../../../lib/action");
const { errorMessage } = require("../../../lib/errors");

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function checkConfirm(value) {
  return String(value || "") === "APPROVED";
}

async function run() {
  const confirm = core.getInput("confirm-paid-run") || "DENIED";
  if (!checkConfirm(confirm)) {
    core.setFailed(
      `paid-gpu: DENIED (confirm_paid_run=${confirm}). Type APPROVED to authorize a paid or GPU run.`,
    );
    return;
  }
  core.info("paid-gpu: APPROVED");
  await core.summary.addRaw("paid-gpu: APPROVED\n").write();
}

if (require.main === module) {
  run().catch((err) => core.setFailed(errorMessage(err)));
}

module.exports = { checkConfirm };
