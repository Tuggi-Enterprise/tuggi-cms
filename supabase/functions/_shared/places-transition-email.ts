// _shared/places-transition-email.ts — the client's e-mails at the portal's transitions (#813,
// BR-B2B-049 item 10, BR-B2B-050 item 1): approval (kit ready), kit reminder, and "no ar".
//
// Pure: every side effect is in `TransitionDeps`, wired for Deno in
// `places-transition-email-runtime.ts`; the CMS tests load this file under Node.
//
// WHO SENDS WHAT, AND WHY EACH ONE GOES ONCE
//  · approval — `places-portal-notify`, called by the CMS route right after the operator's
//    `in_review → approved` (`app/api/admin/partnerships/validation/[submissionId]/route.ts`). The
//    transition happens once (TGP10 on a second one), so the e-mail does too.
//  · no ar — at the act (#906): the CMS publish route moves the submission `approved → live`
//    (actor `operator`) and then calls `places-portal-notify` with `live`. The daily sweep is the
//    net: an `approved` submission whose POI was published (`core.attractions.approved`) goes
//    `approved → live` (actor `system`) and THEN gets the e-mail. The state machine is the
//    once-guard on both paths; the sweep catches every other publish path, including the POI
//    screen, which writes from the browser.
//  · kit reminder — the daily sweep, `KIT_REMINDER_AFTER_MS` after the approval, only while still
//    `approved` (the "no ar" e-mail already reminds of the kit). Once-guard:
//    `partner.record_place_submission_notice`, recorded BEFORE sending — a lost reminder is better
//    than two.
//  · first charge notice (#1502, BR-B2B-046 item 11) — the daily sweep, from `first_charge_on` − 7
//    days to its eve (America/Sao_Paulo), to every free-until acceptance not yet charged
//    (`partner.place_first_charge_schedule()`). Here the order is the opposite of the kit reminder,
//    by the rule (11.6): recorded only AFTER the provider took the e-mail, so a failure is retried
//    by the next sweep and a missing notice on the eve alerts the operator (11.8). The key is the
//    submission, the same as `acceptance_id` (`place_acceptances_submission_uk`). Two sweeps at
//    the same instant could both send: the job is daily and a duplicate notice is the lesser harm.
//
// THE PARTNER WITHOUT A PLACE (`no_place`, #936, contract §8.6, BR-B2B-064, BR-B2B-065): one e-mail,
// the approval, with its own text — no place, no map, no kit. The guide's approval already publishes
// its profile (`approved → live` inside the CMS approval), so the approval e-mail finds it in `live`
// and there is no separate "no ar". Neither "no ar" nor the kit reminder ever goes to `no_place`.
//
// Recipient: always the acceptance e-mail (BR-B2B-049 item 10). No data of the submission in any of
// them — no trade name, CPF, CNPJ or amount: the e-mail was never confirmed (BR-B2B-043), the same
// rule as `accessEmail` (security review of #863).
// EXCEPTION, the charge e-mails only (#1502): `firstChargeNoticeEmail` and the approval of a place
// charged that same day (`approvedEmail` with `charge`) carry the amount, the charge date and the
// trade name. The card network's subscription rule (Visa, free trial) and BR-B2B-046 items 11.3 and
// 11.4 demand them: a charge notice without the amount does not exist. What still never goes: CPF,
// CNPJ, card number or digits (the database keeps none), address. The security review of #1502
// decides whether that is acceptable for an e-mail never confirmed.

import { ACCESS_FROM_NAME, issueAccessLink, portalMail, type AccessLinkDeps, type LinkMail, type RpcError } from './places-portal-draft.ts';
import { formatBrl, formatDateBr, saoPauloDate, shiftDays } from './places-payment.ts';

/** The stores of the app — the same URLs as `tuggi-enterprise/src/lib/app-meta.ts` (`APP_STORE_URL`, `PLAY_STORE_URL`). */
export const APP_STORE_URL = 'https://apps.apple.com/app/tuggi-drive/id6744379818';
export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.tuggidrive.app';
const STORE_LINKS = [
  { label: 'Tuggi na App Store (iPhone)', url: APP_STORE_URL },
  { label: 'Tuggi no Google Play (Android)', url: PLAY_STORE_URL },
];

