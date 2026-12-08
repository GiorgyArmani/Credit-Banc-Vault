// src/lib/notifications/lender-pipeline.ts
//
// Shared admin notifier for the post-admin-review lender lifecycle. Fired when
// a single lender assignment changes pipeline status:
//   • 'submitted'          — UW pushed the file out to the lender.
//   • 'approved_by_lender' — the lender approved the submission.
//   • 'declined_by_lender' — the lender declined the submission.
//
// Fans out to admins via in-app notifications + a single email, and posts into
// the deal's Slack channel if one exists. Every channel is best-effort: a
// failure in one never blocks the others, and nothing thrown here should ever
// fail the status transition that triggered it — callers run this fire-and-forget.
//
// Server-only (uses the service-role key). Not a "use server" action — it is
// called from API route handlers, not the client.

import { createClient } from '@supabase/supabase-js';
import { send_lender_pipeline_notification, type LenderPipelineEvent } from '@/lib/email';
import { slackPostMessage, slackUploadFiles, getApproverUserIds, resolveAdvisorSlackId, formatMentions } from '@/lib/slack-api';
import { claimUnpostedLenderAttachments, releaseLenderAttachments } from '@/lib/lender-attachments';

const supabase_admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
);

const EVENT_COPY: Record<LenderPipelineEvent, { title: (lender: string) => string; slack: (lender: string, company?: string) => string }> = {
  submitted: {
    title: (lender) => `Submitted to ${lender}`,
    slack: (lender, company) =>
      `📤 The file${company ? ` for ${company}` : ''} has been submitted to *${lender}* — awaiting the lender's decision.`,
  },
  approved_by_lender: {
    title: (lender) => `${lender} approved the submission`,
    slack: (lender, company) =>
      `✅ *${lender}* has *approved* the submission${company ? ` for ${company}` : ''}.`,
  },
  declined_by_lender: {
    title: (lender) => `${lender} declined the submission`,
    slack: (lender, company) =>
      `❌ *${lender}* has *declined* the submission${company ? ` for ${company}` : ''}.`,
  },
};

/**
 * Copy for a RE-submission: the file going back out to a lender that already
 * gave a verdict, usually carrying the extra documents or corrections that
 * lender asked for. Kept out of EVENT_COPY because it is not a pipeline status
 * of its own — the row lands back on 'submitted' either way.
 */
function resubmitSlackCopy(lender: string, company?: string): string {
  return `🔁 The file${company ? ` for ${company}` : ''} has been *re-submitted* to *${lender}* — awaiting a fresh decision.`;
}

// The note UW typed into the "Lender response" panel, labelled by verdict. Same
// wording as note_label() in components/lender/lender-response-panel.tsx so the
// Slack post and the UI call the same field the same thing.
//
// 'submitted' is deliberately absent. A response note on an outbound submission
// is ALWAYS stale — nothing has come back from the lender this round yet, and
// the only way the column is populated at that moment is a re-submission after
// a previous verdict. Republishing last round's decline reasons under "awaiting
// the lender's decision" read as though the lender had just said it again.
const NOTE_LABEL: Record<'approved_by_lender' | 'declined_by_lender', string> = {
  approved_by_lender: 'Offer / stips / requested documents',
  declined_by_lender: 'Decline reasons',
};

/** The events whose Slack post carries the recorded lender response. */
function isVerdict(event: LenderPipelineEvent): event is 'approved_by_lender' | 'declined_by_lender' {
  return event === 'approved_by_lender' || event === 'declined_by_lender';
}

// The note column caps at 5000 chars; clip well below that so one verbose
// decline can't bury the channel.
const NOTE_MAX = 1200;

/**
 * Renders the lender-response note as a Slack blockquote. Returns '' when there
 * is no note, so callers can concatenate it unconditionally.
 */
function formatNoteBlock(label: string, notes: string | null | undefined): string {
  const body = (notes ?? '').trim();
  if (!body) return '';
  const clipped = body.length > NOTE_MAX ? `${body.slice(0, NOTE_MAX)}…` : body;
  const quoted = clipped
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
  return `\n*${label}:*\n${quoted}`;
}

