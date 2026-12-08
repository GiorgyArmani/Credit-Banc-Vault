import { describe, expect, it } from "vitest";
import { ssnFromSignedApplication } from "../signed-application-ssn";

// SignWell returns fields as one array per file.
const doc = (value: unknown, api_id = "application_client_ssn") => ({
  fields: [[{ api_id: "application_taxid", value: "12-3456789" }, { api_id, value }]],
});

describe("ssnFromSignedApplication", () => {
  it("reads the owner SSN however the client typed it", () => {
    expect(ssnFromSignedApplication(doc("123456789"))).toBe("123-45-6789");
    expect(ssnFromSignedApplication(doc("123-45-6789"))).toBe("123-45-6789");
    expect(ssnFromSignedApplication(doc(" 123 45 6789 "))).toBe("123-45-6789");
  });

  it("refuses anything that is not exactly nine digits", () => {
    expect(ssnFromSignedApplication(doc(""))).toBeNull();
    expect(ssnFromSignedApplication(doc(null))).toBeNull();
    expect(ssnFromSignedApplication(doc("12345678"))).toBeNull();
    expect(ssnFromSignedApplication(doc("1234567890"))).toBeNull();
  });

  it("never takes the co-owner's SSN or the EIN for the owner's", () => {
    expect(ssnFromSignedApplication(doc("987654321", "application_client2_ssn"))).toBeNull();
    expect(ssnFromSignedApplication({ fields: [] })).toBeNull();
    expect(ssnFromSignedApplication(null)).toBeNull();
  });
});