/** One reminder, 3 days after the approval (market benchmark, #813). */
export const KIT_REMINDER_AFTER_MS = 3 * 24 * 3600 * 1000;
export const KIT_REMINDER = 'kit_reminder';

/** `partner.place_acceptances.plan_choice`; `no_place` = guide or transfer without an address (§8.6). */
export type Plan = 'map_only' | 'map_and_description' | 'no_place';

/** `category`: `answers.category` of the submission — tells the guide (`tour_guide`) from the transfer in `no_place`. */
export type NoticeTarget = { submissionId: string; status: string; email: string | null; plan: Plan | null; category: string | null };

/** A submission in `approved`: its acceptance e-mail and plan, whether its POI is published, and when it was approved. */
export type ApprovedRow = { submissionId: string; email: string | null; plan: Plan | null; published: boolean; approvedAt: string | null };

/**
 * A free-until acceptance not yet charged (`partner.place_first_charge_schedule()`, contract
 * places-pagamento §3.10), with what the notice says. Dates are `YYYY-MM-DD` in São Paulo.
 */
export type FirstChargeRow = {
  submissionId: string;
  /** `place_submissions.status` today. */
  status: string;
  email: string | null;
  /** `answers.trade_name`; `null` when empty. */
  placeName: string | null;
  voucherCode: string | null;
  /** `credit_card` or `pix_automatic`; the portal offers this acceptance the card only (#1500). */
  paymentMethod: string | null;
  freeUntil: string;
  /** The day the first monthly fee falls due today (`place_trial_ends_at`); it only moves forward. */
  firstChargeOn: string;
  /** The full first fee, the `value` Asaas charges. */
  amountCents: number;
};

