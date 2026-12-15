import React, { useState } from "react";
import { ShieldCheck, CheckCircle2, XCircle, Copy, Check, GitBranch } from "lucide-react";
import {
  resolveNodeApprovalMode,
  resolveRequiresStrongConfirmation,
  resolveRiskClassLabel,
  extractMigrationRunPreview,
  MIGRATION_RUN_TOOL_NAME,
  type MigrationRunPreview,
  type MissionApprovalDetail,
} from "../../services/orchestratorApi";

/**
 * docs/design/MIGRATE_MISSION.md §1.4/§5.2 item 1: a small, friendly preview
 * for a "migration.run" CAS #1 request -- migration_type/target_dir only,
 * the same two fields the raw parameters JSON below already shows, just
 * labeled instead of dumped as JSON. Plain text interpolation only, never
 * dangerouslySetInnerHTML.
 */
const MigrationRunPreviewBlock: React.FC<{ preview: MigrationRunPreview }> = ({ preview }) => (
  <div className="p-2.5 bg-app-secondary border border-app-border rounded-lg text-[11px] font-mono text-app-dim space-y-1">
    <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-app-dim">
      <GitBranch className="w-3 h-3" />
      Migration preview
    </div>
    <div>
      Migration type: <span className="text-app-text">{preview.migration_type}</span>
    </div>
    <div>
      Target directory: <span className="text-app-text">{preview.target_dir}</span>
    </div>
  </div>
);

/**
 * Task AM (cancel-workspace-query-20261124): navigator.clipboard.writeText can
 * reject or simply be unavailable (e.g. no secure-context clipboard permission
 * in the user's actual browser/embedding, even on http://localhost) with no
 * visible error -- the button just appeared to do nothing. Falls back to a
 * hidden textarea + document.execCommand("copy") so the copy still works, and
 * only reports success (letting the caller show its "Copied" state) when one
 * of the two actually succeeded.
 */
async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the execCommand fallback below.
    }
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

interface MissionApprovalCardProps {
  approvalDetail: MissionApprovalDetail;
  /** True when this detail was reconstructed after a refresh and lacks real parameters/plan_preview. */
  isPartial?: boolean;
  confirmText: string;
  onConfirmTextChange: (value: string) => void;
  isApproving: boolean;
  isRejecting: boolean;
  onApprove: () => void;
  onReject: () => void;
  /** False disables Approve/Reject entirely (e.g. analysis missions, which cannot resume). */
  actionsEnabled?: boolean;
  disabledNote?: string;
}

/**
 * Task AB (B3): extracted from MissionRunnerModal so AnalysisRunnerModal's defensive
 * 412 handling renders the exact same approval card rather than a second, divergent copy.
 */
