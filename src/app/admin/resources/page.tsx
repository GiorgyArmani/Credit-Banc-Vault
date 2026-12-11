// src/app/admin/resources/page.tsx
//
// Admin management of the referral partner resource library: upload documents,
// edit, hide, delete. Partners open them at /partner/resources.

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { listAllResources } from "@/lib/partner-resources";
import { ResourceUploadForm } from "./_components/resource-upload-form";
import { ResourceAdminList } from "./_components/resource-admin-list";

export const dynamic = "force-dynamic";

export default async function AdminResourcesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");
  const { data: me } = await supabase.from("users").select("role").eq("id", user.id).maybeSingle();
  if (me?.role !== "admin") redirect("/dashboard");

  const { resources, degraded } = await listAllResources();

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold text-cb-navy">Resource library</h1>
        <p className="mt-1 text-sm text-slate-600">
          Documents for referral partners: every published file is visible to Tier 1 and Tier 2
          referral partners
        </p>
      </header>
      <ResourceUploadForm />
      {degraded ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
          Couldn&apos;t load the resource library — refresh the page. Partners may see the same
          problem.
        </p>
      ) : (
        <ResourceAdminList resources={resources} />
      )}
    </div>
  );
}