export type TransitionDeps = AccessLinkDeps & {
  /** Status, acceptance e-mail and plan of one submission; `null` = no such submission. Throws on a read error. */
  target(submissionId: string): Promise<NoticeTarget | null>;
  /** Every submission in `approved`. Throws on a read error. */
  approvedRows(): Promise<ApprovedRow[]>;
  /** `partner.transition_place_submission(id, 'live', 'system')`. */
  goLive(submissionId: string): Promise<RpcError | null>;
  /** `partner.record_place_submission_notice(id, kind)`: `data === true` only the first time. */
  recordNotice(submissionId: string, kind: string): Promise<{ data: unknown; error: RpcError | null }>;
  /** Every free-until acceptance not yet charged (#1502). Throws on a read error. */
  firstChargeRows(): Promise<FirstChargeRow[]>;
  /** Which of these submissions already have the notice `kind` recorded. Throws on a read error. */
  noticesSent(submissionIds: string[], kind: string): Promise<Set<string>>;
  /** Ids and codes only — never an e-mail. */
  alert(what: string, fields: Record<string, string | number | null | undefined>): Promise<void>;
  now(): Date;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const statusUrl = (origin: string): string => `${origin}/status`;

/** BR-B2B-046 item 11.2: the first charge notice goes from `first_charge_on` minus these days to its eve. */
export const FIRST_CHARGE_NOTICE_DAYS_BEFORE = 7;
export const FIRST_CHARGE_NOTICE = 'first_charge_notice';
/** BR-B2B-046 item 11.1: out of `awaiting_payment` and not `rejected` (the schedule already drops `rejected`). */
const NOTICE_STATUSES = new Set(['in_review', 'changes_requested', 'approved', 'live']);
/** No submission has it: the probe in `noticeKindReady` can only fail. */
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** "Plano e compras" (tuggi-places `sectionHref('plan')`). */
export const planUrl = (origin: string): string => `${origin}/status/plano`;
/**
 * BR-B2B-046 item 11.4.f: the page that opens the cancellation flow, `sectionHref('billing')` +
 * `#${CANCEL_HASH}` in tuggi-places (`PlanSection.tsx` links there; `PaymentPanel.tsx`
 * `useCancelFromLink` opens it). `/status/plano` renders no `PaymentPanel`, so its `#cancelar` does nothing.
 */
export const cancelUrl = (origin: string): string => `${origin}/status/cobrancas#cancelar`;

/** BR-B2B-046 item 11.5: about cancelling, only what BR-B2B-045 item 10 lets us say. */
const CANCEL_LINE = 'Cancele quando quiser pelo portal, sem multa.';
const cancelLinks = (origin: string) => [{ label: 'Cancelar o plano', url: cancelUrl(origin) }];
/** BR-B2B-046 item 11.4.d: the database keeps no card digits, so the card is named without them. */
const paidWith = (method: string | null) => (method === 'pix_automatic' ? 'pelo Pix Automático que você autorizou' : 'no cartão que você cadastrou');
const paidWithShort = (method: string | null) => (method === 'pix_automatic' ? 'pelo Pix Automático autorizado' : 'no cartão cadastrado');

/** The first fee charged within 2 days of the approval (BR-B2B-045 item 5, BR-B2B-046 item 11.3). */
export type ChargeToday = { amountCents: number; on: string; paymentMethod: string | null };

const STRANGER = 'Não reconhece este cadastro? Escreva para suporte@tuggi.app.';
const plainEntry = (origin: string) => `Para entrar no portal (${new URL(origin).host}), use este e-mail: o link de acesso chega aqui na hora.`;
const claimEntry = (origin: string) =>
  `O botão vale por 1 hora e funciona uma vez. Depois disso, entre em ${new URL(origin).host} com este e-mail, e mandamos outro.`;

/**
 * Approval: the kit is ready in the portal. `claim`: the URL carries the claim of an ownerless
 * submission (1 h, one use) — the small print says so; otherwise it is the plain `/status`.
 * Paid and free differ only in what comes next (BR-B2B-050 item 3: the free never promises a story).
 */
export function approvedEmail(plan: Plan | null, claim: boolean, charge: ChargeToday | null = null): LinkMail {
  return (url, origin) =>
    portalMail({
      subject: 'Seu local foi aprovado no Tuggi',
      preheader: 'O kit de ativação já está liberado no portal.',
      paragraphs: [
        'Olá,',
        'o cadastro do seu local foi aprovado. O kit de ativação já está liberado no portal: adesivo e display com o QR Code do seu local, para baixar e imprimir.',
        plan === 'map_and_description'
          ? 'Agora preparamos a história do seu local. Avisamos por este e-mail quando ela estiver no ar no app.'
          : 'Avisamos por este e-mail quando o seu local estiver no mapa do app.',
        // BR-B2B-046 item 11.3: approved after the free-until date, the first fee is charged within 2 days of the approval (BR-B2B-045 item 5, #1516).
        ...(charge
          ? [`A 1ª mensalidade do Experiência, de ${formatBrl(charge.amountCents)}, é cobrada em até 2 dias, ${paidWith(charge.paymentMethod)}, e depois todo mês, pelo mesmo valor, sem fidelidade.`]
          : []),
      ],
      cta: { label: 'Baixar o kit', url },
      ...(charge ? { closing: [CANCEL_LINE], links: cancelLinks(origin) } : {}),
      small: [claim ? claimEntry(origin) : plainEntry(origin), STRANGER],
    });
}

/**
 * BR-B2B-046 item 11: the notice before the first charge of a free-until voucher (copy:
 * `docs/design/copy/email-antes-da-1a-cobranca-2026-12.md`, cancel line B, the one item 11.5 allows).
 * Amount, dates, trade name and voucher come from the database (11.4). A place not approved yet
 * gets the condition of 11.3: not approved on that day, the first fee is charged on the approval day.
 */
export function firstChargeNoticeEmail(r: FirstChargeRow): LinkMail {
  return (_url, origin) => {
    const amount = formatBrl(r.amountCents);
    const on = formatDateBr(r.firstChargeOn);
    const approved = r.status === 'approved' || r.status === 'live';
    const intro =
      r.status === 'live'
        ? `a história do seu local${r.placeName ? `, ${r.placeName},` : ''} está no app do Tuggi, com as fotos, o seu logo, a sua página e os seus roteiros. O turista que passa na sua porta com o guia ligado ouve essa história no idioma dele.`
        : r.status === 'approved'
          ? `o seu local${r.placeName ? `, ${r.placeName},` : ''} foi aprovado no Tuggi, e estamos preparando a história dele para o app, com as fotos, o seu logo, a sua página e os seus roteiros.`
          : `o cadastro do seu local${r.placeName ? `, ${r.placeName},` : ''} está em análise no Tuggi.`;
    const free = `${r.voucherCode ? `Com o voucher ${r.voucherCode}, o` : 'O'} Experiência é grátis até ${formatDateBr(r.freeUntil)}.`;
    return portalMail({
      subject: 'O seu local continua no Tuggi com o Experiência',
      preheader: approved
        ? `A 1ª mensalidade, de ${amount}, é cobrada em ${on} ${paidWithShort(r.paymentMethod)}.`
        : `A 1ª mensalidade, de ${amount}, só é cobrada com o local aprovado, a partir de ${on}.`,
      paragraphs: [
        'Olá,',
        intro,
        approved
          ? `${free} A 1ª mensalidade, de ${amount}, é cobrada em ${on} ${paidWith(r.paymentMethod)}, e depois todo mês, pelo mesmo valor, sem fidelidade.`
          : `${free} A 1ª mensalidade, de ${amount}, é cobrada em ${on} ${paidWith(r.paymentMethod)} se o seu local for aprovado antes dessa data. Se a aprovação sair depois, a cobrança vem em até 2 dias depois dela, nunca antes. Daí em diante, todo mês, pelo mesmo valor, sem fidelidade.`,
        'Para continuar, você não precisa fazer nada.',
      ],
      cta: { label: 'Ver o meu plano', url: planUrl(origin) },
      closing: [CANCEL_LINE],
      links: cancelLinks(origin),
      small: [plainEntry(origin), STRANGER],
    });
  };
}

/**
 * Approval of a partner without a place (BR-B2B-064, BR-B2B-065). The guide: approval publishes the
 * profile (BR-B2B-064 item 10), and the text stays inside the item 14 ceiling — no radius, no count,
 * no "forever". The transfer: QR and code to refer passengers, and no listing (BR-B2B-065 item 4).
 */
/** The QR is also in the app for whoever signs in with the acceptance e-mail (#936, operator's ask). */
const APP_LINE = 'Baixe o Tuggi e entre com este e-mail para ver o seu QR Code também no app.';

export function noPlaceApprovedEmail(category: string | null, claim: boolean): LinkMail {
  const guide = category === 'tour_guide';
  return (url, origin) =>
    portalMail({
      subject: guide ? 'Seu perfil de guia está no Tuggi' : 'Seu cadastro foi aprovado no Tuggi',
      preheader: guide ? 'Turistas perto das cidades onde você atua já encontram o seu perfil no app.' : 'O seu QR Code e o seu código já estão no portal.',
      paragraphs: guide
        ? [
            'Olá,',
            'o seu cadastro foi aprovado e o seu perfil de guia já aparece no app do Tuggi para turistas perto das cidades onde você atua.',
            'No portal você baixa o seu QR Code para divulgar, edita o perfil e pode tirá-lo do app quando quiser.',
            APP_LINE,
          ]
        : [
            'Olá,',
            'o seu cadastro foi aprovado.',
            'No portal você baixa o seu QR Code e o seu código para indicar o Tuggi aos seus passageiros.',
            APP_LINE,
          ],
      cta: { label: 'Abrir o portal', url },
      links: STORE_LINKS,
      small: [claim ? claimEntry(origin) : plainEntry(origin), STRANGER],
    });
}

/** "No ar": the place is in the app — print the kit, and get the app to see it. */
export function liveEmail(plan: Plan | null): LinkMail {
  const paid = plan === 'map_and_description';
  return (url, origin) =>
    portalMail({
      subject: paid ? 'A história do seu local está no ar no Tuggi' : 'Seu local está no mapa do Tuggi',
      preheader: 'Falta imprimir o kit com o QR Code do seu local.',
      paragraphs: [
        'Olá,',
        paid ? 'a história do seu local já está no ar no app do Tuggi.' : 'o seu local já aparece no mapa do app do Tuggi.',
        'Se ainda não imprimiu o kit, baixe no portal o adesivo e o display com o QR Code do seu local e coloque onde o cliente para: é por ele que o cliente chega ao app.',
        'Para ver o seu local no app, baixe o Tuggi:',
      ],
      cta: { label: 'Baixar o kit', url },
      links: STORE_LINKS,
      small: [plainEntry(origin), STRANGER],
    });
}

/** The single kit reminder. */
export function kitReminderEmail(): LinkMail {
  return (url, origin) =>
    portalMail({
      subject: 'Já imprimiu o kit do seu local?',
      preheader: 'Adesivo e display com o QR Code do seu local.',
      paragraphs: [
        'Olá,',
        'o kit de ativação do seu local está esperando no portal: adesivo para a porta e display para o balcão, com o QR Code do seu local.',
        'Imprima e coloque onde o cliente para: é pelo QR que ele chega ao app do Tuggi.',
      ],
      cta: { label: 'Baixar o kit', url },
      small: [plainEntry(origin), STRANGER],
    });
}

export type NotifyEvent = 'approved' | 'live';

/** The body of `places-portal-notify`: `approved` (#813) or `live` (#906). */
export function parseNotify(body: unknown): { event: NotifyEvent; submissionId: string } | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.event !== 'approved' && b.event !== 'live') return null;
  if (typeof b.submission_id !== 'string' || !UUID.test(b.submission_id)) return null;
  return { event: b.event, submissionId: b.submission_id };
}

