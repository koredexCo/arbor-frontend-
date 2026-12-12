import React, { useState, useEffect, useCallback } from "react";
import {
  Shield,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Key,
  Lock,
  History,
  FileCheck,
  Zap,
  ArrowRight,
  ShieldAlert,
} from "lucide-react";
import { FeatureUnavailableBadge } from "../components/common/FeatureUnavailableBadge";
import { EmptyState } from "../components/common/EmptyState";
import { ErrorState } from "../components/common/ErrorState";
import { LoadingSkeleton } from "../components/common/LoadingSkeleton";
import { cn } from "../lib/utils";
import {
  listPendingApprovals,
  getApprovalRequest,
  approveMissionRequest,
  rejectMissionRequest,
  resolveRequiresStrongConfirmation,
  type ApprovalRequestSummary,
} from "../services/orchestratorApi";
import {
  getAuthoritativeWorkspaceId,
  subscribeToWorkspaceChanges,
} from "../services/workspaceContext";

interface PendingApprovalAction {
  requestId: string;
  toolName: string;
  kind: "approve" | "reject";
}

const APPROVALS_POLL_INTERVAL_MS = 15000;

export const GovernancePage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<"APPROVALS" | "POLICIES" | "AUDIT" | "BREAK_GLASS">("APPROVALS");

  const [workspaceId, setWorkspaceId] = useState<string>(() => getAuthoritativeWorkspaceId());
  useEffect(() => subscribeToWorkspaceChanges(setWorkspaceId), []);

  const [approvals, setApprovals] = useState<ApprovalRequestSummary[]>([]);
  const [isLoadingApprovals, setIsLoadingApprovals] = useState(true);
  const [approvalsError, setApprovalsError] = useState<string | null>(null);

  const [pendingAction, setPendingAction] = useState<PendingApprovalAction | null>(null);
  const [checkingRequestId, setCheckingRequestId] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [reason, setReason] = useState("");
  const [isSubmittingAction, setIsSubmittingAction] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const fetchApprovals = useCallback(
    async (showLoading: boolean) => {
      if (showLoading) setIsLoadingApprovals(true);
      if (!workspaceId) {
        setApprovals([]);
        setApprovalsError("No active workspace selected.");
        setIsLoadingApprovals(false);
        return;
      }
      try {
        const outcome = await listPendingApprovals(workspaceId);
        if (outcome.kind === "success") {
          setApprovals(outcome.data);
          setApprovalsError(null);
        } else {
          setApprovalsError(outcome.detailText);
        }
      } catch (err) {
        setApprovalsError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsLoadingApprovals(false);
      }
    },
    [workspaceId]
  );

  useEffect(() => {
    if (activeTab !== "APPROVALS") return;
    fetchApprovals(true);
    const interval = setInterval(() => fetchApprovals(false), APPROVALS_POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [activeTab, fetchApprovals]);

  useEffect(() => {
    if (activeTab !== "APPROVALS") {
      setPendingAction(null);
      setActionError(null);
    }
  }, [activeTab]);

  const startAction = async (app: ApprovalRequestSummary, kind: "approve" | "reject") => {
    setActionError(null);
    setCheckingRequestId(app.request_id);
    try {
      const outcome = await getApprovalRequest(app.request_id, workspaceId);

      if (outcome.kind === "not_found") {
        setActionError(`Approval request ${app.request_id} no longer exists.`);
        void fetchApprovals(false);
        return;
      }
      if (outcome.kind === "error") {
        setActionError(outcome.detailText);
        return;
      }
      if (outcome.data.status !== "PENDING") {
        setActionError(
          `Approval request ${app.request_id} is no longer pending (status: ${outcome.data.status}).`
        );
        void fetchApprovals(false);
        return;
      }

      setReason(kind === "approve" ? "approved via UI" : "declined via UI");
      setConfirmText("");
      setPendingAction({ requestId: app.request_id, toolName: app.tool_name, kind });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingRequestId(null);
    }
  };

  const cancelAction = () => {
    setPendingAction(null);
    setConfirmText("");
    setActionError(null);
  };

  const confirmPendingAction = async () => {
    if (!pendingAction) return;
    setIsSubmittingAction(true);
    setActionError(null);
    try {
      if (pendingAction.kind === "approve") {
        await approveMissionRequest(pendingAction.requestId, workspaceId, reason || "approved via UI");
      } else {
        await rejectMissionRequest(pendingAction.requestId, workspaceId, reason || "declined via UI");
      }
      setPendingAction(null);
      setConfirmText("");
      await fetchApprovals(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmittingAction(false);
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-app-border pb-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-xl font-bold text-app-text tracking-tight flex items-center gap-2">
              <Shield className="w-5 h-5 text-app-text" />
              Governance & Cryptographic Approvals
            </h1>
            <FeatureUnavailableBadge status="SEALED" label="CAS Token Engine" />
          </div>
          <p className="text-xs text-app-muted">
            Cryptographic Content-Addressed Signature (CAS) approval inbox, dual-custody break-glass, and audit logs.
          </p>
        </div>

        <button
          onClick={() => setActiveTab("BREAK_GLASS")}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 text-red-500 hover:bg-red-500/10 text-xs font-medium transition-colors self-start sm:self-auto"
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          Emergency Break-Glass
        </button>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-app-border text-xs">
        {[
          { id: "APPROVALS", label: "Approval Inbox" },
          { id: "POLICIES", label: "Constitutional Policies" },
          { id: "AUDIT", label: "Cryptographic Audit Chain" },
          { id: "BREAK_GLASS", label: "Dual-Custody Controls" },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as any)}
            className={cn(
              "px-3 py-2 font-medium border-b-2 transition-colors",
              activeTab === tab.id
                ? "border-app-text text-app-text font-semibold"
                : "border-transparent text-app-muted hover:text-app-text"
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Approvals Inbox */}
      {activeTab === "APPROVALS" && (
        <div className="space-y-3">
          {actionError && <ErrorState title="Approval action failed" message={actionError} />}

          {isLoadingApprovals ? (
            <LoadingSkeleton variant="card" count={2} />
          ) : approvalsError ? (
            <ErrorState
              title="Failed to load approvals"
              message={approvalsError}
              onRetry={() => fetchApprovals(true)}
            />
          ) : approvals.length === 0 ? (
            <EmptyState
              icon={FileCheck}
              title="No pending approvals"
              description="There are no CAS approval requests awaiting a decision in this workspace."
            />
          ) : (
            approvals.map((app) => {
              // Task AY: the real backend never includes raw parameters on these
              // endpoints -- only a parameters_digest hash, plus this one allowlisted
              // preview for github.pull_request.create when ARBOR_APPROVAL_PR_PREVIEW_ENABLED
              // is on (docs/design/APPROVAL_PR_PREVIEW.md). Absent entirely (not shown
              // as empty) for every other tool, or when the flag is off.
              const prPreview = app.parameters_preview;
              const isActingOnThis = pendingAction?.requestId === app.request_id;
              const isDecided = app.status !== "PENDING";
              const approvalSourceLabel = app.approver_id
                ? app.approver_id.startsWith("policy:")
                  ? `Auto-approved by policy (${app.approver_id.slice("policy:".length) || "allowlist"})`
                  : `Decided by ${app.approver_id}${app.approver_role ? ` (${app.approver_role})` : ""}`
                : null;

              return (
                <div
                  key={app.request_id}
                  className="p-5 bg-app-card border border-app-border rounded-xl shadow-sm space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-xs text-app-muted">{app.request_id}</span>
                      <span className="text-app-muted">·</span>
                      <span className="text-xs font-semibold text-app-text truncate">{app.tool_name}</span>
                    </div>
                    <FeatureUnavailableBadge
                      status={
                        app.status === "APPROVED" || app.status === "CONSUMED"
                          ? "LIVE"
                          : app.status === "PENDING"
                          ? "DEGRADED"
                          : "UNAVAILABLE"
                      }
                      label={app.status}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono text-app-muted bg-app-secondary p-3 rounded-lg border border-app-subtle">
                    <div>Mission: {app.mission_id}</div>
                    <div>Created: {new Date(app.created_at).toLocaleString()}</div>
                    <div className="sm:col-span-2">Expires: {new Date(app.expires_at).toLocaleString()}</div>
                  </div>

                  {prPreview ? (
                    <div className="text-xs font-mono text-app-muted bg-app-secondary p-3 rounded-lg border border-app-subtle space-y-1">
                      <div className="text-[10px] uppercase tracking-wider text-app-dim mb-1">
                        Pull request preview
                      </div>
                      {prPreview.branch && <div>Branch: {prPreview.branch}</div>}
                      {prPreview.base && <div>Base: {prPreview.base}</div>}
                      {prPreview.title && <div>Title: {prPreview.title}</div>}
                    </div>
                  ) : (
                    <div className="text-[11px] text-app-dim">
                      {app.tool_name === "github.pull_request.create"
                        ? "No PR preview available for this request (ARBOR_APPROVAL_PR_PREVIEW_ENABLED may be off)."
                        : "Parameters are not exposed by this endpoint."}
                    </div>
                  )}

                  {/* Task AY: approval source -- which operator/policy actually decided
                      this request. Absent while PENDING (nothing has decided it yet). */}
                  {isDecided && approvalSourceLabel && (
                    <div className="text-[11px] font-mono text-app-dim">
                      {approvalSourceLabel}
                    </div>
                  )}

                  {app.status === "PENDING" && !isActingOnThis && (
                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-app-subtle">
                      <button
                        onClick={() => startAction(app, "reject")}
                        disabled={checkingRequestId === app.request_id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-app-border text-xs text-app-dim hover:text-red-500 hover:bg-red-500/10 transition-colors disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>
                      <button
                        onClick={() => startAction(app, "approve")}
                        disabled={checkingRequestId === app.request_id}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-app-accent text-app-inverted text-xs font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {checkingRequestId === app.request_id ? "Checking status…" : "Sign & Issue CAS Token"}
                      </button>
                    </div>
                  )}

                  {isActingOnThis && pendingAction && (
                    <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg space-y-2">
                      <div className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                        Confirm {pendingAction.kind === "approve" ? "approval" : "rejection"} of{" "}
                        <span className="font-mono">{pendingAction.toolName}</span>
                      </div>

                      <input
                        type="text"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Reason"
                        className="w-full px-3 py-1.5 bg-app-secondary border border-app-border rounded-lg text-xs font-mono text-app-text outline-none focus:border-app-accent"
                      />

                      {pendingAction.kind === "approve" &&
                        resolveRequiresStrongConfirmation(pendingAction.toolName, undefined) && (
                          <div className="space-y-1.5">
                            <label className="text-[11px] text-rose-500 font-semibold leading-relaxed">
                              High-risk tool — type the exact request id (
                              <span className="font-mono">{pendingAction.requestId}</span>) to enable Approve:
                            </label>
                            <input
                              type="text"
                              value={confirmText}
                              onChange={(e) => setConfirmText(e.target.value)}
                              placeholder={pendingAction.requestId}
                              className="w-full px-3 py-1.5 bg-app-secondary border border-rose-500/40 rounded-lg text-xs font-mono text-app-text outline-none focus:border-rose-400"
                              autoComplete="off"
                            />
                          </div>
                        )}

                      <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                          onClick={cancelAction}
                          disabled={isSubmittingAction}
                          className="px-3 py-1.5 rounded-lg border border-app-border text-xs text-app-dim hover:bg-app-hover transition-colors disabled:opacity-50"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={confirmPendingAction}
                          disabled={
                            isSubmittingAction ||
                            (pendingAction.kind === "approve" &&
                              resolveRequiresStrongConfirmation(pendingAction.toolName, undefined) &&
                              confirmText !== pendingAction.requestId)
                          }
                          className={cn(
                            "px-3.5 py-1.5 rounded-lg text-xs font-medium transition-opacity disabled:opacity-50",
                            pendingAction.kind === "approve"
                              ? "bg-app-accent text-app-inverted hover:opacity-90"
                              : "bg-red-500/90 text-white hover:opacity-90"
                          )}
                        >
                          {isSubmittingAction
                            ? "Submitting…"
                            : `Confirm ${pendingAction.kind === "approve" ? "Approve" : "Reject"}`}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Policies */}
      {activeTab === "POLICIES" && (
        <div className="bg-app-card border border-app-border rounded-xl p-5 shadow-sm space-y-3">
          <span className="text-xs font-semibold text-app-text block mb-2">Constitutional Principles</span>
          {[
            { id: "C-01", name: "Axiomatic Alignment Preservation", status: "STABLE", desc: "No autonomous worker may bypass CAS tokens for high-risk operations." },
            { id: "C-02", name: "Information Topology & Tenant Isolation", status: "STABLE", desc: "Strict database RLS and filesystem path-jailing across all 20 tenants." },
            { id: "C-03", name: "Recursive Autonomy Bounds", status: "ENFORCED", desc: "Maximum 10 iteration depth per autonomous agent loop before checkpointing." },
          ].map((pol) => (
            <div key={pol.id} className="p-3 bg-app-secondary border border-app-border rounded-lg space-y-1">
              <div className="flex items-center justify-between text-xs font-mono font-semibold">
                <span className="text-app-text">{pol.id}: {pol.name}</span>
                <FeatureUnavailableBadge status="LIVE" label={pol.status} />
              </div>
              <p className="text-xs text-app-muted">{pol.desc}</p>
            </div>
          ))}
        </div>
      )}

      {/* Audit & Break Glass */}
      {(activeTab === "AUDIT" || activeTab === "BREAK_GLASS") && (
        <div className="p-8 text-center bg-app-card border border-app-border rounded-xl space-y-3">
          <Shield className="w-8 h-8 text-app-muted mx-auto" />
          <h3 className="text-sm font-semibold text-app-text">
            {activeTab === "AUDIT" ? "Tamper-Evident SHA-256 Audit Chain" : "Dual-Custody Break-Glass Protocol"}
          </h3>
          <p className="text-xs text-app-muted max-w-md mx-auto">
            Governed by ARBOR_LEVEL2_M1_PHASE6_HUMAN_APPROVAL_CAS_SPECIFICATION.md §4 under immutable seal.
          </p>
          <FeatureUnavailableBadge status="SEALED" label="Compliant with AMEND-GOV-P7-003" />
        </div>
      )}
    </div>
  );
};
