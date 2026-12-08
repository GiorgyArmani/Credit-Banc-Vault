import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sandbox/outbound-guard", () => ({ recordSandboxOutbound: vi.fn(async () => {}) }));

import { recordSandboxOutbound } from "@/lib/sandbox/outbound-guard";
import { sandboxMailTransport } from "../sandbox/mail";

describe("sandboxMailTransport", () => {
  it("records the email instead of sending it", async () => {
    const info = await sandboxMailTransport().sendMail({ to: "a@b.com", subject: "Hi", from: "x@y.com" });
    expect(info).toEqual({ messageId: "sandbox" });
    expect(recordSandboxOutbound).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "email", target: "a@b.com", payload: expect.objectContaining({ subject: "Hi" }) }),
    );
  });

  it("joins multiple recipients", async () => {
    await sandboxMailTransport().sendMail({ to: ["a@b.com", "c@d.com"], subject: "Hi" });
    expect(recordSandboxOutbound).toHaveBeenLastCalledWith(expect.objectContaining({ target: "a@b.com, c@d.com" }));
  });
});
