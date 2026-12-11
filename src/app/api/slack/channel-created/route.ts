// src/app/api/slack/channel-created/route.ts
//
// GET /api/slack/channel-created?client_id=… → { created_at: string | null }
//
// The file's UW Slack channel is created when the deal is submitted to lenders,
// so its creation time is the "Date of Submission" the Loan Funded dialog
// pre-fills. created_at is null when the file has no channel or Slack refuses
// (the bot token needs channels:read + groups:read); the dialog then falls back
// to the lender's submitted date and UW can still type one.
//
// AuthZ: admin OR underwriting (requireStaff).

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireStaff } from '@/lib/auth/require-staff';
import { slackChannelCreatedAt } from '@/lib/slack-api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const supabase_admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
);

export async function GET(request: Request) {
  const gate = await requireStaff();
  if (!gate.ok) return gate.response;

  const client_id = new URL(request.url).searchParams.get('client_id');
  if (!client_id) {
    return NextResponse.json({ error: 'Missing client_id.' }, { status: 400 });
  }

  const { data, error } = await supabase_admin
    .from('client_data_vault')
    .select('slack_channel_id')
    .eq('id', client_id)
    .maybeSingle();
  if (error) {
    console.error('slack channel-created lookup error:', error);
    return NextResponse.json({ error: 'Lookup failed.' }, { status: 500 });
  }
  if (!data?.slack_channel_id) return NextResponse.json({ created_at: null });

  try {
    return NextResponse.json({ created_at: await slackChannelCreatedAt(data.slack_channel_id) });
  } catch (err) {
    console.error('slack channel-created conversations.info failed:', err);
    return NextResponse.json({ created_at: null });
  }
}
