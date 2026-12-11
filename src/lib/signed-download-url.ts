/**
 * Add a save-as filename to a Supabase signed URL.
 *
 * Use this instead of createSignedUrl's `{ download: name }` option: storage-js
 * pastes the name into the query string raw and only runs encodeURI over the
 * result, which leaves `&`, `#` and `?` alone. "Profit & Loss.pdf" was served
 * as "Profit " — no extension, so the saved file looked corrupted (392 of
 * 4,087 documents had such a name on 2026-12-11).
 */
export function withDownloadName(signedUrl: string, fileName: string): string {
  return `${signedUrl}${signedUrl.includes("?") ? "&" : "?"}download=${encodeURIComponent(fileName)}`;
}