/** `no_place`: "no ar" asked for a partner without a place, which never gets one. */
export type NotifyOutcome = 'sent' | 'not_found' | 'not_approved' | 'not_live' | 'no_place' | 'failed';

/**
 * The approval e-mail. An ownerless submission (cookie flow, #863) gets the claim link — the only
 * way that session reaches `/status` for it; one with an owner (`owned`), or a claim that could not
 * be issued (quota, network), gets the plain `/status` link: the login there claims it (§7 of
 * `places-portal-rascunho.md`).
 */
export async function notifyApproved(d: TransitionDeps, submissionId: string): Promise<NotifyOutcome> {
  let t: NoticeTarget | null;
  try {
    t = await d.target(submissionId);
  } catch {
    return 'failed';
  }
  if (!t) return 'not_found';
  const noPlace = t.plan === 'no_place';
  // The guide is already `live` when the CMS asks: its approval publishes the profile (§8.6).
  if (t.status !== 'approved' && !(noPlace && t.status === 'live')) return 'not_approved';
  const charge = t.plan === 'map_and_description' ? await chargeToday(d, submissionId) : null;
  const build = (claim: boolean) => (noPlace ? noPlaceApprovedEmail(t.category, claim) : approvedEmail(t.plan, claim, charge));

  const viaClaim = await issueAccessLink(d, submissionId, build(true));
  if (viaClaim.kind === 'sent') return 'sent';
  if (!t.email) return 'failed';
  const mail = build(false)(statusUrl(d.origin), d.origin);
  return (await d.sendEmail(t.email, mail.subject, mail.html, mail.text, ACCESS_FROM_NAME)) ? 'sent' : 'failed';
}