/**
 * Posts `text` into the deal channel WITH the lender-response screenshots UW has
 * pinned to this assignment but not yet sent — the decline notice, the approval
 * email, the offer terms. Text and images land as one Slack post, so the
 * evidence sits under the words it evidences instead of arriving as a second
 * naked message.
 *
 * Attachments are claimed atomically (see claimUnpostedLenderAttachments), so a
 * screenshot reaches the channel exactly once no matter how many response posts
 * follow it. If Slack refuses the upload the claim is handed back and the text
 * still goes out on its own — a failed image must never cost the channel the
 * decline reasons.
 *
 * Returns how many images rode along and whether the post landed. Never throws.
 */
async function postResponseWithAttachments(
  channel_id: string,
  assignment_id: string,
  text: string
): Promise<{ attachments: number; posted: boolean }> {
  let claimed: Awaited<ReturnType<typeof claimUnpostedLenderAttachments>> = [];
  try {
    claimed = await claimUnpostedLenderAttachments(assignment_id);
  } catch (err) {
    console.error('postResponseWithAttachments claim error (posting text only):', err);
  }

  if (claimed.length === 0) {
    return { attachments: 0, posted: await slackPostMessage(channel_id, text) };
  }

  try {
    await slackUploadFiles({
      channelId: channel_id,
      files: claimed.map((a) => ({ filename: a.file_name, bytes: a.bytes, title: a.file_name })),
      comment: text,
    });
    return { attachments: claimed.length, posted: true };
  } catch (err) {
    console.error('postResponseWithAttachments upload failed (falling back to text):', err);
    await releaseLenderAttachments(claimed.map((a) => a.id));
    return { attachments: 0, posted: await slackPostMessage(channel_id, text) };
  }
}

interface AssignmentRow {
  id: string;
  client_id: string;
  lender_name: string;
  specialty: string | null;
  /**
   * UW's typed note for this lender, if it already exists when the status
   * flips. Included in the Slack post so the channel gets the decline reasons /
   * offer terms in the same message as the verdict — not just the verdict.
   */
  response_notes?: string | null;
}

/**
 * Notify admins (in-app + email + Slack) of a lender pipeline event for one
 * assignment. Best-effort throughout; returns { notified, emailed } for logging.
 */
