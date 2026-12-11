import React, { useState, useEffect, useMemo } from "react";
import {
  Target,
  Plus,
  Play,
  Pause,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Clock,
  Layers,
  ArrowRight,
  Terminal,
  FileCode,
  ShieldCheck,
  ChevronRight,
  XCircle,
  Search,
  Filter,
  ArrowLeft,
  FileCheck2,
  ShieldAlert,
  Cpu,
  RefreshCw,
  ExternalLink,
  FileText,
  Microscope,
} from "lucide-react";
import { FeatureUnavailableBadge } from "../components/common/FeatureUnavailableBadge";
import { EmptyState } from "../components/common/EmptyState";
import { LoadingSkeleton } from "../components/common/LoadingSkeleton";
import { ErrorState } from "../components/common/ErrorState";
import { OfflineBanner } from "../components/common/OfflineBanner";
import { ExecutionGraphView } from "../components/missions/ExecutionGraphView";
import { StepRunbookDrawer } from "../components/missions/StepRunbookDrawer";
import { CreateMissionModal } from "../components/chat/CreateMissionModal";
import { MissionRunnerModal, type MissionRunnerResumeState } from "../components/missions/MissionRunnerModal";
import { MissionArtifactsPanel } from "../components/missions/MissionArtifactsPanel";
import { AnalysisRunnerModal } from "../components/missions/AnalysisRunnerModal";
import {
  getWorkspaceMissions,
  fetchWorkspaceMissions,
  getMissionById,
  getMissionStatus,
  saveWorkspaceMission,
  cancelMission,
  formatStepOutput,
  type MissionRecord,
  type AuthoritativeMissionStatus,
  type PlanStepData,
  type SimpleMissionResponseData,
  qualityGatesOverallVerdict,
  firstFailingGate,
  extractReviewerGateResult,
  extractStepReviewerResults,
  type QualityGateReviewerResult,
  extractHumanApprovalEvidence,
  resolveApprovalSource,
  extractMigrationRecordSummary,
} from "../services/orchestratorApi";
import { removeMissionRun, type StoredMissionRun } from "../services/missionRunStore";
import { reconcileMissionRuns } from "../services/missionRunReconciler";
import {
  getAuthoritativeWorkspaceId,
  subscribeToWorkspaceChanges,
} from "../services/workspaceContext";
import { useModels } from "../hooks/useModels";
import { useBranch } from "../hooks/useBranch";
import { useSearchParams } from "react-router-dom";
import { cn } from "../lib/utils";

