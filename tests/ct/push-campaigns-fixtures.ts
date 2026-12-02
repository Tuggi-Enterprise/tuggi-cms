/**
 * Simulated answers of the push campaign API (#1318). The `core.cms_*` functions are not in the
 * database yet (#1315), so these follow the interface fixed in #1314 and are what the captures show.
 */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const row = (n: number, push_kind: string, trigger: 'schedule' | 'event', module: string, extra: Record<string, unknown> = {}) => ({
  id: id(n),
  name: push_kind,
  push_kind,
  trigger,
  module,
  is_active: true,
  is_requested: false,
  days_of_week: null,
  local_hours: null,
  sent_7d: 0,
  opened_7d: 0,
  ...extra,
})

export const THURSDAY_ID = id(1)
export const STREAK_ID = id(7)
export const ROUTE_REVISION_ID = id(16)
export const WELCOME_ID = id(5)
export const TRIP_REMINDER_ID = id(15)
export const FIXED_TEXT_ID = id(18)

export const LIST = {
  base_count: 2004,
  campaigns: [
    row(1, 'weekly_thursday_local', 'schedule', 'nearby_event_or_place', { days_of_week: [4], local_hours: [18], sent_7d: 1212, opened_7d: 97 }),
    row(2, 'weekly_saturday_local', 'schedule', 'nearby_route', { days_of_week: [6], local_hours: [10], sent_7d: 1188, opened_7d: 121 }),
    row(3, 'weekly_first_sunday_local', 'schedule', 'trip_question', { days_of_week: [0], local_hours: [19] }),
    row(4, 'daily_summary', 'schedule', 'yesterday_summary', { days_of_week: [0, 1, 2, 3, 4, 5, 6], local_hours: [8], sent_7d: 612, opened_7d: 88 }),
    row(5, 'account_welcome', 'event', 'account_welcome', { sent_7d: 23, opened_7d: 11 }),
    row(6, 'first_story', 'event', 'first_story', { is_active: false }),
    row(7, 'ranking_streak_at_risk', 'event', 'ranking_streak_at_risk', { sent_7d: 41, opened_7d: 6 }),
    row(8, 'ranking_rank_at_risk', 'event', 'ranking_rank_at_risk', { sent_7d: 12, opened_7d: 2 }),
    row(9, 'ranking_rank_drop', 'event', 'ranking_rank_drop', { sent_7d: 30, opened_7d: 3 }),
    row(10, 'weekly_podium', 'event', 'weekly_podium', { sent_7d: 3, opened_7d: 3 }),
    row(11, 'caravan_joined', 'event', 'caravan_joined', { sent_7d: 4, opened_7d: 2 }),
    row(12, 'referral_hours_credited', 'event', 'referral_hours_credited', { sent_7d: 9, opened_7d: 5 }),
    row(13, 'hours_gifted', 'event', 'hours_gifted', { sent_7d: 5, opened_7d: 1 }),
    row(14, 'hours_expiring', 'event', 'hours_expiring', { sent_7d: 57, opened_7d: 9 }),
    row(15, 'trip_reminder', 'event', 'trip_reminder', { is_requested: true, sent_7d: 18, opened_7d: 7 }),
    row(16, 'route_revision', 'event', 'route_revision', { is_requested: true, sent_7d: 3, opened_7d: null }),
    row(17, 'cms_campaign', 'schedule', 'fixed_text', { name: 'Feriado de novembro', days_of_week: [1], local_hours: [10], ends_on: '2026-11-20' }),
    row(18, 'cms_campaign', 'schedule', 'fixed_text', { name: 'Black Friday no litoral', is_active: true, days_of_week: [2, 4], local_hours: [9, 18], starts_on: '2099-12-02' }),
  ],
}

const pair = (title: string, body: string) => ({ other: { title, body } })

export const THURSDAY = {
  id: THURSDAY_ID,
  name: 'weekly_thursday_local',
  push_kind: 'weekly_thursday_local',
  trigger: 'schedule',
  module: 'nearby_event_or_place',
  variant_order: ['event', 'reminder_city', 'reminder_no_city'],
  days_of_week: [4],
  local_hours: [18],
  audience: { opened_within_days: 30 },
  max_sends_per_person: null,
  starts_on: null,
  ends_on: null,
  is_active: true,
  is_requested: false,
  updated_at: '2026-11-27T17:32:00Z',
  variables: { event: ['name', 'city'], reminder_city: ['city'], reminder_no_city: [] },
  texts: {
    event: {
      pt: pair('{{name}} perto de você', 'Nesta semana em {{city}}. Toque para ver data, hora e como chegar.'),
      en: pair('{{name}} near you', 'This week in {{city}}. Tap to see date, time and how to get there.'),
      es: pair('{{name}} cerca de ti', 'Esta semana en {{city}}. Toca para ver fecha, hora y cómo llegar.'),
      fr: pair('{{name}} près de vous', 'Cette semaine à {{city}}. Touchez pour voir la date et l’heure.'),
      it: pair('{{name}} vicino a te', 'Questa settimana a {{city}}. Tocca per vedere data e ora.'),
      de: pair('{{name}} in deiner Nähe', 'Diese Woche. Tippe für Datum, Uhrzeit und Anfahrt.'),
    },
    reminder_city: {
      pt: pair('O que fazer em {{city}}', 'Abra o Tuggi e descubra as histórias de {{city}}.'),
      en: pair('What to do in {{city}}', 'Open Tuggi and discover the stories of {{city}}.'),
    },
    reminder_no_city: {
      pt: pair('Sua próxima história', 'Abra o Tuggi e descubra as histórias por perto.'),
    },
  },
}

