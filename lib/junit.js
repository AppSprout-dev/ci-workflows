"use strict";

/**
 * @param {unknown} text
 * @returns {string}
 */
function decode(text) {
  return String(text || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string}
 */
function attr(tag, name) {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "i"));
  if (match) {
    return decode(match[1]);
  }
  const single = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*'([^']*)'`, "i"));
  return single ? decode(single[1]) : "";
}

/**
 * @param {unknown} xml
 * @returns {string}
 */
function stripBom(xml) {
  return String(xml || "").replace(/^\uFEFF/, "");
}

/**
 * @param {unknown} xml
 * @returns {string}
 */
function suiteName(xml) {
  const text = stripBom(xml);
  const match = text.match(/<testsuite\b([^>]*)>/i);
  return match ? attr(match[1], "name") : "";
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function parseCount(value) {
  const text = String(value || "").trim();
  if (!text) {
    return null;
  }
  if (!/^[0-9]+$/.test(text)) {
    return null;
  }
  return Number(text);
}

/**
 * @param {string} xml
 * @returns {{ start: number, end: number, attrs: string, inner: string }[]}
 */
function topLevelSuites(xml) {
  /** @type {{ start: number, end: number, attrs: string, inner: string }[]} */
  const suites = [];
  const openRe = /<testsuite\b([^>]*)>/gi;
  let match;
  while ((match = openRe.exec(xml))) {
    const start = match.index;
    const attrs = match[1] || "";
    const selfClosing = /\/\s*$/.test(attrs);
    if (selfClosing) {
      suites.push({ start, end: openRe.lastIndex, attrs, inner: "" });
      continue;
    }
    const close = xml.toLowerCase().indexOf("</testsuite>", openRe.lastIndex);
    if (close < 0) {
      return [];
    }
    const end = close + "</testsuite>".length;
    suites.push({ start, end, attrs, inner: xml.slice(openRe.lastIndex, close) });
    openRe.lastIndex = end;
  }
  return suites;
}

/**
 * Count tests from JUnit XML. Does not change failure parsing.
 *
 * @param {unknown} xml
 * @returns {{ status: "counted" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseJunitCounts(xml) {
  const counts = parseJunitHeaderCounts(xml);
  const observed = observedJunitFailures(stripBom(xml));
  if (observed > (counts.failed || 0)) {
    return { ...counts, failed: observed };
  }
  return counts;
}

/**
 * Failures visible below the header, so a header that under-reports cannot
 * hide a failed case. Output and comment bodies are ignored.
 *
 * @param {string} xml
 * @returns {number}
 */
function observedJunitFailures(xml) {
  const body = xml
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(system-out|system-err)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  let cases = 0;
  const caseRe = /<testcase\b[^>]*?\/>|<testcase\b[^>]*>([\s\S]*?)<\/testcase>/gi;
  let match;
  while ((match = caseRe.exec(body))) {
    if (match[1] && /<(failure|error)\b/i.test(match[1])) {
      cases += 1;
    }
  }
  let suites = 0;
  for (const suite of topLevelSuites(body)) {
    suites += (parseCount(attr(suite.attrs, "failures")) || 0) + (parseCount(attr(suite.attrs, "errors")) || 0);
  }
  return Math.max(cases, suites);
}

/**
 * @param {unknown} xml
 * @returns {{ status: "counted" | "error", executed: number | null, skipped: number | null, failed: number | null, message: string }}
 */
function parseJunitHeaderCounts(xml) {
  const text = stripBom(xml);
  if (!String(text).trim()) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit file is empty" };
  }
  if (!/<testsuites?\b/i.test(text) && !/<testcase\b/i.test(text)) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit file has no testsuite" };
  }

  const suitesTag = text.match(/<testsuites\b([^>]*)>/i);
  if (suitesTag) {
    const tests = parseCount(attr(suitesTag[1], "tests"));
    const skipped = parseCount(attr(suitesTag[1], "skipped")) || 0;
    const failures = parseCount(attr(suitesTag[1], "failures")) || 0;
    const errors = parseCount(attr(suitesTag[1], "errors")) || 0;
    if (tests != null) {
      if (skipped > tests) {
        return {
          status: "error",
          executed: null,
          skipped: null,
          failed: null,
          message: "JUnit skipped count is larger than tests",
        };
      }
      return {
        status: "counted",
        executed: tests - skipped,
        skipped,
        failed: failures + errors,
        message: "junit testsuites attributes",
      };
    }
  }

  const suites = topLevelSuites(text);
  if (suites.length) {
    let tests = 0;
    let skipped = 0;
    let failed = 0;
    let sawTests = false;
    for (const suite of suites) {
      const suiteTests = parseCount(attr(suite.attrs, "tests"));
      const suiteSkipped = parseCount(attr(suite.attrs, "skipped"));
      const suiteFailures = parseCount(attr(suite.attrs, "failures")) || 0;
      const suiteErrors = parseCount(attr(suite.attrs, "errors")) || 0;
      if (suiteTests == null) {
        const cases = suite.inner.match(/<testcase\b/gi) || [];
        const skippedCases = suite.inner.match(/<skipped\b/gi) || [];
        tests += cases.length;
        skipped += skippedCases.length;
        failed += (suite.inner.match(/<(failure|error)\b/gi) || []).length;
        sawTests = true;
        continue;
      }
      sawTests = true;
      tests += suiteTests;
      skipped += suiteSkipped || 0;
      failed += suiteFailures + suiteErrors;
    }
    if (!sawTests) {
      return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit counts are missing" };
    }
    if (skipped > tests) {
      return {
        status: "error",
        executed: null,
        skipped: null,
        failed: null,
        message: "JUnit skipped count is larger than tests",
      };
    }
    return {
      status: "counted",
      executed: tests - skipped,
      skipped,
      failed,
      message: "junit testsuite attributes",
    };
  }

  const cases = text.match(/<testcase\b[\s\S]*?(?:\/>|<\/testcase>)/gi) || [];
  if (!cases.length) {
    return { status: "error", executed: null, skipped: null, failed: null, message: "JUnit file has no test cases or counts" };
  }
  let skipped = 0;
  let failed = 0;
  for (const item of cases) {
    if (/<skipped\b/i.test(item)) {
      skipped += 1;
    } else if (/<(failure|error)\b/i.test(item)) {
      failed += 1;
    }
  }
  return {
    status: "counted",
    executed: cases.length - skipped,
    skipped,
    failed,
    message: "junit testcase elements",
  };
}

