/**
 * The document change of a partner person, CMS side (#1426, BR-B2B-066 item 6.e). Contract
 * `docs/contracts/parceiro-sem-local.md` §9.14.6. Every function of the contract is `service_role`
 * only, so they run on the service client, behind the admin gate of the routes.
 *
 * `supabase-js` does not reject: every error comes back in `{ error }` and is read here. Only the
 * code is logged: the message of a failed read can carry a document.
 *
 * `PGRST202` on a read is the function not in the database yet (the migration of #1426 is applied
 * after the review): no change can exist then, so the reads answer empty and the band and the
 * history stay as they were.
 */

const NOT_DEPLOYED = 'PGRST202'

import { getSupabaseService } from '@/lib/core/supabase-client'
import {
  parseDocumentChangeRows,
  parseDocumentHistoryRows,
  readDocumentChangeOutcome,
  type DocumentChangeDecision,
  type DocumentChangeOutcome,
  type DocumentChangeRow,
  type DocumentHistoryRow,
  type PartnerDocument,
} from '@/lib/partner-requests/document-changes'
import { isPartnerDocumentType } from '@/lib/partner-requests/queue'

export type DocumentChangeFailure = 'not_found' | 'invalid_reason' | 'failed'

export type DocumentChangeResult = { ok: true; outcome: DocumentChangeOutcome } | { ok: false; error: DocumentChangeFailure }

/** The changes in review, oldest acceptance first, or `null` when the read failed. */
export async function listDocumentChanges(): Promise<DocumentChangeRow[] | null> {
  const { data, error } = await getSupabaseService().schema('partner').rpc('list_document_changes_as')
  if (error?.code === NOT_DEPLOYED) return []
  if (error) {
    console.error('[document-changes] list failed:', error.code)
    return null
  }
  return parseDocumentChangeRows(data)
}

const DECISION_RPC: Record<DocumentChangeDecision, string> = {
  approve: 'approve_document_change_as',
  refuse: 'refuse_document_change_as',
  cancel: 'cancel_document_change_as',
}

/**
 * Approves, refuses or cancels a change (6.e.iii and 6.e.iv). The reason is required on a refusal
 * (the route checks 1 to 500 first) and optional on a cancellation; the approval takes none.
 */
export async function decideDocumentChange(
  changeId: number,
  decision: DocumentChangeDecision,
  reason: string | null,
  actor: string
): Promise<DocumentChangeResult> {
  const args: Record<string, unknown> = { p_change_id: changeId, p_actor: actor }
  if (decision !== 'approve') args.p_reason = reason
  const { data, error } = await getSupabaseService().schema('partner').rpc(DECISION_RPC[decision], args)
  if (error) {
    console.error(`[document-changes] ${decision} failed:`, error.code)
    return { ok: false, error: error.code === 'P0002' ? 'not_found' : error.code === '22023' ? 'invalid_reason' : 'failed' }
  }
  const outcome = readDocumentChangeOutcome(data)
  return outcome ? { ok: true, outcome } : { ok: false, error: 'failed' }
}

/** One change of the history with the document it left and the one it brought. */
export interface DocumentHistoryEntry {
  change: DocumentHistoryRow
  /**
   * The document in force when the change was asked: the replaced one on an approved change, the one
   * of the record then on the others. `null` when the record had none.
   */
  from: PartnerDocument | null
}

/**
 * The history of the record (6.e.vi), newest first, or `null` when a read failed.
 *
 * Only the approved change carries the document it replaced. For the others the document in force
 * then is the record's now, or the replaced one of the next approved change: walking from the newest,
 * every approved change hands its `previous` to the older ones.
 */
export async function readDocumentHistory(clientId: string): Promise<DocumentHistoryEntry[] | null> {
  const service = getSupabaseService()
  const [history, record] = await Promise.all([
    service.schema('partner').rpc('list_document_history_as', { p_client_id: clientId }),
    service.schema('partner').from('clients').select('tax_id, tax_id_type, tax_id_country').eq('id', clientId).maybeSingle(),
  ])
  if (history.error?.code === NOT_DEPLOYED) return []
  if (history.error || record.error) {
    console.error('[document-changes] history failed:', history.error?.code ?? record.error?.code)
    return null
  }
  const rows = parseDocumentHistoryRows(history.data)
  if (!rows) return null
  const now = record.data as { tax_id: string | null; tax_id_type: string | null; tax_id_country: string | null } | null
  let inForce: PartnerDocument | null =
    now && isPartnerDocumentType(now.tax_id_type) && now.tax_id ? { type: now.tax_id_type, number: now.tax_id, country: now.tax_id_country ?? null } : null
  return rows.map((change) => {
    if (change.status === 'approved') {
      inForce = change.previous
      return { change, from: change.previous }
    }
    return { change, from: inForce }
  })
}