export async function notifyAdminsOfLenderPipelineEvent(
  assignment: AssignmentRow,
  event: LenderPipelineEvent,
  options?: {
    /**
     * True when this 'submitted' event is the file going BACK to a lender that
     * already responded once. Changes the Slack copy and the in-app title so a
     * reader can tell a second attempt from a first.
     */
    resubmission?: boolean;
    /** What UW changed for this round — the one thing worth reading. */
    resubmit_note?: string | null;
  }
): Promise<{ notified: number; emailed: number }> {
  const { client_id, lender_name, specialty } = assignment;
  if (!client_id) return { notified: 0, emailed: 0 };

  const is_resubmission = event === 'submitted' && options?.resubmission === true;

  let admin_users: { id: string; email: string }[] = [];
  let client_name = 'a client';
  let company_name: string | undefined;
  let slack_channel_id: string | null = null;
  let advisor_email: string | null = null;

  try {
    const [{ data: admins }, { data: client_row }] = await Promise.all([
      supabase_admin.from('users').select('id, email').eq('role', 'admin'),
      supabase_admin
        .from('client_data_vault')
        .select('client_name, company_name, slack_channel_id, advisors!client_data_vault_advisor_id_fkey(email)')
        .eq('id', client_id)
        .maybeSingle(),
    ]);

    admin_users = (admins ?? []) as { id: string; email: string }[];
    client_name = client_row?.client_name || client_row?.company_name || 'a client';
    company_name = client_row?.company_name ?? undefined;
    slack_channel_id = (client_row as any)?.slack_channel_id ?? null;
    const adv: any = Array.isArray((client_row as any)?.advisors)
      ? (client_row as any).advisors[0]
      : (client_row as any)?.advisors;
    advisor_email = adv?.email ?? null;
  } catch (err) {
    console.error('notifyAdminsOfLenderPipelineEvent: failed to load admins/client:', err);
    return { notified: 0, emailed: 0 };
  }

  const copy = EVENT_COPY[event];
  const lender_label = `${lender_name}${specialty ? ` (${specialty})` : ''}`;

  // ── In-app: one row per admin (service role → bypasses RLS). ──────────────
  let notified = 0;
  try {
    if (admin_users.length > 0) {
      const rows = admin_users.map((u) => ({
        user_id: u.id,
        client_id,
        title: is_resubmission ? `Re-submitted to ${lender_name}` : copy.title(lender_name),
        message: `${lender_label} — ${client_name}`,
        is_read: false,
      }));
      const { error: insert_err } = await supabase_admin.from('in_app_notifications').insert(rows);
      if (insert_err) {
        console.error('notifyAdminsOfLenderPipelineEvent in-app insert error:', insert_err);
      } else {
        notified = admin_users.length;
      }
    }
  } catch (err) {
    console.error('notifyAdminsOfLenderPipelineEvent in-app exception:', err);
  }

  // ── Email: one message to all admins at once. ─────────────────────────────
  let emailed = 0;
  try {
    const admin_emails = admin_users
      .map((u) => u.email)
      .filter((e): e is string => !!e && e.includes('@'));

    if (admin_emails.length > 0) {
      const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://vault.creditbanc.io';
      // A re-submission reuses the 'submitted' template on purpose: the fact an
      // admin needs from the email is that the file is out and awaiting a
      // decision, which is identical either way. Slack is where the second
      // attempt is distinguished, because that is where the team works it.
      await send_lender_pipeline_notification({
        admin_emails,
        event,
        client_name,
        company_name,
        lender_name,
        specialty,
        client_profile_url: `${baseUrl}/admin/clients/${client_id}`,
      });
      emailed = admin_emails.length;
    }
  } catch (err) {
    console.error('notifyAdminsOfLenderPipelineEvent email error (non-fatal):', err);
  }

  // ── Slack: post into the deal channel (if one exists). ────────────────────
  try {
    if (slack_channel_id) {
      // No vault link on these posts. A file goes out to several lenders at
      // once, so the verdict posts stack up and every one repeating the same
      // client URL spammed the channel. The link now rides only on the
      // note-recorded follow-up (decline reasons / offer + stips) below --
      // the post someone actually opens the file from.
      const mentions = formatMentions([...getApproverUserIds(), resolveAdvisorSlackId(advisor_email)]);

      const headline = is_resubmission
        ? resubmitSlackCopy(lender_label, company_name)
        : copy.slack(lender_label, company_name);

      // Only a verdict carries the recorded lender response. A re-submission
      // carries what UW changed instead — the previous round's response is
      // history by then, and repeating it here is the bug this replaced.
      const note_block = is_resubmission
        ? formatNoteBlock('What changed this round', options?.resubmit_note)
        : isVerdict(event)
          ? formatNoteBlock(NOTE_LABEL[event], assignment.response_notes)
          : '';

      const body = `${mentions ? mentions + ' ' : ''}${headline}${note_block}`;
      // Only a verdict post carries the screenshots. A submission/re-submission
      // announces the file going OUT — nothing has come back to evidence yet,
      // and pinning last round's decline notice under it would read as though
      // the lender had answered again.
      if (isVerdict(event)) {
        await postResponseWithAttachments(slack_channel_id, assignment.id, body);
      } else {
        await slackPostMessage(slack_channel_id, body);
      }
    }
  } catch (err) {
    console.error('notifyAdminsOfLenderPipelineEvent Slack error (non-fatal):', err);
  }

  return { notified, emailed };
}

/**
 * Slack follow-up for a note typed AFTER the status was already flipped — the
 * normal UW order of operations (mark declined, then expand the panel and type
 * why). Without this the channel would only ever see the bare verdict, since
 * notifyAdminsOfLenderPipelineEvent fires before the note exists.
 *
 * Deliberately quiet: no @-mentions (the verdict post already pinged everyone),
 * and callers only invoke it the FIRST time a note is recorded, so later typo
 * fixes don't re-post. Best-effort — never throws.
 */
