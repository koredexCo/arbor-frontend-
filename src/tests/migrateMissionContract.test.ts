/**
 * docs/design/MIGRATE_MISSION.md Part 7 Phase F -- contract tests for the pure
 * helpers added for the "migration.run" CAS #1 preview (§1.4/§5.2 item 1) and
 * the sealed `migration_record` results summary (§3.2/§5.3).
 */

import {
  extractMigrationRunPreview,
  extractMigrationRecordSummary,
  MIGRATION_RUN_TOOL_NAME,
} from "../services/orchestratorApi";

// Browser-safe, standalone assertion utility (same shape as riskApprovalGatesContract.test.ts,
// but generic instead of `any` so this file adds no new no-explicit-any lint findings).
const assert = {
  strictEqual<T>(actual: T, expected: T, message?: string) {
    if (actual !== expected) {
      throw new Error(message || `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  },
};

async function runBattery() {
  console.log("============================================================");
  console.log("MIGRATE MISSION PHASE F: MIGRATION.RUN PREVIEW / MIGRATION RECORD SUMMARY");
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

  // --- extractMigrationRunPreview ---

  await test("extractMigrationRunPreview: reads migration_type/target_dir out of raw parameters (normal case)", () => {
    const preview = extractMigrationRunPreview({
      migration_type: "pydantic_v1_to_v2",
      target_dir: "backend/app/models",
    });
    assert.strictEqual(preview?.migration_type, "pydantic_v1_to_v2");
    assert.strictEqual(preview?.target_dir, "backend/app/models");
  });

  await test("extractMigrationRunPreview: null/undefined parameters returns null, never a guessed preview", () => {
    assert.strictEqual(extractMigrationRunPreview(null), null);
    assert.strictEqual(extractMigrationRunPreview(undefined), null);
  });

  await test("extractMigrationRunPreview: missing target_dir (failure case -- malformed params) returns null rather than a half-filled preview", () => {
    assert.strictEqual(extractMigrationRunPreview({ migration_type: "pydantic_v1_to_v2" }), null);
  });

  await test("extractMigrationRunPreview: non-string target_dir returns null instead of rendering a non-string value", () => {
    assert.strictEqual(
      extractMigrationRunPreview({ migration_type: "pydantic_v1_to_v2", target_dir: 123 as unknown as string }),
      null
    );
  });

  await test("MIGRATION_RUN_TOOL_NAME is the exact tool name CAS #1 requests use", () => {
    assert.strictEqual(MIGRATION_RUN_TOOL_NAME, "migration.run");
  });

  // --- extractMigrationRecordSummary ---

  await test("extractMigrationRecordSummary: full sealed migration_record summarizes file/test counts (normal case)", () => {
    const summary = extractMigrationRecordSummary({
      migration_record: {
        migration_type: "pydantic_v1_to_v2",
        tool_name: "bump-pydantic",
        tool_version: "0.8.0",
        file_changes: [
          { path: "a.py", changed: true },
          { path: "b.py", changed: true },
          { path: "c.py", changed: false },
        ],
        before_test: { passed: 10, failed: 0, errors: 0, total_run: 10 },
        after_test: { passed: 10, failed: 0, errors: 0, total_run: 10 },
        behavior_comparison: { all_match: true },
      },
    });
    assert.strictEqual(summary?.files_total, 3);
    assert.strictEqual(summary?.files_changed, 2);
    assert.strictEqual(summary?.before_tests_passed, 10);
    assert.strictEqual(summary?.before_tests_total, 10);
    assert.strictEqual(summary?.after_tests_passed, 10);
    assert.strictEqual(summary?.after_tests_total, 10);
    assert.strictEqual(summary?.behavior_all_match, true);
    assert.strictEqual(summary?.tool_name, "bump-pydantic");
  });

  await test("extractMigrationRecordSummary: no seal yet (null sealed_mrr) returns null, never fabricates a summary", () => {
    assert.strictEqual(extractMigrationRecordSummary(null), null);
    assert.strictEqual(extractMigrationRecordSummary(undefined), null);
  });

  await test("extractMigrationRecordSummary: a mission that never ran migration.run (no migration_record field) returns null", () => {
    assert.strictEqual(extractMigrationRecordSummary({ human_approvals: [] }), null);
  });

  await test("extractMigrationRecordSummary: a behaviour-blocked probe (failure case) still summarizes, with all_match false", () => {
    const summary = extractMigrationRecordSummary({
      migration_record: {
        file_changes: [{ path: "a.py", changed: true }],
        before_test: { passed: 5, total_run: 5 },
        after_test: { passed: 4, failed: 1, total_run: 5 },
        behavior_comparison: { all_match: false, blocked: false },
      },
    });
    assert.strictEqual(summary?.after_tests_passed, 4);
    assert.strictEqual(summary?.behavior_all_match, false);
  });

  console.log("============================================================");
  console.log(`BATTERY COMPLETE: ${passed}/${total} test specifications passed.`);
  console.log("============================================================");
}

await runBattery();
