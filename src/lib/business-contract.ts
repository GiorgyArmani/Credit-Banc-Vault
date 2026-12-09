// src/lib/business-contract.ts
//
// The per-deal SignWell application: the one a client signs from the dashboard
// banner (usePendingContracts), as opposed to the onboarding contract that
// lives on client_data_vault. Issued when a business is added and when a file's
// loan type is edited to Personal Term Loan.

import { signWell } from "@/lib/signwell";

/**
 * Creates a Signwell envelope tied to a specific business + funding deal and
 * stamps the resulting signing URL + envelope ID onto the funding_deal row.
 *
 * Field source: business_profiles for company info, client_data_vault for
 * the human's identity (name, email, SSN, address). The vault's EIN and
 * street address pre-fill only the primary business's form. The Signwell template
 * itself stays the same as the primary onboarding flow — only the field
 * source switches. Personal Term Loan template path is preserved for the
 * minority of deals on that product.
 *
 * Returns true once the envelope is stamped on the deal, false when it was
 * skipped (no client email, template id not set, stamp failed). SignWell
 * errors bubble up to the caller's catch.
 */
export async function generateSignwellEnvelopeForBusiness(args: {
  admin: any;
  clientVaultId: string;
  businessId: string;
  fundingDealId: string;
}): Promise<boolean> {
  const { admin, clientVaultId, businessId, fundingDealId } = args;

  // Pull the client identity (for SSN/email/owner name) and the business
  // (for company fields). One read each — they're keyed lookups.
  const { data: vault } = await admin
    .from("client_data_vault")
    .select(
      "id, client_name, client_email, client_phone, ssn, ein, home_address, business_address, owner_1_ownership_pct"
    )
    .eq("id", clientVaultId)
    .maybeSingle();
  if (!vault || !vault.client_email) {
    console.warn("Signwell skip: client/vault not found or missing email");
    return false;
  }

  const { data: biz } = await admin
    .from("business_profiles")
    .select("id, is_primary, company_name, company_city, company_state, company_zip_code, legal_entity_type, business_start_date, industry, phone, avg_annual_revenue, avg_monthly_deposits")
    .eq("id", businessId)
    .maybeSingle();
  if (!biz) {
    console.warn("Signwell skip: business_profile not found");
    return false;
  }

  const { data: deal } = await admin
    .from("funding_deals")
    .select("id, capital_requested, proposed_loan_type, loan_purpose")
    .eq("id", fundingDealId)
    .maybeSingle();

  const isPersonalTermLoan = (deal?.proposed_loan_type || "") === "Personal Term Loan";
  const templateId = isPersonalTermLoan
    ? process.env.SIGNWELL_PTL_TEMPLATE_ID
    : process.env.SIGNWELL_TEMPLATE_ID;
  if (!templateId) {
    console.warn(`Signwell skip: ${isPersonalTermLoan ? "SIGNWELL_PTL_TEMPLATE_ID" : "SIGNWELL_TEMPLATE_ID"} not set`);
    return false;
  }

  const firstName = (vault.client_name || "").split(" ")[0] || "";
  const lastName = (vault.client_name || "").split(" ").slice(1).join(" ") || "";
  const today = new Date();
  const agreementDay = today.getDate().toString();
  const agreementMonth = today.toLocaleString("default", { month: "long" });

  // The vault's EIN and street address belong to the PRIMARY business; an
  // added business has neither stored, so the client types them on the form.
  const ein = biz.is_primary ? vault.ein ?? "" : "";
  const businessAddress = biz.is_primary ? vault.business_address ?? "" : "";

  let fields: Record<string, string>;
  if (isPersonalTermLoan) {
    fields = {
      application_client_firstname: firstName,
      application_client_lastname: lastName,
      application_client_ssn: vault.ssn || "",
      application_email: vault.client_email,
      funding_amount_requested: (deal?.capital_requested ?? "").toString(),
    };
  } else {
    fields = {
      application_business_name: biz.company_name ?? "",
      application_dba: "",
      application_taxid: ein,
      application_state_of_incorporation: biz.company_state ?? "",
      application_business_start_date: biz.business_start_date ?? "",
      application_industry: biz.industry ?? "",
      application_address: businessAddress,
      application_city: biz.company_city ?? "",
      application_state: biz.company_state ?? "",
      application_zip_code: biz.company_zip_code ?? "",
      physical_location_phone: vault.client_phone ?? "",
      preferred_contact_phone: vault.client_phone ?? "",
      application_cell: vault.client_phone ?? "",
      application_fax: "",
      application_email: vault.client_email,
      application_website: "",
      gross_annual_revenue: (biz.avg_annual_revenue ?? "").toString(),
      avg_monthly_cc_sales: (biz.avg_monthly_deposits ?? "").toString(),
      funding_amount_requested: (deal?.capital_requested ?? "").toString(),
      monthly_bank_deposit: (biz.avg_monthly_deposits ?? "").toString(),
      use_of_funds: deal?.loan_purpose ?? "",

      application_client_firstname: firstName,
      application_client_lastname: lastName,
      application_client_ownership: (vault.owner_1_ownership_pct ?? "").toString(),
      application_client_dob: "",
      application_client_ssn: vault.ssn ?? "",
      application_client_email2: vault.client_email,
      application_client_street_address: vault.home_address ?? "",
      application_client_city: "",
      application_client_state: "",
      application_client_zipcode: "",
      application_client_homephone: vault.client_phone ?? "",
      application_client_cellphone: vault.client_phone ?? "",
      application_client_name: vault.client_name ?? "",

      agreement_day: agreementDay,
      agreement_month: agreementMonth,
    };
  }

  const { signingUrl, embeddedSigningUrl, documentId } = await signWell.createDocument({
    templateId,
    recipientEmail: vault.client_email,
    recipientName: vault.client_name || vault.client_email,
    fields,
  });

  const baseUrl = embeddedSigningUrl || signingUrl;
  const contractUrl = `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}doc_id=${documentId}`;

  const { error: updErr } = await admin
    .from("funding_deals")
    .update({
      contract_url: contractUrl,
      signwell_envelope_id: documentId,
      // A deal whose earlier application was already signed gets a fresh one
      // to sign; the client's pending-contract banner reads this flag.
      contract_completed: false,
      contract_completed_at: null,
    })
    .eq("id", fundingDealId);
  if (updErr) {
    console.error("Failed to stamp contract on funding_deal:", updErr.message);
    return false;
  }
  return true;
}