/**
 * BR-B2B-046 item 11.3: a free-until acceptance approved on or after the day after `free_until` has
 * its first fee charged within 2 days of the approval (BR-B2B-045 item 5, #1516). A read failure does not hold
 * the approval e-mail: it goes without the line, and the operator is alerted.
 */
async function chargeToday(d: TransitionDeps, submissionId: string): Promise<ChargeToday | null> {
  try {
    const r = (await d.firstChargeRows()).find((x) => x.submissionId === submissionId);
    if (!r || r.firstChargeOn !== saoPauloDate(d.now())) return null;
    return { amountCents: r.amountCents, on: r.firstChargeOn, paymentMethod: r.paymentMethod };
  } catch {
    await d.alert('approval_first_charge_read_failed', { submission_id: submissionId });
    return null;
  }
}

async function send(d: TransitionDeps, to: string | null, build: LinkMail): Promise<boolean> {
  if (!to) return false;
  const mail = build(statusUrl(d.origin), d.origin);
  return d.sendEmail(to, mail.subject, mail.html, mail.text, ACCESS_FROM_NAME);
}

/**
 * The "no ar" e-mail at the act (#906): the CMS publish route calls this right after its own
 * `approved → live`. Only a submission in `live` gets it — the transition happens once, so the
 * e-mail does too, the same guard as `notifyApproved`.
 */