export const STREAK = {
  id: STREAK_ID,
  name: 'ranking_streak_at_risk',
  push_kind: 'ranking_streak_at_risk',
  trigger: 'event',
  module: 'ranking_streak_at_risk',
  variant_order: ['default'],
  days_of_week: [],
  local_hours: [],
  audience: {},
  max_sends_per_person: null,
  starts_on: null,
  ends_on: null,
  is_active: true,
  is_requested: false,
  updated_at: '2026-11-20T12:00:00Z',
  variables: { default: ['count'] },
  texts: {
    default: {
      pt: {
        one: { title: '{{count}} dia seguido', body: 'Ouça uma história hoje para não perder a sequência.' },
        other: { title: '{{count}} dias seguidos', body: 'Ouça uma história hoje para não perder a sequência.' },
      },
    },
  },
}

export const ROUTE_REVISION = {
  ...STREAK,
  id: ROUTE_REVISION_ID,
  name: 'route_revision',
  push_kind: 'route_revision',
  module: 'route_revision',
  is_requested: true,
  variant_order: ['approved', 'approved_edit', 'rejected', 'rejected_edit'],
  variables: { approved: ['name'], approved_edit: ['name'], rejected: ['name'], rejected_edit: ['name'] },
  texts: {
    approved: { pt: pair('Roteiro aprovado', '{{name}} já está no mapa.') },
    approved_edit: { pt: pair('Edição aprovada', 'A edição de {{name}} entrou.') },
    rejected: { pt: pair('Roteiro não aprovado', '{{name}} ainda não entrou.') },
    rejected_edit: { pt: pair('Edição não aprovada', 'A edição de {{name}} não entrou.') },
  },
}

/**
 * The welcome as contract Part 32 gives it: the push and the inbox letter of the Correio, with
 * `limits`. The letters are the migration's; the German one is the longest, 268 characters.
 */
export const WELCOME_LETTER_PT = `Parabéns, sua conta está criada. A partir de agora você explora o caminho com a gente.

Criei o Tuggi para que os lugares por onde você passa contem a própria história, e fico feliz de ter você aqui.

Boa viagem,
Leandro Ramos
Fundador do Tuggi · @leandroramos`

export const WELCOME_LETTER_DE = `Glückwunsch, dein Konto ist bereit. Ab jetzt entdeckst du die Strecke mit uns.

Ich habe Tuggi gegründet, damit die Orte an deinem Weg ihre eigene Geschichte erzählen, und ich freue mich, dass du dabei bist.

Gute Fahrt,
Leandro Ramos
Gründer von Tuggi · @leandroramos`

export const WELCOME = {
  ...STREAK,
  id: WELCOME_ID,
  name: 'account_welcome',
  push_kind: 'account_welcome',
  module: 'account_welcome',
  variant_order: ['push', 'inbox'],
  variables: { push: [], inbox: [] },
  limits: { push: { title: 40, body: 110 }, inbox: { title: 40, body: 600 } },
  texts: {
    push: { pt: pair('Boas-vindas ao Tuggi', 'Sua conta está criada. Abra o Correio.') },
    inbox: { pt: pair('Boas-vindas ao Tuggi', WELCOME_LETTER_PT), de: pair('Willkommen bei Tuggi', WELCOME_LETTER_DE) },
  },
}

/** The trip reminder: an act campaign the person asked for in the app (BR-COMUNICACAO-019 12.j). */
export const TRIP_REMINDER = {
  ...STREAK,
  id: TRIP_REMINDER_ID,
  name: 'trip_reminder',
  push_kind: 'trip_reminder',
  module: 'trip_reminder',
  is_requested: true,
  variables: { default: [] },
  texts: { default: { pt: pair('Sua viagem é amanhã', 'Baixe as histórias do caminho antes de sair.') } },
}

/** A campaign the team wrote: fixed text, named, with days, hours and a start in the future. */
export const FIXED_TEXT = {
  ...THURSDAY,
  id: FIXED_TEXT_ID,
  name: 'Black Friday no litoral',
  push_kind: 'cms_campaign',
  module: 'fixed_text',
  variant_order: ['default'],
  days_of_week: [2, 4],
  local_hours: [9, 18],
  audience: {},
  starts_on: '2099-12-02',
  variables: { default: [] },
  texts: { default: { pt: pair('Black Friday no litoral', 'Passeios com desconto até domingo. Toque para ver.') } },
}
