import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOutboundGuard, isAllowedOutbound } from "../sandbox/outbound-guard";

const SUPA = "https://abc.supabase.co";
const realFetch = globalThis.fetch;

describe("isAllowedOutbound", () => {
  const allowed = [SUPA];
  it("allows the Supabase origin", () => {
    expect(isAllowedOutbound(`${SUPA}/rest/v1/x`, allowed)).toBe(true);
  });
  it("blocks an outside host", () => {
    expect(isAllowedOutbound("https://services.leadconnectorhq.com/contacts", allowed)).toBe(false);
  });
  it("compares origins, not prefixes", () => {
    expect(isAllowedOutbound("https://abc.supabase.co.evil.com/x", allowed)).toBe(false);
  });
  it("allows relative URLs (same app)", () => {
    expect(isAllowedOutbound("/api/x", allowed)).toBe(true);
  });
});

describe("installOutboundGuard", () => {
  const stub = vi.fn(async () => new Response("ok"));
  const record = vi.fn(async () => {});

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPA);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://sandbox.vault.example");
    stub.mockClear();
    record.mockClear();
    globalThis.fetch = stub as unknown as typeof fetch;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    globalThis.fetch = realFetch;
  });

  it("does not wrap fetch outside the sandbox", () => {
    vi.stubEnv("APP_ENV", "");
    installOutboundGuard({ record });
    expect(globalThis.fetch).toBe(stub);
  });

  describe("in the sandbox", () => {
    beforeEach(() => {
      vi.stubEnv("APP_ENV", "sandbox");
      installOutboundGuard({ record });
    });

    it("refuses and records an outside call without sending it", async () => {
      await expect(
        fetch("https://services.leadconnectorhq.com/contacts", { method: "POST", body: '{"a":1}' }),
      ).rejects.toThrow("Sandbox blocked outbound request to services.leadconnectorhq.com");
      expect(stub).not.toHaveBeenCalled();
      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({ channel: "http", target: "POST https://services.leadconnectorhq.com/contacts" }),
      );
    });

    it("lets Supabase and the app's own origin through", async () => {
      await fetch(`${SUPA}/rest/v1/sandbox_outbox`, { method: "POST" });
      await fetch("https://sandbox.vault.example/api/x");
      expect(stub).toHaveBeenCalledTimes(2);
      expect(record).not.toHaveBeenCalled();
    });

    it("classifies Request and URL inputs by their URL", async () => {
      await expect(fetch(new Request("https://api.signwell.com/x"))).rejects.toThrow("api.signwell.com");
      await expect(fetch(new URL("https://api.signwell.com/y"))).rejects.toThrow("api.signwell.com");
      expect(stub).not.toHaveBeenCalled();
    });

    it("still refuses when recording fails", async () => {
      record.mockRejectedValueOnce(new Error("db down"));
      await expect(fetch("https://hooks.slack.com/x")).rejects.toThrow("Sandbox blocked outbound request to hooks.slack.com");
    });

    it("installs only once", () => {
      const wrapped = globalThis.fetch;
      installOutboundGuard({ record });
      expect(globalThis.fetch).toBe(wrapped);
    });
  });
});
