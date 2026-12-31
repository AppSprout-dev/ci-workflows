"use strict";

const expectedHeavy = process.argv[2];
const expectedDocs = process.argv[3];
const runHeavy = process.env.RUN_HEAVY || "";
const docsOnly = process.env.DOCS_ONLY || "";

if (runHeavy !== expectedHeavy || docsOnly !== expectedDocs) {
  console.error(
    `path decision mismatch: run_heavy=${runHeavy || "(missing)"} docs_only=${docsOnly || "(missing)"}; expected run_heavy=${expectedHeavy} docs_only=${expectedDocs}`,
  );
  process.exit(1);
}

console.log(`path decision ok: run_heavy=${runHeavy} docs_only=${docsOnly}`);
