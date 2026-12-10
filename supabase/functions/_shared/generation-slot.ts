/**
 * BR-CONTEUDO-010 (#1378): the anti-abuse lock of generation, one slot per item produced for an app account.
 *
 * Writing, translating and synthesizing for an account of the app each take one slot of its UTC day
 * (`core.take_generation_slot`, migration `20261210150000`, contract `docs/contracts/banco-para-cms.md` Parte 36).
 * Serving what exists takes none, and a request of the CMS or of the platform never calls this (item 6). Above the
 * limit the server serves what exists and produces nothing; the same lock for the free and the paid account (item 4).
 */
import { GenerationFailure, GenerationFailureCode } from './generation-failures.ts';

/** The part of a supabase client this reads: `.schema('core').rpc(...)`. */
interface SlotClient {
  schema(name: string): {
    rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string } | null }>;
  };
}

/**
 * Takes one slot of the account's UTC day, or throws before anything is paid: `generation_limit_reached` when the day
 * is full (the case is logged, without the account), `generation_slot_unavailable` when the database did not answer.
 */
export async function takeGenerationSlot(admin: SlotClient, userId: string, functionName: string): Promise<void> {
  const { data, error } = await admin.schema('core').rpc('take_generation_slot', { p_user_id: userId });
  if (error) {
    console.error(`[${functionName}] BR-CONTEUDO-010: take_generation_slot failed (sqlstate ${error.code ?? 'unknown'}), nothing produced`);
    throw new GenerationFailure(GenerationFailureCode.GENERATION_SLOT_UNAVAILABLE, error.code ?? null);
  }
  if (data === true) return;
  console.warn(`[${functionName}] BR-CONTEUDO-010: daily generation limit reached, only what exists is served`);
  throw new GenerationFailure(GenerationFailureCode.GENERATION_LIMIT_REACHED);
}