export const MissionApprovalCard: React.FC<MissionApprovalCardProps> = ({
  approvalDetail,
  isPartial = false,
  confirmText,
  onConfirmTextChange,
  isApproving,
  isRejecting,
  onApprove,
  onReject,
  actionsEnabled = true,
  disabledNote,
}) => {
  const nodeApprovalMode = resolveNodeApprovalMode(approvalDetail.node_approval_mode);
  const requiresStrongConfirmation = resolveRequiresStrongConfirmation(
    approvalDetail.tool_name,
    approvalDetail.requires_strong_confirmation
  );
  const awaitingStep = approvalDetail.plan_preview?.find((s) => s.status === "awaiting_approval");
  // Task AK (live-test-findings-20261124) item 10: when there's no plan_preview step to
  // name (a single-action mission has no plan_preview at all), this falls back to the
  // approval REQUEST id -- a genuinely different value from a step id, so the label
  // shown below must say which one it actually is rather than always saying "step id".
  const isRealStepId = awaitingStep !== undefined;
  const confirmationTargetId = awaitingStep?.step_id ?? approvalDetail.request_id ?? "";
  const confirmationSatisfied = !requiresStrongConfirmation || confirmText === confirmationTargetId;
  const [copied, setCopied] = useState(false);
  const handleCopyConfirmationId = async () => {
    const ok = await copyTextToClipboard(confirmationTargetId);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="space-y-4">
      <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg text-xs text-amber-300 font-semibold flex items-center gap-2">
        <ShieldCheck className="w-4 h-4 text-amber-400" />
        <span>
          Approval needed (mission {approvalDetail.mission_id}, request {approvalDetail.request_id})
        </span>
      </div>

      {isPartial && (
        <div className="p-2.5 bg-app-secondary border border-app-border rounded-lg text-[11px] text-app-dim">
          This approval was discovered after reopening the page -- the full parameters and plan
          preview from the original request are no longer available here, only the tool name below.
        </div>
      )}

      <div className="p-2.5 bg-app-secondary border border-app-border rounded-lg text-[11px] font-mono text-app-dim">
        Node approval:{" "}
        <span className="text-app-text font-bold">
          {nodeApprovalMode === "remote-receipt" ? "browser only (remote receipt)" : "local prompt"}
        </span>
      </div>

      {approvalDetail.plan_preview && approvalDetail.plan_preview.length > 0 ? (
        <div className="space-y-2">
          {approvalDetail.plan_preview.map((step) => {
            const isAwaiting = step.status === "awaiting_approval";
            return (
              <div
                key={step.step_id}
                className={`p-3 rounded-lg border text-xs space-y-2 ${
                  isAwaiting ? "bg-amber-500/10 border-amber-500/40" : "bg-app-secondary border-app-border"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-app-text truncate">
                    [{step.status}] {step.step_id}: {step.action}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {/* Task AY: risk_class comes from the backend's own classify_step_risk,
                        on the plan preview only -- see resolveRiskClassLabel. */}
                    {step.risk_class && (() => {
                      const riskLabel = resolveRiskClassLabel(step.risk_class);
                      const riskToneClass =
                        riskLabel.tone === "danger"
                          ? "bg-rose-500/20 text-rose-300"
                          : riskLabel.tone === "warning"
                          ? "bg-amber-500/20 text-amber-300"
                          : riskLabel.tone === "info"
                          ? "bg-sky-500/20 text-sky-300"
                          : "bg-app-secondary text-app-dim";
                      return (
                        <span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${riskToneClass}`}>
                          {riskLabel.label}
                        </span>
                      );
                    })()}
                    {isAwaiting && (
                      <span className="text-[10px] font-bold uppercase text-amber-400">Awaiting Approval</span>
                    )}
                  </div>
                </div>
                {isAwaiting && (() => {
                  const migrationPreview =
                    approvalDetail.tool_name === MIGRATION_RUN_TOOL_NAME
                      ? extractMigrationRunPreview(step.parameters)
                      : null;
                  return (
                    <div className="space-y-2">
                      <div className="text-[11px] text-app-muted">
                        Tool: <span className="font-mono text-app-text">{approvalDetail.tool_name}</span>
                      </div>
                      {migrationPreview ? (
                        <MigrationRunPreviewBlock preview={migrationPreview} />
                      ) : (
                        <pre className="p-2.5 bg-app-secondary border border-app-border rounded text-[11px] font-mono text-app-text overflow-x-auto overflow-y-auto max-h-64 whitespace-pre-wrap">
                          {JSON.stringify(step.parameters ?? {}, null, 2)}
                        </pre>
                      )}
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="p-3 bg-amber-500/10 border border-amber-500/40 rounded-lg text-xs space-y-2">
          <div className="text-[11px] text-app-muted">
            Tool: <span className="font-mono text-app-text">{approvalDetail.tool_name}</span>
          </div>
          {!isPartial && (() => {
            const migrationPreview =
              approvalDetail.tool_name === MIGRATION_RUN_TOOL_NAME
                ? extractMigrationRunPreview(approvalDetail.parameters)
                : null;
            return migrationPreview ? (
              <MigrationRunPreviewBlock preview={migrationPreview} />
            ) : (
              <pre className="p-2.5 bg-app-secondary border border-app-border rounded text-[11px] font-mono text-app-text overflow-x-auto overflow-y-auto max-h-64 whitespace-pre-wrap">
                {JSON.stringify(approvalDetail.parameters ?? {}, null, 2)}
              </pre>
            );
          })()}
        </div>
      )}

      {approvalDetail.reviewer && (
        <div className="p-2.5 bg-app-secondary border border-app-border rounded-lg text-[11px] font-mono text-app-dim">
          Reviewer verdict: <span className="text-app-text">{approvalDetail.reviewer.verdict}</span> (status=
          {approvalDetail.reviewer.status})
        </div>
      )}

      {actionsEnabled && requiresStrongConfirmation && (
        <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-lg space-y-1.5">
          {/* Task AM (cancel-workspace-query-20261124): the label/id/button/")..." text
              used to be split across separate flex-item <span>s inside a flex-wrap
              row, so a narrow card could wrap the ") to enable Approve:" item onto its
              own line, leaving a lone ")" dangling at the start of a line. Rendered as
              one normal inline flow instead (no flex), with the copy button as an
              inline-block, so the parenthesis stays attached to its surrounding text
              exactly like any other wrapped sentence. */}
          <label className="text-[11px] text-rose-300 font-semibold leading-relaxed">
            High-risk step -- type the exact {isRealStepId ? "step id" : "approval request id"}{" "}
            {/* whitespace-nowrap on this whole span -- not just the id -- keeps "(id[copy])"
                together as one unbreakable unit, so the line can only wrap before or after
                it, never between the copy button and its closing ")". */}
            <span className="whitespace-nowrap">
              (<span className="font-mono">{confirmationTargetId}</span>
              <button
                type="button"
                onClick={handleCopyConfirmationId}
                title="Copy to clipboard"
                className="inline-flex items-center align-middle mx-0.5 p-0.5 rounded text-rose-300/80 hover:text-rose-200 hover:bg-rose-500/20 transition-colors"
              >
                {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              </button>
              )
            </span>{" "}
            to enable Approve:
          </label>
          <input
            type="text"
            value={confirmText}
            onChange={(e) => onConfirmTextChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
            placeholder={confirmationTargetId}
            className="w-full px-3 py-1.5 bg-app-secondary border border-rose-500/40 rounded-lg text-xs font-mono text-app-text outline-none focus:border-rose-400 placeholder:text-app-muted"
            autoComplete="off"
          />
        </div>
      )}

      {!actionsEnabled && disabledNote && (
        <div className="p-2.5 bg-app-secondary border border-app-border rounded-lg text-[11px] text-app-dim">
          {disabledNote}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-2 border-t border-app-border">
        <button
          onClick={onReject}
          disabled={!actionsEnabled || isRejecting || isApproving}
          className="px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
        >
          <XCircle className="w-3.5 h-3.5" />
          <span>{isRejecting ? "Rejecting..." : "Reject"}</span>
        </button>
        <button
          onClick={onApprove}
          disabled={!actionsEnabled || isRejecting || isApproving || !confirmationSatisfied}
          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>{isApproving ? "Approving..." : "Approve"}</span>
        </button>
      </div>
    </div>
  );
};
