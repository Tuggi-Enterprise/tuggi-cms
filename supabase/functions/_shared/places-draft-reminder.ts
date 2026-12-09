/**
 * The reminder of a portal draft left halfway (#1512, BR-B2B-077). Contract: `docs/contracts/places-cms.md`,
 * "Lembrete do rascunho" (workspace). Text: `docs/design/copy/portal-lembrete-de-cadastro-e-medicao-1512-1510.md`.
 *
 * - `partner.claim_places_draft_reminders(p_limit)` reserves what is due and returns each row once, with a fresh
 *   resume token and a fresh stop token. The database already chose who, when and how many (windows, one per
 *   address in 24 h, the global cap); nothing here filters again.
 * - One e-mail per row through Resend. The idempotency of the reminder is the pair (draft, number): the primary key
 *   of the reservation. Resend gets the same pair as `Idempotency-Key` (`draft-reminder/<id>/<n>`), so a retry of
 *   the same request inside 24 h does not send twice (resend.com/docs/dashboard/emails/idempotency-keys).
 * - A send that did not go out (an HTTP error answer, the round budget) is handed back with
 *   `partner.release_places_draft_reminder`, and the next hourly round takes it again while its window is open.
 *   Exception: `409 invalid_idempotent_request` means Resend already sent that pair; releasing it would loop.
 * - A send with no answer (network error, timeout) is kept, counted as `uncertain`, never released: Resend may have
 *   accepted and sent it, and a release would send it again next round (BR-B2B-077 item 2: each number at most once).
 * - The trade name stays out of the e-mail (security review of #1512, item 5): the address was never confirmed, and
 *   the name is free text typed by whoever opened the draft.
 * - Logs carry counts and codes only: never the address, a token or a submission id.
 *
 * Pure: the database, the sender and the clock come in, so `tests/api` runs it under Node.
 */
import { ACCESS_FROM_NAME, NOT_MIGRATED_CODES, normalEmail, portalMail, type RpcError } from './places-portal-draft.ts';
import { unsubscribeHeaders } from './unsubscribe-link.ts';

/** Rows reserved per call (the contract's `claim_places_draft_reminders(100)`). */
export const CLAIM_LIMIT = 100;

/**
 * Stop sending after this long and hand the rest back. Supabase stops a function at 150 s of wall clock on the
 * free plan (supabase.com/docs/guides/functions/limits); every send has its own 10 s timeout.
 */
export const ROUND_BUDGET_MS = 100_000;

/** Resend's timeout per e-mail. */
export const SEND_TIMEOUT_MS = 10_000;

/** The portal routes the links open (`tuggi-places`): the resume page, the stop page and the one-click POST. */
export const RESUME_PATH = '/continuar';
export const STOP_PATH = '/parar-lembretes';
export const ONE_CLICK_PATH = '/api/portal/reminder-stop';

/** One row of `claim_places_draft_reminders`, as the database returns it. */
export type ClaimedRow = {
  submission_id: string;
  reminder_number: number;
  email: string;
  access: string;
  unsubscribe_token: string;
  resume_token: string;
};

/** The wizard step a draft stopped at, by the names of the copy table (`{onde}`), or `null` when unknown. */
export type StepName = 'local' | 'endereco' | 'historia' | 'plano' | 'responsavel' | 'pagamento' | 'aceite';

/** What the e-mail needs from the draft besides the claim: the saved step and the plan choice. Never PII. */
export type DraftStep = { wizardStep: string | null; planChoice: string | null };

export type SendResult = { status: number; error?: string } | { status: null };

export type OutgoingMail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  idempotencyKey: string;
};

export type ReminderDeps = {
  claim(limit: number): Promise<{ data: unknown; error: RpcError | null }>;
  release(submissionId: string, reminderNumber: number): Promise<{ data: unknown; error: RpcError | null }>;
  /** `answers->>wizard_step` and `answers->>plan_choice` of these drafts. Throws when the read fails. */
  steps(submissionIds: string[]): Promise<Map<string, DraftStep>>;
  send(mail: OutgoingMail): Promise<SendResult>;
  origin: string;
  /** Milliseconds, for the round budget. */
  now(): number;
  log(line: string): void;
};

