/**
 * Gate 6 UI: contract tests for the pure helpers that read the adversarial code
 * reviewer's own gate entry (backend's adversarial_code_reviewer.py /
 * quality_gates.py::build_reviewer_gate_entry) out of quality_gates.gates.reviewer
 * (single-action missions) and sealed_mission_chain.step_seals[i].seal.quality_gates
 * (multi-step missions). Covers the three cases the backend can produce: a real
 * verdict, "review unavailable" with a reason, and the key absent entirely because
 * Gate 6 never ran.
 */

import {
  extractReviewerGateResult,
  extractStepReviewerResults,
  type QualityGatesResult,
} from "../services/orchestratorApi";

// Browser-safe, standalone assertion utilities (no Node-specific globals required)
const assert = {
  strictEqual(actual: unknown, expected: unknown, message?: string) {
    if (actual !== expected) {
      throw new Error(message || `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  },
  deepStrictEqual(actual: unknown, expected: unknown, message?: string) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(message || `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  },
};

async function runBattery() {
  console.log("============================================================");
  console.log("GATE 6 UI: ADVERSARIAL CODE REVIEWER RESULT EXTRACTION");
  console.log("============================================================");

  let passed = 0;
  let total = 0;

  async function test(name: string, fn: () => void | Promise<void>) {
    total++;
    try {
      await fn();
      console.log(`  ✓ TEST-${total.toString().padStart(2, "0")}: ${name}`);
      passed++;
    } catch (err: unknown) {
      console.error(`  ✗ TEST-${total.toString().padStart(2, "0")}: ${name}`);
      console.error(`    Error: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  // --- extractReviewerGateResult: case 1, a real verdict ---

  await test("extractReviewerGateResult: a 'reviewed' status with concerns round-trips verdict/concerns/provider/model_id", () => {
    const gates: QualityGatesResult = {
      policy: "on",
      gates: {
        syntax_check: { status: "passed" },
        reviewer: {
          status: "reviewed",
          verdict: "concerns",
          concerns: [
            "is_palindrome(s) calls s.lower() without validating that s is a string.",
            "No tests accompany the new function.",
          ],
          provider: "nvidia",
          model_id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
          coverage: { reviewed_chars: 450, total_chars: 450, complete: true },
        },
      },
    };
    const result = extractReviewerGateResult(gates);
    assert.strictEqual(result?.status, "reviewed");
    assert.strictEqual(result?.verdict, "concerns");
    assert.strictEqual(result?.concerns?.length, 2);
    assert.strictEqual(result?.provider, "nvidia");
    assert.strictEqual(result?.model_id, "nvidia/nemotron-3.5-super-vl-120b-a12b");
  });

  await test("extractReviewerGateResult: a 'reviewed' status with 'no_concerns' carries an empty concerns list", () => {
    const gates: QualityGatesResult = {
      gates: {
        reviewer: { status: "reviewed", verdict: "no_concerns", concerns: [], provider: "openrouter", model_id: "google/gemma-4-31b-it:free" },
      },
    };
    const result = extractReviewerGateResult(gates);
    assert.strictEqual(result?.verdict, "no_concerns");
    assert.deepStrictEqual(result?.concerns, []);
  });

  // --- extractReviewerGateResult: case 2, review unavailable ---

  await test("extractReviewerGateResult: an 'unavailable' status carries a reason, never a verdict", () => {
    const gates: QualityGatesResult = {
      gates: {
        reviewer: { status: "unavailable", reason: "timeout", provider: "nvidia", model_id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      },
    };
    const result = extractReviewerGateResult(gates);
    assert.strictEqual(result?.status, "unavailable");
    assert.strictEqual(result?.reason, "timeout");
    assert.strictEqual(result?.verdict, undefined);
  });

  // --- extractReviewerGateResult: case 3, the gate never ran ---

  await test("extractReviewerGateResult: no 'reviewer' key at all (gate never ran) returns null, never fabricates a status", () => {
    const gates: QualityGatesResult = {
      gates: {
        syntax_check: { status: "passed" },
      },
    };
    assert.strictEqual(extractReviewerGateResult(gates), null);
  });

  await test("extractReviewerGateResult: missing/null quality_gates entirely returns null, never crashes", () => {
    assert.strictEqual(extractReviewerGateResult(null), null);
    assert.strictEqual(extractReviewerGateResult(undefined), null);
  });

  // --- extractStepReviewerResults: multi-step missions (sealed_mission_chain) ---

  await test("extractStepReviewerResults: reads each step's own quality_gates.gates.reviewer out of sealed_mission_chain.step_seals", () => {
    const chain = {
      step_seals: [
        {
          step_id: "step_1",
          tool_name: "fs.write",
          seal: { quality_gates: { gates: { reviewer: { status: "reviewed", verdict: "concerns", concerns: ["x"], provider: "nvidia", model_id: "m1" } } } },
        },
        {
          step_id: "step_2",
          tool_name: "fs.write",
          seal: { quality_gates: { gates: { reviewer: { status: "unavailable", reason: "error", provider: "nvidia", model_id: "m1" } } } },
        },
      ],
    };
    const results = extractStepReviewerResults(chain);
    assert.strictEqual(results.length, 2);
    assert.strictEqual(results[0].step_id, "step_1");
    assert.strictEqual(results[0].reviewer.verdict, "concerns");
    assert.strictEqual(results[1].step_id, "step_2");
    assert.strictEqual(results[1].reviewer.status, "unavailable");
    assert.strictEqual(results[1].reviewer.reason, "error");
  });

  await test("extractStepReviewerResults: a step whose seal never ran Gate 6 is skipped, not padded with a fabricated entry", () => {
    const chain = {
      step_seals: [
        { step_id: "step_1", tool_name: "fs.read", seal: { quality_gates: { gates: { syntax_check: { status: "passed" } } } } },
        { step_id: "step_2", tool_name: "fs.write", seal: { quality_gates: { gates: { reviewer: { status: "reviewed", verdict: "no_concerns", concerns: [] } } } } },
      ],
    };
    const results = extractStepReviewerResults(chain);
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].step_id, "step_2");
  });

  await test("extractStepReviewerResults: a single-action mission (no sealed_mission_chain) returns [], never guesses", () => {
    assert.deepStrictEqual(extractStepReviewerResults(null), []);
    assert.deepStrictEqual(extractStepReviewerResults(undefined), []);
    assert.deepStrictEqual(extractStepReviewerResults({}), []);
  });

  console.log("============================================================");
  console.log(`BATTERY COMPLETE: ${passed}/${total} test specifications passed.`);
  console.log("============================================================");
}

await runBattery();
