// Where a client came from. The one list behind the creation forms, the client
// file and (later) the lead-source stats. Stored on client_data_vault as
// lead_source (a value below) + lead_source_detail (the social platform, or the
// free text typed for "Other"). Migration 20261216_lead_source.

export const LEAD_SOURCES = [
  { value: "email", label: "Email" },
  { value: "text", label: "Text" },
  { value: "substack", label: "Substack" },
  { value: "social_media", label: "Social Media" },
  { value: "self_sourced", label: "Self-Sourced" },
  { value: "website_search", label: "Website/Search" },
  { value: "referral_partner", label: "Referral Partner" },
  { value: "other", label: "Other" },
] as const;

export const SOCIAL_PLATFORMS = ["Facebook", "LinkedIn", "Instagram"] as const;

export type ParsedLeadSource =
  | { ok: true; lead_source: string | null; lead_source_detail: string | null }
  | { ok: false; error: string };

/** Validates what a form sent and returns the two column values to store. */
export function parseLeadSource(source: unknown, detail: unknown): ParsedLeadSource {
  const value = typeof source === "string" ? source.trim() : "";
  if (!value) return { ok: true, lead_source: null, lead_source_detail: null };
  if (!LEAD_SOURCES.some((s) => s.value === value)) {
    return { ok: false, error: "Lead source is not a valid option." };
  }

  const text = typeof detail === "string" ? detail.trim() : "";
  if (value === "social_media") {
    if (!(SOCIAL_PLATFORMS as readonly string[]).includes(text)) {
      return { ok: false, error: `Pick the social media platform (${SOCIAL_PLATFORMS.join(", ")}).` };
    }
    return { ok: true, lead_source: value, lead_source_detail: text };
  }
  // Only "Other" carries free text; a detail left over from a previous pick is dropped.
  return { ok: true, lead_source: value, lead_source_detail: value === "other" && text ? text.slice(0, 200) : null };
}

/**
 * The lead source as GHL contact custom fields: the option label and its
 * detail. Each is sent only when its field id is configured
 * (GHL_CF_LEAD_SOURCE / GHL_CF_LEAD_SOURCE_DETAIL) — the env var is the only
 * source of field ids, so this is inert until someone sets them. The detail
 * goes out even when empty so a changed source never leaves a stale platform.
 */
export function leadSourceGhlFields(source: string | null, detail: string | null): { id: string; value: string }[] {
  if (!source) return [];
  return [
    { id: process.env.GHL_CF_LEAD_SOURCE, value: formatLeadSource(source, null) },
    { id: process.env.GHL_CF_LEAD_SOURCE_DETAIL, value: detail ?? "" },
  ].filter((field): field is { id: string; value: string } => !!field.id);
}

/** "Social Media — Facebook", "Other — trade show", "Email"; "" when none is recorded. */
export function formatLeadSource(source: string | null | undefined, detail: string | null | undefined): string {
  if (!source) return "";
  const label = LEAD_SOURCES.find((s) => s.value === source)?.label ?? source;
  return detail ? `${label} — ${detail}` : label;
}
