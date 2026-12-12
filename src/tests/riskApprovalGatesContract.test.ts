/**
 * Task AY: Mission risk class, approval source, quality-gate results, rollback
 * offer, and PR-approval preview -- contract tests for the pure helpers in
 * orchestratorApi.ts and for listPendingApprovals/getApprovalRequest actually
 * round-tripping the new backend fields. See docs/design/MISSION_RISK_APPROVAL_GATES_UI.md.
 */

import {
  resolveRiskClassLabel,
  qualityGatesOverallVerdict,
  firstFailingGate,
  extractHumanApprovalEvidence,
  resolveApprovalSource,
  listPendingApprovals,
  getApprovalRequest,
  type QualityGatesResult,
} from "../services/orchestratorApi";

// Browser-safe, standalone assertion utilities (no Node-specific globals required)
const assert = {
  strictEqual(actual: any, expected: any, message?: string) {
    if (actual !== expected) {
      throw new Error(message || `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  },
  deepStrictEqual(actual: any, expected: any, message?: string) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(message || `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  },
};

// Mocked-fetch harness, same shape as missionsContract.test.ts's own.
interface MockedResponse {
  status: number;
  statusText?: string;
  body: unknown;
}

function installMockFetch(responses: MockedResponse[]): { restore: () => void } {
  const originalFetch = globalThis.fetch;
  let cursor = 0;
  const mockFetch = (async () => {
    const scripted = responses[cursor++];
    if (!scripted) {
      throw new Error(`Mock fetch invoked more times (call #${cursor}) than scripted (${responses.length})`);
    }
    const bodyText = typeof scripted.body === "string" ? scripted.body : JSON.stringify(scripted.body);
    return {
      ok: scripted.status >= 200 && scripted.status < 300,
      status: scripted.status,
      statusText: scripted.statusText ?? "",
      text: async () => bodyText,
      json: async () => JSON.parse(bodyText),
    } as unknown as Response;
  }) as unknown as typeof fetch;
  globalThis.fetch = mockFetch;
  return { restore: () => { globalThis.fetch = originalFetch; } };
}

async function runBattery() {
  console.log("============================================================");
  console.log("TASK AY: RISK CLASS / APPROVAL SOURCE / QUALITY GATES / ROLLBACK / PR PREVIEW");
  console.log("============================================================");

  let passed = 0;
  let total = 0;

  async function test(name: string, fn: () => void | Promise<void>) {
    total++;
    try {
      await fn();
      console.log(`  ✓ TEST-${total.toString().padStart(2, "0")}: ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`  ✗ TEST-${total.toString().padStart(2, "0")}: ${name}`);
      console.error(`    Error: ${err?.message || err}`);
      throw err;
    }
  }

  // --- resolveRiskClassLabel ---

  await test("resolveRiskClassLabel: 'read' maps to a muted label", () => {
    assert.strictEqual(resolveRiskClassLabel("read").tone, "muted");
  });

  await test("resolveRiskClassLabel: 'high_risk' maps to a danger label", () => {
    assert.strictEqual(resolveRiskClassLabel("high_risk").tone, "danger");
  });

  await test("resolveRiskClassLabel: an unrecognized string degrades to the 'unknown' label, never silently safe", () => {
    const resolved = resolveRiskClassLabel("some_future_class_this_ui_has_never_seen");
    assert.strictEqual(resolved.tone, "warning");
  });

  await test("resolveRiskClassLabel: missing/undefined degrades to 'unknown', never a false 'read'", () => {
    assert.strictEqual(resolveRiskClassLabel(undefined).label, "Unknown risk");
    assert.strictEqual(resolveRiskClassLabel(null).label, "Unknown risk");
  });

  // --- qualityGatesOverallVerdict / firstFailingGate ---

  await test("qualityGatesOverallVerdict: all gates passed -> 'passed'", () => {
    const gates: QualityGatesResult = {
      policy: "on",
      execution_site: "backend",
      gates: {
        syntax_check: { status: "passed" },
        lint: { status: "unverified" },
      },
    };
    assert.strictEqual(qualityGatesOverallVerdict(gates), "passed");
    assert.strictEqual(firstFailingGate(gates), null);
  });

  await test("qualityGatesOverallVerdict: any failed gate -> 'failed', and names that gate first", () => {
    const gates: QualityGatesResult = {
      gates: {
        syntax_check: { status: "passed" },
        lint: { status: "failed" },
        hallucination_check: { status: "failed" },
      },
    };
    assert.strictEqual(qualityGatesOverallVerdict(gates), "failed");
    assert.strictEqual(firstFailingGate(gates), "lint", "must report the FIRST failing gate in declaration order");
  });

  await test("qualityGatesOverallVerdict: missing/null quality_gates never crashes and defaults to 'passed'", () => {
    assert.strictEqual(qualityGatesOverallVerdict(null), "passed");
    assert.strictEqual(qualityGatesOverallVerdict(undefined), "passed");
    assert.strictEqual(firstFailingGate(null), null);
  });

  // --- extractHumanApprovalEvidence ---

  await test("extractHumanApprovalEvidence: reads the first human_approvals entry out of sealed_mrr", () => {
    const sealedMrr = {
      human_approvals: [
        { token_id: "tok-1", policy_level: "LEVEL_2_STANDARD", primary_operator_id: "user-abc" },
      ],
    };
    const evidence = extractHumanApprovalEvidence(sealedMrr);
    assert.strictEqual(evidence?.primary_operator_id, "user-abc");
    assert.strictEqual(evidence?.policy_level, "LEVEL_2_STANDARD");
  });

  await test("extractHumanApprovalEvidence: no seal yet (null sealed_mrr) returns null, never fabricates an approval", () => {
    assert.strictEqual(extractHumanApprovalEvidence(null), null);
    assert.strictEqual(extractHumanApprovalEvidence(undefined), null);
  });

  await test("extractHumanApprovalEvidence: empty human_approvals list returns null", () => {
    assert.strictEqual(extractHumanApprovalEvidence({ human_approvals: [] }), null);
  });

  await test("extractHumanApprovalEvidence: a malformed entry (no recognizable fields) returns null rather than guessing", () => {
    assert.strictEqual(extractHumanApprovalEvidence({ human_approvals: [{ unrelated: "x" }] }), null);
  });

  // --- resolveApprovalSource ---

  await test("resolveApprovalSource: break-glass policy_level wins over everything else", () => {
    const source = resolveApprovalSource({
      policy_level: "LEVEL_7_BREAK_GLASS",
      primary_operator_id: "user-real-person",
    });
    assert.strictEqual(source.kind, "break_glass");
  });

  await test("resolveApprovalSource: a 'policy:<rule>' operator id is an auto-approval, not a human", () => {
    const source = resolveApprovalSource({ primary_operator_id: "policy:allowlist" });
    assert.strictEqual(source.kind, "policy");
    assert.strictEqual(source.label, "Auto-approved by policy (allowlist)");
  });

  await test("resolveApprovalSource: a real operator id (no 'policy:' prefix) is a human approval", () => {
    const source = resolveApprovalSource({ primary_operator_id: "a1b2c3-user-id" });
    assert.strictEqual(source.kind, "human");
    assert.strictEqual(source.label, "Approved by a1b2c3-user-id");
  });

  await test("resolveApprovalSource: no evidence at all resolves to 'unknown', never a guessed source", () => {
    assert.strictEqual(resolveApprovalSource(null).kind, "unknown");
    assert.strictEqual(resolveApprovalSource(undefined).kind, "unknown");
  });

  // --- listPendingApprovals / getApprovalRequest: parameters_preview + approver_id round-trip ---

  await test("listPendingApprovals: surfaces parameters_preview for a github.pull_request.create request", async () => {
    const { restore } = installMockFetch([
      {
        status: 200,
        body: [
          {
            request_id: "req-pr-1",
            workspace_id: "ws-1",
            mission_id: "mission-1",
            tool_name: "github.pull_request.create",
            status: "PENDING",
            created_at: "2026-12-10T00:00:00Z",
            expires_at: "2026-12-10T01:00:00Z",
            parameters_preview: { branch: "arbor/mission-1", base: "main", title: "Fix flaky test", mission_id: "mission-1" },
          },
        ],
      },
    ]);
    try {
      const outcome = await listPendingApprovals("ws-1");
      assert.strictEqual(outcome.kind, "success");
      if (outcome.kind !== "success") throw new Error("unreachable");
      assert.strictEqual(outcome.data[0].parameters_preview?.branch, "arbor/mission-1");
      assert.strictEqual(outcome.data[0].parameters_preview?.base, "main");
    } finally {
      restore();
    }
  });

  await test("listPendingApprovals: a non-PR tool has no parameters_preview -- never fabricated", async () => {
    const { restore } = installMockFetch([
      {
        status: 200,
        body: [
          {
            request_id: "req-other-1",
            workspace_id: "ws-1",
            mission_id: "mission-2",
            tool_name: "fs.write",
            status: "PENDING",
            created_at: "2026-12-10T00:00:00Z",
            expires_at: "2026-12-10T01:00:00Z",
          },
        ],
      },
    ]);
    try {
      const outcome = await listPendingApprovals("ws-1");
      assert.strictEqual(outcome.kind, "success");
      if (outcome.kind !== "success") throw new Error("unreachable");
      assert.strictEqual(outcome.data[0].parameters_preview, undefined);
    } finally {
      restore();
    }
  });

  await test("getApprovalRequest: a decided request round-trips approver_id so the UI can show its approval source", async () => {
    const { restore } = installMockFetch([
      {
        status: 200,
        body: {
          request_id: "req-decided-1",
          workspace_id: "ws-1",
          mission_id: "mission-3",
          tool_name: "test.run",
          status: "APPROVED",
          created_at: "2026-12-10T00:00:00Z",
          expires_at: "2026-12-10T01:00:00Z",
          approver_id: "policy:allowlist",
          approver_role: "OPERATOR",
        },
      },
    ]);
    try {
      const outcome = await getApprovalRequest("req-decided-1", "ws-1");
      assert.strictEqual(outcome.kind, "success");
      if (outcome.kind !== "success") throw new Error("unreachable");
      assert.strictEqual(outcome.data.approver_id, "policy:allowlist");
      assert.strictEqual(
        resolveApprovalSource({ primary_operator_id: outcome.data.approver_id ?? undefined }).kind,
        "policy"
      );
    } finally {
      restore();
    }
  });

  console.log("============================================================");
  console.log(`BATTERY COMPLETE: ${passed}/${total} test specifications passed.`);
  console.log("============================================================");
}

await runBattery();
