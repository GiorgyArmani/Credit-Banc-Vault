// Nodemailer talks SMTP over sockets, not fetch, so the sandbox fetch guard can't
// see it. Both transport factories (email.ts, partner-plus-email.ts) return this
// in the sandbox: it records the message in sandbox_outbox and sends nothing.

import type { SendMailOptions } from "nodemailer";
import { recordSandboxOutbound } from "@/lib/sandbox/outbound-guard";

function addresses(v: SendMailOptions["to"]): string {
  if (!v) return "";
  if (Array.isArray(v)) return v.map((a) => addresses(a)).join(", ");
  return typeof v === "string" ? v : (v.address ?? "");
}

export function sandboxMailTransport() {
  return {
    async sendMail(msg: SendMailOptions): Promise<{ messageId: string }> {
      await recordSandboxOutbound({
        channel: "email",
        target: addresses(msg.to),
        payload: { subject: msg.subject ?? null, from: addresses(msg.from), cc: addresses(msg.cc) },
      });
      return { messageId: "sandbox" };
    },
  };
}
