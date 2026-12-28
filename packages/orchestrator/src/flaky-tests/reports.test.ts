import { describe, expect, it } from "vitest";

import { parseReport, reportOf } from "./reports.ts";
import { zipOf } from "./zip-of.ts";
import { readZip } from "./zip.ts";

// Each report format (Flaky Test Quarantine PRD, FR-559, FR-560, §7).

const checkout = "/home/runner/work/web-shop/web-shop";

const results = (name: string, text: string) =>
  parseReport(name, text)?.tests.map(({ name: test, result }) => [
    test,
    result,
  ]);

describe("Vitest's and Jest's JSON", () => {
  const report = (changes: object = {}) =>
    JSON.stringify({
      numFailedTests: 1,
      success: false,
      testResults: [
        {
          name: `${checkout}/src/cart.test.ts`,
          status: "failed",
          assertionResults: [
            {
              ancestorTitles: ["the cart"],
              title: "adds an item",
              status: "failed",
            },
            { ancestorTitles: [], title: "is empty", status: "passed" },
            { ancestorTitles: [], title: "is later", status: "pending" },
          ],
        },
      ],
      ...changes,
    });

  it("names each test by its file and its full name", () => {
    expect(results("report.json", report())).toEqual([
      ["src/cart.test.ts > the cart > adds an item", "failed"],
      ["src/cart.test.ts > is empty", "passed"],
    ]);
    expect(parseReport("report.json", report())?.otherFailures).toBe(false);
  });

  it("never loses a failure that is no test", () => {
    for (const changes of [
      // More failed than are named.
      { numFailedTests: 2 },
      // A file that did not load.
      {
        numFailedTests: 0,
        testResults: [
          { name: "a.test.ts", status: "failed", assertionResults: [] },
        ],
      },
      { numFailedTests: 0, testResults: [] },
    ]) {
      expect(parseReport("r.json", report(changes))?.otherFailures).toBe(true);
    }
  });
});

describe("Playwright's JSON", () => {
  const spec = (title: string, status: string, projectName = "chromium") => ({
    title,
    file: "basket.spec.ts",
    tests: [{ projectName, status }],
  });

  it("reads each spec in each browser, with those that passed when retried", () => {
    const text = JSON.stringify({
      config: {},
      errors: [],
      suites: [
        {
          title: "basket.spec.ts",
          file: "basket.spec.ts",
          specs: [spec("opens", "expected"), spec("is later", "skipped")],
          suites: [
            {
              title: "the basket",
              file: "basket.spec.ts",
              specs: [
                spec("adds an item", "flaky"),
                spec("pays", "unexpected", "firefox"),
              ],
            },
          ],
        },
      ],
    });
    expect(results("results.json", text)).toEqual([
      ["basket.spec.ts > chromium > opens", "passed"],
      ["basket.spec.ts > chromium > the basket > adds an item", "flaky"],
      ["basket.spec.ts > firefox > the basket > pays", "failed"],
    ]);
    expect(parseReport("results.json", text)?.otherFailures).toBe(false);
  });

  it("never loses an error outside a test", () => {
    expect(
      parseReport(
        "results.json",
        JSON.stringify({ config: {}, suites: [], errors: [{ message: "x" }] }),
      )?.otherFailures,
    ).toBe(true);
  });
});

describe("JUnit XML", () => {
  it("reads passes, failures, errors, skips and retries", () => {
    const xml = `<?xml version="1.0"?>
<!-- <testcase name="not one"/> -->
<testsuites tests="6" failures="1" errors="1">
  <testsuite name="src/cart.test.ts" failures="1" errors="1">
    <testcase classname="src/cart.test.ts" name="the cart &gt; adds &quot;1&quot; item" time="0.1">
      <failure message="a > b"><![CDATA[</testcase><testcase name="forged"/>]]></failure>
    </testcase>
    <testcase classname="src/cart.test.ts" name="is empty" />
    <testcase classname="src/cart.test.ts" name="throws"><error/></testcase>
    <testcase classname="src/cart.test.ts" name="is later"><skipped/></testcase>
    <testcase classname="src/cart.test.ts" name='it&#39;s slow'><flakyFailure message="late"/></testcase>
  </testsuite>
</testsuites>`;
    expect(results("junit.xml", xml)).toEqual([
      ['src/cart.test.ts > the cart > adds "1" item', "failed"],
      ["src/cart.test.ts > is empty", "passed"],
      ["src/cart.test.ts > throws", "failed"],
      ["src/cart.test.ts > it's slow", "flaky"],
    ]);
    expect(parseReport("junit.xml", xml)?.otherFailures).toBe(false);
  });

  it("names a test by the file its suite or the test gives", () => {
    expect(
      results(
        "junit.xml",
        `<testsuite file="${checkout}/tests/test_cart.py"><testcase classname="TestCart" name="test_add"/><testcase file="tests/b.py" classname="B" name="t"/></testsuite>`,
      ),
    ).toEqual([
      ["tests/test_cart.py > TestCart > test_add", "passed"],
      ["tests/b.py > B > t", "passed"],
    ]);
  });

  it.each([
    [
      "more counted than named",
      '<testsuite failures="2"><testcase name="a"><failure/></testcase></testsuite>',
    ],
    ["a suite's own error", '<testsuite><error message="setup"/></testsuite>'],
    ["one that is cut short", '<testsuite><testcase name="a"/><testcase na'],
  ])("never loses a failure that is no test: %s", (_what, xml) => {
    expect(parseReport("junit.xml", xml)?.otherFailures).toBe(true);
  });

  it("defines no entity, and takes no time over a hostile one", () => {
    expect(
      results(
        "junit.xml",
        '<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><testsuite><testcase name="&a;"/></testsuite>',
      ),
    ).toEqual([["&a;", "passed"]]);
    const started = performance.now();
    for (const text of ["<!--", "<a ", '<a "', "<a b= "]) {
      parseReport("junit.xml", text.repeat(500_000));
    }
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

describe("an artifact", () => {
  it("is read for its reports, whatever else is in it", () => {
    const archive = zipOf({
      "notes.txt": "Hello",
      "coverage/coverage.json": '{"total":{}}',
      "junit.xml": '<testsuite><testcase name="a"/></testsuite>',
      "more/junit.xml":
        '<testsuite><testcase name="b"><failure/></testcase></testsuite>',
    });
    expect(reportOf(archive)).toEqual({
      tests: [
        { name: "a", result: "passed" },
        { name: "b", result: "failed" },
      ],
      otherFailures: false,
    });
    expect(reportOf(zipOf({ "a.json": "{", "b.txt": "x" }))).toBeUndefined();
  });

  it("is unpacked no further than is bearable, whatever it says of its size", () => {
    const archive = zipOf({ "junit.xml": " ".repeat(1_000_000) });
    // It says it is one byte.
    const at = archive.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
    archive.writeUInt32LE(1, at + 24);
    const [entry] = readZip(archive);
    expect(() => entry?.read(1000)).toThrow();
    expect(() => readZip(Buffer.from("not a zip"))).toThrow(
      "It is not a zip archive.",
    );
    const many = Object.fromEntries(
      Array.from({ length: 501 }, (_, index) => [
        `${String(index)}.xml`,
        "<testsuite/>",
      ]),
    );
    expect(() => reportOf(zipOf(many))).toThrow("too many files");
  });
});