export const MissionsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const missionIdParam = searchParams.get("missionId");
  const tabParam = searchParams.get("tab");

  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(() =>
    getAuthoritativeWorkspaceId()
  );
  const [missions, setMissions] = useState<MissionRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isCrossWorkspaceForbidden, setIsCrossWorkspaceForbidden] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const requestSeqRef = React.useRef(0);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | AuthoritativeMissionStatus>("ALL");

  // Selection & Detail View
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(missionIdParam);
  const DETAIL_TABS = ["GRAPH", "RUNBOOK", "DELIVERABLES", "VERIFICATION", "AUDIT"] as const;
  const [activeDetailTab, setActiveDetailTab] = useState<
    "GRAPH" | "RUNBOOK" | "DELIVERABLES" | "VERIFICATION" | "AUDIT"
  >(DETAIL_TABS.includes(tabParam as typeof DETAIL_TABS[number]) ? (tabParam as typeof DETAIL_TABS[number]) : "GRAPH");
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  // Modals & Action Controls
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showMissionRunnerModal, setShowMissionRunnerModal] = useState(false);
  const [showAnalysisModal, setShowAnalysisModal] = useState(false);
  // Task AN (cancel-polish-20261124): tracks WHICH mission's cancel is in flight (not
  // just a boolean) so the same cancel action/button can be driven from either the
  // mission list rows or the detail view, for any mission the API itself reports as
  // COMMITTED/RUNNING/DISPATCHED -- not only whichever one happens to be "active".
  const [cancellingMissionId, setCancellingMissionId] = useState<string | null>(null);
  // Task AM (cancel-workspace-query-20261124): a failed cancel used to render in the
  // exact same neutral banner as a success message -- easy to miss, which is why the
  // click "appeared to do nothing" even though the backend's 422 detail text was
  // technically already in the DOM. "error" gets its own visibly distinct styling below.
  const [actionMessage, setActionMessage] = useState<{ text: string; kind: "info" | "error" } | null>(null);
  // Task AK (live-test-findings-20261124) item 9: which "Resumed Execute-Mission
  // Runs" row's Cancel button is in flight, keyed by clientRequestId -- each row
  // cancels independently of the others and of the main activeMission cancel above.
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);

  // Task AB (B2): execute_simple runs restored from localStorage and re-verified
  // against the backend -- never shown as live without that re-verification.
  const [activeRuns, setActiveRuns] = useState<StoredMissionRun[]>([]);
  const [resumeTarget, setResumeTarget] = useState<StoredMissionRun | null>(null);
  const reconcileSeqRef = React.useRef(0);

  const { models } = useModels();
  const { branches, activeBranchId } = useBranch();

  // Listen to authoritative workspace changes
  useEffect(() => {
    const unsubscribe = subscribeToWorkspaceChanges((newWs) => {
      setActiveWorkspaceId(newWs);
      setSelectedMissionId(null);
      setSelectedStepId(null);
      setMissions([]);
      setError(null);
      setIsCrossWorkspaceForbidden(false);
      setIsOffline(false);
      setActiveRuns([]);
      setResumeTarget(null);
    });
    return () => unsubscribe();
  }, []);

  // Task AB (B2): restores stored execute_simple runs for this workspace, re-fetches
  // each one's real backend state, and reconciles. Never auto-approves or re-submits --
  // only ever issues GET requests (mission status, approval status/list). See
  // services/missionRunReconciler.ts for the actual logic and its contract tests.
  const reconcileActiveMissionRuns = async () => {
    const seq = ++reconcileSeqRef.current;
    const targetWs = activeWorkspaceId;
    const reconciled = await reconcileMissionRuns(targetWs);
    if (seq === reconcileSeqRef.current && targetWs === activeWorkspaceId) {
      setActiveRuns(reconciled);
    }
  };

  useEffect(() => {
    reconcileActiveMissionRuns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkspaceId]);

  // Load missions strictly scoped to active workspace
  const reloadMissions = () => {
    const seq = ++requestSeqRef.current;
    const targetWs = activeWorkspaceId;

    setIsLoading(true);
    setError(null);
    setIsCrossWorkspaceForbidden(false);
    setIsOffline(false);

    // Asynchronously fetch authoritative mission records from server
    fetchWorkspaceMissions(targetWs)
      .then((records) => {
        // Discard stale response if workspace changed or another request was issued
        if (seq !== requestSeqRef.current || targetWs !== activeWorkspaceId) {
          return;
        }
        setMissions(records);
        setIsOffline(false);

        if (missionIdParam) {
          const match = records.find((r) => r.id === missionIdParam);
          if (match) {
            setSelectedMissionId(match.id);
          } else {
            setSelectedMissionId(null);
          }
        }
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (seq !== requestSeqRef.current || targetWs !== activeWorkspaceId) {
          return;
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        const isAuthError =
          errMsg.includes("(401)") ||
          errMsg.includes("(403)") ||
          errMsg.includes("401") ||
          errMsg.includes("403");

        if (isAuthError) {
          // DEF-FE-01: Prohibit displaying cached missions on authentication / authorization failure
          setMissions([]);
          setSelectedMissionId(null);
          setIsOffline(false);
          if (errMsg.includes("(403)") || errMsg.includes("403")) {
            setIsCrossWorkspaceForbidden(true);
          } else {
            setError(`Authentication failed: ${errMsg}`);
          }
        } else {
          // Ordinary network disconnection: fallback to local cache ONLY with explicit offline degraded banner
          console.warn("[MISSIONS-PAGE] Live mission fetch failed, falling back to cached state:", err);
          const cached = getWorkspaceMissions(targetWs);
          if (cached.length > 0) {
            setMissions(cached);
            setIsOffline(true);
          } else {
            setMissions([]);
            setError(`Unable to connect to orchestrator: ${errMsg}`);
          }
        }
        setIsLoading(false);
      });
  };

  useEffect(() => {
    reloadMissions();
  }, [activeWorkspaceId, missionIdParam]);

  // Active Selected Mission Record
  const baseActiveMission = useMemo(() => {
    if (!selectedMissionId) return null;
    return missions.find((m) => m.id === selectedMissionId) || null;
  }, [selectedMissionId, missions]);

  // Task AN item 3/6: GET /api/v1/missions?workspace_id=... (the list call
  // fetchWorkspaceMissions makes, which is all `missions`/baseActiveMission above
  // ever came from) never carried signature_valid/step_count/final_link_hash/
  // mission_failure_record_signature_valid/step_results at all -- only the
  // single-mission GET /api/v1/missions/{id} does. The detail page used to show
  // UNVERIFIED/0 steps for a real mission simply because it never called that
  // endpoint. Fetched here, once per selected mission, and merged ON TOP of the
  // list-based record (never replacing it -- title/objective/branch_id/etc. are
  // not even present on this leaner GET response).
  const [missionDetailOverlay, setMissionDetailOverlay] = useState<SimpleMissionResponseData | null>(null);
  useEffect(() => {
    setMissionDetailOverlay(null);
    if (!selectedMissionId) return;
    let cancelled = false;
    getMissionStatus(activeWorkspaceId, selectedMissionId)
      .then((res) => {
        if (!cancelled) setMissionDetailOverlay(res);
      })
      .catch(() => {
        if (!cancelled) setMissionDetailOverlay(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedMissionId, activeWorkspaceId]);

  const activeMission = useMemo((): MissionRecord | null => {
    if (!baseActiveMission) return null;
    if (!missionDetailOverlay) return baseActiveMission;
    return {
      ...baseActiveMission,
      signature_valid: missionDetailOverlay.signature_valid,
      step_count: missionDetailOverlay.step_count,
      final_link_hash: missionDetailOverlay.final_link_hash,
      mission_failure_record_signature_valid: missionDetailOverlay.mission_failure_record_signature_valid,
      step_results: missionDetailOverlay.step_results ?? baseActiveMission.step_results,
      not_executed_steps: missionDetailOverlay.not_executed_steps ?? baseActiveMission.not_executed_steps,
      mission_failure_record: missionDetailOverlay.mission_failure_record ?? baseActiveMission.mission_failure_record,
      // Task AY: quality_gates/rollback_*/sealed_mrr are only reliably present on
      // this single-mission GET overlay (the list endpoint's own copy, if any,
      // may be stale) -- same "overlay wins when present" rule as the fields above.
      quality_gates: missionDetailOverlay.quality_gates ?? baseActiveMission.quality_gates,
      rollback_available: missionDetailOverlay.rollback_available ?? baseActiveMission.rollback_available,
      rollback_snapshot: missionDetailOverlay.rollback_snapshot ?? baseActiveMission.rollback_snapshot,
      rollback: missionDetailOverlay.rollback ?? baseActiveMission.rollback,
      sealed_mrr: missionDetailOverlay.sealed_mrr ?? baseActiveMission.sealed_mrr,
      // Gate 6 UI: same "overlay wins when present" rule as quality_gates above --
      // a multi-step mission's per-step Gate 6 results live here, not on quality_gates.
      sealed_mission_chain: missionDetailOverlay.sealed_mission_chain ?? baseActiveMission.sealed_mission_chain,
    };
  }, [baseActiveMission, missionDetailOverlay]);

  // Task AN item 3/6: execute_simple/SimpleMissionLoop missions never populate the
  // older DAG-orchestrator `plan.steps` field at all -- the Execution Graph, Steps
  // Runbook tab/table, and step drawer below were all built against that one shape,
  // so every one of them silently showed "(0)"/empty for a real mission. Rather
  // than rewrite three separately-shaped components, synthesize the SAME
  // PlanStepData[] shape from step_results/not_executed_steps (now returned by GET
  // /api/v1/missions/{id} -- item 3) whenever there's no real `plan` to read, so
  // the existing Graph/Runbook/Drawer UI works unchanged for both mission kinds.
  const effectivePlanSteps = useMemo((): PlanStepData[] => {
    if (activeMission?.plan?.steps && activeMission.plan.steps.length > 0) {
      return activeMission.plan.steps;
    }
    if (!activeMission) return [];
    const completed: PlanStepData[] = (activeMission.step_results || []).map((s) => ({
      step_id: s.step_id,
      action: s.tool_name || "unknown",
      tool_name: s.tool_name,
      description: `Dispatched tool: ${s.tool_name || "unknown"}${s.exit_code != null ? ` (exit_code=${s.exit_code})` : ""}`,
      status: "completed",
      output: formatStepOutput(s.output),
    }));
    const remaining: PlanStepData[] = (activeMission.not_executed_steps || []).map((s) => ({
      step_id: s.step_id,
      action: s.action || "unknown",
      description: s.action ? `Not executed: ${s.action}` : "Not executed.",
      status: "skipped" as const,
    }));
    return [...completed, ...remaining];
  }, [activeMission]);

  // Selected Step Record for Drawer
  const activeStep = useMemo(() => {
    if (!selectedStepId) return null;
    return effectivePlanSteps.find((s) => s.step_id === selectedStepId) || null;
  }, [effectivePlanSteps, selectedStepId]);

  // Filtered Missions List
  const filteredMissions = useMemo(() => {
    return missions.filter((m) => {
      const matchesSearch =
        m.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        m.objective.toLowerCase().includes(searchQuery.toLowerCase()) ||
        m.id.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesStatus = statusFilter === "ALL" || m.status === statusFilter;

      return matchesSearch && matchesStatus;
    });
  }, [missions, searchQuery, statusFilter]);

  // Select a Mission
  const handleSelectMission = (id: string) => {
    setSelectedMissionId(id);
    setSelectedStepId(null);
    setSearchParams({ missionId: id });
  };

  // Clear Selection / Back to Overview
  const handleBackToOverview = () => {
    setSelectedMissionId(null);
    setSelectedStepId(null);
    setSearchParams({});
  };

  // Task AN (cancel-polish-20261124): a mission is cancellable purely by what the API
  // itself reports as its current status -- COMMITTED (awaiting approval, nothing
  // dispatched yet), RUNNING, or DISPATCHED (a node action in flight) -- matching
  // exactly the backend's own _CANCELLABLE_LIFECYCLE_STATES (simple_loop.py). This is
  // the raw `lifecycle_state` the GET /missions list endpoint sends as `status`
  // (missions_routes.py's list_workspace_missions), not a UI-collapsed presentation
  // value and not whether the mission happens to also have a browser-local "Resumed
  // Execute-Mission Runs" entry -- a COMMITTED mission found only via a page-reloaded
  // list (no local run entry at all) must be just as cancellable as one that does.
  const isCancellableMissionStatus = (status: string) =>
    status === "COMMITTED" || status === "RUNNING" || status === "DISPATCHED";

  // Cancel Running Mission
  // Task AK (live-test-findings-20261124) item 2/9: this used to call
  // cancelMissionJob (POST /agent/cancel), a route that was never actually wired up
  // on the backend -- this button has been a silent 404 the whole time, which is
  // exactly the "no way to cancel a running mission" the live test found. Rewired
  // to the real POST /api/v1/missions/{id}/cancel (item 2), and it never claims
  // the mission is cancelled unless the backend actually confirms it is.
  //
  // Task AN: generalized to take any MissionRecord (not just whichever one is
  // "active" in the detail view) so the exact same cancel flow drives both the
  // mission list rows and the detail page.
  const handleCancelMissionRecord = async (mission: MissionRecord) => {
    if (!window.confirm("Are you sure you want to terminate this mission?")) return;

    setCancellingMissionId(mission.id);
    setActionMessage(null);

    try {
      const res = await cancelMission(mission.id, mission.workspace_id);

      const updated: MissionRecord = {
        ...mission,
        status: res.lifecycle_state as AuthoritativeMissionStatus,
        updated_at: new Date().toISOString(),
        cancellation_reason: "MISSION_CANCELLED_BY_USER",
        mission_failure_record: res.mission_failure_record,
        execution_logs: [
          ...(mission.execution_logs || []),
          {
            timestamp: new Date().toISOString(),
            level: "warn",
            message: res.job_cancelled
              ? `Mission execution terminated by operator cancel signal (node job confirmed=${res.job_confirmed}).`
              : "Mission marked cancelled by operator (no node job was actively running).",
          },
        ],
      };
      saveWorkspaceMission(updated);
      setMissions(getWorkspaceMissions(activeWorkspaceId));
      setActionMessage({
        text: res.reconciliation_required
          ? "Mission cancelled -- the node did not confirm a clean stop, so this workspace may need reconciliation."
          : "Mission successfully cancelled.",
        kind: "info",
      });
    } catch (err: unknown) {
      // Task AM (cancel-workspace-query-20261124): intentionally does NOT touch
      // `mission`/`missions` here -- a failed cancel must leave the mission
      // showing exactly the status it already had (e.g. still "RUNNING"), never
      // silently marked cancelled/stopped when the backend never confirmed that.
      setActionMessage({
        text: err instanceof Error ? `Cancellation failed: ${err.message}` : "Cancellation error",
        kind: "error",
      });
    } finally {
      setCancellingMissionId(null);
    }
  };

  const handleCancelMission = () => {
    if (!activeMission) return;
    void handleCancelMissionRecord(activeMission);
  };

  // Task AK (live-test-findings-20261124) item 9: Cancel for a "Resumed Execute-
  // Mission Runs" row -- covers both a dispatched (RUNNING) row and one still
  // awaiting approval (COMMITTED), since item 2's backend endpoint handles both.
  // Never removes the row from storage on failure -- only a confirmed cancel
  // (or an already-terminal 409, which means it's already decided) does.
  const handleCancelActiveRun = async (run: StoredMissionRun) => {
    if (!run.missionId) return;
    if (!window.confirm("Are you sure you want to cancel this mission run?")) return;

    setCancellingRunId(run.clientRequestId);
    try {
      await cancelMission(run.missionId, run.workspaceId);
      removeMissionRun(run.workspaceId, run.clientRequestId);
      setActiveRuns((prev) => prev.filter((r) => r.clientRequestId !== run.clientRequestId));
      setActionMessage({ text: "Mission run cancelled.", kind: "info" });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("(409)")) {
        // Already in a terminal state -- nothing left to cancel; stop tracking it
        // here rather than leaving a dead "Running"/"Review Approval" row behind.
        removeMissionRun(run.workspaceId, run.clientRequestId);
        setActiveRuns((prev) => prev.filter((r) => r.clientRequestId !== run.clientRequestId));
        setActionMessage({ text: "That mission run had already reached a terminal state.", kind: "info" });
      } else {
        // Task AM: the run row is intentionally left in place (not removed, not
        // marked cancelled) -- the backend never confirmed the cancel, so it must
        // keep showing as still running/awaiting approval.
        setActionMessage({ text: `Cancellation failed: ${message}`, kind: "error" });
      }
    } finally {
      setCancellingRunId(null);
    }
  };

  const getStatusBadge = (status: AuthoritativeMissionStatus) => {
    switch (status) {
      case "COMPLETED":
        return <FeatureUnavailableBadge status="LIVE" label="COMPLETED" />;
      case "RUNNING":
        return (
          <span className="flex items-center gap-1.5 text-[10px] font-mono px-2 py-0.5 rounded bg-sky-950/60 border border-sky-800/60 text-sky-400 font-semibold animate-pulse">
            <RefreshCw className="w-2.5 h-2.5 animate-spin" />
            RUNNING
          </span>
        );
      case "AWAITING_APPROVAL":
        return (
          <span className="flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded bg-amber-950/60 border border-amber-800/60 text-amber-300 font-bold">
            <ShieldCheck className="w-3 h-3 text-amber-400" />
            AWAITING APPROVAL
          </span>
        );
      case "PAUSED":
        return <FeatureUnavailableBadge status="DEGRADED" label="PAUSED" />;
      case "FAILED":
        return <FeatureUnavailableBadge status="UNAVAILABLE" label="FAILED" />;
      case "CANCELLED":
        return <FeatureUnavailableBadge status="PLANNED" label="CANCELLED" />;
      default:
        return <FeatureUnavailableBadge status="PLANNED" label={status} />;
    }
  };

  // Cross-Workspace 403 Forbidden Screen
  if (isCrossWorkspaceForbidden) {
    return (
      <div className="p-8 max-w-4xl mx-auto space-y-6">
        <div className="p-6 bg-rose-500/10 border border-rose-500/30 rounded-2xl space-y-4 font-mono text-xs text-rose-300">
          <div className="flex items-center gap-3 text-rose-400 font-bold text-sm">
            <ShieldAlert className="w-6 h-6 shrink-0" />
            <span>[SECURITY_VIOLATION_403] Multi-Tenant Workspace Boundary Violation</span>
          </div>
          <p className="leading-relaxed text-rose-200">
            Access to mission <strong>{missionIdParam}</strong> was rejected fail-closed. The requested mission belongs to an isolated external workspace and is barred from being listed, inspected, or executed from active workspace <strong>{activeWorkspaceId}</strong> under multi-tenant isolation policy (INV-M2-004).
          </p>
          <button
            onClick={() => {
              setIsCrossWorkspaceForbidden(false);
              setSearchParams({});
            }}
            className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold transition"
          >
            Return to Active Workspace Missions
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <OfflineBanner isOffline={isOffline} message="Orchestrator unreachable. Displaying cached offline missions." />

      {/* Top Workspace Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-app-border pb-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-xl font-bold text-app-text tracking-tight flex items-center gap-2">
              <Target className="w-5 h-5 text-app-text" />
              Autonomous Missions & Execution Graph
            </h1>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-app-secondary border border-app-border text-app-text font-bold uppercase">
              ORCHESTRATOR L3
            </span>
          </div>
          <p className="text-xs text-app-muted">
            Inspect autonomous execution graphs, monitor Kahn-sorted DAG progress, enforce CAS authorization, and verify cryptographic MRR outcomes.
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          {/* Workspace Jail Status */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-app-secondary border border-app-border text-[11px] font-mono text-app-dim">
            <span>Scope:</span>
            <span className="font-bold text-app-text">{activeWorkspaceId}</span>
            <span className="text-[10px] px-1 py-0.2 rounded bg-emerald-500/20 text-emerald-400 font-semibold">
              JAILED
            </span>
          </div>

          <button
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-app-accent text-app-inverted text-xs font-medium hover:opacity-90 transition-opacity"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Mission</span>
          </button>

          <button
            onClick={() => setShowMissionRunnerModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-app-secondary border border-app-border text-app-text text-xs font-medium hover:border-app-strong transition-colors"
            title="Run a mission synchronously via execute_simple, with live CAS approval"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Execute Mission</span>
          </button>

          <button
            onClick={() => setShowAnalysisModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-app-secondary border border-app-border text-app-text text-xs font-medium hover:border-app-strong transition-colors"
            title="Run a read-only architectural analysis via execute_analysis -- no CAS approval expected"
          >
            <Microscope className="w-3.5 h-3.5" />
            <span>Run Analysis</span>
          </button>
        </div>
      </div>

      {/* Task AB (B2): execute_simple runs restored from storage and re-verified against
          the backend -- a pending approval here never auto-approves or re-submits. */}
      {activeRuns.length > 0 && (
        <div className="p-4 bg-app-card border border-app-border rounded-xl space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-app-text">Resumed Execute-Mission Runs</span>
            <button
              onClick={() => reconcileActiveMissionRuns()}
              className="text-[11px] text-app-muted hover:text-app-text flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" />
              Refresh
            </button>
          </div>
          <div className="space-y-2">
            {activeRuns.map((run) => (
              <div
                key={run.clientRequestId}
                className="p-3 bg-app-secondary border border-app-border rounded-lg flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="text-app-text truncate">{run.objective}</div>
                  <div className="text-[10px] text-app-dim font-mono">
                    mission {run.missionId} -- started {new Date(run.startedAt).toLocaleTimeString()}
                  </div>
                </div>
                <div className="shrink-0 flex items-center gap-2">
                  {run.phase === "awaiting_approval" ? (
                    <button
                      onClick={() => setResumeTarget(run)}
                      className="px-3 py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 text-[11px] font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Review Approval
                    </button>
                  ) : (
                    <span className="flex items-center gap-1.5 text-[11px] font-mono text-sky-400">
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      Running
                    </span>
                  )}
                  {/* Task AK (live-test-findings-20261124) item 9: Cancel for either
                      state -- a RUNNING row with a node action in flight, or one still
                      COMMITTED awaiting approval -- item 2's backend endpoint handles
                      both. */}
                  {run.missionId && (
                    <button
                      onClick={() => handleCancelActiveRun(run)}
                      disabled={cancellingRunId === run.clientRequestId}
                      className="px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-[11px] font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      {cancellingRunId === run.clientRequestId ? "Cancelling..." : "Cancel"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Action Message Feedback
          Task AM (cancel-workspace-query-20261124): an error used to render in this
          exact same neutral gray box as a success message, which is why a failed
          cancel "appeared to do nothing" -- the backend's detail text was technically
          on the page but easy to miss. Error now gets its own visibly distinct
          rose/alert styling.
          Task AN (cancel-polish-20261124): hoisted out of the detail-view-only block
          so a cancel triggered from a mission LIST row (which has no "active" mission
          selected at all) still shows this feedback, not just a cancel from the detail
          page. */}
      {actionMessage && (
        <div
          className={
            actionMessage.kind === "error"
              ? "p-3 bg-rose-500/10 border border-rose-500/40 rounded-lg text-xs font-mono text-rose-300 flex items-center justify-between gap-3"
              : "p-3 bg-app-secondary border border-app-border rounded-lg text-xs font-mono text-app-text flex items-center justify-between gap-3"
          }
        >
          <span className="flex items-center gap-2">
            {actionMessage.kind === "error" ? (
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            )}
            <span>{actionMessage.text}</span>
          </span>
          <button
            onClick={() => setActionMessage(null)}
            className={
              actionMessage.kind === "error"
                ? "text-rose-300/80 hover:text-rose-200 text-[10px] shrink-0"
                : "text-app-muted hover:text-app-text text-[10px] shrink-0"
            }
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Content Area */}
      {isLoading ? (
        <LoadingSkeleton />
      ) : error ? (
        <ErrorState message={error} onRetry={reloadMissions} />
      ) : activeMission ? (
        /* ==============================================================
           MISSION DETAIL VIEW WITH DAG AND CONTROLS
           ============================================================== */
        <div className="space-y-6">
          {/* Back button & Title Card */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-5 bg-app-card border border-app-border rounded-xl shadow-sm">
            <div className="space-y-2 max-w-3xl">
              <div className="flex items-center gap-2">
                <button
                  onClick={handleBackToOverview}
                  className="p-1 rounded bg-app-secondary border border-app-border text-app-muted hover:text-app-text transition-colors flex items-center gap-1 text-xs px-2"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>All Missions</span>
                </button>
                <span className="font-mono text-xs text-app-dim">/</span>
                <span className="font-mono text-xs font-bold text-app-text">{activeMission.id}</span>
                {getStatusBadge(activeMission.status)}
              </div>

              <h2 className="text-base font-bold text-app-text">{activeMission.title}</h2>
              <p className="text-xs text-app-muted leading-relaxed font-sans">{activeMission.objective}</p>

              <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] font-mono text-app-dim">
                <span>Planner: <strong className="text-app-text">{activeMission.planner_model}</strong></span>
                <span>·</span>
                <span>Branch: <strong className="text-app-text">{activeMission.branch_id}</strong></span>
                <span>·</span>
                <span>Created: {new Date(activeMission.created_at).toLocaleTimeString()}</span>
              </div>
            </div>

            {/* Mission Action Controls */}
            <div className="flex flex-wrap items-center gap-2 border-t md:border-t-0 md:border-l border-app-border pt-3 md:pt-0 md:pl-5">
              {isCancellableMissionStatus(activeMission.status) && (
                <button
                  onClick={handleCancelMission}
                  disabled={cancellingMissionId === activeMission.id}
                  className="px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center gap-1.5 transition-colors"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>{cancellingMissionId === activeMission.id ? "Terminating..." : "Cancel Mission"}</span>
                </button>
              )}

              {/* Pause / Resume Controls with clear explanation */}
              <button
                disabled
                title="Pause/Resume is supported for persistent copilot sessions; single-pass orchestrator plans run deterministically."
                className="px-3 py-1.5 rounded-lg bg-app-secondary border border-app-border text-app-dim text-xs font-medium cursor-not-allowed opacity-60 flex items-center gap-1.5"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>Pause</span>
              </button>

              <button
                onClick={reloadMissions}
                className="p-1.5 rounded-lg bg-app-secondary border border-app-border text-app-muted hover:text-app-text transition-colors"
                title="Refresh Status"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Research Provenance Warning Banner if derived from synthetic demonstration */}
          {activeMission.research_provenance?.is_synthetic_demonstration && (
            <div className="p-3.5 bg-amber-500/10 border border-amber-500/30 rounded-xl space-y-1 text-xs font-mono text-amber-300 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold uppercase tracking-wider text-[10px] text-amber-400">
                  PROVENANCE NOTICE: DERIVED FROM OFFLINE DEMONSTRATION RESEARCH
                </div>
                <p className="text-[11px] text-amber-200/90 font-sans leading-relaxed">
                  This mission was promoted from research session{" "}
                  <strong>{activeMission.research_provenance.research_session_id || "DEMO-SESSION"}</strong>. Factual claims originated from synthetic demonstration data and have not been validated against live external providers.
                </p>
              </div>
            </div>
          )}

          {/* Navigation Tabs */}
          <div className="flex items-center justify-between border-b border-app-border text-xs">
            <div className="flex items-center gap-1">
              {[
                { id: "GRAPH", label: "Execution Graph (DAG)" },
                { id: "RUNBOOK", label: `Steps Runbook (${effectivePlanSteps.length})` },
                { id: "DELIVERABLES", label: "Deliverables & Report" },
                { id: "VERIFICATION", label: "Evidence & Verification" },
                { id: "AUDIT", label: "Audit & Checkpoints" },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setActiveDetailTab(t.id as any)}
                  className={cn(
                    "px-4 py-2 font-medium border-b-2 transition-colors",
                    activeDetailTab === t.id
                      ? "border-app-text text-app-text font-semibold"
                      : "border-transparent text-app-muted hover:text-app-text"
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* TAB 1: EXECUTION GRAPH (DAG) */}
          {activeDetailTab === "GRAPH" && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2">
                <ExecutionGraphView
                  steps={effectivePlanSteps}
                  selectedStepId={selectedStepId}
                  onSelectStep={(sid) => setSelectedStepId(sid)}
                  allowsBranching={activeMission.plan?.allows_branching ?? true}
                />
              </div>

              {/* Step Runbook Drawer / Detail */}
              <div className="lg:col-span-1">
                {activeStep ? (
                  <StepRunbookDrawer
                    step={activeStep}
                    onClose={() => setSelectedStepId(null)}
                  />
                ) : (
                  <div className="p-6 bg-app-card border border-app-border rounded-xl text-center space-y-2 h-[540px] flex flex-col items-center justify-center text-app-muted text-xs">
                    <Layers className="w-8 h-8 text-app-dim mb-1" />
                    <p className="font-semibold text-app-text">Select a DAG Node</p>
                    <p className="text-[11px] text-app-dim max-w-xs">
                      Click any step in the execution graph to inspect its capability binding, input parameters, dependencies, and CAS authorization requirements.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: STEPS RUNBOOK TABLE */}
          {activeDetailTab === "RUNBOOK" && (
            <div className="bg-app-card border border-app-border rounded-xl overflow-hidden shadow-sm">
              <div className="p-4 border-b border-app-border flex items-center justify-between text-xs">
                <span className="font-semibold text-app-text">Plan Steps Ledger</span>
                <span className="font-mono text-app-dim text-[11px]">
                  {effectivePlanSteps.length} Total Steps
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-app-border bg-app-secondary/50 text-[11px] font-mono text-app-dim uppercase">
                      <th className="p-3">Step ID</th>
                      <th className="p-3">Action</th>
                      <th className="p-3">Description</th>
                      <th className="p-3">Tool</th>
                      <th className="p-3">Status</th>
                      <th className="p-3">Dependencies</th>
                      <th className="p-3 text-right">Inspect</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-app-border">
                    {effectivePlanSteps.map((step) => (
                      <tr
                        key={step.step_id}
                        onClick={() => setSelectedStepId(step.step_id)}
                        className={`hover:bg-app-secondary/60 cursor-pointer transition-colors ${
                          selectedStepId === step.step_id ? "bg-app-secondary" : ""
                        }`}
                      >
                        <td className="p-3 font-mono font-bold text-app-text">{step.step_id}</td>
                        <td className="p-3 font-mono uppercase text-app-muted">{step.action}</td>
                        <td className="p-3 text-app-text max-w-sm truncate">{step.description}</td>
                        <td className="p-3 font-mono text-app-dim">{step.tool_name || "—"}</td>
                        <td className="p-3">
                          <span
                            className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                              step.status === "completed"
                                ? "bg-emerald-500/10 text-emerald-400"
                                : step.status === "running"
                                ? "bg-sky-500/10 text-sky-400"
                                : "bg-app-secondary text-app-dim"
                            }`}
                          >
                            {step.status}
                          </span>
                        </td>
                        <td className="p-3 font-mono text-[11px] text-app-dim">
                          {step.depends_on?.join(", ") || "None"}
                        </td>
                        <td className="p-3 text-right">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedStepId(step.step_id);
                              setActiveDetailTab("GRAPH");
                            }}
                            className="p-1 rounded bg-app-secondary border border-app-border text-app-muted hover:text-app-text"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: DELIVERABLES & TECHNICAL REPORT */}
          {activeDetailTab === "DELIVERABLES" && (
            <div className="space-y-6">
              <div className="p-6 bg-app-card border border-app-border rounded-xl space-y-4">
                <div className="flex items-center justify-between border-b border-app-border pb-3">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-app-text" />
                    <span className="font-semibold text-xs text-app-text">Technical Deliverables & Analysis Report</span>
                  </div>
                </div>

                {(activeMission.deliverables || activeMission.output) && (
                  <div className="prose prose-invert max-w-none text-xs font-sans leading-relaxed text-app-text space-y-3 whitespace-pre-wrap bg-app-secondary p-5 rounded-lg border border-app-border overflow-x-auto">
                    {activeMission.deliverables || activeMission.output}
                  </div>
                )}

                <MissionArtifactsPanel
                  missionId={activeMission.id}
                  workspaceId={activeWorkspaceId}
                  hasLegacyContent={Boolean(activeMission.deliverables || activeMission.output)}
                />
              </div>
            </div>
          )}

          {/* TAB 4: EVIDENCE & VERIFICATION */}
          {activeDetailTab === "VERIFICATION" && (
            <div className="space-y-6">
              {/* Task AK (live-test-findings-20261124) item 8: a FAILED execute_simple
                  mission never has verification/sealed_mrr (the older DAG-orchestrator
                  path's own fields) -- shown here instead, so a failed mission is never
                  left looking unexplained just because it took a different path through
                  the backend than the cards below assume. */}
              {activeMission.mission_failure_record && (
                <div className="p-5 bg-rose-500/10 border border-rose-500/30 rounded-xl space-y-2 text-xs">
                  <div className="flex items-center gap-2 text-rose-400 font-semibold">
                    <AlertTriangle className="w-4 h-4" />
                    <span>Mission failed</span>
                  </div>
                  {activeMission.cancellation_reason && (
                    <div className="font-mono text-[11px] text-rose-200 font-semibold">
                      {activeMission.cancellation_reason}
                    </div>
                  )}
                  <div className="font-mono text-[11px] text-rose-200 space-y-1 pt-1">
                    <div>failed_step_id: {activeMission.mission_failure_record.failed_step_id ?? "—"}</div>
                    <div>failed_tool_name: {activeMission.mission_failure_record.failed_tool_name ?? "—"}</div>
                    <div>exit_code: {activeMission.mission_failure_record.exit_code ?? "—"}</div>
                  </div>
                  {activeMission.mission_failure_record.output_tail && (
                    <pre className="p-2.5 bg-rose-950/40 border border-rose-800/60 rounded text-[11px] font-mono text-rose-200 overflow-x-auto overflow-y-auto max-h-48 whitespace-pre-wrap">
                      {activeMission.mission_failure_record.output_tail}
                    </pre>
                  )}
                </div>
              )}

              {/* Separate Verification Outcome from Raw Execution */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-5 bg-app-card border border-app-border rounded-xl space-y-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-app-text">
                    <span className="flex items-center gap-2">
                      <FileCheck2 className="w-4 h-4 text-app-text" />
                      Verification Status
                    </span>
                    <FeatureUnavailableBadge
                      status={activeMission.verification?.verified ? "LIVE" : "DEGRADED"}
                      label={activeMission.verification?.verified ? "VERIFIED" : "UNVERIFIED"}
                    />
                  </div>
                  <p className="text-xs text-app-muted font-sans leading-relaxed">
                    Execution completion does not equal verified objective satisfaction. Verification checks evaluate output against invariant assertions.
                  </p>
                  <div className="space-y-1.5 pt-2 border-t border-app-subtle text-xs font-mono">
                    <div className="flex items-center justify-between text-app-dim">
                      <span>Verifier Model:</span>
                      <span className="text-app-text">{activeMission.verification?.verifier_model || "Dual-Model Diversity Engine"}</span>
                    </div>
                    <div className="flex items-center justify-between text-app-dim">
                      <span>Checks Evaluated:</span>
                      <span className="text-app-text">{activeMission.verification?.checks_performed?.length || 0}</span>
                    </div>
                  </div>
                </div>

                {/* Cryptographic MRR Ed25519 Seal */}
                <div className="p-5 bg-app-card border border-app-border rounded-xl space-y-3 font-mono text-xs">
                  <div className="flex items-center justify-between text-app-text font-bold">
                    <span className="flex items-center gap-2 font-sans font-semibold">
                      <ShieldCheck className="w-4 h-4 text-emerald-400" />
                      Cryptographic MRR Seal (INV-P7-017)
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400">
                      ED25519
                    </span>
                  </div>
                  {activeMission.verification?.cryptographic_seal ? (
                    <div className="space-y-2 text-[11px] text-app-muted">
                      <div>
                        <span className="text-app-dim">Signature:</span>
                        <div className="p-2 rounded bg-app-secondary border border-app-border text-emerald-400 truncate mt-1">
                          {activeMission.verification.cryptographic_seal.mrr_signature}
                        </div>
                      </div>
                      {activeMission.verification.cryptographic_seal.public_key && (
                        <div>
                          <span className="text-app-dim">Public Key:</span>
                          <div className="p-1.5 rounded bg-app-secondary border border-app-border text-app-dim truncate mt-0.5 text-[10px]">
                            {activeMission.verification.cryptographic_seal.public_key}
                          </div>
                        </div>
                      )}
                      <div className="flex items-center justify-between text-[10px] text-app-dim pt-1">
                        <span>Sealed At: {activeMission.verification.cryptographic_seal.sealed_at}</span>
                        <span>Daemon Verified: Yes</span>
                      </div>
                    </div>
                  ) : typeof activeMission.signature_valid === "boolean" ? (
                    // Task AN item 3/6: execute_simple/SimpleMissionLoop missions never
                    // populate the older `verification.cryptographic_seal` field, but GET
                    // /api/v1/missions/{id} now carries the same re-verified
                    // signature_valid/step_count/final_link_hash a verify-seal call would
                    // -- read directly from the mission record already fetched, no second
                    // round trip.
                    <div className="space-y-2 text-[11px] text-app-muted">
                      <div className="flex items-center justify-between">
                        <span className="text-app-dim">Seal verification:</span>
                        {activeMission.signature_valid ? (
                          <span className="text-emerald-400 font-semibold">valid ✓</span>
                        ) : (
                          <span className="text-rose-400 font-semibold">invalid ✗</span>
                        )}
                      </div>
                      <div className="flex items-center justify-between text-app-dim">
                        <span>Step count:</span>
                        <span className="text-app-text">{activeMission.step_count ?? "—"}</span>
                      </div>
                      {activeMission.final_link_hash && (
                        <div>
                          <span className="text-app-dim">Final link hash:</span>
                          <div className="p-1.5 rounded bg-app-secondary border border-app-border text-app-dim truncate mt-0.5 text-[10px]">
                            {activeMission.final_link_hash}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : activeMission.status === "FAILED" && activeMission.mission_failure_record ? (
                    // execute_simple/SimpleMissionLoop never populates
                    // `verification.cryptographic_seal` for a FAILED mission either --
                    // "No cryptographic MRR signature attached" was true but misleading,
                    // since this mission in fact carries its own, separately-signed
                    // MissionFailureRecord. Show THAT record's real signature validity,
                    // read directly from the mission record (GET /api/v1/missions/{id},
                    // item 3) instead of a second verify-seal round trip.
                    <div className="space-y-2 text-[11px] text-app-muted">
                      <div className="flex items-center justify-between">
                        <span className="text-app-dim">Failure record:</span>
                        {typeof activeMission.mission_failure_record_signature_valid !== "boolean" ? (
                          <span className="text-app-dim">unknown</span>
                        ) : activeMission.mission_failure_record_signature_valid ? (
                          <span className="text-emerald-400 font-semibold">signed ✓</span>
                        ) : (
                          <span className="text-rose-400 font-semibold">signed ✗</span>
                        )}
                      </div>
                      <p className="text-[10px] text-app-dim leading-relaxed">
                        This mission failed before reaching a completed step's own MRR seal; the
                        failed-step evidence below is attested by its own Ed25519-signed
                        MissionFailureRecord instead.
                      </p>
                    </div>
                  ) : (
                    <p className="text-[11px] text-app-dim">
                      No cryptographic MRR signature attached to this mission record.
                    </p>
                  )}
                </div>
              </div>

              {/* Task AY: Approval Source -- who/what actually approved this mission's
                  mutating action (human / auto-approval policy / break-glass). Derived
                  from sealed_mrr.human_approvals[0]; hidden entirely when there is no
                  seal yet or no approval was ever needed, never guessed. */}
              {(() => {
                const approvalEvidence = extractHumanApprovalEvidence(activeMission.sealed_mrr);
                if (!approvalEvidence) return null;
                const source = resolveApprovalSource(approvalEvidence);
                const toneClass =
                  source.kind === "break_glass"
                    ? "text-rose-400"
                    : source.kind === "policy"
                    ? "text-amber-400"
                    : source.kind === "human"
                    ? "text-emerald-400"
                    : "text-app-dim";
                return (
                  <div className="p-5 bg-app-card border border-app-border rounded-xl space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-app-dim flex items-center gap-2">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Approval Source
                    </h4>
                    <div className={cn("text-xs font-mono font-semibold", toneClass)}>{source.label}</div>
                    {approvalEvidence.policy_level && (
                      <div className="text-[11px] font-mono text-app-dim">
                        Policy level: <span className="text-app-text">{approvalEvidence.policy_level}</span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* docs/design/MIGRATE_MISSION.md §3.2/§5.3: a one-line summary of this
                  mission's additive `migration_record` seal field -- hidden entirely for
                  any mission that never ran a "migration.run" step (ARBOR_CODE_MIGRATE=off,
                  the default, or any non-migration mission), never guessed or defaulted.
                  The full detail already lives in the rendered summary.md/appendix.md
                  artifacts (Deliverables tab, MissionArtifactsPanel). */}
              {(() => {
                const migrationRecord = extractMigrationRecordSummary(activeMission.sealed_mrr);
                if (!migrationRecord) return null;
                return (
                  <div className="p-5 bg-app-card border border-app-border rounded-xl space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-app-dim flex items-center gap-2">
                      <RefreshCw className="w-3.5 h-3.5" />
                      Migration Record
                    </h4>
                    <div className="text-xs font-mono text-app-text">
                      {migrationRecord.files_changed} of {migrationRecord.files_total} files migrated
                      {" · "}before tests {migrationRecord.before_tests_passed}/{migrationRecord.before_tests_total} passed
                      {" · "}after tests {migrationRecord.after_tests_passed}/{migrationRecord.after_tests_total} passed
                    </div>
                    {migrationRecord.behavior_all_match !== null && (
                      <div className="text-[11px] font-mono text-app-dim">
                        Behavior comparison:{" "}
                        <span className={migrationRecord.behavior_all_match ? "text-emerald-400" : "text-rose-400"}>
                          {migrationRecord.behavior_all_match ? "all probes matched" : "mismatch detected"}
                        </span>
                      </div>
                    )}
                    {migrationRecord.tool_name && (
                      <div className="text-[11px] font-mono text-app-dim">
                        Tool: <span className="text-app-text">{migrationRecord.tool_name}</span>
                        {migrationRecord.tool_version && ` ${migrationRecord.tool_version}`}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Task AY: Quality Gate Results -- ARBOR_QUALITY_GATES=on's per-gate
                  outcomes for this mission's mutating step. Absent (hidden) for any
                  mission run with the flag off, never shown as "passed" by default. */}
              {activeMission.quality_gates && (
                <div className="p-5 bg-app-card border border-app-border rounded-xl space-y-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-app-text">
                    <span className="flex items-center gap-2">
                      <FileCheck2 className="w-4 h-4 text-app-text" />
                      Quality Gate Results
                    </span>
                    <FeatureUnavailableBadge
                      status={qualityGatesOverallVerdict(activeMission.quality_gates) === "passed" ? "LIVE" : "UNAVAILABLE"}
                      label={qualityGatesOverallVerdict(activeMission.quality_gates) === "passed" ? "ALL GATES PASSED" : "GATE FAILED"}
                    />
                  </div>
                  <div className="text-[11px] font-mono text-app-dim">
                    Execution site: <span className="text-app-text">{activeMission.quality_gates.execution_site || "—"}</span>
                  </div>
                  <div className="space-y-1.5">
                    {(() => {
                      const failingGateName = firstFailingGate(activeMission.quality_gates);
                      return Object.entries(activeMission.quality_gates.gates || {}).map(([gateName, gate]) => {
                        const status = gate?.status || "unverified";
                        const isFailing = failingGateName === gateName;
                        return (
                          <div
                            key={gateName}
                            className={cn(
                              "p-2.5 rounded-lg border text-xs font-mono flex items-center justify-between",
                              isFailing ? "bg-rose-500/10 border-rose-500/40" : "bg-app-secondary border-app-border"
                            )}
                          >
                            <span className="text-app-text">{gateName}</span>
                            <span
                              className={cn(
                                "text-[10px] font-bold uppercase",
                                status === "passed"
                                  ? "text-emerald-400"
                                  : status === "failed"
                                  ? "text-rose-400"
                                  : "text-amber-400"
                              )}
                            >
                              {String(status)}
                            </span>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>
              )}

              {/* Gate 6: Adversarial Code Review -- quality_gates.gates.reviewer's own
                  result (backend's adversarial_code_reviewer.py), shown separately from
                  the generic Quality Gate Results list above because it carries a verdict,
                  a concerns list and a reason the generic per-gate status string can't.
                  Absent entirely (renders nothing) when Gate 6 never ran for this mission
                  (quality gates off, no mutating step, or no project_path/node) -- for
                  EITHER a single-action mission's own quality_gates.gates.reviewer or a
                  multi-step mission's per-step entries under sealed_mission_chain. Never
                  shown as passed/failed -- Gate 6 is advisory evidence only. */}
              {(() => {
                const reviewerResult = extractReviewerGateResult(activeMission.quality_gates);
                const stepReviewerResults = extractStepReviewerResults(activeMission.sealed_mission_chain);
                if (!reviewerResult && stepReviewerResults.length === 0) return null;

                const renderReviewerEntry = (entry: QualityGateReviewerResult, label: string, key: string) => (
                  <div
                    key={key}
                    className="p-2.5 rounded-lg border border-app-border bg-app-secondary text-xs font-mono space-y-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-app-text">{label}</span>
                      <FeatureUnavailableBadge
                        status={entry.status === "reviewed" ? (entry.verdict === "concerns" ? "DEGRADED" : "LIVE") : "UNAVAILABLE"}
                        label={
                          entry.status === "reviewed"
                            ? entry.verdict === "concerns"
                              ? "CONCERNS RAISED"
                              : "NO CONCERNS"
                            : "REVIEW UNAVAILABLE"
                        }
                      />
                    </div>
                    {entry.status === "reviewed" && Array.isArray(entry.concerns) && entry.concerns.length > 0 && (
                      <div className="space-y-0.5 text-app-muted">
                        {entry.concerns.map((concern, i) => (
                          <div key={i}>- {concern}</div>
                        ))}
                      </div>
                    )}
                    {entry.status === "unavailable" && (
                      <div className="text-app-dim">
                        reason: <span className="text-app-text">{entry.reason || "unknown"}</span>
                      </div>
                    )}
                    <div className="text-app-dim">
                      provider: <span className="text-app-text">{entry.provider || "—"}</span>{" "}
                      model_id: <span className="text-app-text">{entry.model_id || "—"}</span>
                    </div>
                  </div>
                );

                return (
                  <div className="p-5 bg-app-card border border-app-border rounded-xl space-y-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-app-text">
                      <Microscope className="w-4 h-4 text-app-text" />
                      Adversarial Code Review (Gate 6)
                    </div>
                    <div className="space-y-1.5">
                      {reviewerResult && renderReviewerEntry(reviewerResult, "Reviewer verdict", "reviewer-single")}
                      {stepReviewerResults.map((entry, i) =>
                        renderReviewerEntry(
                          entry.reviewer,
                          entry.step_id ? `Step ${entry.step_id}` : `Step ${i + 1}`,
                          entry.step_id || `reviewer-step-${i}`
                        )
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Task AY: Rollback -- a quality-gate failure only OFFERS this snapshot
                  (ref + method), it is never auto-restored by the backend; there is
                  currently no backend endpoint this UI can call to execute it, so this
                  is informational only, never a button that would call nothing. */}
              {(activeMission.rollback_available || activeMission.rollback) && (
                <div className="p-5 bg-amber-500/10 border border-amber-500/30 rounded-xl space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-amber-400 flex items-center gap-2">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Rollback
                  </h4>
                  {activeMission.rollback ? (
                    <div className="text-[11px] font-mono text-app-muted">
                      This mission's changes were automatically restored after a verification
                      failure.
                      <pre className="mt-2 p-2.5 bg-app-secondary border border-app-border rounded text-[11px] font-mono text-app-text overflow-x-auto whitespace-pre-wrap">
                        {JSON.stringify(activeMission.rollback, null, 2)}
                      </pre>
                    </div>
                  ) : (
                    <>
                      <p className="text-[11px] text-amber-200/90 leading-relaxed">
                        A pre-write snapshot was taken before the failing step and is available to
                        restore, but was not automatically applied. There is no action here to
                        trigger it yet -- restoring requires a backend operator.
                      </p>
                      {activeMission.rollback_snapshot && (
                        <pre className="p-2.5 bg-app-secondary border border-app-border rounded text-[11px] font-mono text-app-text overflow-x-auto whitespace-pre-wrap">
                          {JSON.stringify(activeMission.rollback_snapshot, null, 2)}
                        </pre>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Invariant Checks Performed */}
              <div className="p-5 bg-app-card border border-app-border rounded-xl space-y-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-app-dim">
                  Verification Checks Performed
                </h4>
                <div className="space-y-2">
                  {(activeMission.verification?.checks_performed || []).map((chk) => {
                    const isPassed = activeMission.verification?.passed_checks?.includes(chk);
                    const isFailed = activeMission.verification?.failed_checks?.includes(chk);
                    return (
                      <div
                        key={chk}
                        className="p-3 bg-app-secondary border border-app-border rounded-lg text-xs font-mono flex items-center justify-between"
                      >
                        <span className="text-app-text">{chk}</span>
                        <span
                          className={cn(
                            "text-[10px] font-bold uppercase",
                            isPassed ? "text-emerald-400" : (isFailed ? "text-rose-400" : "text-amber-400")
                          )}
                        >
                          {isPassed ? "PASSED" : (isFailed ? "FAILED" : "PENDING")}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: AUDIT & CHECKPOINTS */}
          {activeDetailTab === "AUDIT" && (
            <div className="space-y-6">
              {/* Checkpoints Status */}
              <div className="p-5 bg-app-card border border-app-border rounded-xl space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <h4 className="font-semibold text-app-text">Mission Checkpoints</h4>
                  <FeatureUnavailableBadge status="UNAVAILABLE" label="Checkpoint Route Not Mounted" />
                </div>
                <p className="text-xs text-app-dim font-sans">
                  The backend CheckpointManager persists Git branch snapshots, but the public HTTP endpoint <code className="text-app-text">/agent/checkpoints</code> is not mounted in the current API router. Checkpoint restoration is gated.
                </p>
              </div>

              {/* Execution Logs */}
              <div className="p-5 bg-app-card border border-app-border rounded-xl space-y-3 font-mono text-xs">
                <h4 className="font-semibold text-app-text font-sans">Execution & Transition Logs</h4>
                <div className="p-3 bg-app-secondary border border-app-border rounded-lg max-h-60 overflow-y-auto space-y-1.5 text-[11px]">
                  {(activeMission.execution_logs || []).map((log, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <span className="text-app-dim shrink-0">{log.timestamp.slice(11, 19)}</span>
                      <span
                        className={`uppercase font-bold text-[10px] shrink-0 ${
                          log.level === "warn"
                            ? "text-amber-400"
                            : log.level === "error"
                            ? "text-rose-400"
                            : "text-sky-400"
                        }`}
                      >
                        [{log.level}]
                      </span>
                      <span className="text-app-text">{log.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* ==============================================================
           MISSIONS OVERVIEW / LISTING VIEW
           ============================================================== */
        <div className="space-y-6">
          {/* Search & Filter Toolbar */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-3 bg-app-card border border-app-border rounded-xl shadow-sm">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-app-dim absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search missions by objective, title, or ID..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 bg-app-secondary border border-app-border rounded-lg text-xs text-app-text placeholder:text-app-dim outline-none focus:border-app-strong font-mono"
              />
            </div>

            <div className="flex items-center gap-2">
              <Filter className="w-3.5 h-3.5 text-app-dim" />
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as any)}
                className="px-2.5 py-1.5 bg-app-secondary border border-app-border rounded-lg text-xs text-app-text font-mono outline-none focus:border-app-strong"
              >
                <option value="ALL">All Statuses</option>
                <option value="RUNNING">Running</option>
                <option value="AWAITING_APPROVAL">Awaiting Approval</option>
                <option value="COMPLETED">Completed</option>
                <option value="FAILED">Failed</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </div>
          </div>

          {/* Missions List */}
          {filteredMissions.length === 0 ? (
            <div className="p-8 max-w-xl mx-auto my-auto text-center space-y-4">
              <EmptyState
                icon={Target}
                title="No Authoritative Missions Found"
                description={
                  searchQuery || statusFilter !== "ALL"
                    ? "No missions match the active search query or status filter in this workspace."
                    : `No missions have been orchestrated yet in workspace '${activeWorkspaceId}'. Launch an autonomous mission via Chat, Research, or the Create Mission button.`
                }
                actionLabel="Create First Mission"
                onAction={() => setShowCreateModal(true)}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3">
              {filteredMissions.map((m) => (
                <div
                  key={m.id}
                  onClick={() => handleSelectMission(m.id)}
                  className="p-5 bg-app-card border border-app-border rounded-xl shadow-sm hover:border-app-strong transition-all cursor-pointer flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 max-w-2xl">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-app-text">{m.id}</span>
                      {getStatusBadge(m.status)}
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-app-secondary text-app-dim">
                        {m.planner_model}
                      </span>
                      {m.research_provenance?.is_synthetic_demonstration && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold">
                          SYNTHETIC ORIGIN
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-semibold text-app-text">{m.title}</h3>
                    <p className="text-xs text-app-muted line-clamp-1 font-sans">{m.objective}</p>
                  </div>

                  <div className="flex items-center gap-6 text-xs font-mono text-app-dim border-t md:border-t-0 pt-3 md:pt-0">
                    <div>
                      <span className="block text-[10px] uppercase text-app-dim">Steps</span>
                      <span className="text-app-text font-bold">
                        {m.plan?.steps ? m.plan.steps.filter((s) => s.status === "completed").length : 0} /{" "}
                        {m.plan?.steps?.length || 0}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-app-dim">Started</span>
                      <span className="text-app-text">
                        {new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                    {/* Task AN (cancel-polish-20261124): driven purely by the mission's own
                        API-reported status (COMMITTED/RUNNING/DISPATCHED), not by whether it
                        also happens to have a browser-local "Resumed Execute-Mission Runs"
                        entry -- a COMMITTED mission found only via a reloaded list page had no
                        way to be cancelled at all before this. stopPropagation keeps the click
                        from also navigating into the detail view via the row's own onClick. */}
                    {isCancellableMissionStatus(m.status) && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCancelMissionRecord(m);
                        }}
                        disabled={cancellingMissionId === m.id}
                        title="Cancel this mission"
                        className="px-2 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-[10px] font-semibold flex items-center gap-1 transition-colors disabled:opacity-50 shrink-0"
                      >
                        <XCircle className="w-3 h-3" />
                        <span>{cancellingMissionId === m.id ? "Cancelling..." : "Cancel"}</span>
                      </button>
                    )}
                    <ChevronRight className="w-4 h-4 text-app-muted" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Explicit Create Mission Modal */}
      <CreateMissionModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        conversationId=""
        branchId={activeBranchId || (branches[0] ? branches[0].id : "main-branch")}
        workspaceId={activeWorkspaceId}
        availableModels={models}
        onMissionCreated={(res) => {
          reloadMissions();
          if (res.plan?.plan_id) {
            handleSelectMission(res.plan.plan_id);
          }
        }}
      />

      {/* Real execute_simple Mission Runner: live CAS approval, no fake tokens. Also
          reopened (with resumeState) to review a run restored after a page refresh. */}
      <MissionRunnerModal
        isOpen={showMissionRunnerModal || Boolean(resumeTarget)}
        onClose={() => {
          setShowMissionRunnerModal(false);
          setResumeTarget(null);
          reconcileActiveMissionRuns();
        }}
        workspaceId={activeWorkspaceId}
        onMissionFinished={() => {
          reloadMissions();
          reconcileActiveMissionRuns();
        }}
        resumeState={
          resumeTarget?.approvalDetail
            ? ({
                clientRequestId: resumeTarget.clientRequestId,
                objective: resumeTarget.objective,
                approvalDetail: resumeTarget.approvalDetail,
                approvalDetailIsPartial: resumeTarget.approvalDetailIsPartial,
              } as MissionRunnerResumeState)
            : null
        }
      />

      {/* Task AB (B3): read-only architectural analysis via execute_analysis. */}
      <AnalysisRunnerModal
        isOpen={showAnalysisModal}
        onClose={() => setShowAnalysisModal(false)}
        workspaceId={activeWorkspaceId}
        onAnalysisFinished={() => reloadMissions()}
      />
    </div>
  );
};
