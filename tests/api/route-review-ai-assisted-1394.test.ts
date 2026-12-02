/**
 * #1394: in the review of a user route version, a stop whose description the author accepted from
 * the AI help of the app carries the tag "Texto com ajuda da IA". Absent or false: nothing. The tag
 * is internal (BR-ROTA-009 item 2: the text is the author's; the curator knows how it was written).
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/route-review-ai-assisted-1394.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import ptMessages from '../../messages/pt.json'
import enMessages from '../../messages/en.json'
import esMessages from '../../messages/es.json'
import {
  diffRevisions,
  normalizeStops,
  type QueueItem,
  type RevisionContent,
  type RevisionStop,
} from '@/lib/routes/route-revisions'
import { RevisionReview } from '@/components/admin/route-review/RouteReviewPageContent'
import type { RevisionDetail } from '@/lib/services/route-revision-service'

type IntlMessages = ComponentProps<typeof NextIntlClientProvider>['messages']

const TAG = 'Texto com ajuda da IA'

const item: QueueItem = {
  revision_id: 'r1', route_id: 'x1', revision_no: 1, submitted_at: '2026-12-02T10:00:00Z', route_status: 'pending_review',
  slug: null, author_user_id: 'u1', author_nickname: 'ana.viaja', name: 'Búzios a pé', live_revision_id: null,
  live_revision_no: null, filter_flag_reason: null, report_count: 0, author_partner: null,
}

function renderReview(stops: RevisionStop[]): string {
  const rev: RevisionContent = {
    id: 'r1', route_id: 'x1', revision_no: 1, state: 'pending', name: 'Búzios a pé', description: 'Três praias.',
    visibility: 'public', cover_photo_key: null, stops, uncovered_segments: [], filter_flag_reason: null,
    submitted_at: '2026-12-02T10:00:00Z', good_for: [],
  }
  const detail: RevisionDetail = {
    revision: rev, live: null, route: { id: 'x1', slug: null, status: 'pending_review', live_revision_id: null },
    line: [], liveLine: [], diff: diffRevisions(null, rev), photoUrls: {}, nearby: {}, promoted: {},
  }
  const messages: IntlMessages = ptMessages
  // eslint-disable-next-line react/no-children-prop -- the provider type requires `children` in the props
  return renderToStaticMarkup(createElement(NextIntlClientProvider, {
    locale: 'pt', messages, timeZone: 'America/Sao_Paulo',
    children: createElement(RevisionReview, {
      item, detail, photoCheck: { state: 'done', byKey: {} }, busy: false, notice: null,
      onApprove: () => {}, onReject: () => {}, onPromote: () => {},
    }),
  }))
}

const raw = (ref: string, over: Record<string, unknown> = {}) =>
  ({ kind: 'annotation', ref, title: 'Mirante', description: 'Vi o pôr do sol.', ...over })

test('BR-ROTA-009 item 2 (#1394): description_ai_assisted is true only when the stop says true, and only on an annotation', () => {
  const stops = normalizeStops([
    raw('a1', { description_ai_assisted: true }),
    raw('a2', { description_ai_assisted: false }),
    raw('a3'),
    raw('a4', { description_ai_assisted: 'true' }),
    { kind: 'poi', ref: 'p1', title: 'História', description_ai_assisted: true },
  ])
  assert.deepEqual(stops.map((s) => s.description_ai_assisted), [true, false, false, false, false])
})

test('BR-ROTA-009 item 2 (#1394): the curator sees the tag on the AI-assisted stop and on no other', () => {
  const html = renderReview(normalizeStops([
    raw('a1', { title: 'Mirante', description_ai_assisted: true }),
    raw('a2', { title: 'Quiosque', description_ai_assisted: false }),
    raw('a3', { title: 'Praia' }),
  ]))
  assert.equal(html.split(TAG).length - 1, 1)
  const tagAt = html.indexOf(TAG)
  assert.ok(html.lastIndexOf('Mirante', tagAt) > -1 && html.indexOf('Quiosque') > tagAt, 'the tag sits on the first stop')
})

test('#1394: a version with no AI-assisted stop shows no tag', () => {
  const html = renderReview(normalizeStops([raw('a1'), raw('a2', { description_ai_assisted: false })]))
  assert.equal(html.includes(TAG), false)
})

test('#1394: the tag has a label in pt, en and es', () => {
  for (const messages of [ptMessages, enMessages, esMessages]) {
    const label = (messages as { Pages: { RouteReview: { ai_assisted?: unknown } } }).Pages.RouteReview.ai_assisted
    assert.equal(typeof label, 'string')
    assert.ok((label as string).trim().length > 0)
  }
})
