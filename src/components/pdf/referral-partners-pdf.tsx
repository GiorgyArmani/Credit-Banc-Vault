// src/components/pdf/referral-partners-pdf.tsx
//
// Monthly call sheet for referral partners: one section per activity bucket
// (sending / stale / never sent) so each group can be worked top to bottom.

import { Document, Page, View, Text, StyleSheet } from "@react-pdf/renderer";

export interface PartnerReportRow {
  name: string;
  company: string | null;
  email: string | null;
  phone: string | null;
  referred: number;
  funded: number;
  lastDeal: string; // already formatted, "" = never
  account: string; // "Active" / "Invite pending" / "No portal"
}

export interface PartnerReportSection {
  title: string;
  subtitle: string;
  rows: PartnerReportRow[];
}

const s = StyleSheet.create({
  page: { padding: 28, fontSize: 8.5, fontFamily: "Helvetica", color: "#0f172a" },
  h1: { fontSize: 16, fontFamily: "Helvetica-Bold" },
  meta: { fontSize: 9, color: "#64748b", marginTop: 3, marginBottom: 12 },
  summary: { flexDirection: "row", gap: 8, marginBottom: 14 },
  tile: { flex: 1, padding: 8, borderWidth: 1, borderColor: "#e2e8f0", borderRadius: 4 },
  tileNum: { fontSize: 14, fontFamily: "Helvetica-Bold" },
  tileLabel: { fontSize: 8, color: "#64748b", marginTop: 2 },
  h2: { fontSize: 11, fontFamily: "Helvetica-Bold", marginTop: 10 },
  sub: { fontSize: 8, color: "#64748b", marginBottom: 4 },
  head: { flexDirection: "row", backgroundColor: "#f1f5f9", paddingVertical: 4, fontFamily: "Helvetica-Bold" },
  row: { flexDirection: "row", paddingVertical: 4, borderBottomWidth: 0.5, borderBottomColor: "#e2e8f0" },
  empty: { color: "#94a3b8", paddingVertical: 4 },
});

const COLS: [keyof PartnerReportRow | "called", string, number][] = [
  ["name", "Partner", 2.2],
  ["phone", "Phone", 1.3],
  ["email", "Email", 2.4],
  ["referred", "Referred", 0.8],
  ["funded", "Funded", 0.7],
  ["lastDeal", "Last deal", 1.1],
  ["account", "Account", 1.1],
  ["called", "Called / notes", 1.6],
];

export function ReferralPartnersPDF({
  generatedAt,
  scope,
  sections,
}: {
  generatedAt: string;
  scope: string;
  sections: PartnerReportSection[];
}) {
  return (
    <Document title={`Referral partners — ${generatedAt}`}>
      <Page size="LETTER" orientation="landscape" style={s.page}>
        <Text style={s.h1}>Referral partner activity</Text>
        <Text style={s.meta}>
          Generated {generatedAt} · {scope}
        </Text>
        <View style={s.summary}>
          {sections.map((sec) => (
            <View key={sec.title} style={s.tile}>
              <Text style={s.tileNum}>{sec.rows.length}</Text>
              <Text style={s.tileLabel}>{sec.title}</Text>
            </View>
          ))}
        </View>
        {sections.map((sec) => (
          <View key={sec.title}>
            <Text style={s.h2}>
              {sec.title} ({sec.rows.length})
            </Text>
            <Text style={s.sub}>{sec.subtitle}</Text>
            <View style={s.head} fixed>
              {COLS.map(([, label, flex]) => (
                <Text key={label} style={{ flex, paddingHorizontal: 3 }}>
                  {label}
                </Text>
              ))}
            </View>
            {sec.rows.length === 0 && <Text style={s.empty}>None</Text>}
            {sec.rows.map((r, i) => (
              <View key={i} style={s.row} wrap={false}>
                {COLS.map(([key, label, flex]) => (
                  <Text key={label} style={{ flex, paddingHorizontal: 3 }}>
                    {key === "called"
                      ? ""
                      : key === "name"
                        ? r.company
                          ? `${r.name}\n${r.company}`
                          : r.name
                        : String(r[key] ?? "") || "—"}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        ))}
      </Page>
    </Document>
  );
}