export type ReminderReport = {
  claimed: number;
  sent: number;
  /** Not sent and handed back to the next round. */
  released: number;
  /** Not sent, and the release failed too: that number of that draft will not go out. */
  release_failed: number;
  /** A row out of shape: not sent, not released (a release would bring it back every hour). */
  invalid: number;
  /** Resend had already sent this pair (`invalid_idempotent_request`): kept as sent. */
  already_sent: number;
  /** No answer from Resend (network, timeout): it may have gone out, so it is kept, not released. */
  uncertain: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Thrown when the claim itself fails; `code` is the database code, never a message. */
export class ClaimError extends Error {
  constructor(readonly code: string) {
    super(`claim failed: ${code}`);
  }
}

/** The claim found the functions missing: the operator has not applied `20261209130000` yet. */
export class NotMigratedError extends Error {}

/** A claimed row checked again, or `null`. */
export function parseRow(v: unknown): ClaimedRow | null {
  const r = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!r) return null;
  const email = normalEmail(r.email);
  const n = r.reminder_number;
  if (typeof r.submission_id !== 'string' || !UUID.test(r.submission_id)) return null;
  if (n !== 1 && n !== 2) return null;
  if (!email || (r.access !== 'anonymous' && r.access !== 'account')) return null;
  if (typeof r.unsubscribe_token !== 'string' || !TOKEN.test(r.unsubscribe_token)) return null;
  if (typeof r.resume_token !== 'string' || !TOKEN.test(r.resume_token)) return null;
  return { submission_id: r.submission_id, reminder_number: n, email, access: r.access, unsubscribe_token: r.unsubscribe_token, resume_token: r.resume_token };
}

/**
 * The step name from what the wizard saved. `wizard_step` is the 1-based index of `stepsFor` in `tuggi-places`
 * (`src/lib/portal-store.ts`), and the list depends on the path: the paid plan has `pagamento` before `aceite`.
 * The path without an address (guide, transfer: `plan_choice = 'no_place'`) has steps the copy does not cover
 * (`atuacao`, "Seus dados"), so it answers `null` and gets the text without `{onde}`. Any change to `stepsFor`
 * changes this list.
 */
export function stepName(s: DraftStep | undefined): StepName | null {
  if (!s || s.planChoice === 'no_place') return null;
  const i = Number(s.wizardStep);
  if (!Number.isInteger(i) || i < 1) return null;
  const steps: StepName[] =
    s.planChoice === 'map_and_description'
      ? ['local', 'historia', 'endereco', 'plano', 'responsavel', 'pagamento', 'aceite']
      : ['local', 'historia', 'endereco', 'plano', 'responsavel', 'aceite'];
  return steps[i - 1] ?? null;
}

/** `{onde}` of the copy, §1. */
const WHERE: Record<StepName, string> = {
  local: 'nos dados do local',
  endereco: 'no CNPJ e no endereço',
  historia: 'na história do local',
  plano: 'na escolha do plano',
  responsavel: 'nos dados de quem responde pelo local',
  pagamento: 'na forma de pagamento',
  aceite: 'no último passo, o aceite do termo',
};

