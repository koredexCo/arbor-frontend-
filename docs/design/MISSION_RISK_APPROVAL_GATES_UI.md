# Mission risk class, approval source, quality gates, rollback offer, and PR preview (Task AY)

Frontend-only. No backend changes. Surfaces fields the backend already returns
on `execute_simple` / `GET /api/v1/missions/{id}` and `GET /api/v1/approvals`
that the UI currently drops on the floor.

## 1. What the backend already returns (verified against `arbor-backend` `main`)

- **Per-step risk class** -- `plan_preview[].risk_class` (`"read"` /
  `"sandbox_write"` / `"high_risk"` / `"unknown"`), set by
  `_build_plan_preview` (`simple_loop.py`) and sent on the 412
  `CASApprovalRequiredError` detail (`missions_routes.py`). Not declared on
  `MissionPlanPreviewStep` in `orchestratorApi.ts`; not rendered by
  `MissionApprovalCard.tsx`.
- **Approval source** -- not a single named field. Reconstructed from the
  seal's own `human_approvals[0]` entry (`sealed_mrr.human_approvals`, shape
  `HumanApprovalEvidence` in `mrr_sealer.py`): `primary_operator_id` and
  `policy_level`. Per `docs/design/APPROVAL_POLICIES.md` §3, an
  auto-approval's `primary_operator_id` always starts with `"policy:"`
  (never a real user id); per `docs/design/BREAK_GLASS` flow,
  `policy_level == "LEVEL_7_BREAK_GLASS"` marks a dual-custody emergency
  approval. `sealed_mrr` is already fetched (`MissionRecord.sealed_mrr`,
  `SimpleMissionResponseData.sealed_mrr`) but typed as an opaque
  `Record<string, unknown>` and never read for this.
- **Quality-gate results** -- top-level `quality_gates` on the mission
  response (`{policy, execution_site, gates: {<gate name>: {status, ...}}}`,
  `quality_gates.py`'s `run_quality_gates`/`dispatch_gate1_to_node`).
  Declared on the backend's `SimpleMissionResponse` but absent from
  `SimpleMissionResponseData`/`ExecuteSimpleFinalResponse` in the frontend;
  never rendered.
- **Rollback offered after a gate failure** -- `rollback_available` (bool)
  and `rollback_snapshot` (dict: ref + method) on the same response,
  populated by the `QUALITY_GATE_FAILED` / `QUALITY_GATE_UNVERIFIED`
  branches of `_gate_dispatch_verify_seal` (`simple_loop.py`). Per that
  function's own comment ("Decision 3"), a gate failure only **offers** the
  snapshot -- it is never auto-restored. A separate `rollback` dict (what
  actually happened) is populated only on the unrelated
  auto-restore-on-verification-failure path. **There is no backend endpoint
  to execute a rollback from the UI** (`missions_routes.py` has no
  `POST .../rollback`) -- see Limitations.
- **PR-approval preview for `branch_output`** -- `GET /api/v1/approvals` and
  `GET /api/v1/approvals/{id}` attach `parameters_preview`
  (`{branch, base, title, mission_id}`) to any `github.pull_request.create`
  approval request, gated by `ARBOR_APPROVAL_PR_PREVIEW_ENABLED`
  (`approval_routes.py`'s `_attach_pr_previews`). `ApprovalRequestSummary`
  in the frontend has no `parameters_preview` field, and
  `GovernancePage.tsx` reads a field named `parameters` that the real
  backend never sends (dead code from before this preview existed).

## 2. Changes

- `src/services/orchestratorApi.ts`: add `risk_class`/`description` to
  `MissionPlanPreviewStep`; add `QualityGateResult`/`QualityGatesResult` and
  `quality_gates`/`rollback_available`/`rollback_snapshot`/`rollback` to
  `SimpleMissionResponseData`, `ExecuteSimpleFinalResponse` and
  `MissionRecord`; add `qualityGatesOverallVerdict()`/`firstFailingGate()`
  (mirrors the backend's own `overall_verdict`/`first_failing_gate` purely
  for display, never a new authorization decision); add
  `MissionHumanApprovalEvidence`, `extractHumanApprovalEvidence()`, and
  `resolveApprovalSource()`; add `parameters_preview`/`approver_id`/
  `approver_role`/`decision_reason` to `ApprovalRequestSummary`.
- `src/pages/MissionsPage.tsx`: merge the new overlay fields into
  `activeMission` (same pattern as `step_count`/`step_results` today); add a
  "Quality Gates", "Rollback" and "Approval Source" card to the existing
  Evidence & Verification tab, each hidden entirely when the backend didn't
  return the underlying field (AGENTS.md: never show what the backend
  didn't return).
- `src/components/missions/MissionApprovalCard.tsx`: show a risk-class badge
  per plan-preview step.
- `src/pages/GovernancePage.tsx`: read `parameters_preview` (not the
  nonexistent `parameters`) for the PR preview, and show `approver_id`/
  `approver_role` as "decided by" once a request is no longer PENDING.

## 3. Limitations (to report, not silently paper over)

- **No rollback-execution endpoint.** The UI can only display that a
  rollback snapshot is available and what it would restore
  (`rollback_snapshot`'s own ref/method fields) -- there is nothing to call
  to actually perform it. Reported to Abhinav rather than adding a button
  that calls nothing.
- **Per-step risk class is pre-execution only.** `risk_class` exists on the
  *plan preview* shown before approval; a completed step's own
  `step_results[]` entry does not carry it. The approval-card risk badge
  therefore only appears while a step is awaiting approval, not after the
  mission finishes -- there is no backend field to show it from at that
  point.
- **Approval source needs `sealed_mrr`.** It round-trips as an untyped
  dict; the UI parses `human_approvals[0]` defensively and shows nothing if
  the shape doesn't match, rather than guessing.