export async function notifyLenderResponseNoteRecorded(
  assignment_id: string,
  notes: string
): Promise<void> {
  const body = (notes ?? '').trim();
  if (!body) return;

  try {
    const { data: assignment } = await supabase_admin
      .from('client_lender_assignments')
      .select('client_id, lender_name, specialty, status')
      .eq('id', assignment_id)
      .maybeSingle();

    const status = (assignment as any)?.status as LenderPipelineEvent | undefined;
    const client_id = (assignment as any)?.client_id as string | undefined;
    // Only lender verdicts are worth announcing; a note on a still-awaiting
    // row is UW scratch work.
    if (!client_id || (status !== 'approved_by_lender' && status !== 'declined_by_lender')) return;

    const { data: client_row } = await supabase_admin
      .from('client_data_vault')
      .select('company_name, slack_channel_id')
      .eq('id', client_id)
      .maybeSingle();

    const channel_id = (client_row as any)?.slack_channel_id as string | null;
    if (!channel_id) return;

    const company_name = (client_row as any)?.company_name as string | undefined;
    const lender_label = `${(assignment as any).lender_name}${
      (assignment as any).specialty ? ` (${(assignment as any).specialty})` : ''
    }`;
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://vault.creditbanc.io';
    const headline =
      status === 'declined_by_lender'
        ? `📝 Decline reasons recorded for *${lender_label}*${company_name ? ` — ${company_name}` : ''}.`
        : `📝 Offer / stips recorded for *${lender_label}*${company_name ? ` — ${company_name}` : ''}.`;

    await postResponseWithAttachments(
      channel_id,
      assignment_id,
      `${headline}${formatNoteBlock(NOTE_LABEL[status], body)}\n${baseUrl}/admin/clients/${client_id}`
    );
  } catch (err) {
    console.error('notifyLenderResponseNoteRecorded error (non-fatal):', err);
  }
}

/**
 * Re-posts the CURRENT lender response note into the deal channel as a revision —
 * the lender sent a new offer (we asked for better terms, or they changed their
 * mind), so the one already in Slack is stale.
 *
 * The automatic note post fires only the FIRST time a note is recorded, so edits
 * never reach the channel on their own. That suppression is right for typo fixes
 * and wrong for a revised offer — this is the explicit, button-driven way past it.
 * Any screenshots not yet posted ride along (same once-only claim as every other
 * post), so the new offer email lands under the new terms.
 *
 * Called from a UW-triggered route, so it reports back rather than swallowing:
 * `reason` is what to tell the person who pressed the button.
 */
export async function sendRevisedLenderResponseToSlack(
  assignment_id: string
): Promise<{ ok: boolean; reason?: string; attachments_sent?: number }> {
  try {
    const { data: assignment } = await supabase_admin
      .from('client_lender_assignments')
      .select('client_id, lender_name, specialty, status, response_notes')
      .eq('id', assignment_id)
      .maybeSingle<{
        client_id: string | null;
        lender_name: string | null;
        specialty: string | null;
        status: string | null;
        response_notes: string | null;
      }>();

    const client_id = assignment?.client_id;
    if (!client_id) return { ok: false, reason: 'Assignment not found.' };

    const status = assignment.status;
    if (status !== 'approved_by_lender' && status !== 'declined_by_lender') {
      return { ok: false, reason: 'Record the lender’s verdict before sending a revision.' };
    }

    const notes = (assignment.response_notes ?? '').trim();
    if (!notes) return { ok: false, reason: 'Type the revised offer in the note first.' };

    const { data: client_row } = await supabase_admin
      .from('client_data_vault')
      .select('company_name, slack_channel_id')
      .eq('id', client_id)
      .maybeSingle<{ company_name: string | null; slack_channel_id: string | null }>();

    const channel_id = client_row?.slack_channel_id ?? null;
    if (!channel_id) return { ok: false, reason: 'This deal has no Slack channel.' };

    const company_name = client_row?.company_name ?? undefined;
    const lender_label = `${assignment.lender_name ?? 'the lender'}${
      assignment.specialty ? ` (${assignment.specialty})` : ''
    }`;
    const headline =
      status === 'declined_by_lender'
        ? `🔄 Updated decline reasons from *${lender_label}*${company_name ? ` — ${company_name}` : ''}.`
        : `🔄 *Revised offer* from *${lender_label}*${company_name ? ` — ${company_name}` : ''}. This replaces the previous offer.`;
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://vault.creditbanc.io';

    const { attachments, posted } = await postResponseWithAttachments(
      channel_id,
      assignment_id,
      `${headline}${formatNoteBlock(NOTE_LABEL[status], notes)}\n${baseUrl}/admin/clients/${client_id}`
    );
    if (!posted) {
      return { ok: false, reason: 'Slack rejected the post — is the bot still in the channel?' };
    }
    return { ok: true, attachments_sent: attachments };
  } catch (err) {
    console.error('sendRevisedLenderResponseToSlack error:', err);
    return { ok: false, reason: 'Slack rejected the post.' };
  }
}