export async function notifyLive(d: TransitionDeps, submissionId: string): Promise<NotifyOutcome> {
  let t: NoticeTarget | null;
  try {
    t = await d.target(submissionId);
  } catch {
    return 'failed';
  }
  if (!t) return 'not_found';
  if (t.status !== 'live') return 'not_live';
  if (t.plan === 'no_place') return 'no_place';
  return (await send(d, t.email, liveEmail(t.plan))) ? 'sent' : 'failed';
}

/**
 * The sweep's part (#813): published → `live` + e-mail, then the kit reminder, then the first
 * charge notice (#1502). Each runs even if another failed. `'not_migrated'` = the notice function,
 * or the notice kind, is not in the database yet: nothing is sent, nothing alerts.
 */
export async function runTransitionEmails(d: TransitionDeps): Promise<Record<string, unknown>> {
  const approved = await runApprovedEmails(d);
  let firstChargeNotice: unknown;
  try {
    firstChargeNotice = await runFirstChargeNotices(d);
  } catch (e) {
    await d.alert('sweep_first_charge_notice_failed', { error: e instanceof Error ? e.message.slice(0, 120) : 'unknown' });
    firstChargeNotice = 'failed';
  }
  return { ...approved, first_charge_notice: firstChargeNotice };
}

/**
 * BR-B2B-046 item 11: the notice before the first charge of a free-until voucher. Due from
 * `first_charge_on` − 7 days (or the first day the acceptance qualifies, when that is later) to the
 * eve, computed from today's `first_charge_on`. Recorded only after the provider took it (11.6):
 * a failure retries on the next sweep. Not recorded on the eve, or on the charge day, alerts the
 * operator (11.8); the charge does not wait. Returns the number sent, or why none could be.
 */
