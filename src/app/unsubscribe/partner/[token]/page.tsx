// src/app/unsubscribe/partner/[token]/page.tsx
//
// Public opt-out for the referral-partner check-in emails (lib/partner-nudges).
// Same shape as /unsubscribe/[token]: the signed token is the authorization,
// GET changes nothing (link scanners pre-fetch), the button's POST opts out.

import { MailX, CheckCircle2, Lock } from "lucide-react";
import { BrandAuthShell, BrandNotice, CTA } from "@/components/marketing/brand-chrome";
import { createAdminClient } from "@/lib/supabase/admin";
import { unsubscribePartner, verifyPartnerUnsubscribeToken } from "@/lib/partner-nudges/unsubscribe";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Unsubscribe — Credit Banc",
  robots: { index: false, follow: false },
};

export default async function PartnerUnsubscribePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ done?: string; failed?: string }>;
}) {
  const { token } = await params;
  const { done, failed } = await searchParams;
  const partnerId = verifyPartnerUnsubscribeToken(token);

  if (!partnerId) {
    return (
      <BrandAuthShell width="md" showFooter={false}>
        <BrandNotice icon={<Lock className="h-8 w-8" />} title="This link isn't valid">
          <p>Reply to any of our emails and we&rsquo;ll take you off the list.</p>
        </BrandNotice>
      </BrandAuthShell>
    );
  }

  if (done) {
    return (
      <BrandAuthShell width="md" showFooter={false}>
        <BrandNotice icon={<CheckCircle2 className="h-8 w-8" />} title="You're unsubscribed">
          <p>You won&rsquo;t get any more check-in emails. Your referral link keeps working as before.</p>
        </BrandNotice>
      </BrandAuthShell>
    );
  }

  async function confirm() {
    "use server";
    const { redirect } = await import("next/navigation");
    const ok = await unsubscribePartner(createAdminClient(), partnerId!);
    redirect(`/unsubscribe/partner/${encodeURIComponent(token)}?${ok ? "done=1" : "failed=1"}`);
  }

  return (
    <BrandAuthShell width="md" showFooter={false}>
      <BrandNotice
        icon={<MailX className="h-8 w-8" />}
        title="Stop partner check-ins?"
        actions={
          <form action={confirm}>
            <button type="submit" className={CTA.primary}>
              Unsubscribe
            </button>
          </form>
        }
      >
        <p>We&rsquo;ll stop the occasional check-in emails. Your referral link and portal stay as they are.</p>
        {failed && (
          <p className="mt-3 font-semibold text-error">
            Something went wrong and you&rsquo;re still subscribed. Please try again.
          </p>
        )}
      </BrandNotice>
    </BrandAuthShell>
  );
}