/** E-mail 2 by step, copy §3: subject, preheader and paragraph 2. */
const SECOND: Record<StepName, { subject: string; preheader: string; lead: string }> = {
  local: {
    subject: 'Aparecer no mapa do Tuggi é grátis',
    preheader: 'O app diz o nome do seu local para quem passa com o guia ligado.',
    lead: 'para o seu local aparecer no mapa do Tuggi, você não paga nada: no plano Presença, o app diz o nome dele para quem passa na frente com o guia ligado. Se quiser que o turista ouça a história do seu local no idioma dele, é o plano Experiência, sem fidelidade.',
  },
  endereco: {
    subject: 'Aparecer no mapa do Tuggi é grátis',
    preheader: 'O app diz o nome do seu local para quem passa com o guia ligado.',
    lead: 'para o seu local aparecer no mapa do Tuggi, você não paga nada: no plano Presença, o app diz o nome dele para quem passa na frente com o guia ligado. Se quiser que o turista ouça a história do seu local no idioma dele, é o plano Experiência, sem fidelidade.',
  },
  historia: {
    subject: 'A história do seu local, a gente escreve com você',
    preheader: 'Responda com pistas curtas e ouça como fica antes de enviar.',
    lead: 'não precisa saber escrever para contar a história do seu local. Você responde com pistas curtas, como o nome, o ano e um detalhe que só existe aí, e a gente escreve a história com elas. Depois você ouve como fica, na voz do app, e muda o que quiser.',
  },
  plano: {
    subject: 'Comece no plano grátis e mude quando quiser',
    preheader: 'O plano Experiência é sem fidelidade: cancele quando quiser, sem multa.',
    lead: 'você pode começar pelo plano Presença, que coloca o seu local no mapa do Tuggi sem pagar nada, e passar para o Experiência quando quiser. No Experiência, quem passa na sua porta com o guia ligado ouve a história do seu local no idioma dele, e você monta roteiros pela cidade e põe a sua marca no app.',
  },
  responsavel: {
    subject: 'O CPF do responsável não aparece no app',
    preheader: 'Basta uma pessoa responder pelo local.',
    lead: 'no passo do responsável, basta uma pessoa: quem assina o termo e com quem a Tuggi fala se precisar ajustar algo na validação. O CPF dela não aparece no app nem na ficha do local.',
  },
  // True for every draft at this step, with or without a free-period voucher: the claim does not carry the voucher,
  // and with one nothing is paid, so a refund line would be false (BR-B2B-045 items 5 and 10).
  pagamento: {
    subject: 'No plano Experiência, você cancela quando quiser',
    preheader: 'Falta escolher a forma de pagamento e aceitar o termo.',
    lead: 'no plano Experiência, a cobrança é mensal, sem fidelidade nem multa, e você cancela quando quiser.',
  },
  // No validation deadline: BR-B2B-077 item 6 forbids it in the reminder.
  aceite: {
    subject: 'Falta só o aceite para o seu local ir à validação',
    preheader: 'Depois do aceite, uma pessoa da Tuggi confere o seu local.',
    lead: 'falta só revisar o resumo e aceitar o termo. Depois disso, uma pessoa da Tuggi confere o seu local, e avisamos por este e-mail a cada etapa.',
  },
};

/**
 * Copy §2 and §3. `subject1` and `lead1` never say "local": they also go to the path without an address (guide,
 * transfer), which gets `preheaderNoStep` and no `why1`.
 */
const TEXT = {
  hello: 'Olá,',
  subject1: 'Continue o seu cadastro no Tuggi',
  preheader1: (where: string) => `Você parou ${where}, e o que já preencheu está guardado.`,
  preheaderNoStep: 'Você continua do passo onde parou, e o que já preencheu está guardado.',
  lead1: 'você começou o seu cadastro no Tuggi, e o botão abaixo leva direto ao passo onde parou.',
  why1: 'Com o cadastro validado, o seu local entra no mapa do Tuggi, o guia em áudio do turista. No plano Experiência, quem passa na sua porta com o guia ligado ouve a história do seu local no idioma dele.',
  kept2: 'O que você já preencheu continua guardado, e o botão abaixo leva direto ao passo onde parou.',
  cta: 'Continuar de onde parei',
  stop: 'Não quero mais receber estes lembretes',
  last: 'Este é o último lembrete deste cadastro.',
  stranger: 'Não reconhece este cadastro? Escreva para suporte@tuggi.app.',
};

export const resumeUrl = (origin: string, r: Pick<ClaimedRow, 'resume_token' | 'reminder_number'>): string => {
  const q = new URLSearchParams({
    t: r.resume_token,
    utm_source: 'email',
    utm_medium: 'email',
    utm_campaign: 'draft_reminder',
    utm_content: `draft_reminder_${r.reminder_number}`,
  });
  return `${origin}${RESUME_PATH}?${q.toString()}`;
};

export const stopUrl = (origin: string, token: string): string => `${origin}${STOP_PATH}?t=${token}`;
export const oneClickUrl = (origin: string, token: string): string => `${origin}${ONE_CLICK_PATH}?t=${token}`;

/**
 * The e-mail of one row (copy §2 and §3). No validity line: the link lives 7 days from the send (BR-B2B-077 item 4),
 * past the e-mail 2, which is the case copy §4 asks to leave without one. The header is the RFC 8058 one-click: its
 * URL is the POST route of the portal, which writes only on POST (a GET of it, from an anti-spam scanner, does not).
 */