export async function runFirstChargeNotices(d: TransitionDeps): Promise<number | 'db_error' | 'not_migrated'> {
  const today = saoPauloDate(d.now());
  let pending: FirstChargeRow[];
  try {
    const due = (await d.firstChargeRows()).filter(
      (r) => NOTICE_STATUSES.has(r.status) && shiftDays(r.firstChargeOn, -FIRST_CHARGE_NOTICE_DAYS_BEFORE) <= today && today <= r.firstChargeOn,
    );
    if (!due.length) return 0;
    const sent = await d.noticesSent(due.map((r) => r.submissionId), FIRST_CHARGE_NOTICE);
    pending = due.filter((r) => !sent.has(r.submissionId));
  } catch (e) {
    await d.alert('sweep_first_charge_notice_read_failed', { error: e instanceof Error ? e.message.slice(0, 120) : 'unknown' });
    return 'db_error';
  }

  // 11.2: on the charge day the notice no longer goes; its absence is the operator's (11.8).
  for (const r of pending.filter((x) => x.firstChargeOn === today)) {
    await d.alert('first_charge_notice_missing', { submission_id: r.submissionId, first_charge_on: r.firstChargeOn });
  }
  const toSend = pending.filter((r) => today < r.firstChargeOn);
  if (!toSend.length) return 0;
  const ready = await noticeKindReady(d, FIRST_CHARGE_NOTICE);
  if (ready !== 'ready') return ready;

  let n = 0;
  for (const r of toSend) {
    if (!(await send(d, r.email, firstChargeNoticeEmail(r)))) {
      const eve = shiftDays(r.firstChargeOn, -1) === today;
      await d.alert(eve ? 'first_charge_notice_missing' : 'sweep_first_charge_notice_email_failed', {
        submission_id: r.submissionId,
        first_charge_on: r.firstChargeOn,
      });
      continue;
    }
    n++;
    const rec = await d.recordNotice(r.submissionId, FIRST_CHARGE_NOTICE);
    // Sent and not recorded: the next sweep sends it again. Rare, and the operator sees it.
    if (rec.error) await d.alert('sweep_first_charge_notice_record_failed', { submission_id: r.submissionId, code: rec.error.code });
  }
  return n;
}

/**
 * Since the record comes AFTER the send, a `kind` the database does not accept yet would resend the
 * notice every day. So before sending, the record function is called for a submission that does
 * not exist: Postgres checks the `kind` CHECK (23514) before the foreign key (23503, an AFTER
 * trigger), so 23503 means the kind is accepted and nothing was written.
 */
async function noticeKindReady(d: TransitionDeps, kind: string): Promise<'ready' | 'not_migrated' | 'db_error'> {
  const probe = await d.recordNotice(NIL_UUID, kind);
  const code = probe.error?.code;
  if (code === '23503') return 'ready';
  if (code === '23514' || code === 'PGRST202') return 'not_migrated';
  await d.alert('sweep_first_charge_notice_probe_failed', { code: code ?? 'no_error' });
  return 'db_error';
}

/** Published → `live` + "no ar", then the kit reminder (#813). */
async function runApprovedEmails(d: TransitionDeps): Promise<Record<string, unknown>> {
  let rows: ApprovedRow[];
  try {
    // A partner without a place never gets "no ar" nor the kit reminder (BR-B2B-064, BR-B2B-065).
    rows = (await d.approvedRows()).filter((r) => r.plan !== 'no_place');
  } catch (e) {
    await d.alert('sweep_approved_read_failed', { error: e instanceof Error ? e.message.slice(0, 120) : 'unknown' });
    return { live: 'db_error', kit_reminder: 'db_error' };
  }

  let live = 0;
  for (const r of rows.filter((x) => x.published)) {
    const err = await d.goLive(r.submissionId);
    if (err) {
      // TGP10: someone moved it first — nothing to do.
      if (err.code !== 'TGP10') await d.alert('sweep_live_transition_failed', { submission_id: r.submissionId, code: err.code });
      continue;
    }
    live++;
    if (!(await send(d, r.email, liveEmail(r.plan)))) await d.alert('sweep_live_email_failed', { submission_id: r.submissionId });
  }

  const cutoff = d.now().getTime() - KIT_REMINDER_AFTER_MS;
  let reminded = 0;
  let notMigrated = false;
  for (const r of rows) {
    if (r.published || !r.approvedAt || Date.parse(r.approvedAt) > cutoff) continue;
    const rec = await d.recordNotice(r.submissionId, KIT_REMINDER);
    if (rec.error) {
      if (rec.error.code === 'PGRST202') {
        notMigrated = true;
        break;
      }
      await d.alert('sweep_kit_reminder_record_failed', { submission_id: r.submissionId, code: rec.error.code });
      continue;
    }
    if (rec.data !== true) continue;
    if (await send(d, r.email, kitReminderEmail())) reminded++;
    else await d.alert('sweep_kit_reminder_email_failed', { submission_id: r.submissionId });
  }
  return { live, kit_reminder: notMigrated ? 'not_migrated' : reminded };
}
