/**
 * #996 — the portal's side of "Ver como o lojista" (`docs/contracts/places-cms.md` §11):
 * `POST /api/portal/view`, called only by the portal's Worker.
 *
 * Body: `{ "action": "open", "access": string }` spends the access minted by
 * `/api/admin/partnerships/portal-view/{id}` (or `.../partner/{clientId}`, #1424) and answers
 * `{ session, expires_at, submission_id, client_id }`, one of the two ids and the other `null`;
 * `{ "action": "read", "session": string, "fn": string, "args"?: object }` answers `{ data }` for one
 * read of what the session views (contract §11 and §11.1).
 * #1430 (BR-B2B-062 item 4.b): `{ "action": "write", "session", "fn", "args"? }` answers `{ data }`
 * for one save the partner could make, run as the owner with the admin of the session and audited
 * by the database; a legal act of the person inside it is `409` `{ error: "owner_only", field }`.
 * `{ "action": "upload_url", "session", "ext" }` (place view only) answers `{ path, token,
 * signed_url }` for one proposed photo, which the portal uploads and then proposes by `write`.
 * #1431: `{ "action": "upload_url", "session", "ext": "jpg", "target": "profile_photo" }` (either view)
 * signs the upload of the owner's new profile photo, `<owner>/<uuid>.jpg` in `profile-photos`;
 * `{ "action": "call_function", "session", "fn", "body" }` runs `public-identity-save` (a `save`) or
 * `register-profile-photo` as the owner, audited before the call, and answers with the function's own
 * status and body; `{ "action": "read_urls", "session", "bucket", "paths" }` answers `{ urls }`, reads of
 * 10 minutes of the viewed record's private thumbnails (up to 20; a path of another record refuses all).
 * #1433 (Roteiros): the `drive.*` route functions ride `read` and `write`, and a refusal of theirs answers `422`
 * `{ error: "route", code, detail }`; `upload_url` with `"target": "route_draft_photo", "draft_id"` signs one photo of
 * the owner's draft (`travel-diary-photos`); `call_function` also runs `register-diary-photo` (audited) and
 * `route-preview` (saves nothing, not audited). #1484: `call_function` also runs `import-route-draft` (audited), whose
 * body is the §13.11 one of `portal-roteiros.md`; a PDF makes it the biggest call here, up to the platform's request ceiling.
 *
 * Public to the CMS session on purpose: the caller is the Worker, never a browser. Barriers:
 * `withRateLimit`; `PLACES_CMS_SECRET` (`isPlacesWorker`); and the signed access or session, which
 * only an admin's click produces. Each list, of reads and of writes, is closed and per subject; no
 * legal act of the person (acceptance, payment, contact consent, account link) is on any of them.
 */

import { NextRequest, NextResponse } from 'next/server'
import { withPublicRoute, withRateLimit } from '@/lib/auth-middleware'
import { isPlacesWorker } from '@/lib/services/portal-contract-service'
import {
  callPortalViewFunction,
  openPortalView,
  portalViewReadUrls,
  portalViewUploadUrl,
  readPortalView,
  writePortalView,
  type ViewOutcome,
} from '@/lib/services/portal-view-service'

const PUBLIC_REASON = "The partner portal's Worker calls with PLACES_CMS_SECRET and an access or session signed by the CMS for one admin (#996)"
/** A `/status` load is about ten reads, plus one a minute while the tab is visible. */
const PER_MINUTE = 240
const MINUTE = 60_000

const reply = <T,>(o: ViewOutcome<T>, body: (data: T) => unknown) =>
  o.ok
    ? NextResponse.json(body(o.data), { headers: { 'Cache-Control': 'no-store' } })
    : NextResponse.json(
        { error: o.error, ...(o.code ? { code: o.code } : {}), ...(o.field ? { field: o.field } : {}), ...(o.detail ? { detail: o.detail } : {}) },
        { status: o.status, headers: { 'Cache-Control': 'no-store' } }
      )

export const POST = withRateLimit(PER_MINUTE, MINUTE)(
  withPublicRoute({ reason: PUBLIC_REASON }, async (req: NextRequest) => {
    if (!isPlacesWorker(req.headers)) return NextResponse.json({ error: 'forbidden' }, { status: 401 })
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    if (body?.action === 'open') {
      const opened = await openPortalView(req, body.access)
      return reply(opened, (d) => ({ session: d.session, expires_at: d.expiresAt, submission_id: d.submissionId, client_id: d.clientId }))
    }
    if (body?.action === 'read') {
      return reply(await readPortalView(body.session, body.fn, body.args), (data) => ({ data }))
    }
    if (body?.action === 'write') {
      return reply(await writePortalView(body.session, body.fn, body.args), (data) => ({ data }))
    }
    if (body?.action === 'upload_url') {
      const signed = await portalViewUploadUrl(body.session, body.ext, body.target, body.draft_id)
      return reply(signed, (d) => ({ path: d.path, token: d.token, signed_url: d.signedUrl }))
    }
    if (body?.action === 'call_function') {
      const called = await callPortalViewFunction(req, body.session, body.fn, body.body)
      if (!called.ok) return reply(called, () => null)
      return NextResponse.json(called.data.body, { status: called.data.status, headers: { 'Cache-Control': 'no-store' } })
    }
    if (body?.action === 'read_urls') {
      return reply(await portalViewReadUrls(body.session, body.bucket, body.paths), (d) => ({ urls: d.urls }))
    }
    return NextResponse.json({ error: 'bad_request' }, { status: 400 })
  })
)