/**
 * Slack-only announcement that the deal FUNDED, posted into the deal channel
 * (when the file has one) AND the company-wide funded-deals channel
 * (SLACK_FUNDED_CHANNEL_ID, when set). The two are independent: most funded
 * files never had a deal channel opened, and gating the funded-deals post on
 * one meant the announcement silently never went out.
 *
 * The funded event was the one hole in the lender lifecycle's Slack coverage:
 * submitted / approved / declined all post, but funding — the outcome the
 * channel exists for — only ever reached GHL, the advisor's inbox, and the
 * pipeline. The channel where the file was actually worked heard nothing.
 *
 * Slack-only on purpose: fundLoanAction already emails the advisor and fires
 * the in-app notification, so routing this through
 * notifyAdminsOfLenderPipelineEvent would double up on both.
 *
 * Best-effort — never throws. Funding must never fail because Slack did.
 */
export async function notifyDealFundedToSlack(
  client_id: string,
  details: {
    lender_name?: string | null;
    amount_funded?: string | null;
    term?: string | null;
    amount_requested?: string | number | null;
    sales_rep?: string | null;
    funding_date?: string | null;
    /** Free text UW typed in the Loan Funded dialog. */
    use_of_proceeds?: string | null;
    file_synopsis?: string | null;
  }
): Promise<void> {
  if (!client_id) return;

  try {
    const { data: client_row } = await supabase_admin
      .from('client_data_vault')
      .select('company_name, client_name, slack_channel_id, advisors!client_data_vault_advisor_id_fkey(email)')
      .eq('id', client_id)
      .maybeSingle();

    const channel_id = (client_row as any)?.slack_channel_id as string | null;
    const funded_channel_id = process.env.SLACK_FUNDED_CHANNEL_ID || null;
    if (!channel_id && !funded_channel_id) return;

    const company_name =
      (client_row as any)?.company_name || (client_row as any)?.client_name || 'this file';
    const adv: any = Array.isArray((client_row as any)?.advisors)
      ? (client_row as any).advisors[0]
      : (client_row as any)?.advisors;
    const mentions = formatMentions([
      ...getApproverUserIds(),
      resolveAdvisorSlackId(adv?.email ?? null),
    ]);

    // Only the figures we actually have. A funded post padded with "—" reads
    // like the deal was recorded with details missing.
    const lines: string[] = [];
    if (details.amount_funded) lines.push(`• Amount funded: *${details.amount_funded}*`);
    if (details.amount_requested) lines.push(`• Originally requested: ${details.amount_requested}`);
    if (details.term) lines.push(`• Term: ${details.term}`);
    if (details.sales_rep) lines.push(`• Sales rep: ${details.sales_rep}`);
    if (details.funding_date) lines.push(`• Funding date: ${details.funding_date}`);

    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://vault.creditbanc.io';
    const headline = details.lender_name
      ? `🎉 *FUNDED* — ${company_name} funded by *${details.lender_name}*.`
      : `🎉 *FUNDED* — ${company_name}.`;

    // The notes UW typed used to reach only GHL and the file — never the channel.
    const notes =
      formatNoteBlock('Use of proceeds', details.use_of_proceeds) +
      formatNoteBlock('File synopsis', details.file_synopsis);

    const body =
      `${headline}${lines.length ? `\n${lines.join('\n')}` : ''}${notes}\n` +
      `${baseUrl}/admin/clients/${client_id}`;

    if (channel_id) {
      await slackPostMessage(channel_id, `${mentions ? mentions + ' ' : ''}${body}`);
    }

    // No @-mentions in the shared channel: it is an announcement feed, and
    // pinging approvers + the advisor on every funding there is noise — the
    // deal channel above is where they get tagged.
    if (funded_channel_id) {
      const ok = await slackPostMessage(funded_channel_id, body);
      if (!ok) {
        console.error(
          `notifyDealFundedToSlack: post dropped — SLACK_FUNDED_CHANNEL_ID=${funded_channel_id} was rejected. ` +
            `channel_not_found normally means the channel is private and the bot was never invited, ` +
            `the channel was archived, or the id belongs to a different workspace in the Grid.`
        );
      }
    }
  } catch (err) {
    console.error('notifyDealFundedToSlack error (non-fatal):', err);
  }
}

