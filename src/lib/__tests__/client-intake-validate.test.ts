import { describe, expect, it } from "vitest";
import { validateIntakeBody } from "../client-intake/validate";

function validBody(): Record<string, unknown> {
  return {
    client_name: "Ana Roe",
    company_name: "Roe Plumbing LLC",
    client_email: "ana@example.com",
    client_phone: "3055550111",
    capital_requested: "50000",
    company_state: "FL",
    company_zip_code: "33133",
    loan_purpose: "Working capital",
    proposed_loan_type: "mca",
    legal_entity_type: "LLC",
    business_start_date: "2019-01-01",
    number_of_owners: "1",
    owner_1_name: "Ana Roe",
    owner_1_ownership_pct: "100",
    credit_score: "700",
    funding_eta: "Immediately",
    avg_monthly_deposits: "40000",
    avg_annual_revenue: "480000",
    employees_count: "4",
  };
}

describe("validateIntakeBody", () => {
  it("accepts a complete body and normalises the phone", () => {
    const body = validBody();
    expect(validateIntakeBody(body)).toEqual({ ok: true, phoneE164: "+13055550111" });
    expect(body.client_phone).toBe("(305) 555-0111");
  });

  it("names the three basic required fields", () => {
    expect(validateIntakeBody({ ...validBody(), client_email: "" })).toEqual({
      ok: false,
      error: "Missing required fields: client_name, company_name, client_email",
    });
  });

  it("rejects a malformed email", () => {
    expect(validateIntakeBody({ ...validBody(), client_email: "x@" })).toEqual({ ok: false, error: "The provided email is not valid" });
  });

  it("rejects zero capital", () => {
    expect(validateIntakeBody({ ...validBody(), capital_requested: 0 })).toEqual({
      ok: false,
      error: "Requested capital must be a number greater than 0",
    });
  });

  it("rejects ownership that doesn't sum to 100", () => {
    expect(validateIntakeBody({ ...validBody(), owner_1_ownership_pct: "60" })).toEqual({
      ok: false,
      error: "Ownership percentages must sum to 100% (currently 60%)",
    });
  });

  it("lists every missing or invalid required field, in order", () => {
    const r = validateIntakeBody({ ...validBody(), funding_eta: " ", employees_count: -1 });
    expect(r).toEqual({
      ok: false,
      error: "Missing or invalid required fields: funding_eta, employees_count. Please complete the form and try again.",
    });
  });

  it("accepts zero employees", () => {
    expect(validateIntakeBody({ ...validBody(), employees_count: 0 }).ok).toBe(true);
  });

  it("rejects a partial phone number", () => {
    expect(validateIntakeBody({ ...validBody(), client_phone: "555" })).toEqual({
      ok: false,
      error: "Please enter a valid 10-digit US phone number.",
    });
  });
});
