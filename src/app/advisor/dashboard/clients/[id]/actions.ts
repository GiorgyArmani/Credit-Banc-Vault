"use server";

import { assertNotReadOnly } from "@/lib/read-only-accounts";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { revalidatePath } from "next/cache";
import { ghlAddTags, ghlRemoveTags, ghlUpdateContact } from "@/lib/ghl-api";
import { formatPhoneUS, isValidUsPhone, toE164 } from "@/lib/phone";
import { syncUnifiedClientData } from "@/lib/user-management";
import { updateLoanStatus } from "@/app/actions/pipeline";
import { ghlSyncDocument } from "@/lib/ghl-document-sync";
import { isClientScopedDoc } from "@/lib/document-scope";
import { LENDER_DOCUMENTATION_DOC_CODE } from "@/lib/document-groups";
import { isRetiredDoc } from "@/lib/document-packages-shared";
import { getActiveDeal, getOrCreateActiveDeal, isDealFunded } from "@/lib/funding-deals";
import { resolveCatchAllAdvisor } from "@/lib/catch-all-advisor";
import { send_file_reassignment_notification } from "@/lib/email";
import { resolvePartnerByName } from "@/lib/referral-partners";
import { partnerAssignedCustomFields } from "@/lib/referral-partner-attribution";
import { leadSourceGhlFields, parseLeadSource } from "@/lib/lead-source";
import { markLabelAsManual } from "@/lib/group-assignment";
import { canEditClientProfile } from "@/lib/auth/profile-edit-access";
import { assertActorMayWorkClient } from "@/lib/client-access";
import { isSubmissionLocked, notifyUwTeamOfDocRequest } from "@/lib/submission-lock";
import { loadClientOwners, saveClientOwners, maskOwner, resolveOwner1Address, legacyOwnerDrafts } from "@/lib/owners";
import type { OwnerInput, Owner1Input } from "@/lib/owners";
import { ptlSwitch, startPtlFlow, PTL_MIXED_NOTE } from "@/lib/ptl-flow";

/**
 * Owner OR follower check. Admin flow isn't covered here (advisor-persona actions).
 * Returns true if advisorId owns or follows the given client.
 */
async function hasClientAccess(
    supabase: any,
    advisorId: string,
    clientVaultId: string,
    ownerAdvisorId: string | null
): Promise<boolean> {
    // Admins bypass owner/follower gate so they can take advisor-side actions
    // on any client from the unified admin client view.
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
        const { data: userRow } = await supabase
            .from("users")
            .select("role")
            .eq("id", user.id)
            .maybeSingle();
        if (userRow?.role === "admin") return true;
    }

    if (ownerAdvisorId && ownerAdvisorId === advisorId) return true;
    const { data: follower } = await supabase
        .from("client_followers")
        .select("id")
        .eq("client_vault_id", clientVaultId)
        .eq("advisor_id", advisorId)
        .maybeSingle();
    return !!follower;
}

/** Profile edits: admin + underwriting on any client; advisors must own or follow. */
async function assertCanEditProfile(supabase: any, userId: string, clientVaultId: string, ownerAdvisorId: string | null) {
    const [{ data: userRow }, { data: advisorRow }] = await Promise.all([
        supabase.from("users").select("role").eq("id", userId).maybeSingle(),
        supabase.from("advisors").select("id").eq("user_id", userId).maybeSingle(),
    ]);
    const advisorId: string | null = advisorRow?.id ?? null;
    let isFollower = false;
    if (advisorId) {
        const { data: follower } = await supabase
            .from("client_followers")
            .select("id")
            .eq("client_vault_id", clientVaultId)
            .eq("advisor_id", advisorId)
            .maybeSingle();
        isFollower = !!follower;
    }
    if (!canEditClientProfile({ role: userRow?.role, advisorId, ownerAdvisorId, isFollower })) {
        throw new Error("Access denied: You do not have access to this client");
    }
}

/**
 * addManualFundingApplication
 * 
 * Allows an advisor to manually upload a signed funding application (contract)
 * for a client. 
 */
