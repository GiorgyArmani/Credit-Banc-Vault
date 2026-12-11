"use client";

import { LoanStatus, PipelineStatusEntry } from "@/app/actions/pipeline";
import { cn } from "@/lib/utils";
import { CheckCircle2, Circle, CircleDot } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

// ─── Pipeline step definitions ─────────────────────────────────────────

export const PIPELINE_STEPS: { status: LoanStatus; label: string; shortLabel: string }[] = [
  { status: "created", label: "Application Created", shortLabel: "Created" },
  { status: "onboarding", label: "Client Onboarding", shortLabel: "Onboarding" },
  { status: "documents_requested", label: "Documents Requested", shortLabel: "Docs Requested" },
  { status: "documents_received", label: "Documents Received", shortLabel: "Docs In" },
  { status: "under_review", label: "Under Review", shortLabel: "In Review" },
  { status: "lender_matched", label: "Lender Matched", shortLabel: "Matched" },
  { status: "funded", label: "Loan Funded", shortLabel: "Funded" },
  { status: "consulting_program", label: "Consulting Program", shortLabel: "Consulting" },
];

const DECLINED_STATUS: LoanStatus = "declined";

const STATUS_ORDER: LoanStatus[] = PIPELINE_STEPS.map((s) => s.status);

function getStepIndex(status: LoanStatus): number {
  return STATUS_ORDER.indexOf(status);
}

function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// ─── Full Pipeline (used on client detail page) ───────────────────────────────

interface LoanPipelineFullProps {
  currentStatus: LoanStatus;
  history: PipelineStatusEntry[];
  onStatusChange?: (status: LoanStatus) => void;
  className?: string;
  showAllSteps?: boolean;
}