/**
 * Sends the screenshots UW has added to a lender assignment but not yet posted
 * into the deal's Slack channel, on their own, as one post.
 *
 * This is the after-the-fact path. The common order — flip the verdict, type the
 * note, hit save — already carries the screenshots out with the note post, so
 * nothing here fires. But evidence often arrives later (the lender emails the
 * approval an hour after the phone call), and without an explicit send those
 * images would sit in the vault forever: the note post only fires the FIRST time
 * a note is recorded, and the verdict already went out.
 *
 * Called from a UW-triggered route, so it reports back rather than swallowing:
 * `reason` is what to tell the person who pressed the button.
 */
export async function sendLenderAttachmentsToSlack(
  assignment_id: string,
  options?: {
    /**
     * Auto-flushes pass true: a screenshot on a row still awaiting the lender is
     * UW scratch work, exactly as a note on one is, and the channel does not want
     * it. An explicit button press is not gated — a person asking for it has a
     * reason the status column doesn't know about.
     */
    only_after_verdict?: boolean;
  }
): Promise<{ sent: number; reason?: string }> {
  try {
    const { data: assignment } = await supabase_admin
      .from('client_lender_assignments')
      .select('client_id, lender_name, specialty, status')
      .eq('id', assignment_id)
      .maybeSingle<{
        client_id: string | null;
        lender_name: string | null;
        specialty: string | null;
        status: string | null;
      }>();

    const client_id = assignment?.client_id;
    if (!client_id) return { sent: 0, reason: 'Assignment not found.' };

    if (
      options?.only_after_verdict &&
      assignment.status !== 'approved_by_lender' &&
      assignment.status !== 'declined_by_lender'
    ) {
      return { sent: 0, reason: 'Lender has not responded yet.' };
    }

    const { data: client_row } = await supabase_admin
      .from('client_data_vault')
      .select('company_name, slack_channel_id')
      .eq('id', client_id)
      .maybeSingle<{ company_name: string | null; slack_channel_id: string | null }>();

    const channel_id = client_row?.slack_channel_id ?? null;
    if (!channel_id) return { sent: 0, reason: 'This deal has no Slack channel.' };

    const company_name = client_row?.company_name ?? undefined;
    const lender_label = `${assignment.lender_name ?? 'the lender'}${
      assignment.specialty ? ` (${assignment.specialty})` : ''
    }`;
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://vault.creditbanc.io';
    const headline = `📎 Lender response evidence for *${lender_label}*${
      company_name ? ` — ${company_name}` : ''
    }.`;

    // Deliberately reuses the same once-only claim the automatic posts use, so a
    // button press cannot duplicate what the note post already sent.
    const sent = await postAttachmentsOnly(
      channel_id,
      assignment_id,
      `${headline}
${baseUrl}/admin/clients/${client_id}`
    );
    if (sent === 0) return { sent: 0, reason: 'Nothing new to send — these are already in Slack.' };
    return { sent };
  } catch (err) {
    console.error('sendLenderAttachmentsToSlack error:', err);
    return { sent: 0, reason: 'Slack rejected the upload.' };
  }
}

/**
 * Like {@link postResponseWithAttachments} but posts NOTHING when there are no
 * images to send — the caption exists to introduce the screenshots, so on its
 * own it would be a message about an empty attachment.
 */
async function postAttachmentsOnly(
  channel_id: string,
  assignment_id: string,
  caption: string
): Promise<number> {
  const claimed = await claimUnpostedLenderAttachments(assignment_id);
  if (claimed.length === 0) return 0;
  try {
    await slackUploadFiles({
      channelId: channel_id,
      files: claimed.map((a) => ({ filename: a.file_name, bytes: a.bytes, title: a.file_name })),
      comment: caption,
    });
    return claimed.length;
  } catch (err) {
    console.error('postAttachmentsOnly upload failed:', err);
    await releaseLenderAttachments(claimed.map((a) => a.id));
    throw err;
  }
}
