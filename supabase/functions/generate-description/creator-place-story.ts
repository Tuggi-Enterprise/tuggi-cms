/**
 * #1528: THE CREATOR'S STORY AT THE PLACE HE BROUGHT, FOR WHOEVER PASSES WITHOUT FOLLOWING HIS ROUTE.
 *
 * BR-ROTA-009 item 1.e: the establishment of a creator's annotation became a place (`core.attractions.type =
 * 'creator'`, no partner behind it). Whoever passes with the guide on hears its name (`isNameOnlyCreatorPlace` in
 * `index.ts`, unchanged) and, right after it, the creator's story told there: whole for whoever pays, the creator's
 * short for the free account (BR-MONETIZACAO-092 9.c), and where that short cannot come, the next link of 9.f, which at
 * a place that already spoke its name is the invite alone. The story is the stop of his route on the air, so its long
 * and its short are the rows the stop mode of `generate-translated-audio` keeps (`_shared/creator-stop-short.ts`).
 *
 * Which route (BR-ROTA-009, edge cases "place com histórias de dois criadores", "roteiro fora do ar", "roteiro
 * pausado"): the one of the creator who brought the place (the annotation it was born of, the credit "Descoberto
 * por"); without it on the air, the most recently approved among the routes on the air with a stop linked to the place
 * (`core.annotation_places`). A route paused, under review or removed tells nothing to whoever does not follow it.
 *
 * Contract: `docs/contracts/edge-functions.md`, `generate-description` section 10.
 */
import { stopNarration, stopTexts } from '../_shared/route-moderation.ts';
import { GenerationFailure } from '../_shared/generation-failures.ts';
import { creatorShortLicensed, type NameReason, type ProductionGuard } from '../_shared/short-narration.ts';
import {
  type CreatorStopDeps,
  fullIsReady,
  readStopRow,
  serveOrProduceCreatorShort,
  type StopRef,
} from '../_shared/creator-stop-short.ts';

/** The stop that tells the creator's story at a place, in the version on the air of its route. */
export interface CreatorStoryStop {
  routeId: string;
  revisionId: string;
  annotationId: string;
  /** When the version was sent: the date of BR-CONTEUDO-011 item 10.g, as the stop mode reads it. */
  submittedAt: string | null;
  /** The author of the route, whose @ goes with the invite (BR-USUARIO-050). */
  ownerUserId: string | null;
}

/** A place has few creators; more than this many linked stops is not read (one query per annotation). */
const MAX_LINKED_ANNOTATIONS = 10;

interface RevisionRow {
  id: string;
  route_id: string;
  stops: unknown;
  submitted_at: string | null;
  decided_at: string | null;
}

/**
 * Finds the stop whose story plays at a creator's place, or `null` when no route on the air tells one there. Throws on a
 * read error: a story that could not be looked for is not the same as no story.
 */
export async function findCreatorStoryStop(
  // deno-lint-ignore no-explicit-any
  admin: any,
  place: { id: string; source_annotation_id?: unknown },
): Promise<CreatorStoryStop | null> {
  const discoverer = typeof place.source_annotation_id === 'string' && place.source_annotation_id
    ? place.source_annotation_id
    : null;
  const { data: links, error: linkError } = await admin.schema('core').from('annotation_places')
    .select('annotation_id').eq('attraction_id', place.id).limit(MAX_LINKED_ANNOTATIONS);
  if (linkError) throw new Error(`annotation_places read failed: ${linkError.code ?? 'unknown'}`);
  const annotations = [...new Set([
    ...(discoverer ? [discoverer] : []),
    ...((links as { annotation_id?: unknown }[] | null) ?? [])
      .map((l) => l.annotation_id).filter((a): a is string => typeof a === 'string' && !!a),
  ])];
  if (!annotations.length) return null;

  const found: { annotationId: string; revision: RevisionRow }[] = [];
  for (const annotationId of annotations) {
    const { data, error } = await admin.schema('core').from('custom_route_revisions')
      .select('id, route_id, stops, submitted_at, decided_at')
      .eq('state', 'approved')
      .contains('stops', JSON.stringify([{ kind: 'annotation', ref: annotationId }]))
      .limit(20);
    if (error) throw new Error(`custom_route_revisions read failed: ${error.code ?? 'unknown'}`);
    for (const revision of (data as RevisionRow[] | null) ?? []) {
      // The stop must carry the creator's text in that version: a stop with only a position tells nothing.
      if (stopTexts(revision.stops).some((s) => s.kind === 'annotation' && s.ref === annotationId)) {
        found.push({ annotationId, revision });
      }
    }
  }
  if (!found.length) return null;

  const routeIds = [...new Set(found.map((f) => f.revision.route_id))];
  const { data: routes, error: routeError } = await admin.schema('core').from('custom_routes')
    .select('id, live_revision_id, owner_user_id')
    .in('id', routeIds).eq('is_active', true).eq('status', 'active');
  if (routeError) throw new Error(`custom_routes read failed: ${routeError.code ?? 'unknown'}`);
  const live = new Map(
    ((routes as { id: string; live_revision_id: string | null; owner_user_id: string | null }[] | null) ?? [])
      .map((r) => [r.id, r]),
  );
  const onAir = found.filter((f) => live.get(f.revision.route_id)?.live_revision_id === f.revision.id);
  if (!onAir.length) return null;

  const recent = (a: typeof onAir[number], b: typeof onAir[number]) =>
    (b.revision.decided_at ?? '').localeCompare(a.revision.decided_at ?? '');
  const chosen = onAir.filter((f) => f.annotationId === discoverer).sort(recent)[0] ?? onAir.sort(recent)[0];
  return {
    routeId: chosen.revision.route_id,
    revisionId: chosen.revision.id,
    annotationId: chosen.annotationId,
    submittedAt: chosen.revision.submitted_at ?? null,
    ownerUserId: live.get(chosen.revision.route_id)?.owner_user_id ?? null,
  };
}

