import { describe, expect, it } from "vitest";
import { ptlSwitch } from "../ptl-flow";

describe("ptlSwitch", () => {
  it("starts the flow when PTL becomes the only loan type", () => {
    expect(ptlSwitch("Term Loan", "Personal Term Loan")).toBe("start");
    expect(ptlSwitch(null, "Personal Term Loan")).toBe("start");
    expect(ptlSwitch("", " Personal Term Loan ")).toBe("start");
    // Was mixed, now single-product: only now does the PTL application apply.
    expect(ptlSwitch("Line of Credit, Personal Term Loan", "Personal Term Loan")).toBe("start");
  });

  it("does not re-start on a file that is already PTL-only", () => {
    expect(ptlSwitch("Personal Term Loan", "Personal Term Loan")).toBeNull();
  });

  it("flags PTL newly added next to other loan types", () => {
    expect(ptlSwitch("Line of Credit", "Line of Credit, Personal Term Loan")).toBe("mixed");
    expect(ptlSwitch(null, "Personal Term Loan, Other")).toBe("mixed");
  });

  it("ignores edits that do not bring PTL in", () => {
    expect(ptlSwitch("Term Loan", "SBA Loan")).toBeNull();
    expect(ptlSwitch("Personal Term Loan", "Term Loan")).toBeNull();
    expect(ptlSwitch("Personal Term Loan", "")).toBeNull();
    // Already mixed, still mixed: nothing new to say.
    expect(ptlSwitch("Line of Credit, Personal Term Loan", "Personal Term Loan, Line of Credit")).toBeNull();
    // Was PTL-only, another product added: PTL was already there.
    expect(ptlSwitch("Personal Term Loan", "Personal Term Loan, Other")).toBeNull();
  });
});