export function reminderEmail(origin: string, r: ClaimedRow, step: StepName | null): Omit<OutgoingMail, 'to' | 'idempotencyKey'> {
  const cta = { label: TEXT.cta, url: resumeUrl(origin, r) };
  const links = [{ label: TEXT.stop, url: stopUrl(origin, r.unsubscribe_token) }];
  const headers = unsubscribeHeaders(oneClickUrl(origin, r.unsubscribe_token));
  if (r.reminder_number === 1) {
    // The "why" paragraph speaks of the map and the plans: the path without an address has neither (copy §5).
    const noAddressPath = step === null;
    const mail = portalMail({
      subject: TEXT.subject1,
      preheader: step ? TEXT.preheader1(WHERE[step]) : TEXT.preheaderNoStep,
      paragraphs: [TEXT.hello, TEXT.lead1, ...(noAddressPath ? [] : [TEXT.why1])],
      cta,
      links,
      small: [TEXT.stranger],
    });
    return { ...mail, headers };
  }
  const second = step ? SECOND[step] : null;
  const mail = portalMail({
    subject: second?.subject ?? TEXT.subject1,
    preheader: second?.preheader ?? TEXT.preheaderNoStep,
    paragraphs: [TEXT.hello, ...(second ? [second.lead] : []), TEXT.kept2],
    cta,
    links,
    small: [TEXT.last, TEXT.stranger],
  });
  return { ...mail, headers };
}

/** The display name of the sender: the access e-mail's (copy, header of the file). */
export const REMINDER_FROM_NAME = ACCESS_FROM_NAME;

export const idempotencyKey = (r: Pick<ClaimedRow, 'submission_id' | 'reminder_number'>): string => `draft-reminder/${r.submission_id}/${r.reminder_number}`;

/**
 * Resend's `POST /emails` with the one-click headers (`headers`, resend.com/docs/api-reference/emails/send-email) and
 * the `Idempotency-Key`. `status: null` = no answer (network, timeout).
 */
export function resendSender(fetchFn: typeof fetch, apiKey: string, from: string): ReminderDeps['send'] {
  return async (mail) => {
    try {
      const res = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': mail.idempotencyKey },
        body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, html: mail.html, text: mail.text, headers: mail.headers }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (res.ok) return { status: res.status };
      const body = (await res.json().catch(() => null)) as { name?: unknown } | null;
      return { status: res.status, ...(typeof body?.name === 'string' ? { error: body.name.slice(0, 64) } : {}) };
    } catch {
      return { status: null };
    }
  };
}

const ALREADY_SENT = 'invalid_idempotent_request';

/** One round: claim once, send each row, hand back what did not go out. */
export async function runDraftReminders(d: ReminderDeps): Promise<ReminderReport> {
  const report: ReminderReport = { claimed: 0, sent: 0, released: 0, release_failed: 0, invalid: 0, already_sent: 0, uncertain: 0 };
  const started = d.now();
  const { data, error } = await d.claim(CLAIM_LIMIT);
  if (error) {
    if (error.code && NOT_MIGRATED_CODES.has(error.code)) throw new NotMigratedError();
    throw new ClaimError(error.code ?? 'unknown');
  }
  const raw = Array.isArray(data) ? data : [];
  report.claimed = raw.length;
  const rows: ClaimedRow[] = [];
  for (const v of raw) {
    const r = parseRow(v);
    if (r) rows.push(r);
    else report.invalid += 1;
  }
  if (!rows.length) return report;

  let steps = new Map<string, DraftStep>();
  try {
    steps = await d.steps(rows.map((r) => r.submission_id));
  } catch {
    // The step only picks the text: without it, every row gets the text without `{onde}`.
    d.log('[places-draft-reminder] step read failed');
  }

  const release = async (r: ClaimedRow) => {
    const { error: e } = await d.release(r.submission_id, r.reminder_number).catch(() => ({ data: null, error: { code: 'network' } }));
    if (e) report.release_failed += 1;
    else report.released += 1;
  };

  for (const r of rows) {
    if (d.now() - started > ROUND_BUDGET_MS) {
      await release(r);
      continue;
    }
    const mail = reminderEmail(d.origin, r, stepName(steps.get(r.submission_id)));
    const res = await d.send({ ...mail, to: r.email, idempotencyKey: idempotencyKey(r) });
    if (res.status !== null && res.status >= 200 && res.status < 300) {
      report.sent += 1;
    } else if (res.status === 409 && 'error' in res && res.error === ALREADY_SENT) {
      report.already_sent += 1;
    } else if (res.status === null) {
      d.log('[places-draft-reminder] send without answer, kept');
      report.uncertain += 1;
    } else {
      d.log(`[places-draft-reminder] send failed ${res.status}`);
      await release(r);
    }
  }
  return report;
}
