/**
 * #1404: the raw output of the search of a POI, kept once in `core.attraction_grounding_facts` (migration
 * `20261210130000`, service_role only). BR-CONTEUDO-011 item 3: the search runs only when nothing else can be reused,
 * and the long and the short of every language are written from what it found.
 */
import type { GroundingSource, StoredGroundingFacts } from './masterPackGenerator.ts';

/** The part of a supabase client these read: `.schema('core').from(...)`. Typed loosely, as the client's builder is. */
// deno-lint-ignore no-explicit-any
type CoreClient = { schema(name: string): { from(table: string): any } };

/** The facts kept for the POI, or null. A read that fails is logged and answers null: the search then runs. */
export async function readGroundingFacts(
  admin: CoreClient,
  poiId: string,
  logPrefix: string,
): Promise<StoredGroundingFacts | null> {
  const { data, error } = await admin.schema('core')
    .from('attraction_grounding_facts')
    .select('facts_text, sources')
    .eq('attraction_id', poiId)
    .maybeSingle();
  if (error) {
    console.error(`${logPrefix} grounding facts read failed (${error.code ?? 'unknown'}), the search runs`);
    return null;
  }
  return (data as StoredGroundingFacts | null) ?? null;
}

/**
 * Keeps the facts of a usable search, before anything is written from them, so a writing that fails does not throw
 * the paid search away. One row per POI; a new search replaces it. A write that fails is logged and the generation
 * goes on.
 */
export async function saveGroundingFacts(
  admin: CoreClient,
  poiId: string,
  facts: { facts_text: string; sources: GroundingSource[]; model: string | null },
  logPrefix: string,
): Promise<void> {
  const { error } = await admin.schema('core')
    .from('attraction_grounding_facts')
    .upsert({
      attraction_id: poiId,
      facts_text: facts.facts_text,
      sources: facts.sources,
      // The search prompt asks for English bullets, whatever language is being written.
      language: 'en',
      model: facts.model,
      collected_at: new Date().toISOString(),
    }, { onConflict: 'attraction_id' });
  if (error) console.error(`${logPrefix} grounding facts not kept (${error.code ?? 'unknown'})`);
}
