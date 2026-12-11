"use client";

/**
 * The Ready bucket's card.
 *
 * Ready is the only bucket an underwriter acts on rather than looks up, so it
 * keeps a card while the archives became rows. It is roughly 200px tall against
 * the ~450px it used to be: the old card spent most of its height on an email
 * address and a decorative blur.
 *
 * Company name leads. UW identifies files by business, not by owner.
 */

import { ChevronRight } from "lucide-react";
import { LoanPipelineBadge } from "@/components/loan-pipeline-status";
import { DocCount, AgeCell, LendersWaiting, formatCurrency } from "./lead-display";
import { GroupPicker } from "./group-picker";
import type { GroupableLead, MembershipMode } from "@/lib/lead-groups";
import type { GroupWithMembers } from "./group-chip-rail";

export function ReadyCard({
  lead,
  href,
  onOpen,
  groups,
  currentUserId,
  onMembershipChange,
}: {
  lead: GroupableLead;
  href: string;
  onOpen: (href: string) => void;
  groups: GroupWithMembers[];
  currentUserId: string | null;
  onMembershipChange: (groupId: string, clientVaultId: string, mode: MembershipMode | null) => void;
}) {
  return (
    <div
      role="link"
      tabIndex={0}
      onClick={() => onOpen(href)}
      onKeyDown={e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(href);
        }
      }}
      className="group flex cursor-pointer flex-col gap-4 rounded-xl border border-slate-200 bg-white p-5 transition-colors hover:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-cb-navy"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-base font-semibold leading-tight text-cb-navy group-hover:underline">
            {lead.company_name}
          </h3>
          <p className="mt-0.5 truncate text-sm text-slate-600">{lead.client_name}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <GroupPicker
            lead={lead}
            groups={groups}
            currentUserId={currentUserId}
            onChanged={onMembershipChange}
          />
          <span className="flex h-8 w-8 items-center justify-center text-slate-400 transition-colors group-hover:text-cb-navy">
            <ChevronRight className="h-4 w-4" aria-hidden />
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {lead.pipeline_status && <LoanPipelineBadge currentStatus={lead.pipeline_status} />}
        <AgeCell days={lead.age_days} />
        <LendersWaiting count={lead.lenders_waiting ?? 0} days={lead.lender_wait_days ?? 0} />
      </div>

      <div className="flex items-end justify-between gap-3 border-t border-slate-100 pt-3">
        <div className="min-w-0">
          <p className="text-xs text-slate-500">Capital requested</p>
          <p className="text-xl font-semibold tabular-nums text-cb-navy">
            {formatCurrency(lead.capital_requested)}
          </p>
          <p className="mt-0.5 truncate text-xs text-slate-500">{lead.advisor_name}</p>
        </div>
        <DocCount
          approved={lead.docs_approved}
          total={lead.docs_total}
          awaiting={lead.docs_awaiting_review}
          className="pb-1"
        />
      </div>
    </div>
  );
}
