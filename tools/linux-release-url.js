#!/usr/bin/env node
"use strict";

const { actionlintAsset, shellcheckAsset } = require("../lib/linux-assets");

const tool = process.argv[2];
const machine = process.argv[3] || process.env.LINUX_MACHINE || "";
if (tool !== "actionlint" && tool !== "shellcheck") {
  process.stderr.write("usage: linux-release-url.js actionlint|shellcheck [uname-m]\n");
  process.exit(1);
}
const asset = tool === "actionlint" ? actionlintAsset(machine) : shellcheckAsset(machine);
process.stdout.write(`${asset.url}\n`);
