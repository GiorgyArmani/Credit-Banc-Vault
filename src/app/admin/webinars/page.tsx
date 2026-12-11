// src/app/admin/webinars/page.tsx
//
// Admin management of the partner webinar library: upload recordings, edit,
// hide, delete. Partners watch them at /partner/webinars.
// Spec: docs/superpowers/specs/2026-10-14-partner-webinars-design.md

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { listAllWebinars } from "@/lib/webinars";
import { WebinarUploadForm } from "./_components/webinar-upload-form";
import { WebinarAdminList } from "./_components/webinar-admin-list";

export const dynamic = "force-dynamic";

export default async function AdminWebinarsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");
  const { data: me } = await supabase.from("users").select("role").eq("id", user.id).maybeSingle();
  if (me?.role !== "admin") redirect("/dashboard");

  const { webinars, degraded } = await listAllWebinars();

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold text-cb-navy">Webinars</h1>
        <p className="mt-1 text-sm text-slate-600">
          Recordings of live sessions: every published video is visible to Tier 1 and Tier 2
          referral partners
        </p>
      </header>
      <WebinarUploadForm />
      {degraded && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
          Couldn&apos;t load the webinar library in full — refresh the page. Partners may see the same
          problem.
        </p>
      )}
      <WebinarAdminList webinars={webinars} />
    </div>
  );
}
