// Body validation for the shared client intake. Moved verbatim from
// /api/client-signup (STEP 1 + NORMALIZE PHONE): same checks, same order, same
// error strings — the advisor form and (phase 2) the ISO API both depend on them.

import { formatPhoneUS, isValidUsPhone, toE164 } from '@/lib/phone';

/**
 * Validates email format
 */
function is_valid_email(email: string): boolean {
  const email_regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return email_regex.test(email);
}

/**
 * Validates number is positive and greater than 0
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function is_valid_positive_number(value: any): boolean {
  const num = parseFloat(value);
  return !isNaN(num) && num > 0;
}

/**
 * A co-owner share as sent by the form: blank/missing → null (a required
 * field, reported by validateOwners), otherwise the number — possibly NaN,
 * which validateOwners also reports rather than coercing to 0.
 */
export function blankToNullPct(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  return Number(value);
}

/**
 * Validates ownership percentages sum to exactly 100
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function validate_ownership_percentages(body: any): { valid: boolean; message?: string } {
  let total = 0;

  if (body.owner_1_ownership_pct) {
    total += parseFloat(body.owner_1_ownership_pct);
  }
  if (body.owner_2_ownership_pct) {
    total += parseFloat(body.owner_2_ownership_pct);
  }
  if (body.owner_3_ownership_pct) {
    total += parseFloat(body.owner_3_ownership_pct);
  }
  if (body.owner_4_ownership_pct) {
    total += parseFloat(body.owner_4_ownership_pct);
  }
  if (body.owner_5_ownership_pct) {
    total += parseFloat(body.owner_5_ownership_pct);
  }

  // Allow small rounding difference (0.01%)
  if (Math.abs(total - 100) > 0.01) {
    return {
      valid: false,
      message: `Ownership percentages must sum to 100% (currently ${total}%)`
    };
  }

  return { valid: true };
}

export type IntakeValidation = { ok: true; phoneE164: string } | { ok: false; error: string };

/**
 * Every check that must pass before anything is created. On success,
 * body.client_phone is rewritten to its display form (as before) and the E.164
 * form is returned for GHL.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function validateIntakeBody(body: any): IntakeValidation {
  // Validación de campos requeridos básicos
  if (!body.client_name || !body.company_name || !body.client_email) {
    return { ok: false, error: 'Missing required fields: client_name, company_name, client_email' };
  }

  // Validate email format
  if (!is_valid_email(body.client_email)) {
    return { ok: false, error: 'The provided email is not valid' };
  }

  // Validate capital_requested is numeric
  if (!is_valid_positive_number(body.capital_requested)) {
    return { ok: false, error: 'Requested capital must be a number greater than 0' };
  }

  // Validar porcentajes de ownership
  const ownership_validation = validate_ownership_percentages(body);
  if (!ownership_validation.valid) {
    return { ok: false, error: ownership_validation.message! };
  }

  // Validate EVERY field that maps to a NOT NULL column in client_data_vault
  // BEFORE we create anything. Otherwise a missing numeric/date field slips
  // through to STEP 5 (the vault upsert) and dies on a not-null constraint —
  // but only AFTER the auth user, the unified profile rows (STEP 2.5), and the
  // GHL contact (STEP 4) have already been created, leaving a half-built
  // "ghost" client behind (no docs requested, incomplete info). Reject the bad
  // request here so nothing is ever created from an incomplete form.
  const missing_fields: string[] = [];

  // Required text/date fields — an empty value yields a broken record even
  // though "" technically satisfies a NOT NULL text column.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const required_text: Record<string, any> = {
    client_phone: body.client_phone,
    company_state: body.company_state,
    company_zip_code: body.company_zip_code,
    loan_purpose: body.loan_purpose,
    proposed_loan_type: body.proposed_loan_type,
    legal_entity_type: body.legal_entity_type,
    business_start_date: body.business_start_date,
    number_of_owners: body.number_of_owners,
    owner_1_name: body.owner_1_name,
    credit_score: body.credit_score,
    funding_eta: body.funding_eta,
  };
  for (const [key, val] of Object.entries(required_text)) {
    if (val === undefined || val === null || String(val).trim() === '') {
      missing_fields.push(key);
    }
  }

  // Required numeric fields — must parse to a finite, positive number.
  if (!is_valid_positive_number(body.avg_monthly_deposits)) missing_fields.push('avg_monthly_deposits');
  if (!is_valid_positive_number(body.avg_annual_revenue)) missing_fields.push('avg_annual_revenue');
  if (!is_valid_positive_number(body.owner_1_ownership_pct)) missing_fields.push('owner_1_ownership_pct');

  // employees_count: required non-negative integer (0 employees is valid, so
  // is_valid_positive_number — which requires > 0 — can't be used here).
  {
    const ec = parseInt(body.employees_count, 10);
    if (
      body.employees_count === undefined ||
      body.employees_count === null ||
      String(body.employees_count).trim() === '' ||
      !Number.isFinite(ec) ||
      ec < 0
    ) {
      missing_fields.push('employees_count');
    }
  }

  if (missing_fields.length > 0) {
    console.warn(`🚫 client-signup rejected — missing/invalid required fields: ${missing_fields.join(', ')}`);
    return {
      ok: false,
      error: `Missing or invalid required fields: ${missing_fields.join(', ')}. Please complete the form and try again.`,
    };
  }

  // ========== NORMALIZE PHONE ==========
  // Everything downstream (duplicate guard, GHL lookup, vault row, SMS) reads
  // body.client_phone, so it gets canonicalised once, here. The vault keeps
  // the display form; GHL gets E.164. Rejecting a partial number here beats
  // discovering it when the magic-link SMS silently fails to deliver.
  if (!isValidUsPhone(body.client_phone)) {
    console.warn(`🚫 client-signup rejected — invalid phone: ${body.client_phone}`);
    return { ok: false, error: 'Please enter a valid 10-digit US phone number.' };
  }
  body.client_phone = formatPhoneUS(body.client_phone);
  return { ok: true, phoneE164: toE164(body.client_phone)! };
}