export function LoanPipelineFull({ currentStatus, history, onStatusChange, className, showAllSteps = true }: LoanPipelineFullProps) {
  // The Consulting Program stage only applies to clients we're actively priming
  // on a consultative basis. On the client-facing bar (showAllSteps = false) we
  // hide it entirely unless this client has actually touched consulting — either
  // they're in it now or their history contains a consulting_program entry.
  const inConsulting =
    currentStatus === 'consulting_program' ||
    history.some(h => h.status === 'consulting_program');

  const displayedSteps = showAllSteps
    ? PIPELINE_STEPS
    : PIPELINE_STEPS.filter(
        s =>
          s.status !== 'created' &&
          s.status !== 'onboarding' &&
          (s.status !== 'consulting_program' || inConsulting)
      );

  const isDeclined = currentStatus === DECLINED_STATUS;
  const currentIndex = isDeclined ? -1 : displayedSteps.findIndex(s => s.status === currentStatus);

  // Map status → history entry for tooltip (ensure we show the LATEST entry for bi-directional moves)
  const historyMap = new Map<LoanStatus, PipelineStatusEntry>();
  const sortedHistory = [...history].sort((a, b) =>
    new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );

  for (const entry of sortedHistory) {
    historyMap.set(entry.status as LoanStatus, entry);
  }

  return (
    <TooltipProvider delayDuration={100}>
      <div className={cn("w-full", className)}>
        {isDeclined ? (
          <div className="flex items-center gap-3 p-4 bg-red-50 border border-red-200 rounded-2xl">
            <div className="w-8 h-8 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0">
              <Circle className="h-4 w-4 text-red-500" />
            </div>
            <div>
              <p className="text-sm font-semibold text-red-700">Application declined</p>
              {historyMap.get(DECLINED_STATUS) && (
                <p className="mt-0.5 text-xs text-red-600">
                  {formatDate(historyMap.get(DECLINED_STATUS)!.created_at)}
                  {historyMap.get(DECLINED_STATUS)!.note && ` · ${historyMap.get(DECLINED_STATUS)!.note}`}
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="relative">
            {/* Connector line */}
            <div className="absolute top-5 left-5 right-5 h-0.5 bg-slate-100 -z-0" />
            <div
              className="absolute top-5 left-5 h-0.5 bg-emerald-400 -z-0"
              style={{
                width: currentIndex <= 0
                  ? "0%"
                  : `${(currentIndex / (displayedSteps.length - 1)) * 100}%`,
              }}
            />

            <div className="flex justify-between relative z-10">
              {displayedSteps.map((step, idx) => {
                const isCompleted = idx < currentIndex;
                const isCurrent = idx === currentIndex;
                const historyEntry = historyMap.get(step.status);

                return (
                  <Tooltip key={step.status}>
                    <TooltipTrigger asChild>
                      <div
                        className={cn(
                          "flex flex-col items-center gap-2 min-w-0 transition-opacity",
                          onStatusChange ? "cursor-pointer hover:opacity-80" : "cursor-default"
                        )}
                        onClick={() => onStatusChange?.(step.status)}
                      >
                        {/* Circle indicator */}
                        <div
                          className={cn(
                            "w-10 h-10 rounded-full flex items-center justify-center border-2 transition-colors flex-shrink-0",
                            isCompleted
                              ? "bg-emerald-500 border-emerald-500 text-white"
                              : isCurrent
                                ? "bg-white border-emerald-500 text-emerald-600 ring-4 ring-emerald-50"
                                : "bg-white border-slate-200 text-slate-300"
                          )}
                        >
                          {isCompleted ? (
                            <CheckCircle2 className="h-5 w-5" />
                          ) : isCurrent ? (
                            <CircleDot className="h-4 w-4" />
                          ) : (
                            <Circle className="h-4 w-4" />
                          )}
                        </div>

                        {/* Label */}
                        <span
                          className={cn(
                            "text-[11px] font-medium text-center leading-tight max-w-[72px]",
                            isCompleted ? "text-emerald-700" : isCurrent ? "text-cb-navy" : "text-slate-400"
                          )}
                        >
                          {step.shortLabel}
                        </span>
                      </div>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="max-w-[200px] text-center">
                      <p className="text-xs font-semibold">{step.label}</p>
                      {historyEntry ? (
                        <>
                          <p className="text-[10px] text-slate-400 mt-0.5">{formatDate(historyEntry.created_at)}</p>
                          {historyEntry.changed_by_role && (
                            <p className="text-[10px] text-slate-400">by {historyEntry.changed_by_role}</p>
                          )}
                          {historyEntry.note && (
                            <p className="text-[10px] text-slate-500 mt-1">{historyEntry.note}</p>
                          )}
                        </>
                      ) : (
                        <p className="text-[10px] text-slate-400 mt-0.5">Not yet reached</p>
                      )}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

// ─── Compact Badge (used on dashboard cards) ──────────────────────────────────

interface LoanPipelineBadgeProps {
  currentStatus: LoanStatus;
  className?: string;
}

// A dot + sentence-case label. The dot carries the meaning: amber = waiting on
// the client, mint = funded, red = declined, navy = moving, grey = not started.
const STATUS_CONFIG: Record<LoanStatus, { label: string; dot: string }> = {
  created: { label: "Created", dot: "bg-slate-300" },
  onboarding: { label: "Onboarding", dot: "bg-cb-navy" },
  documents_requested: { label: "Docs requested", dot: "bg-amber-500" },
  documents_received: { label: "Docs received", dot: "bg-cb-navy" },
  under_review: { label: "Under review", dot: "bg-cb-navy" },
  lender_matched: { label: "Lender matched", dot: "bg-cb-navy" },
  consulting_program: { label: "Consulting program", dot: "bg-cb-navy" },
  funded: { label: "Funded", dot: "bg-cb-mint" },
  declined: { label: "Declined", dot: "bg-red-500" },
};

export function LoanPipelineBadge({ currentStatus, className }: LoanPipelineBadgeProps) {
  const config = STATUS_CONFIG[currentStatus] ?? STATUS_CONFIG["created"];
  const stepIndex = getStepIndex(currentStatus);
  const totalSteps = PIPELINE_STEPS.length - 1;

  return (
    <div className={cn("flex items-center gap-2 text-xs", className)}>
      <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
        <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", config.dot)} />
        {config.label}
      </span>
      {currentStatus !== "declined" && (
        <span className="tabular-nums text-slate-400">
          Step {stepIndex + 1}/{totalSteps + 1}
        </span>
      )}
    </div>
  );
}

// ─── Vertical rail (client portal sidebar) ────────────────────────────────────
//
// The horizontal LoanPipelineFull needs the full width of a page to breathe —
// eight labels across a 320px rail collapse into unreadable stubs. This is the
// same data as a vertical list, where a narrow column is the natural shape and
// each step gets a full line for its label and date.
//
// Read-only by construction: there is no onStatusChange. Clients have no
// pipeline write access, and the rail is the one place a client sees this.

interface LoanPipelineRailProps {
  currentStatus: LoanStatus;
  history: PipelineStatusEntry[];
  className?: string;
}

export function LoanPipelineRail({ currentStatus, history, className }: LoanPipelineRailProps) {
  // Same filtering as the client-facing horizontal bar: created/onboarding are
  // behind them by the time they can log in, and consulting only exists for the
  // clients actually in it.
  const inConsulting =
    currentStatus === "consulting_program" ||
    history.some((h) => h.status === "consulting_program");

  const steps = PIPELINE_STEPS.filter(
    (s) =>
      s.status !== "created" &&
      s.status !== "onboarding" &&
      (s.status !== "consulting_program" || inConsulting)
  );

  const isDeclined = currentStatus === DECLINED_STATUS;
  const currentIndex = isDeclined ? -1 : steps.findIndex((s) => s.status === currentStatus);

  const historyMap = new Map<LoanStatus, PipelineStatusEntry>();
  for (const entry of [...history].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  )) {
    historyMap.set(entry.status as LoanStatus, entry);
  }

  if (isDeclined) {
    return (
      <div className={cn("rounded-2xl border border-red-200 bg-red-50 p-4", className)}>
        <p className="text-sm font-bold text-red-700">Application declined</p>
        {historyMap.get(DECLINED_STATUS) && (
          <p className="mt-1 text-xs text-red-500">
            {formatDate(historyMap.get(DECLINED_STATUS)!.created_at)}
          </p>
        )}
      </div>
    );
  }

  return (
    <ol className={cn("relative space-y-0", className)}>
      {steps.map((step, i) => {
        const done = currentIndex >= 0 && i < currentIndex;
        const active = i === currentIndex;
        const entry = historyMap.get(step.status);
        const isLast = i === steps.length - 1;

        return (
          <li key={step.status} className="relative flex gap-3 pb-4 last:pb-0">
            {/* Connector, drawn behind the dot and stopped on the last row so
                the line never dangles past the final step. */}
            {!isLast && (
              <span
                aria-hidden
                className={cn(
                  "absolute left-[7px] top-4 w-px",
                  "h-[calc(100%-0.5rem)]",
                  done ? "bg-cb-mint" : "bg-black/10"
                )}
              />
            )}

            <span
              className={cn(
                "relative mt-1 h-[15px] w-[15px] shrink-0 rounded-full border-2 transition-colors",
                done
                  ? "border-cb-mint bg-cb-mint"
                  : active
                    ? "border-cb-mint bg-white ring-4 ring-cb-mint/20"
                    : "border-black/15 bg-white"
              )}
            >
              {done && <CheckCircle2 className="h-full w-full text-white" strokeWidth={3} />}
            </span>

            <div className="min-w-0 flex-1 -mt-0.5">
              <p
                className={cn(
                  "text-sm leading-tight",
                  active
                    ? "font-bold text-cb-ink"
                    : done
                      ? "font-medium text-cb-ink/70"
                      : "font-medium text-cb-ink/35"
                )}
              >
                {step.label}
              </p>
              {entry && (
                <p className="mt-0.5 text-[11px] text-cb-ink/40">
                  {formatDate(entry.created_at)}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
