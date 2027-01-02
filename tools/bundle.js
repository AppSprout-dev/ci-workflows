#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ncc = require("@vercel/ncc");

const ROOT = path.resolve(__dirname, "..");
const ACTIONS = [
  "path-filters",
  "path-decide",
  "ci-gate",
  "paid-guard",
  "perf-gate",
  "ci-summary",
  "job-summary",
  "docs-default",
  "validate-inputs",
  "static-check",
  "shadow-reuse",
  "work-count",
  "test-select",
  "result-reuse",
  "runner-env",
  "fleet-board-sync",
  "ci-evidence",
];

/**
 * @param {string} name
 * @param {string} outDir
 */
async function buildOne(name, outDir) {
  const entry = path.join(ROOT, "actions", name, "src", "index.js");
  const result = await ncc(entry, {
    minify: false,
    sourceMap: false,
    quiet: true,
  });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "index.js"), result.code);
  for (const [assetName, asset] of Object.entries(result.assets || {})) {
    const dest = path.join(outDir, assetName);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, asset.source);
  }
  const postEntry = path.join(ROOT, "actions", name, "src", "post.js");
  if (fs.existsSync(postEntry)) {
    const post = await ncc(postEntry, {
      minify: false,
      sourceMap: false,
      quiet: true,
    });
    fs.writeFileSync(path.join(outDir, "post.js"), post.code);
    for (const [assetName, asset] of Object.entries(post.assets || {})) {
      const dest = path.join(outDir, assetName);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, asset.source);
    }
  }
  if (name === "test-select") {
    fs.copyFileSync(path.join(ROOT, "lib", "pytest_imports.py"), path.join(outDir, "pytest_imports.py"));
    const duplicate = path.join(outDir, "pytest_imports1.py");
    if (fs.existsSync(duplicate)) {
      fs.rmSync(duplicate);
    }
  }
  if (name === "ci-evidence") {
    fs.copyFileSync(path.join(ROOT, "tools", "capture-test-output.ps1"), path.join(outDir, "capture-test-output.ps1"));
  }
  if (name === "runner-env") {
    for (const rel of listFiles(outDir)) {
      if (rel !== "index.js" && rel !== "post.js") {
        fs.rmSync(path.join(outDir, rel), { force: true });
      }
    }
  }
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  /** @type {string[]} */
  const out = [];
  /**
   * @param {string} current
   */
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        out.push(path.relative(dir, full));
      }
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * @param {string} outDir
 */
async function buildStaticCheckCli(outDir) {
  const entry = path.join(ROOT, "actions", "static-check", "src", "cli.js");
  const result = await ncc(entry, {
    minify: false,
    sourceMap: false,
    quiet: true,
  });
  fs.mkdirSync(outDir, { recursive: true });
  const code = result.code.startsWith("#!") ? result.code : `#!/usr/bin/env node\n${result.code}`;
  fs.writeFileSync(path.join(outDir, "cli.js"), code);
  for (const [assetName, asset] of Object.entries(result.assets || {})) {
    const dest = path.join(outDir, assetName);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, asset.source);
  }
}

async function main() {
  const check = process.argv.includes("--check");
  const tmpRoot = check ? fs.mkdtempSync(path.join(os.tmpdir(), "ci-workflows-dist-")) : null;
  let stale = false;

  for (const name of ACTIONS) {
    const dest = check
      ? path.join(/** @type {string} */ (tmpRoot), name)
      : path.join(ROOT, "actions", name, "dist");
    await buildOne(name, dest);
    if (name === "static-check") {
      await buildStaticCheckCli(dest);
    }
    if (check) {
      const committed = path.join(ROOT, "actions", name, "dist");
      const expected = listFiles(dest);
      const actual = listFiles(committed);
      if (expected.join("\n") !== actual.join("\n")) {
        console.error(`dist file list mismatch for ${name}`);
        stale = true;
        continue;
      }
      for (const rel of expected) {
        const a = fs.readFileSync(path.join(dest, rel));
        const b = fs.readFileSync(path.join(committed, rel));
        if (!a.equals(b)) {
          console.error(`dist is stale for actions/${name}/dist/${rel}`);
          stale = true;
        }
      }
    } else {
      console.log(`bundled actions/${name}/dist`);
    }
  }

  if (tmpRoot) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  if (stale) {
    console.error("Committed dist/ is out of date. Run npm run bundle and commit the result.");
    process.exit(1);
  }
  if (check) {
    console.log("Committed dist/ matches a fresh ncc bundle.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
