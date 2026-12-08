// src/app/api/client-signup/route.ts
//
// Advisor-created clients. Resolves the advisor from the session, then hands
// off to the shared intake (src/lib/client-intake), which the ISO Partner API
// will also use.
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createClient as createServerSupabaseClient } from '@/lib/supabase/server';
import { runClientIntake } from '@/lib/client-intake';

const supabase_admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
);

export async function POST(request: Request) {
  try {
    console.log('🚀 Starting client signup process for Credit Banc...');
    const body = await request.json();

    // ========== STEP 1.5: RESOLVE ADVISOR FROM SESSION (REQUIRED) ==========
    // Clients are only ever created by authenticated advisors. The session is
    // the only source of truth for advisor_id — body.advisor_id is ignored.
    // If we can't resolve an advisor from the session, reject the request so
    // we never produce an orphaned client row.
    const session_supabase = await createServerSupabaseClient();
    const { data: { user: session_user }, error: session_err } =
      await session_supabase.auth.getUser();

    if (session_err || !session_user) {
      console.error('❌ client-signup: no authenticated session', session_err);
      return NextResponse.json(
        { success: false, error: 'Authentication required to create a client.' },
        { status: 401 }
      );
    }

    // Prefer user_id match; fall back to email if the advisor row isn't linked yet.
    let { data: advisor_row } = await supabase_admin
      .from('advisors')
      .select('id, first_name, last_name, email, user_id, referral_partner_id, is_external')
      .eq('user_id', session_user.id)
      .maybeSingle();

    if (!advisor_row && session_user.email) {
      const { data: by_email } = await supabase_admin
        .from('advisors')
        .select('id, first_name, last_name, email, user_id, referral_partner_id, is_external')
        .ilike('email', session_user.email)
        .maybeSingle();
      advisor_row = by_email ?? null;

      // Self-heal: attach user_id to the advisor row so future lookups by
      // user_id (here and in the form) succeed on the first try.
      if (advisor_row && !advisor_row.user_id) {
        await supabase_admin
          .from('advisors')
          .update({ user_id: session_user.id })
          .eq('id', advisor_row.id);
        console.log(`🔧 Linked advisor ${advisor_row.id} to user_id ${session_user.id}`);
      }
    }

    if (!advisor_row) {
      console.error(
        `❌ client-signup: session user ${session_user.id} (${session_user.email}) has no advisors row`
      );
      return NextResponse.json(
        {
          success: false,
          error:
            'No advisor record found for the current user. Contact an admin to link your advisor profile before creating clients.',
        },
        { status: 403 }
      );
    }

    const result = await runClientIntake(body, { kind: 'advisor', advisor: advisor_row, userId: session_user.id });
    return NextResponse.json(result.body, { status: result.status });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    // Errors inside the intake are mapped there (502 for GHL, etc.); this only
    // catches a bad JSON body or a failed session/advisor lookup.
    console.error('❌ Client signup error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
