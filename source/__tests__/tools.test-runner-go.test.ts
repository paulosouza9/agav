import { describe, expect, it } from "vitest";
import { parseGoTest } from "../tools/test-runner.js";

describe("tools/test-runner — parseGoTest", () => {
  it("includes failing Go subtest names without double-counting parent and child failures", () => {
    const output = [
      "=== RUN   TestParse",
      "=== RUN   TestParse/valid_input",
      "=== RUN   TestParse/invalid_input",
      "    parse_test.go:24: unexpected nil",
      "--- FAIL: TestParse (0.01s)",
      "    --- PASS: TestParse/valid_input (0.00s)",
      "    --- FAIL: TestParse/invalid_input (0.01s)",
      "=== RUN   TestFormat",
      "--- PASS: TestFormat (0.00s)",
      "FAIL",
    ].join("\n");

    const results = parseGoTest(output);

    expect(results.framework).toBe("go test");
    expect(results.passed).toBe(1);
    expect(results.failed).toBe(1);
    expect(results.failures.map((f) => f.test)).toEqual([
      "TestParse",
      "TestParse/invalid_input",
    ]);
    for (const failure of results.failures) {
      expect(failure.error).toContain("parse_test.go:24: unexpected nil");
      expect(failure.error).not.toContain("--- PASS:");
    }
  });

  it("handles deeply nested failing subtests while keeping top-level counts", () => {
    const output = [
      "--- FAIL: TestSuite (0.02s)",
      "    --- FAIL: TestSuite/group (0.01s)",
      "        --- FAIL: TestSuite/group/edge_case (0.01s)",
    ].join("\n");

    const results = parseGoTest(output);

    expect(results.passed).toBe(0);
    expect(results.failed).toBe(1);
    expect(results.failures).toEqual([
      { test: "TestSuite", error: "Test failed" },
      { test: "TestSuite/group", error: "Test failed" },
      { test: "TestSuite/group/edge_case", error: "Test failed" },
    ]);
  });

  it("attributes distinct diagnostics to failing sibling subtests without cross-contamination", () => {
    const output = [
      "=== RUN   TestFoo",
      "=== RUN   TestFoo/A",
      "    foo_test.go:7: first",
      "=== RUN   TestFoo/B",
      "    foo_test.go:8: second",
      "=== RUN   TestFoo/C",
      "--- FAIL: TestFoo (0.01s)",
      "    --- FAIL: TestFoo/A (0.00s)",
      "    --- FAIL: TestFoo/B (0.00s)",
      "    --- FAIL: TestFoo/C (0.00s)",
      "FAIL",
    ].join("\n");

    const results = parseGoTest(output);

    expect(results.passed).toBe(0);
    expect(results.failed).toBe(1);
    const byName = Object.fromEntries(results.failures.map((f) => [f.test, f.error]));
    expect(byName["TestFoo/A"]).toContain("foo_test.go:7: first");
    expect(byName["TestFoo/A"]).not.toContain("second");
    expect(byName["TestFoo/B"]).toContain("foo_test.go:8: second");
    expect(byName["TestFoo/B"]).not.toContain("first");
    expect(byName["TestFoo/C"]).toBe("Test failed");
  });

  it("keeps diagnostics of identically named subtests in different packages apart", () => {
    // `go test -v ./...` prints each package's tests, then that package's result line.
    const output = [
      "=== RUN   TestParse",
      "=== RUN   TestParse/invalid",
      "    parse_test.go:10: alpha error",
      "--- FAIL: TestParse (0.00s)",
      "    --- FAIL: TestParse/invalid (0.00s)",
      "FAIL",
      "FAIL\texample.com/alpha\t0.01s",
      "=== RUN   TestParse",
      "=== RUN   TestParse/invalid",
      "    parse_test.go:20: beta error",
      "--- FAIL: TestParse (0.00s)",
      "    --- FAIL: TestParse/invalid (0.00s)",
      "FAIL",
      "FAIL\texample.com/beta\t0.01s",
      "FAIL",
    ].join("\n");

    const results = parseGoTest(output);

    expect(results.passed).toBe(0);
    expect(results.failed).toBe(2);
    expect(results.failures.map((f) => f.test)).toEqual([
      "TestParse", "TestParse/invalid", "TestParse", "TestParse/invalid",
    ]);
    const [alphaParent, alphaSub, betaParent, betaSub] = results.failures.map((f) => f.error);
    expect(alphaSub).toContain("alpha error");
    expect(alphaSub).not.toContain("beta error");
    expect(betaSub).toContain("beta error");
    expect(betaSub).not.toContain("alpha error");
    expect(alphaParent).toContain("alpha error");
    expect(betaParent).toContain("beta error");
  });

  it("never takes another package's output as a failing test's error", () => {
    // run_tests runs `go test -v ./...`: a passing package, then a test that fails without logging.
    const output = [
      "=== RUN   TestA",
      "--- PASS: TestA (0.00s)",
      "PASS",
      "ok  \texample.com/alpha\t0.01s",
      "=== RUN   TestQuiet",
      "--- FAIL: TestQuiet (0.00s)",
      "FAIL",
      "FAIL\texample.com/beta\t0.01s",
      "FAIL",
    ].join("\n");

    const results = parseGoTest(output);

    expect(results.passed).toBe(1);
    expect(results.failed).toBe(1);
    expect(results.failures).toEqual([{ test: "TestQuiet", error: "Test failed" }]);
  });

  it("never takes another test's output as a failing test's error", () => {
    const { failures } = parseGoTest([
      "=== RUN   TestA",
      "    a_test.go:3: all fine",
      "--- PASS: TestA (0.00s)",
      "=== RUN   TestQuiet",
      "--- FAIL: TestQuiet (0.00s)",
      "FAIL",
      "FAIL\texample.com/x\t0.01s",
    ].join("\n"));

    expect(failures).toEqual([{ test: "TestQuiet", error: "Test failed" }]);
  });

  it("shows whole messages, and the last ones when there are many", () => {
    const { failures } = parseGoTest([
      "=== RUN   TestMany",
      "    a_test.go:4: setup done",
      "printed",
      "    a_test.go:6: case 0: got 0, want 9",
      "    a_test.go:6: case 1: got 1, want 9",
      "--- FAIL: TestMany (0.00s)",
      "=== RUN   TestLast",
      ...[1, 2, 3, 4, 5, 6, 7].map((step) => `    a_test.go:9: step ${step}`),
      "    a_test.go:10: diff:",
      "        - a",
      "        + b",
      "--- FAIL: TestLast (0.00s)",
      "=== RUN   TestEq",
      "    a_test.go:14: ",
      "        \tError Trace:\t/work/a_test.go:14",
      "        \tError:      \tNot equal: ",
      "        \t            \texpected: 1",
      "        \t            \tactual  : 2",
      "        \tTest:       \tTestEq",
      "--- FAIL: TestEq (0.00s)",
      "FAIL",
      "FAIL\texample.com/x\t0.01s",
    ].join("\n"));

    expect(failures.map(({ error, traceback }) => [error, ...traceback!.split("\n")])).toEqual([
      ["a_test.go:4: setup done", "a_test.go:6: case 0: got 0, want 9", "a_test.go:6: case 1: got 1, want 9"],
      ["a_test.go:9: step 5", "a_test.go:9: step 6", "a_test.go:9: step 7", "a_test.go:10: diff:", "    - a", "    + b"],
      [
        "a_test.go:14:",
        "    \tError Trace:\t/work/a_test.go:14",
        "    \tError:      \tNot equal:",
        "    \t            \texpected: 1",
        "    \t            \tactual  : 2",
        "    \tTest:       \tTestEq",
      ],
    ]);
  });

  it("shows the reason and the place of a panic", () => {
    const { failed, failures } = parseGoTest([
      "=== RUN   TestSub",
      "=== RUN   TestSub/inner",
      "--- FAIL: TestSub (0.00s)",
      "    --- FAIL: TestSub/inner (0.00s)",
      "panic: assignment to entry in nil map [recovered, repanicked]",
      "",
      "goroutine 22 [running]:",
      "testing.tRunner.func1.2({0x100dfac40, 0x100e44d10})",
      "\t/usr/local/go/src/testing/testing.go:1974 +0x1a0",
      "testing.tRunner.func1()",
      "\t/usr/local/go/src/testing/testing.go:1977 +0x318",
      "panic({0x100dfac40?, 0x100e44d10?})",
      "\t/usr/local/go/src/runtime/panic.go:860 +0x12c",
      "example.com/x.load(...)",
      "\t/work/a_test.go:3",
      "example.com/x.TestSub.func1(0xb2a52dc488?)",
      "\t/work/a_test.go:4 +0x34",
      "testing.tRunner(0xb2a52dc488, 0x100e23f80)",
      "\t/usr/local/go/src/testing/testing.go:2036 +0xc4",
      "created by testing.(*T).Run in goroutine 21",
      "\t/usr/local/go/src/testing/testing.go:2101 +0x3a8",
      "FAIL\texample.com/x\t1.100s",
      "FAIL",
    ].join("\n"));

    const panic = {
      error: "panic: assignment to entry in nil map [recovered, repanicked]",
      traceback: "example.com/x.load(...)\n    /work/a_test.go:3",
    };
    expect(failed).toBe(1);
    expect(failures).toEqual([{ test: "TestSub", ...panic }, { test: "TestSub/inner", ...panic }]);
  });

  it("lists packages that fail without a failing test", () => {
    // stderr comes after stdout in what run_tests reads.
    const { passed, failed, errors, failures } = parseGoTest([
      "=== RUN   TestBg",
      "panic: boom",
      "",
      "goroutine 35 [running]:",
      "example.com/x/bg.TestBg.func1()",
      "\t/work/bg/a_test.go:4 +0x2c",
      "created by example.com/x/bg.TestBg in goroutine 34",
      "\t/work/bg/a_test.go:4 +0x24",
      "FAIL\texample.com/x/bg\t2.128s",
      "no database",
      "FAIL\texample.com/x/setup\t1.865s",
      "FAIL\texample.com/x/broken [build failed]",
      "FAIL\texample.com/x/vet [build failed]",
      "FAIL",
      "",
      "# example.com/x/broken [example.com/x/broken.test]",
      "broken/b_test.go:3:28: not enough arguments in call to f",
      "\thave ()",
      "\twant (int)",
      "# example.com/x/vet",
      "# [example.com/x/vet]",
      "vet/a_test.go:3:40: fmt.Printf format %d has arg \"x\" of wrong type string",
    ].join("\n"));

    expect({ passed, failed, errors }).toEqual({ passed: 0, failed: 0, errors: 4 });
    expect(failures).toEqual([
      { test: "TestBg (example.com/x/bg)", error: "panic: boom", traceback: "example.com/x/bg.TestBg.func1()\n    /work/bg/a_test.go:4 +0x2c" },
      { test: "example.com/x/setup", error: "no database" },
      { test: "example.com/x/broken (build failed)", error: "broken/b_test.go:3:28: not enough arguments in call to f", traceback: "\thave ()\n\twant (int)" },
      { test: "example.com/x/vet (build failed)", error: "vet/a_test.go:3:40: fmt.Printf format %d has arg \"x\" of wrong type string" },
    ]);
  });
});