/**
 * @param {unknown} xml
 * @returns {{ test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[] }[]}
 */
function parseJunit(xml) {
  /** @type {{ test_id: string | null, message: string, expected: string | null, actual: string | null, log_excerpt: string[] }[]} */
  const failures = [];
  const text = stripBom(xml);
  const caseRe = /<testcase\b([^>]*)\/>|<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/gi;
  let match;
  while ((match = caseRe.exec(text))) {
    const attrs = match[1] || match[2] || "";
    const body = match[3] || "";
    const classname = attr(attrs, "classname");
    const name = attr(attrs, "name");
    const testId = classname && name ? `${classname}::${name}` : name || classname;
    const failMatch = body.match(/<(failure|error)\b([^>]*)\/>|<(failure|error)\b([^>]*)>([\s\S]*?)<\/\3>/i);
    if (!failMatch) {
      continue;
    }
    const failAttrs = failMatch[2] || failMatch[4] || "";
    const failBody = decode((failMatch[5] || "").trim());
    const message = attr(failAttrs, "message") || failBody.split(/\r?\n/)[0] || "failure";
    failures.push({
      test_id: testId || null,
      message,
      expected: attr(failAttrs, "expected") || null,
      actual: attr(failAttrs, "actual") || null,
      log_excerpt: failBody ? failBody.split(/\r?\n/) : [],
    });
  }
  return failures;
}

/**
 * Failed JUnit cases with the attributes needed to match a selection.
 *
 * @param {unknown} xml
 * @returns {{ test_id: string | null, classname: string, name: string, file: string }[]}
 */
function parseJunitFailedCases(xml) {
  /** @type {{ test_id: string | null, classname: string, name: string, file: string }[]} */
  const failures = [];
  const text = stripBom(xml);
  const caseRe = /<testcase\b([^>]*)\/>|<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/gi;
  let match;
  while ((match = caseRe.exec(text))) {
    const attrs = match[1] || match[2] || "";
    const body = match[3] || "";
    if (!/<(failure|error)\b/i.test(body)) {
      continue;
    }
    const classname = attr(attrs, "classname");
    const name = attr(attrs, "name");
    const testId = classname && name ? `${classname}::${name}` : name || classname;
    failures.push({
      test_id: testId || null,
      classname,
      name,
      file: attr(attrs, "file"),
    });
  }
  return failures;
}

module.exports = { parseJunit, parseJunitCounts, parseJunitFailedCases, suiteName, stripBom };