export async function addManualFundingApplication(clientId: string, formData: FormData, businessProfileId?: string | null) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();

        // 1. Get authenticated advisor
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) {
            throw new Error("Unauthorized");
        }

        const file = formData.get("file") as File;
        if (!file) {
            throw new Error("No file provided");
        }

        // Server actions are public endpoints: without this a client could
        // mark their own contract signed by uploading any file.
        await assertActorMayWorkClient(createAdminClient(), advisorUser.id, clientId, businessProfileId);

        // 2. Verify client and get user_id
        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("user_id, ghl_contact_id, advisor_id")
            .eq("id", clientId)
            .single();

        if (clientError || !client) {
            throw new Error("Client not found");
        }

        // 3. Upload to storage
        const supabaseAdmin = createAdminClient();
        const fileName = `${Date.now()}_funding_application.pdf`;
        const storagePath = `${client.user_id}/${fileName}`;

        const { error: uploadError } = await supabaseAdmin.storage
            .from("user-documents")
            .upload(storagePath, file);

        if (uploadError) {
            throw new Error(`Upload failed: ${uploadError.message}`);
        }

        // The funding application is per-deal — scope to the active
        // business so it shows up only on that tab. Fall back to the
        // primary business when no active tab was passed.
        const { data: primary } = await supabaseAdmin
            .from("business_profiles")
            .select("id")
            .eq("client_vault_id", clientId)
            .eq("is_primary", true)
            .maybeSingle();
        const resolvedBusinessProfileId = businessProfileId ?? primary?.id ?? null;

        // 4. Create user_documents record
        const { data: doc, error: docError } = await supabaseAdmin
            .from("user_documents")
            .insert({
                user_id: client.user_id,
                name: file.name || "funding_application.pdf",
                size: file.size,
                type: file.type || "application/pdf",
                storage_path: storagePath,
                category: "funding_application",
                doc_code: "funding_application",
                business_profile_id: resolvedBusinessProfileId,
                status: "verified"
            })
            .select()
            .single();

        if (docError) {
            // Cleanup storage if DB fails
            await supabaseAdmin.storage.from("user-documents").remove([storagePath]);
            throw new Error(`Database error: ${docError.message}`);
        }

        // 5. Update client_data_vault
        const { error: vaultUpdateError } = await supabaseAdmin
            .from("client_data_vault")
            .update({
                contract_completed: true,
                contract_completed_at: new Date().toISOString()
            })
            .eq("id", clientId);

        if (vaultUpdateError) {
            console.error("Vault update error:", vaultUpdateError);
        }

        // 6. Update pipeline status
        await updateLoanStatus(clientId, "documents_received", "Funding application uploaded manually by advisor");

        // 7. Sync to GHL
        try {
            await ghlSyncDocument(supabaseAdmin, doc.id, client.user_id, "funding_application");
        } catch (ghlError) {
            console.error("GHL Sync Error (non-fatal):", ghlError);
        }

        revalidatePath(`/advisor/dashboard/clients/${clientId}`);
        revalidatePath(`/advisor/dashboard/clients`);

        return { success: true };
    } catch (error: any) {
        console.error("Exception in addManualFundingApplication:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}
/**
 * requestNewDocument
 * 
 * Allows an advisor to request a new document from a client.
 * Updates the database and syncs the request tag to GoHighLevel.
 */
/**
 * requestDocuments
 *
 * Opens one or more document slots on a client's vault, and — by default —
 * asks the client for them.
 *
 * `notifyClient: false` opens the slot SILENTLY. That is the case where staff
 * already hold the document (the client emailed it, or it came from a lender)
 * and just need somewhere to file it before the packet goes out. Chasing the
 * client for a document sitting in your inbox is the one thing that must not
 * happen, so silent mode skips every outbound path:
 *
 *   • GHL request tags     — the trigger for the doc-chase SMS/email automation
 *   • the MyScoreIQ email  — sent straight to the client
 *   • submissions.status   — leaving a locked vault locked also keeps the
 *                            outstanding-docs reminder cron off the file
 *   • the pipeline move to `documents_requested` — nothing was requested, and
 *                            on a file about to go to lenders it reads as a
 *                            step backwards
 *
 * What silent mode still does: create the request row, so the category renders
 * and can hold a file. That is all. It deliberately does NOT clear the
 * category's approval the way a real re-request does — see 5a.
 */
export async function requestDocuments(
    clientId: string,
    documentIds: string[],
    businessProfileId?: string | null,
    statementMonths?: number | null,
    options?: { notifyClient?: boolean }
) {
    await assertNotReadOnly();
    const notify_client = options?.notifyClient !== false;
    try {
        if (!documentIds || documentIds.length === 0) {
            throw new Error("No documents selected");
        }

        const supabase = await createClient();

        // 1. Get authenticated advisor
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) {
            throw new Error("Unauthorized");
        }
        await assertActorMayWorkClient(createAdminClient(), advisorUser.id, clientId, businessProfileId);

        // 2. Verify advisor ownership and get client user_id + ghl_contact_id
        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("user_id, ghl_contact_id, client_email, client_name, company_name, advisor_id")
            .eq("id", clientId)
            .single();

        if (clientError || !client) {
            console.error("Client fetch error or unauthorized:", clientError);
            throw new Error("Client not found or access denied");
        }

        // 3. Get document details for GHL tagging
        const { data: docDefs, error: docsError } = await supabase
            .from("required_documents")
            .select("*") // "*" so retired_at is read once migration 20261202 is applied
            .in("id", documentIds);

        if (docsError || !docDefs || docDefs.length === 0) {
            throw new Error("Selected document types not found");
        }

        const retired = (docDefs as { code: string; label?: string | null; retired_at?: string | null }[]).filter(
            (d) => isRetiredDoc(d)
        );
        if (retired.length > 0) {
            throw new Error(
                `${retired.map((d) => d.label ?? d.code).join(", ")} ${retired.length === 1 ? "has" : "have"} been removed and can't be requested any more — refresh the page`
            );
        }

        // Lender Documentation is what LENDERS send us — it is never asked of
        // the client, and a request row for it would make it a "missing"
        // requirement that blocks docs-approved and vault_completed.
        if (docDefs.some((d: any) => d.code === LENDER_DOCUMENTATION_DOC_CODE)) {
            throw new Error("Lender Documentation comes from lenders and can't be requested from the client");
        }

        // 4. Resolve which business each request belongs to. Falls back to the
        // primary business for the caller-supplied default. Client-scoped doc
        // codes (driver's license, MyScoreIQ, PFS) are always pinned to the
        // primary so a single source of truth serves every business tab via
        // the matcher predicate on the read side.
        const supabaseAdmin = createAdminClient();
        const { data: primary } = await supabaseAdmin
            .from("business_profiles")
            .select("id")
            .eq("client_vault_id", clientId)
            .eq("is_primary", true)
            .maybeSingle();
        const primaryId = primary?.id ?? null;
        const defaultBusinessProfileId = businessProfileId ?? primaryId;

        // 5. Batch upsert into client_dynamic_documents scoped to that business.
        const dynamicsToInsert = documentIds.map(docId => {
            const def = docDefs.find((d: any) => d.id === docId);
            const code: string | undefined = def?.code;
            const bizId = isClientScopedDoc(code) ? primaryId : defaultBusinessProfileId;
            return {
                user_id: client.user_id,
                document_id: docId,
                business_profile_id: bizId,
                is_active: true,
                requested_at: new Date().toISOString(),
                // Always set: the column defaults to 'ghl_webhook', which
                // mislabelled every staff request as coming from GHL.
                requested_via: notify_client ? "staff_request" : "staff_silent_slot",
                // Bank statements carry a per-request month count; other docs ignore it.
                statement_months: code === 'business_bank_statements' ? (statementMonths ?? null) : null,
            };
        });

        const { error: insertError } = await supabaseAdmin
            .from("client_dynamic_documents")
            .upsert(dynamicsToInsert, { onConflict: 'business_profile_id, document_id' });

        if (insertError) {
            console.error("Error inserting dynamic documents:", insertError);
            throw new Error("Failed to update document requirements in database");
        }

        // 5a. Re-REQUESTING a document means it must be (re)reviewed. Clear any
        // existing advisor approval for these codes (scoped to the same business
        // as the request) so the field drops from "Advisor Approved" back to
        // "waiting approval" (Ready for Review) until the new upload is approved.
        //
        // NOT in silent mode. Nothing was requested there and no unknown file is
        // on its way: staff are filing a document that was already vetted, at
        // the underwriting stage. Un-approving the category would invent review
        // work, drop the completion count and make a finished file look unfinished
        // — the opposite of what opening the slot was for.
        for (const def of notify_client ? docDefs : []) {
            const code: string | undefined = (def as any).code;
            if (!code) continue;
            const bizId = isClientScopedDoc(code) ? primaryId : defaultBusinessProfileId;
            const clearQuery = supabaseAdmin
                .from("document_category_approvals")
                .delete()
                .eq("client_vault_id", clientId)
                .eq("doc_code", code);
            if (bizId) {
                clearQuery.eq("business_profile_id", bizId);
            } else {
                clearQuery.is("business_profile_id", null);
            }
            const { error: clearErr } = await clearQuery;
            if (clearErr) {
                console.error(`Failed to clear approval for ${code} (non-fatal):`, clearErr);
            }
        }

        // 5. Update submission status to 'documents_requested' — unless the file
        // is already with underwriting (`locked`). A locked file stays locked so
        // it never leaves the UW Ready tab; UW + admins get an in-app alert
        // instead (see lib/submission-lock.ts).
        //
        // SKIPPED when silent. Unlocking the vault is what puts the file back in
        // range of the outstanding-docs reminder cron (it stops on `locked`), so
        // doing it here would nag the client for the very document staff are
        // about to upload themselves. The pipeline move is skipped for the same
        // reason plus one of its own: on a file heading to lenders, "documents
        // requested" is a step backwards that nobody asked for.
        if (notify_client) {
            let statusError: unknown = null;
            if (await isSubmissionLocked(supabaseAdmin, client.user_id)) {
                const { data: requester } = await supabaseAdmin
                    .from("users")
                    .select("first_name, last_name")
                    .eq("id", advisorUser.id)
                    .maybeSingle();
                await notifyUwTeamOfDocRequest(supabaseAdmin, {
                    clientId,
                    clientName: client.client_name,
                    companyName: client.company_name,
                    docCount: documentIds.length,
                    requestedBy: `${requester?.first_name ?? ""} ${requester?.last_name ?? ""}`.trim() || "An advisor",
                    actorUserId: advisorUser.id,
                    slack: true,
                });
            } else {
                ({ error: statusError } = await supabaseAdmin
                    .from("submissions")
                    .upsert({
                        user_id: client.user_id,
                        status: 'documents_requested'
                    }, { onConflict: 'user_id' }));
            }

            // 5.1 Update Loan Pipeline status — on THIS business's round, so a
            // request on business #2 doesn't move business #1's stage.
            const stageDeal = defaultBusinessProfileId
                ? await getActiveDeal(supabaseAdmin, defaultBusinessProfileId)
                : null;
            await updateLoanStatus(
                clientId,
                'documents_requested',
                `Advisor requested ${documentIds.length} new documents`,
                stageDeal?.id ?? null
            );

            if (statusError) {
                console.error("Error updating submission status:", statusError);
            }
        }

        // 6. GHL Sync: Add requested tags for each document.
        //
        // SKIPPED ENTIRELY when silent — this block is the outbound one. The
        // request tags are what start the doc-chase automation on GHL's side,
        // and syncOutstandingDocuments writes the list that automation reads
        // out. Neither belongs on a slot staff opened for a document they are
        // holding. The next upload re-syncs the field anyway.
        if (notify_client && client.ghl_contact_id) {
            const tagsToAdd = docDefs
                .map(d => d.ghl_tag)
                .filter(tag => !!tag) as string[];

            if (tagsToAdd.length > 0) {
                try {
                    await ghlAddTags(client.ghl_contact_id, tagsToAdd);
                    console.log(`✅ ${tagsToAdd.length} GHL tags added for contact ${client.ghl_contact_id}`);
                } catch (ghlError) {
                    console.error("GHL Sync Error (non-fatal):", ghlError);
                }
            }

            if (process.env.GHL_TOKEN) {
                const { syncOutstandingDocuments } = await import("@/lib/outstanding-documents");
                try {
                    await syncOutstandingDocuments(client.user_id, client.ghl_contact_id, process.env.GHL_TOKEN);
                    console.log(`✅ Synced outstanding docs after requesting new documents`);
                } catch (syncError) {
                    console.error("❌ Error syncing outstanding documents:", syncError);
                }
            }
        }

        // 7. MyScoreIQ side-effect: when the advisor requests a MyScoreIQ Report we
        //    also email the client the offer-coded signup link with instructions to
        //    share the report with Credit Banc. Non-fatal — request stands either way.
        if (notify_client && docDefs.some(d => d.code === "myscoreiq") && client.client_email) {
            try {
                const { send_myscoreiq_setup_email } = await import("@/lib/email");
                let advisor_name: string | null = null;
                let advisor_email: string | null = null;
                if (client.advisor_id) {
                    const { data: advisorRow } = await supabaseAdmin
                        .from("advisors")
                        .select("first_name, last_name, email")
                        .eq("id", client.advisor_id)
                        .maybeSingle();
                    if (advisorRow) {
                        advisor_name = `${advisorRow.first_name ?? ""} ${advisorRow.last_name ?? ""}`.trim() || null;
                        advisor_email = advisorRow.email ?? null;
                    }
                }
                const { getFollowerEmailsForClient } = await import("@/lib/followers");
                const follower_emails = await getFollowerEmailsForClient(supabaseAdmin, clientId);
                const cc_emails = [advisor_email, ...follower_emails]
                    .filter((e): e is string => typeof e === "string" && e.includes("@"));

                await send_myscoreiq_setup_email({
                    client_email: client.client_email,
                    client_name: (client.client_name || "").split(" ")[0] || "there",
                    advisor_name,
                    advisor_email,
                    advisor_cc_emails: cc_emails,
                });
            } catch (emailError) {
                console.error("MyScoreIQ setup email failed (non-fatal):", emailError);
            }
        }

        // 8. Revalidate the client detail page
        revalidatePath(`/advisor/dashboard/clients/${clientId}`);

        return { success: true };
    } catch (error: any) {
        console.error("Exception in requestDocuments:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * updateClientProfile
 * 
 * Allows an advisor to update a client's profile information.
 * Syncs changes to public.users, business_profiles, and GoHighLevel.
 */
/**
 * updateClientSignupNotes
 *
 * Inline-save for the two signup note fields on client_data_vault:
 * loan_purpose and additional_notes. Separate from updateClientProfile so
 * the new Client Notes card can persist just these fields without having to
 * resubmit the entire profile form.
 */
export async function updateClientSignupNotes(
    clientId: string,
    data: { loan_purpose?: string; additional_notes?: string }
) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();

        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("advisor_id")
            .eq("id", clientId)
            .single();
        if (clientError || !client) throw new Error("Client not found");

        const { data: advisorData } = await supabase
            .from("advisors")
            .select("id")
            .eq("user_id", advisorUser.id)
            .single();

        if (!advisorData || !(await hasClientAccess(supabase, advisorData.id, clientId, client.advisor_id))) {
            throw new Error("Access denied: You do not have access to this client");
        }

        const patch: Record<string, any> = { updated_at: new Date().toISOString() };
        if (typeof data.loan_purpose === "string") patch.loan_purpose = data.loan_purpose;
        if (typeof data.additional_notes === "string") patch.additional_notes = data.additional_notes;

        const supabaseAdmin = createAdminClient();
        const { error: updateError } = await supabaseAdmin
            .from("client_data_vault")
            .update(patch)
            .eq("id", clientId);

        if (updateError) throw new Error(`Failed to update notes: ${updateError.message}`);

        revalidatePath(`/advisor/dashboard/clients/${clientId}`);

        return { success: true };
    } catch (error: any) {
        console.error("Exception in updateClientSignupNotes:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * setReferralPartner
 *
 * Persists the selected Level-2 referral partner on the client vault (both the
 * mirrored name and the referral_partner_id FK) and syncs the name to the GHL
 * contact field "Referral Partner" ({{contact.referral_partner}},
 * QOlQRlIm2BsT7EaHYZDh) so CRM automations keyed on it fire.
 *
 * NOT "[Data Vault] Affiliate Assigned" — that field identifies the public-
 * program affiliate owed a $500 gift card, a separate program.
 *
 * Pass `null` to clear the assignment.
 */
export async function setReferralPartner(clientId: string, partnerName: string | null) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();

        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("advisor_id, ghl_contact_id")
            .eq("id", clientId)
            .single();
        if (clientError || !client) throw new Error("Client not found");

        const { data: advisorData } = await supabase
            .from("advisors")
            .select("id")
            .eq("user_id", advisorUser.id)
            .single();

        if (!advisorData || !(await hasClientAccess(supabase, advisorData.id, clientId, client.advisor_id))) {
            throw new Error("Access denied: You do not have access to this client");
        }

        const supabaseAdmin = createAdminClient();

        // Resolve the picked name to a registry row so the FK is written too.
        // The name column is what this UI and the GHL sync read; the FK is what
        // the partner portal resolves their book of business with — writing only
        // one of the two leaves the other surface wrong. A name with no registry
        // row (legacy free text) still saves, just without the FK.
        const partner = partnerName
            ? await resolvePartnerByName(supabaseAdmin, partnerName)
            : null;

        const { error: updateError } = await supabaseAdmin
            .from("client_data_vault")
            .update({
                referral_partner: partnerName,
                referral_partner_id: partner?.id ?? null,
                // A file with a referral partner came from a referral partner.
                // Clearing the partner leaves the source for staff to correct.
                ...(partnerName ? { lead_source: "referral_partner", lead_source_detail: null } : {}),
                updated_at: new Date().toISOString(),
            })
            .eq("id", clientId);

        if (updateError) throw new Error(`Failed to update referral partner: ${updateError.message}`);

        // Sync to GHL — non-fatal if this fails; vault is source of truth.
        //
        // Writes the referral-partner field ("Referral Partner",
        // {{contact.referral_partner}}), NOT "[Data Vault] Affiliate Assigned" —
        // that one belongs to the public affiliate program, and sharing it made
        // "who referred this" ambiguous on every contact.
        if (client.ghl_contact_id) {
            try {
                const customFields = [
                    ...(await partnerAssignedCustomFields(partnerName)),
                    ...(partnerName ? leadSourceGhlFields("referral_partner", null) : []),
                ];
                if (customFields.length) {
                    await ghlUpdateContact(client.ghl_contact_id, { customFields });
                }
            } catch (ghlError) {
                console.error("[setReferralPartner] GHL sync failed (non-fatal):", ghlError);
            }
        }

        revalidatePath(`/advisor/dashboard/clients/${clientId}`);
        return { success: true };
    } catch (error: any) {
        console.error("Exception in setReferralPartner:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * setLeadSource
 *
 * Saves where the client came from (src/lib/lead-source.ts). Profile-edit
 * access — admin and underwriting on any file, advisors on files they own or
 * follow — because underwriting edits it too and has no advisors row. Returns
 * the stored values so the UI shows what was actually saved.
 */
export async function setLeadSource(clientId: string, source: string, detail: string) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();

        const { data: { user } } = await supabase.auth.getUser();
        if (!user) throw new Error("Unauthorized");

        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("advisor_id, ghl_contact_id")
            .eq("id", clientId)
            .single();
        if (clientError || !client) throw new Error("Client not found");

        await assertCanEditProfile(supabase, user.id, clientId, client.advisor_id);

        const lead = parseLeadSource(source, detail);
        if (!lead.ok) throw new Error(lead.error);

        const { error: updateError } = await createAdminClient()
            .from("client_data_vault")
            .update({
                lead_source: lead.lead_source,
                lead_source_detail: lead.lead_source_detail,
                updated_at: new Date().toISOString(),
            })
            .eq("id", clientId);

        if (updateError) throw new Error(`Failed to update lead source: ${updateError.message}`);

        // Mirror to GHL — non-fatal; the vault is the source of truth.
        const customFields = leadSourceGhlFields(lead.lead_source, lead.lead_source_detail);
        if (client.ghl_contact_id && customFields.length) {
            try {
                await ghlUpdateContact(client.ghl_contact_id, { customFields });
            } catch (ghlError) {
                console.error("[setLeadSource] GHL sync failed (non-fatal):", ghlError);
            }
        }

        revalidatePath(`/advisor/dashboard/clients/${clientId}`);
        return { success: true, lead_source: lead.lead_source, lead_source_detail: lead.lead_source_detail };
    } catch (error: any) {
        console.error("Exception in setLeadSource:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

export async function updateClientProfile(clientId: string, data: any) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();

        // 1. Get authenticated advisor
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) {
            throw new Error("Unauthorized");
        }

        // 2. Verify advisor ownership and get critical fields
        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("user_id, ghl_contact_id, advisor_id, proposed_loan_type, contract_completed, signup_flow")
            .eq("id", clientId)
            .single();

        if (clientError || !client) {
            throw new Error("Client not found");
        }

        await assertCanEditProfile(supabase, advisorUser.id, clientId, client.advisor_id);

        const supabaseAdmin = createAdminClient();
        const newEmail = data.client_email.trim().toLowerCase();

        // Canonicalise the phone the same way signup does: display form in the
        // vault, E.164 to GHL. The client-side schema already rejects partials,
        // so anything invalid here came from a non-form caller.
        if (!isValidUsPhone(data.client_phone)) {
            throw new Error("Enter a valid 10-digit US phone number.");
        }
        const newPhone = formatPhoneUS(data.client_phone);
        const newPhoneE164 = toE164(newPhone)!;

        // 2b. Pre-flight: check if the new email is already taken by a DIFFERENT auth user
        const { data: existingAuthUsers } = await supabaseAdmin.auth.admin.listUsers({
            perPage: 1000,
        });
        const emailConflict = existingAuthUsers?.users?.find(
            (u) => u.email?.toLowerCase() === newEmail && u.id !== client.user_id
        );
        if (emailConflict) {
            throw new Error(
                `The email "${newEmail}" is already registered to another account. Please use a different email address.`
            );
        }

        // 3. Update client_data_vault
        const { error: updateError } = await supabaseAdmin
            .from("client_data_vault")
            .update({
                client_name: data.client_name,
                client_email: newEmail,
                client_phone: newPhone,
                company_name: data.company_name,
                company_city: data.company_city,
                company_state: data.company_state,
                company_zip_code: data.company_zip_code,
                capital_requested: data.capital_requested,
                avg_monthly_deposits: data.avg_monthly_deposits,
                avg_annual_revenue: data.avg_annual_revenue,
                credit_score: data.credit_score,
                legal_entity_type: data.legal_entity_type,
                business_start_date: data.business_start_date,
                loan_purpose: data.loan_purpose,
                proposed_loan_type: data.proposed_loan_type,
                funding_eta: data.funding_eta,
                employees_count: data.employees_count,
                is_home_based: data.is_home_based,
                industry: data.industry || null,
                updated_at: new Date().toISOString()
            })
            .eq("id", clientId);

        if (updateError) {
            throw new Error(`Failed to update vault: ${updateError.message}`);
        }

        // 4. Sync to Unified Tables (users, business_profiles)
        await syncUnifiedClientData(supabaseAdmin, {
            userId: client.user_id,
            email: newEmail,
            clientName: data.client_name,
            companyName: data.company_name,
            phone: newPhone,
            city: data.company_city,
            state: data.company_state,
            zipCode: data.company_zip_code,
            industry: data.industry || undefined
        });

        // syncUnifiedClientData writes `industry` onto the is_primary row, but
        // it does NOT write employees_count — the lender engine reads the
        // business row, so carry both over explicitly (industry as an explicit
        // null when cleared, so a cleared NAICS never lingers on the business).
        // A failure here is surfaced as a warning, not just logged: the vault
        // saved, but lenders would still read the stale business values.
        let primaryBizWarning: string | null = null;
        const { data: primaryBiz } = await supabaseAdmin
            .from("business_profiles")
            .select("id")
            .eq("client_vault_id", clientId)
            .order("is_primary", { ascending: false })
            .order("display_order", { ascending: true })
            .order("created_at", { ascending: true })
            .limit(1)
            .maybeSingle();
        if (primaryBiz) {
            const { error: pbErr } = await supabaseAdmin
                .from("business_profiles")
                .update({
                    employees_count: data.employees_count ?? null,
                    industry: data.industry || null,
                    updated_at: new Date().toISOString(),
                })
                .eq("id", primaryBiz.id);
            if (pbErr) {
                console.error("updateClientProfile primary business sync error:", pbErr.message);
                primaryBizWarning = `Profile saved, but the business record (employees / industry) could not be updated: ${pbErr.message}`;
            }
        }

        // 4b. Sync email to Supabase Auth (so client can log in with new email)
        const { error: authUpdateError } = await supabaseAdmin.auth.admin.updateUserById(
            client.user_id,
            { email: newEmail }
        );

        if (authUpdateError) {
            console.error("[updateClientProfile] Auth email sync failed:", authUpdateError.message);
            // Surface this as a real error — the email was saved in the vault but auth is out of sync
            throw new Error(
                `Profile data saved, but auth login email could not be updated: ${authUpdateError.message}. Please contact support.`
            );
        } else {
            console.log(`✅ Auth email updated to ${newEmail} for user ${client.user_id}`);
        }

        // Last step that can fail the save is behind us: the round's ask is
        // written here so a loan type edited to PTL starts the PTL flow exactly
        // once. Written before a failing step, the retry would find the round
        // already on PTL and send nothing.
        let ptlNote: string | null = null;
        if (primaryBiz) {
            // The funding ask also lands on the primary business's CURRENT
            // round — that is what the header shows for a repeat client. A
            // funded round is never rewritten (same rule as updateBusinessProfile).
            const activeDeal = await getActiveDeal(supabaseAdmin, primaryBiz.id);
            let dealSaved = true;
            if (activeDeal && !isDealFunded(activeDeal)) {
                const { error: dealErr } = await supabaseAdmin
                    .from("funding_deals")
                    .update({
                        capital_requested: data.capital_requested ?? null,
                        proposed_loan_type: data.proposed_loan_type || null,
                        loan_purpose: data.loan_purpose || null,
                        funding_eta: data.funding_eta || null,
                    })
                    .eq("id", activeDeal.id);
                if (dealErr) {
                    console.error("updateClientProfile funding round sync error:", dealErr.message);
                    primaryBizWarning = `Profile saved, but the funding round's ask could not be updated: ${dealErr.message}`;
                    dealSaved = false;
                }
            }

            // Loan type edited to Personal Term Loan → PTL application + documents.
            // Compared against the round (what the form showed); activeDeal was
            // read before the update above, so it still holds the previous type.
            // Skipped when the round did not take the new type: the contract
            // template is picked from the round.
            const ptl = dealSaved
                ? ptlSwitch(activeDeal?.proposed_loan_type ?? client.proposed_loan_type, data.proposed_loan_type)
                : null;
            if (ptl === "mixed") {
                ptlNote = PTL_MIXED_NOTE;
            } else if (ptl === "start" && isDealFunded(activeDeal)) {
                ptlNote =
                    "Personal Term Loan: the latest round is already funded, so no PTL application or documents were sent. Start a new funding round first.";
            } else if (ptl === "start") {
                ptlNote = await startPtlFlow(supabaseAdmin, {
                    clientId,
                    userId: client.user_id,
                    businessProfileId: primaryBiz.id,
                    dealId: activeDeal?.id ?? null,
                    awaitsOnboarding: !client.contract_completed,
                    speedFlow: client.signup_flow === "speed",
                });
            }
        }

        // 5. GHL Sync: Update contact info (skip email field if it would cause a duplicate conflict)
        if (client.ghl_contact_id) {
            try {
                await ghlUpdateContact(client.ghl_contact_id, {
                    firstName: data.client_name.split(' ')[0],
                    lastName: data.client_name.split(' ').slice(1).join(' ') || '',
                    email: newEmail,
                    phone: newPhoneE164,
                    companyName: data.company_name,
                    city: data.company_city,
                    state: data.company_state,
                    postalCode: data.company_zip_code,
                });
            } catch (ghlError: any) {
                const isDuplicateEmailError =
                    typeof ghlError?.message === "string" &&
                    ghlError.message.includes("duplicated contacts");

                if (isDuplicateEmailError) {
                    // Retry without the identity fields — email AND phone are both
                    // dedupe keys in GHL, so dropping only the email still collides
                    // when it's the phone that belongs to another contact.
                    console.warn("[GHL] Duplicate conflict on update — retrying without email/phone.");
                    try {
                        await ghlUpdateContact(client.ghl_contact_id, {
                            firstName: data.client_name.split(' ')[0],
                            lastName: data.client_name.split(' ').slice(1).join(' ') || '',
                            companyName: data.company_name,
                            city: data.company_city,
                            state: data.company_state,
                            postalCode: data.company_zip_code,
                        });
                        console.warn("[GHL] Contact updated without email/phone (duplicate conflict in GHL).");
                    } catch (retryError) {
                        console.error("GHL retry also failed (non-fatal):", retryError);
                    }
                } else {
                    console.error("GHL Sync Error (non-fatal):", ghlError);
                }
            }
        }

        // 6. Revalidate
        revalidatePath(`/advisor/dashboard/clients/${clientId}`);

        const warning = [primaryBizWarning, ptlNote].filter(Boolean).join(" ");
        return warning ? { success: true, warning } : { success: true };
    } catch (error: any) {
        console.error("Exception in updateClientProfile:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * updateBusinessProfile
 *
 * Per-business edit. Used when the advisor edits a NON-PRIMARY business tab.
 * Business + funding-ask fields are written to that business's own rows
 * (business_profiles + funding_deals), NOT to client_data_vault — so editing
 * "Business B" never clobbers "Business A" / the primary's figures. Shared
 * client identity (name / email / phone / credit score) still lives on the
 * client and is updated on client_data_vault (with auth + GHL sync) since it's
 * the same human across every business.
 *
 * The PRIMARY business keeps using updateClientProfile (the legacy fat
 * client_data_vault row is its source of truth).
 */
export async function updateBusinessProfile(clientId: string, businessProfileId: string, data: any) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();

        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("user_id, ghl_contact_id, advisor_id")
            .eq("id", clientId)
            .single();
        if (clientError || !client) throw new Error("Client not found");

        await assertCanEditProfile(supabase, advisorUser.id, clientId, client.advisor_id);

        const supabaseAdmin = createAdminClient();

        // Guard: the business must belong to THIS client (no cross-client writes).
        const { data: biz, error: bizErr } = await supabaseAdmin
            .from("business_profiles")
            .select("id, is_primary")
            .eq("id", businessProfileId)
            .eq("client_vault_id", clientId)
            .maybeSingle();
        if (bizErr || !biz) throw new Error("Business not found for this client");

        const num = (v: any): number | null => {
            if (v === null || v === undefined || v === "") return null;
            const n = Number(v);
            return Number.isFinite(n) ? n : null;
        };

        // Set when part of the save is deliberately skipped, so the modal can
        // say so instead of reporting a clean success.
        let deal_warning: string | null = null;

        // 1. Business-scoped fields → business_profiles.
        const { error: bpErr } = await supabaseAdmin
            .from("business_profiles")
            .update({
                company_name: data.company_name,
                business_name: data.company_name,
                company_city: data.company_city || null,
                company_state: data.company_state || null,
                company_zip_code: data.company_zip_code || null,
                legal_entity_type: data.legal_entity_type || null,
                business_start_date: data.business_start_date || null,
                avg_monthly_deposits: num(data.avg_monthly_deposits),
                avg_annual_revenue: num(data.avg_annual_revenue),
                employees_count: num(data.employees_count),
                industry: data.industry || null,
                is_home_based: data.is_home_based ?? false,
                // Legacy mirror columns.
                city: data.company_city || null,
                state: data.company_state || null,
                zip: data.company_zip_code || null,
                updated_at: new Date().toISOString(),
            })
            .eq("id", businessProfileId);
        if (bpErr) throw new Error(`Failed to update business: ${bpErr.message}`);

        // 2. Shared client identity → client_data_vault. Email change is
        //    conflict-checked + synced to auth, mirroring updateClientProfile.
        const newEmail = (data.client_email || "").trim().toLowerCase();
        // Same phone contract as updateClientProfile: display form stored,
        // E.164 pushed to GHL. Only touch it when a value was actually sent.
        const identityUpdate: any = {
            client_name: data.client_name,
            credit_score: data.credit_score,
            updated_at: new Date().toISOString(),
        };
        let identityPhoneE164: string | null = null;
        if (data.client_phone) {
            if (!isValidUsPhone(data.client_phone)) {
                throw new Error("Enter a valid 10-digit US phone number.");
            }
            identityUpdate.client_phone = formatPhoneUS(data.client_phone);
            identityPhoneE164 = toE164(data.client_phone);
        }
        let emailChanged = false;
        if (newEmail) {
            const { data: vaultRow } = await supabaseAdmin
                .from("client_data_vault").select("client_email").eq("id", clientId).maybeSingle();
            if (vaultRow && (vaultRow.client_email || "").toLowerCase() !== newEmail) {
                const { data: existingAuthUsers } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
                const conflict = existingAuthUsers?.users?.find(
                    (u) => u.email?.toLowerCase() === newEmail && u.id !== client.user_id
                );
                if (conflict) throw new Error(`The email "${newEmail}" is already registered to another account.`);
                identityUpdate.client_email = newEmail;
                emailChanged = true;
            }
        }
        const { error: idErr } = await supabaseAdmin
            .from("client_data_vault").update(identityUpdate).eq("id", clientId);
        if (idErr) throw new Error(`Failed to update client: ${idErr.message}`);

        if (emailChanged) {
            const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(client.user_id, { email: newEmail });
            if (authErr) throw new Error(`Profile saved, but auth login email could not be updated: ${authErr.message}. Please contact support.`);
        }

        // 3. Funding-ask fields → the business's CURRENT round. Editing the ask
        //    must never reach back into a funded round and rewrite what was
        //    actually asked for on a closed deal, so a funded active round is
        //    left alone (the ask for the next round is set when it's opened).
        //
        //    After the identity step on purpose: nothing below can fail the
        //    save, so a loan type edited to PTL starts the PTL flow exactly
        //    once. Written before a failing step, the retry would find the
        //    round already on PTL and send nothing.
        let ptlNote: string | null = null;
        const dealPayload = {
            capital_requested: num(data.capital_requested),
            proposed_loan_type: data.proposed_loan_type || null,
            loan_purpose: data.loan_purpose || null,
            funding_eta: data.funding_eta || null,
        };
        const activeDeal = await getOrCreateActiveDeal(supabaseAdmin, businessProfileId, dealPayload);
        if (activeDeal && !isDealFunded(activeDeal)) {
            const { error: dealErr } = await supabaseAdmin
                .from("funding_deals").update(dealPayload).eq("id", activeDeal.id);
            if (dealErr) throw new Error(`Failed to update funding deal: ${dealErr.message}`);

            // Loan type edited to Personal Term Loan → PTL application + documents.
            // activeDeal was read before the update, so it holds the previous type.
            const ptl = ptlSwitch(activeDeal.proposed_loan_type, dealPayload.proposed_loan_type);
            if (ptl === "mixed") {
                ptlNote = PTL_MIXED_NOTE;
            } else if (ptl === "start") {
                ptlNote = await startPtlFlow(supabaseAdmin, {
                    clientId,
                    userId: client.user_id,
                    businessProfileId,
                    dealId: activeDeal.id,
                });
            }
        } else if (activeDeal) {
            // The only round is closed. Rewriting its ask would falsify what was
            // asked for on a funded deal, and dropping the edit without saying so
            // would look like the form failed. Save the business fields (done
            // above) and tell the caller why the ask didn't move.
            deal_warning =
                "Business details saved. The funding ask wasn't changed — this business's latest round is already funded. Start a new funding round to record a new ask.";
        }

        // GHL: sync client identity ONLY. The GHL contact is per-client — never
        // overwrite its company/location with a secondary business's fields.
        if (client.ghl_contact_id) {
            try {
                await ghlUpdateContact(client.ghl_contact_id, {
                    firstName: (data.client_name || "").split(" ")[0],
                    lastName: (data.client_name || "").split(" ").slice(1).join(" ") || "",
                    ...(emailChanged ? { email: newEmail } : {}),
                    ...(identityPhoneE164 ? { phone: identityPhoneE164 } : {}),
                });
            } catch (ghlError) {
                console.error("GHL identity sync (non-fatal):", ghlError);
            }
        }

        revalidatePath(`/advisor/dashboard/clients/${clientId}`);
        return { success: true as const, warning: deal_warning ?? ptlNote };
    } catch (error: any) {
        console.error("Exception in updateBusinessProfile:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * deleteClientFile
 * 
 * Allows an advisor to delete a document uploaded by a client.
 * Verifies ownership before removing from storage and database.
 */
export async function deleteClientFile(clientId: string, documentId: string) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();

        // 1. Get authenticated advisor
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        // 2. Verify advisor ownership
        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("id, advisor_id, user_id, ghl_contact_id")
            .eq("id", clientId)
            .single();

        if (clientError || !client) throw new Error("Client not found");

        const { data: advisorData } = await supabase
            .from("advisors")
            .select("id")
            .eq("user_id", advisorUser.id)
            .single();

        if (!advisorData || !(await hasClientAccess(supabase, advisorData.id, clientId, client.advisor_id))) {
            throw new Error("Access denied: You do not have access to this client");
        }

        // 3. Get document storage path
        const { data: doc, error: docError } = await supabase
            .from("user_documents")
            .select("storage_path, name")
            .eq("id", documentId)
            .single();

        if (docError || !doc) throw new Error("Document not found");

        const supabaseAdmin = createAdminClient();

        // 4. Delete from Storage
        const { error: storageError } = await supabaseAdmin.storage
            .from("user-documents")
            .remove([doc.storage_path]);

        if (storageError) {
            console.error("Storage deletion error:", storageError);
        }

        // 5. Delete from Database
        const { error: dbError } = await supabaseAdmin
            .from("user_documents")
            .delete()
            .eq("id", documentId);

        if (dbError) throw new Error(`Failed to delete document record: ${dbError.message}`);

        if (client.ghl_contact_id && process.env.GHL_TOKEN) {
            const { syncOutstandingDocuments } = await import("@/lib/outstanding-documents");
            await syncOutstandingDocuments(client.user_id, client.ghl_contact_id, process.env.GHL_TOKEN);
        }

        // 6. Revalidate
        revalidatePath(`/advisor/dashboard/clients/${clientId}`);

        return { success: true };
    } catch (error: any) {
        console.error("Exception in deleteClientFile:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * deleteClientVault
 * 
 * Permanently deletes a client's data vault and associated records.
 */
export async function deleteClientVault(clientId: string) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();

        // 1. Get authenticated advisor
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        // 2. Verify advisor ownership
        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("id, advisor_id, user_id")
            .eq("id", clientId)
            .single();

        if (clientError || !client) throw new Error("Client not found");

        const { data: advisorData } = await supabase
            .from("advisors")
            .select("id")
            .eq("user_id", advisorUser.id)
            .single();

        // Owner or admin ONLY. Followers can work a file but never delete it —
        // this is a one-shot cascade with no undo.
        const { data: userRow } = await supabase
            .from("users")
            .select("role")
            .eq("id", advisorUser.id)
            .maybeSingle();
        const isAdmin = userRow?.role === "admin";
        const isOwner = !!advisorData && client.advisor_id === advisorData.id;
        if (!isAdmin && !isOwner) {
            throw new Error("Only the owning advisor or an admin can delete this client file");
        }

        const supabaseAdmin = createAdminClient();

        // 3. Remove the client's files from Storage. The DB rows cascade via
        //    auth.users below, but Storage objects don't — they have to go
        //    explicitly or they'll orphan in the bucket.
        const { data: docs } = await supabaseAdmin
            .from("user_documents")
            .select("storage_path")
            .eq("user_id", client.user_id);

        if (docs && docs.length > 0) {
            const paths = docs.map(d => d.storage_path).filter(Boolean);
            if (paths.length > 0) {
                await supabaseAdmin.storage.from("user-documents").remove(paths);
            }
        }

        // 4. One-shot cascade. Deleting the auth.users row triggers ON DELETE
        //    CASCADE through public.users + client_data_vault + business_profiles
        //    + funding_deals + every dependent table (docs, dynamic docs, notes,
        //    pipeline history, lender assignments, bank analyses, followers,
        //    notifications, credit reports, etc.). Nothing left behind.
        const { error: authDeleteError } = await supabaseAdmin.auth.admin.deleteUser(client.user_id);

        if (authDeleteError) {
            throw new Error(`Failed to delete client: ${authDeleteError.message}`);
        }

        return { success: true };
    } catch (error: any) {
        console.error("Exception in deleteClientVault:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * reassignClientAdvisor
 *
 * Admin-only action: change the primary advisor on a client_data_vault row.
 * Followers are normally left to ClientFollowersCard, with two exceptions here:
 * the new owner is removed from the followers list, and — when handing off TO
 * the catch-all advisor — the previous advisor is added as a follower so they
 * keep visibility (mirrors the auto-reassign cron).
 * Stamps client_data_vault.advisor_name from the new advisor's record
 * so downstream emails/UI stay consistent. Pipeline state and documents are
 * untouched — only the assignment changes.
 */
export async function reassignClientAdvisor(clientId: string, newAdvisorId: string) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return { success: false, error: "Unauthorized" };

        // Admin role required.
        const { data: callerRow } = await supabase
            .from("users")
            .select("role")
            .eq("id", user.id)
            .maybeSingle();
        if (callerRow?.role !== "admin") {
            return { success: false, error: "Only admins can reassign advisors." };
        }

        const supabaseAdmin = createAdminClient();

        // Resolve the new advisor's display name (+ ghl_user_id to mirror
        // ownership back to GHL).
        const { data: newAdvisor, error: advisorErr } = await supabaseAdmin
            .from("advisors")
            .select("id, first_name, last_name, email, is_active, ghl_user_id, user_id")
            .eq("id", newAdvisorId)
            .maybeSingle();
        if (advisorErr || !newAdvisor) {
            return { success: false, error: "New advisor not found." };
        }
        if (newAdvisor.is_active === false) {
            return { success: false, error: "The selected advisor is inactive." };
        }

        const advisor_name =
            `${newAdvisor.first_name ?? ""} ${newAdvisor.last_name ?? ""}`.trim() || "Unknown";

        // Is this a hand-off TO the catch-all advisor? That path starts the
        // "Stale" clock and notifies the catch-all advisor, exactly like the
        // auto-reassign cron. Reassigning to anyone else clears that clock.
        const catchAll = await resolveCatchAllAdvisor(supabaseAdmin);
        const isToCatchAll = !!catchAll && newAdvisorId === catchAll.id;

        // Capture the previous advisor for the audit note + notification email.
        const { data: existing } = await supabaseAdmin
            .from("client_data_vault")
            .select("advisor_id, advisor_name, client_name, company_name, capital_requested, ghl_contact_id")
            .eq("id", clientId)
            .maybeSingle();

        const now_iso = new Date().toISOString();
        const { error: updateErr } = await supabaseAdmin
            .from("client_data_vault")
            .update({
                advisor_id: newAdvisorId,
                advisor_name,
                reassigned_to_catch_all_at: isToCatchAll ? now_iso : null,
                updated_at: now_iso,
            })
            .eq("id", clientId);

        if (updateErr) {
            return { success: false, error: `Failed to reassign: ${updateErr.message}` };
        }

        // Drop the new primary advisor from the followers list if present
        // (a follower can't also be the owner — they'd just be the owner).
        await supabaseAdmin
            .from("client_followers")
            .delete()
            .eq("client_vault_id", clientId)
            .eq("advisor_id", newAdvisorId);

        // When handing off TO the catch-all advisor, preserve the PREVIOUS
        // advisor as a follower so they keep visibility on a file that was
        // taken from them. This mirrors the auto-reassign cron
        // (api/cron/reassign-stale-files). Normal reassignments intentionally
        // do NOT do this (see the note above) — ClientFollowersCard manages
        // those.
        if (isToCatchAll && existing?.advisor_id && existing.advisor_id !== newAdvisorId) {
            const { error: followerErr } = await supabaseAdmin
                .from("client_followers")
                .insert({
                    client_vault_id: clientId,
                    advisor_id: existing.advisor_id,
                    assigned_by: newAdvisorId,
                });
            // 23505 = already a follower; harmless, don't surface it.
            if (followerErr && (followerErr as { code?: string }).code !== "23505") {
                console.error(
                    "reassignClientAdvisor: failed to add previous advisor as follower:",
                    followerErr
                );
            }
        }

        // Mirror the new owner into GHL so the contact owner tracks the vault
        // advisor (keeps GHL ownership in sync with reassignments). Non-fatal.
        if (existing?.ghl_contact_id && newAdvisor.ghl_user_id) {
            try {
                await ghlUpdateContact(existing.ghl_contact_id, {
                    assignedTo: newAdvisor.ghl_user_id,
                });
            } catch (ghlErr) {
                console.error("reassignClientAdvisor: GHL owner sync failed:", ghlErr);
            }
        }

        // (loan_status_history requires a valid status enum value, so we
        // don't write an audit entry here. The change is visible via
        // client_data_vault.updated_at and the previous owner is captured
        // on the response below.)
        const previous_advisor_id = existing?.advisor_id ?? null;
        const previous_advisor_name = existing?.advisor_name ?? null;

        // Notify the new owner (in-app + email) on EVERY manual reassignment,
        // not only the hand-off to the catch-all advisor. Same notice and email
        // the stale-file cron sends; the links point into the recipient's own
        // portal, since an advisor can't open /admin. Skipped when the file
        // didn't actually change hands.
        if (previous_advisor_id !== newAdvisorId) {
            const recipient = isToCatchAll && catchAll
                ? { user_id: catchAll.user_id, name: catchAll.name, email: catchAll.email }
                : { user_id: newAdvisor.user_id, name: advisor_name, email: newAdvisor.email };

            if (recipient.user_id) {
                await supabaseAdmin.from("in_app_notifications").insert({
                    user_id: recipient.user_id,
                    client_id: clientId,
                    title: "Client reassigned to you",
                    message: `${existing?.client_name || "A client"}${existing?.company_name ? ` (${existing.company_name})` : ""} has been reassigned to you. Please reach out as soon as possible.`,
                });
            }

            const { data: recipientUser } = recipient.user_id
                ? await supabaseAdmin.from("users").select("role").eq("id", recipient.user_id).maybeSingle()
                : { data: null };
            const portal =
                recipientUser?.role === "admin" ? { clients: "/admin/clients", pipeline: "/admin/pipeline" }
                : recipientUser?.role === "partner_advisor" ? { clients: "/partner/clients", pipeline: "/partner/pipeline" }
                : recipientUser?.role === "partner_plus" ? { clients: "/desk/clients", pipeline: "/desk/pipeline" }
                : { clients: "/advisor/dashboard/clients", pipeline: "/advisor/dashboard/pipeline" };

            const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://vault.creditbanc.io";
            if (recipient.email) {
                try {
                    await send_file_reassignment_notification({
                        advisor_name: recipient.name,
                        advisor_email: recipient.email,
                        files: [{
                            client_name: existing?.client_name || "",
                            company_name: existing?.company_name || "",
                            capital_requested: existing?.capital_requested ?? null,
                            previous_advisor_name,
                            inactivity_days: 0,
                            detail_url: `${appUrl}${portal.clients}/${clientId}`,
                        }],
                        login_url: `${appUrl}${portal.pipeline}`,
                    });
                } catch (mailErr) {
                    console.error("reassignClientAdvisor: reassignment email failed:", mailErr);
                }
            }
        }

        revalidatePath(`/admin/clients/${clientId}`);
        revalidatePath(`/advisor/dashboard/clients/${clientId}`);

        return {
            success: true,
            advisor_name,
            previous_advisor_id,
            previous_advisor_name,
        };
    } catch (error: any) {
        console.error("Exception in reassignClientAdvisor:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * setReassignmentPause
 *
 * Pauses (or resumes) auto-reassignment of a file to the catch-all advisor.
 * Pass a positive number of days to pause that long from now; pass null to
 * resume immediately. Admins and the owning/following advisor may call it.
 * The reassign-stale-files cron skips any file whose reassignment_paused_until
 * is still in the future.
 */
export async function setReassignmentPause(clientId: string, pauseDays: number | null) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return { success: false, error: "Unauthorized" };

        const { data: client, error: clientErr } = await supabase
            .from("client_data_vault")
            .select("advisor_id")
            .eq("id", clientId)
            .maybeSingle();
        if (clientErr || !client) return { success: false, error: "Client not found" };

        // Access: admins always; otherwise the owning/following advisor.
        const { data: callerRow } = await supabase
            .from("users")
            .select("role")
            .eq("id", user.id)
            .maybeSingle();
        if (callerRow?.role !== "admin") {
            const { data: advisorData } = await supabase
                .from("advisors")
                .select("id")
                .eq("user_id", user.id)
                .maybeSingle();
            if (!advisorData || !(await hasClientAccess(supabase, advisorData.id, clientId, client.advisor_id))) {
                return { success: false, error: "Access denied" };
            }
        }

        // null/0/negative → resume. Otherwise pause `pauseDays` from now.
        const paused_until =
            pauseDays && pauseDays > 0
                ? new Date(Date.now() + pauseDays * 86_400_000).toISOString()
                : null;

        const supabaseAdmin = createAdminClient();
        const { error: updateErr } = await supabaseAdmin
            .from("client_data_vault")
            .update({ reassignment_paused_until: paused_until })
            .eq("id", clientId);
        if (updateErr) {
            return { success: false, error: `Failed to update pause: ${updateErr.message}` };
        }

        revalidatePath(`/admin/clients/${clientId}`);
        revalidatePath(`/advisor/dashboard/clients/${clientId}`);

        return { success: true, paused_until };
    } catch (error: any) {
        console.error("Exception in setReassignmentPause:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * removeRequestedDocument
 *
 * Allows an advisor to remove a document request (dynamic document).
 */
export async function removeRequestedDocument(clientId: string, documentCode: string, businessProfileId?: string | null) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();

        // 1. Get authenticated advisor
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        // 2. Verify advisor ownership
        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("id, advisor_id, user_id, ghl_contact_id")
            .eq("id", clientId)
            .single();

        if (clientError || !client) throw new Error("Client not found");

        const { data: advisorData } = await supabase
            .from("advisors")
            .select("id")
            .eq("user_id", advisorUser.id)
            .single();

        if (!advisorData || !(await hasClientAccess(supabase, advisorData.id, clientId, client.advisor_id))) {
            throw new Error("Access denied: You do not have access to this client");
        }

        // 3. Get document ID from code
        const { data: docDef, error: docDefError } = await supabase
            .from("required_documents")
            .select("id, ghl_tag")
            .eq("code", documentCode)
            .single();

        if (docDefError || !docDef) throw new Error("Document type not found");

        const supabaseAdmin = createAdminClient();

        // Resolve which business this removal targets. Mirrors
        // requestDocuments / approveDocumentCategory: client-scoped doc
        // codes target the primary so the single shared row is removed,
        // business-scoped codes target the active tab so a sibling
        // business's request isn't collaterally wiped.
        const { data: primary } = await supabaseAdmin
            .from("business_profiles")
            .select("id")
            .eq("client_vault_id", clientId)
            .eq("is_primary", true)
            .maybeSingle();
        const primaryId = primary?.id ?? null;
        const resolvedBusinessProfileId = isClientScopedDoc(documentCode)
            ? primaryId
            : (businessProfileId ?? primaryId);

        // 4. CLOSE the slot (is_active=false), scoped to this business — never
        // delete it. The GHL tag webhook re-inserts any requested_* slot that
        // has no row (insert-only, ON CONFLICT DO NOTHING), so a deleted slot
        // came back on the contact's next tag change. A closed row is a
        // tombstone the webhook can't reopen; requestDocuments' upsert sets
        // is_active=true, so staff can still re-request it deliberately.
        const closeQuery = supabaseAdmin
            .from("client_dynamic_documents")
            .update({ is_active: false })
            .eq("user_id", client.user_id)
            .eq("document_id", docDef.id);
        if (resolvedBusinessProfileId) {
            closeQuery.eq("business_profile_id", resolvedBusinessProfileId);
        } else {
            closeQuery.is("business_profile_id", null);
        }
        const { error: closeError } = await closeQuery;

        if (closeError) throw new Error(`Failed to remove document request: ${closeError.message}`);

        // 4.1 Stop GHL chasing the client for it: drop the requested_* tag once
        // no business on this client still has the slot open, then refresh the
        // outstanding-docs field. Best-effort — the vault is already correct.
        if (client.ghl_contact_id && process.env.GHL_TOKEN) {
            try {
                const { count: stillOpen } = await supabaseAdmin
                    .from("client_dynamic_documents")
                    .select("id", { count: "exact", head: true })
                    .eq("user_id", client.user_id)
                    .eq("document_id", docDef.id)
                    .eq("is_active", true);
                const tag = docDef.ghl_tag || `requested_${documentCode}`;
                if (!stillOpen) await ghlRemoveTags(client.ghl_contact_id, [tag]);

                const { syncOutstandingDocuments } = await import("@/lib/outstanding-documents");
                await syncOutstandingDocuments(client.user_id, client.ghl_contact_id, process.env.GHL_TOKEN);
            } catch (ghlError) {
                console.error("GHL sync after document removal failed (non-fatal):", ghlError);
            }
        }

        // 5. Check if completion is now 100% and update status if needed
        // (Optional: we could leave it as is and let the UI/advisor handle it,
        // but for a truly dynamic feel, we might want to reset if it was 'documents_requested')

        // 6. Revalidate
        revalidatePath(`/advisor/dashboard/clients/${clientId}`);

        return { success: true };
    } catch (error: any) {
        console.error("Exception in removeRequestedDocument:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * approveDocumentCategory
 * 
 * Allows an advisor to mark a category as approved.
 */
export async function approveDocumentCategory(clientId: string, docCode: string, businessProfileId?: string | null) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        const { data: client } = await supabase
            .from("client_data_vault")
            .select("id, advisor_id, user_id, ghl_contact_id")
            .eq("id", clientId)
            .single();

        if (!client) throw new Error("Client not found");

        // Underwriting and admin approve too, not just the assigned advisor.
        // They have no `advisors` row, so the advisor-ownership check below can
        // never pass for them — which left every document UW uploads themselves
        // stuck at "ready for audit" with no control on their own page to clear
        // it. In the final phase the advisor or an admin sends the file over
        // Slack and UW files it; the review already happened off-screen.
        // (Mirrors the role escape hatch renameClientFile has had all along.)
        const { data: callerRole } = await supabase
            .from("users")
            .select("role")
            .eq("id", advisorUser.id)
            .single();
        const isStaffApprover = callerRole?.role === "underwriting" || callerRole?.role === "admin";

        if (!isStaffApprover) {
            const { data: advisorData } = await supabase
                .from("advisors")
                .select("id")
                .eq("user_id", advisorUser.id)
                .single();

            if (!advisorData || !(await hasClientAccess(supabase, advisorData.id, clientId, client.advisor_id))) {
                throw new Error("Access denied");
            }
        }

        const supabaseAdmin = createAdminClient();
        // Resolve which business this approval belongs to. Callers pass the
        // active tab; client-scoped doc codes (driver's license, MyScoreIQ,
        // PFS) always stamp against the primary so one approval row serves
        // every business tab (the read-side matcher surfaces it on all tabs).
        const { data: primary } = await supabaseAdmin
            .from("business_profiles")
            .select("id")
            .eq("client_vault_id", clientId)
            .eq("is_primary", true)
            .maybeSingle();
        const primaryId = primary?.id ?? null;

        const resolvedBusinessProfileId = isClientScopedDoc(docCode)
            ? primaryId
            : (businessProfileId ?? primaryId);

        const { error } = await supabaseAdmin
            .from("document_category_approvals")
            .upsert({
                client_vault_id: clientId,
                business_profile_id: resolvedBusinessProfileId,
                doc_code: docCode,
                approved_by: advisorUser.id,
                approved_at: new Date().toISOString()
            }, { onConflict: 'business_profile_id, doc_code' });

        if (error) {
            console.error("Supabase error in approveDocumentCategory:", error);
            throw error;
        }

        // 4. Clear 'rejected' status on documents in this category
        await supabaseAdmin
            .from("user_documents")
            .update({ status: 'ready', metadata: {} }) // Clear rejection reason too
            .eq("user_id", client.user_id)
            .eq("doc_code", docCode)
            .eq("status", "rejected");

        if (client.ghl_contact_id && process.env.GHL_TOKEN) {
            const { syncOutstandingDocuments } = await import("@/lib/outstanding-documents");
            await syncOutstandingDocuments(client.user_id, client.ghl_contact_id, process.env.GHL_TOKEN);

            // If this approval was the last one — every required doc is now
            // advisor-approved — tag the GHL contact so the doc-chase bot stops.
            // Add-only and self-contained: nothing else in the vault/UW flow is
            // touched. Non-fatal so it can't block the approval.
            try {
                const { isVaultFullyApproved, VAULT_COMPLETED_TAG } = await import("@/lib/outstanding-documents");
                if (await isVaultFullyApproved(client.user_id)) {
                    await ghlAddTags(client.ghl_contact_id, [VAULT_COMPLETED_TAG]);
                    console.log(`✅ ${VAULT_COMPLETED_TAG} tag added for client ${clientId}`);
                }
            } catch (tagErr) {
                console.error("⚠️ vault_completed tag failed (non-fatal):", tagErr);
            }
        }

        revalidatePath(`/advisor/dashboard/clients/${clientId}`);
        return { success: true };
    } catch (error: any) {
        console.error("Exception in approveDocumentCategory:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * rejectDocumentCategory
 * 
 * Allows an advisor to reject a document category, notify the client,
 * and provide feedback on why it was rejected.
 */
export async function rejectDocumentCategory(clientId: string, docCode: string, docLabel: string, reason: string, businessProfileId?: string | null) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        // 1. Verify advisor ownership
        const { data: client } = await supabase
            .from("client_data_vault")
            .select("id, advisor_id, client_email, client_name, user_id, ghl_contact_id")
            .eq("id", clientId)
            .single();

        if (!client) throw new Error("Client not found");

        // Underwriters review packets in the Review tab and are the ones who
        // can say what is wrong with a document — but they have no `advisors`
        // row, so the ownership check below could never pass and every reject
        // came back "Access denied". Mirrors approveDocumentCategory's bypass
        // (user decision 2026-09-17).
        const { data: callerRole } = await supabase
            .from("users")
            .select("role, first_name, last_name, email")
            .eq("id", advisorUser.id)
            .single();
        const isStaffApprover = callerRole?.role === "underwriting" || callerRole?.role === "admin";

        const { data: advisorData } = await supabase
            .from("advisors")
            .select("id, first_name, last_name, email")
            .eq("user_id", advisorUser.id)
            .single();

        if (!isStaffApprover) {
            if (!advisorData || !(await hasClientAccess(supabase, advisorData.id, clientId, client.advisor_id))) {
                throw new Error("Access denied");
            }
        }

        // Who the client sees on the rejection email. Staff callers have no
        // advisors row, so fall back to their `users` record.
        const reviewer = advisorData ?? callerRole ?? null;
        const reviewerName = [reviewer?.first_name, reviewer?.last_name]
            .filter(Boolean)
            .join(" ")
            .trim() || "Your advisor";
        const reviewerEmail = reviewer?.email ?? null;

        const supabaseAdmin = createAdminClient();

        // Resolve the business this rejection belongs to. Mirrors
        // approveDocumentCategory: client-scoped doc codes (DL/MyScoreIQ/PFS)
        // always target the primary business so a single row serves every
        // tab via the read-side matcher.
        const { data: primary } = await supabaseAdmin
            .from("business_profiles")
            .select("id")
            .eq("client_vault_id", clientId)
            .eq("is_primary", true)
            .maybeSingle();
        const primaryId = primary?.id ?? null;
        const resolvedBusinessProfileId = isClientScopedDoc(docCode)
            ? primaryId
            : (businessProfileId ?? primaryId);

        // 2. Delete any existing approval, scoped to this business. Without
        // the business scope, rejecting on Business B used to wipe Business
        // A's approval for the same doc code — data corruption visible to
        // the client.
        {
            const approvalDelete = supabaseAdmin
                .from("document_category_approvals")
                .delete()
                .eq("client_vault_id", clientId)
                .eq("doc_code", docCode);
            if (resolvedBusinessProfileId) {
                approvalDelete.eq("business_profile_id", resolvedBusinessProfileId);
            } else {
                approvalDelete.is("business_profile_id", null);
            }
            await approvalDelete;
        }

        // 3. Update documents in this category to 'rejected' status and
        // store reason — scoped to the same business so uploads on a
        // sibling business aren't flipped to rejected.
        const userDocsUpdate = supabaseAdmin
            .from("user_documents")
            .update({
                status: 'rejected',
                metadata: {
                    rejection_reason: reason,
                    rejected_at: new Date().toISOString(),
                    rejected_by: advisorUser.id
                }
            })
            .eq("user_id", client.user_id)
            .eq("doc_code", docCode);
        if (resolvedBusinessProfileId && !isClientScopedDoc(docCode)) {
            userDocsUpdate.eq("business_profile_id", resolvedBusinessProfileId);
        }
        const { error: updateError } = await userDocsUpdate;

        if (updateError) {
            console.error("❌ Error updating document status:", updateError);
        } else {
            console.log(`✅ Documents in ${docCode} marked as rejected with reason: ${reason}`);
        }

        // 4. Create In-App Notification
        await supabaseAdmin
            .from("in_app_notifications")
            .insert({
                user_id: client.user_id,
                client_id: clientId,
                title: `Action Required: ${docLabel}`,
                message: `Your advisor has requested a replacement for ${docLabel}. Reason: ${reason}`
            });

        // 5. Send Email Notification (CC primary advisor + followers)
        try {
            const { send_document_rejection_email } = await import("@/lib/email");
            const { getFollowerEmailsForClient } = await import("@/lib/followers");
            const follower_emails = await getFollowerEmailsForClient(supabaseAdmin, clientId);
            const cc_emails = [reviewerEmail, ...follower_emails]
                .filter((e): e is string => typeof e === "string" && e.includes("@"));

            await send_document_rejection_email({
                client_name: client.client_name,
                client_email: client.client_email,
                doc_label: docLabel,
                rejection_reason: reason,
                advisor_name: reviewerName,
                advisor_cc_emails: cc_emails,
                login_url: `${process.env.NEXT_PUBLIC_SITE_URL || 'https://vault.creditbanc.io'}/auth/login`
            });
        } catch (emailErr) {
            console.error("Failed to send rejection email:", emailErr);
        }

        if (client.ghl_contact_id && process.env.GHL_TOKEN) {
            const { syncOutstandingDocuments } = await import("@/lib/outstanding-documents");
            await syncOutstandingDocuments(client.user_id, client.ghl_contact_id, process.env.GHL_TOKEN);
        }

        revalidatePath(`/advisor/dashboard/clients/${clientId}`);
        return { success: true };
    } catch (error: any) {
        console.error("Exception in rejectDocumentCategory:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * renameClientFile
 * 
 * Allows an advisor to update the display name (custom_label) of a file.
 */
export async function renameClientFile(clientId: string, documentId: string, newLabel: string) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        const { data: client } = await supabase
            .from("client_data_vault")
            .select("id, advisor_id")
            .eq("id", clientId)
            .single();

        if (!client) throw new Error("Client not found");

        // Verify advisor ownership OR check if user is an underwriter
        const { data: userData } = await supabase
            .from("users")
            .select("role")
            .eq("id", advisorUser.id)
            .single();

        const isUnderwriter = userData?.role === "underwriting";

        if (!isUnderwriter) {
            const { data: advisorData } = await supabase
                .from("advisors")
                .select("id")
                .eq("user_id", advisorUser.id)
                .single();

            if (!advisorData || !(await hasClientAccess(supabase, advisorData.id, client.id, client.advisor_id))) {
                throw new Error("Access denied");
            }
        }

        const supabaseAdmin = createAdminClient();
        const { error } = await supabaseAdmin
            .from("user_documents")
            .update({ custom_label: newLabel })
            .eq("id", documentId);

        if (error) throw error;

        // Mark the name as hand-typed so filing this document into a group
        // never rebuilds over it. See markLabelAsManual.
        await markLabelAsManual(supabaseAdmin, documentId);

        revalidatePath(`/advisor/dashboard/clients/${clientId}`);
        return { success: true };
    } catch (error: any) {
        console.error("Exception in renameClientFile:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * generateMagicLink
 * 
 * Allows an advisor to generate a one-time magic login link for a client.
 * Returns the secure action link which can be shared manually.
 */
export async function generateMagicLink(clientId: string) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();
        
        // 1. Get authenticated advisor
        const { data: { user: advisorUser } } = await supabase.auth.getUser();
        if (!advisorUser) throw new Error("Unauthorized");

        // 2. Fetch client email and verify ownership
        const { data: client, error: clientError } = await supabase
            .from("client_data_vault")
            .select("client_email, advisor_id")
            .eq("id", clientId)
            .single();

        if (clientError || !client) throw new Error("Client not found");

        const { data: advisorData } = await supabase
            .from("advisors")
            .select("id")
            .eq("user_id", advisorUser.id)
            .single();

        if (!advisorData || !(await hasClientAccess(supabase, advisorData.id, clientId, client.advisor_id))) {
            throw new Error("Access denied: You do not have access to this client");
        }

        // 3. Generate Magic Link via Admin Client
        const supabaseAdmin = createAdminClient();
        const { data, error } = await supabaseAdmin.auth.admin.generateLink({
            type: 'magiclink',
            email: client.client_email,
        });

        if (error) throw new Error(`Failed to generate link: ${error.message}`);
        
        const hashed_token = data.properties.hashed_token;
        if (!hashed_token) throw new Error("Supabase did not return a hashed_token for the magic link.");

        // 4. Construct our PKCE-compatible /auth/confirm link
        const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://vault.creditbanc.io";
        const confirmUrl = `${siteUrl}/auth/confirm?token_hash=${hashed_token}&type=email&next=/dashboard`;

        return { success: true, link: confirmUrl };
    } catch (error: any) {
        console.error("Exception in generateMagicLink:", error);
        return { success: false, error: error.message || "An unexpected error occurred" };
    }
}

/**
 * getClientOwners / updateClientOwners
 *
 * Load and save a client's beneficial owners for the Edit profile modal.
 * Owner 1 lives on client_data_vault (owner_1_* + ssn + home address);
 * owners 2-5 live in business_owners, one list per client shared across
 * every business (see src/lib/owners.ts). SSNs never leave the server —
 * getClientOwners returns only last-4, and updateClientOwners never logs
 * `input`.
 */
export async function getClientOwners(clientId: string) {
    try {
        const supabase = await createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) throw new Error("Unauthorized");
        const { data: client } = await supabase
            .from("client_data_vault").select("advisor_id").eq("id", clientId).single();
        if (!client) throw new Error("Client not found");
        await assertCanEditProfile(supabase, user.id, clientId, client.advisor_id);

        const admin = createAdminClient();
        const [{ available, owners }, { data: v }] = await Promise.all([
            loadClientOwners(admin, clientId),
            admin.from("client_data_vault")
                .select(
                    "owner_1_ownership_pct, owner_1_dob, ssn, owner_1_street, owner_1_city, owner_1_state, owner_1_zip, home_address, " +
                    "owner_2_name, owner_2_ownership_pct, owner_3_name, owner_3_ownership_pct, " +
                    "owner_4_name, owner_4_ownership_pct, owner_5_name, owner_5_ownership_pct"
                )
                .eq("id", clientId).single(),
        ]);
        const vault = (v ?? {}) as Record<string, any>;
        const ssn = String(vault.ssn ?? "").replace(/\D/g, "");
        // Show the address every lender actually sees: structured columns, else
        // parsed from onboarding's free-text home_address (most vaults). An
        // unchanged address then saves as a no-op instead of erasing it.
        const address = resolveOwner1Address({
            ssn: null,
            owner_1_street: vault.owner_1_street ?? null,
            owner_1_city: vault.owner_1_city ?? null,
            owner_1_state: vault.owner_1_state ?? null,
            owner_1_zip: vault.owner_1_zip ?? null,
            home_address: vault.home_address ?? null,
        });
        // Co-owners that exist only on the legacy owner_N_* columns are shown
        // as drafts, so the next save keeps them rather than clearing them.
        const drafts = available ? legacyOwnerDrafts(vault, owners) : [];
        return {
            success: true as const,
            available,
            owners: [...owners.map(maskOwner), ...drafts].sort((a, b) => a.position - b.position),
            owner1: {
                ownership_pct: vault.owner_1_ownership_pct ?? null,
                dob: vault.owner_1_dob ?? null,
                ssn_last4: ssn.length === 9 ? ssn.slice(-4) : null,
                street: address.street,
                city: address.city,
                state: address.state,
                zip: address.zip,
            },
        };
    } catch (error: any) {
        return { success: false as const, error: error.message || "Could not load owners" };
    }
}

export async function updateClientOwners(clientId: string, input: { owner1?: Owner1Input; owners: OwnerInput[] }) {
    await assertNotReadOnly();
    try {
        const supabase = await createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) throw new Error("Unauthorized");
        const { data: client } = await supabase
            .from("client_data_vault").select("advisor_id").eq("id", clientId).single();
        if (!client) throw new Error("Client not found");
        await assertCanEditProfile(supabase, user.id, clientId, client.advisor_id);

        const res = await saveClientOwners(createAdminClient(), clientId, input);
        if (!res.ok) return { success: false as const, error: res.error, unavailable: res.unavailable };
        revalidatePath(`/advisor/dashboard/clients/${clientId}`);
        return { success: true as const };
    } catch (error: any) {
        return { success: false as const, error: error.message || "Could not save owners" };
    }
}