/** Why the free account hears only the invite after the name (BR-MONETIZACAO-092 9.f link ii, at a place). */
export type CreatorStoryInviteReason = Extract<NameReason, 'creator_licence_predates_short' | 'short_unavailable'>;

/**
 * What follows the name at a creator's place (BR-ROTA-009 item 1.e):
 * - whoever pays: the story whole, when its long is ready in the language and voice; else the app asks the stop mode
 *   of `generate-translated-audio`, which produces it (`stop_not_produced`);
 * - the free account: the creator's short, by the creators' switch (9.c; the caller reads it), for content sent from
 *   the licence of the short on (BR-CONTEUDO-011 10.g); where it cannot come, the invite alone (9.f link ii: the name
 *   was already spoken).
 */
export type CreatorStoryDecision =
  | { variant: 'full' }
  | { variant: 'short' }
  | { variant: 'invite'; reason: CreatorStoryInviteReason }
  | { variant: null; reason: 'stop_not_produced' };

export function creatorStoryDecisionOf(input: { entitled: boolean; licensed: boolean; longReady: boolean }): CreatorStoryDecision {
  if (input.entitled) return input.longReady ? { variant: 'full' } : { variant: null, reason: 'stop_not_produced' };
  if (!input.licensed) return { variant: 'invite', reason: 'creator_licence_predates_short' };
  return input.longReady ? { variant: 'short' } : { variant: 'invite', reason: 'short_unavailable' };
}

/** The `creator_story` of the answer (contract section 10). */
export interface CreatorStory {
  variant: 'full' | 'short' | 'invite' | null;
  description: string | null;
  audio_url: string | null;
  creator_handle: string | null;
  route_id: string;
  stop: StopRef;
  reason?: CreatorStoryInviteReason | 'stop_not_produced';
}

/**
 * Serves the creator's story at a place for one request. The free account's short is produced here when it is missing
 * (one slot of its day, before the first paid call, through `guard`); any failure of that production is the invite,
 * never silence (operator, 2026-12-10, #1522). A read of the database that fails throws.
 */
export async function creatorStoryOf(
  deps: CreatorStopDeps,
  req: {
    stop: CreatorStoryStop;
    entitled: boolean;
    language: string;
    gender: 'male' | 'female';
    creatorHandle: string | null;
    guard: ProductionGuard;
  },
): Promise<CreatorStory> {
  const stopRef: StopRef = { kind: 'annotation', ref: req.stop.annotationId };
  const base = { creator_handle: req.creatorHandle, route_id: req.stop.routeId, stop: stopRef };
  const log = `[Gen-Desc::creator place][stop annotation:${stopRef.ref}]`;
  const row = await readStopRow(deps, req.stop.revisionId, stopRef, req.language, req.gender);
  const decision = creatorStoryDecisionOf({
    entitled: req.entitled,
    licensed: creatorShortLicensed(req.stop.submittedAt),
    longReady: fullIsReady(row),
  });
  const invite = (reason: CreatorStoryInviteReason): CreatorStory => {
    console.log(`${log} the invite after the name (${reason}, BR-MONETIZACAO-092 9.f)`);
    return { ...base, variant: 'invite', description: null, audio_url: null, reason };
  };
  if (decision.variant === 'full' && fullIsReady(row)) {
    console.log(`${log} the creator's story whole after the name (BR-ROTA-009 1.e)`);
    return { ...base, variant: 'full', description: stopNarration(row), audio_url: row.audio_url };
  }
  if (decision.variant === null) {
    console.log(`${log} the long of the stop is not ready in ${req.language}/${req.gender}: the app asks the stop mode`);
    return { ...base, variant: null, description: null, audio_url: null, reason: decision.reason };
  }
  if (decision.variant === 'invite') return invite(decision.reason);
  try {
    const short = await serveOrProduceCreatorShort(deps, {
      routeId: req.stop.routeId,
      revisionId: req.stop.revisionId,
      stop: stopRef,
      language: req.language,
      gender: req.gender,
      row: row!,
      guard: req.guard,
    });
    return { ...base, variant: 'short', description: short.description, audio_url: short.audio_url };
  } catch (e) {
    if (!(e instanceof GenerationFailure)) throw e;
    console.log(`${log} the creator's short did not come (${e.code}${e.reason ? `: ${e.reason}` : ''})`);
    return invite('short_unavailable');
  }
}
