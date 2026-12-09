/**
 * places-draft-reminder: the two reminders of a portal draft left halfway (#1512, BR-B2B-077; contract
 * `docs/contracts/places-cms.md`, "Lembrete do rascunho").
 *
 *   POST, any body, machine key only (pg_cron job `places-draft-reminder`, minute 17 of every hour)
 *   -> 200 { claimed, sent, released, release_failed, invalid, already_sent, uncertain }
 *   -> 409 { error: 'not_migrated' } before the operator applies `20261209130000`
 *   -> 401 any other caller, 405 any other method, 500 when the claim fails
 *
 * The work lives in `_shared/places-draft-reminder.ts`; this file authenticates and wires the service-role client,
 * Resend and the clock. Deploy with `--no-verify-jwt`: the job presents `ef_secret_key`, which is not a JWT.
 *
 * Secrets: RESEND_API_KEY, RESEND_FROM, PLACES_PORTAL_ORIGIN (default https://partner.tuggi.app).
 */
import { isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { fromWithName } from '../_shared/places-access-link-runtime.ts';
import {
  ClaimError,
  type DraftStep,
  NotMigratedError,
  REMINDER_FROM_NAME,
  resendSender,
  runDraftReminders,
} from '../_shared/places-draft-reminder.ts';
import { PORTAL_ORIGIN_ENV, portalOrigin } from '../_shared/places-portal-draft.ts';
import { createAdminClient } from '../_shared/supabase-client.ts';

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!isOwnMachineKey(bearer)) return json({ error: 'unauthorized' }, 401);

  const apiKey = (Deno.env.get('RESEND_API_KEY') ?? '').trim();
  if (!apiKey) {
    // Nothing claimed: a claim without a sender would burn the reservations of the hour.
    console.error('[places-draft-reminder] RESEND_API_KEY missing');
    return json({ error: 'not_configured' }, 500);
  }
  const admin = createAdminClient();
  const partner = admin.schema('partner');
  const rpcResult = (r: { data: unknown; error: { code?: string } | null }) => ({ data: r.data, error: r.error ? { code: r.error.code } : null });

  try {
    const report = await runDraftReminders({
      claim: async (limit) => rpcResult(await partner.rpc('claim_places_draft_reminders', { p_limit: limit })),
      release: async (id, n) =>
        rpcResult(await partner.rpc('release_places_draft_reminder', { p_submission_id: id, p_reminder_number: n })),
      steps: async (ids) => {
        const { data, error } = await partner
          .from('place_submissions')
          .select('id, wizard_step:answers->>wizard_step, plan_choice:answers->>plan_choice')
          .in('id', ids);
        if (error) throw new Error(`step read ${error.code}`);
        const out = new Map<string, DraftStep>();
        for (const row of (data ?? []) as { id: string; wizard_step: string | null; plan_choice: string | null }[]) {
          out.set(row.id, { wizardStep: row.wizard_step, planChoice: row.plan_choice });
        }
        return out;
      },
      send: resendSender(fetch, apiKey, fromWithName((Deno.env.get('RESEND_FROM') ?? 'Tuggi <news@tuggi.app>').trim(), REMINDER_FROM_NAME)),
      origin: portalOrigin(Deno.env.get(PORTAL_ORIGIN_ENV)),
      now: () => Date.now(),
      log: (line) => console.log(line),
    });
    // Counts only: no address, token or submission id.
    console.log('[places-draft-reminder]', JSON.stringify(report));
    return json(report, 200);
  } catch (e) {
    if (e instanceof NotMigratedError) return json({ error: 'not_migrated' }, 409);
    const code = e instanceof ClaimError ? e.code : 'internal';
    console.error(`[places-draft-reminder] run aborted: ${code}`);
    return json({ error: 'server_error' }, 500);
  }
});
