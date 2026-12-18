import type { NextRequest } from 'next/server'
import { getSupabase } from '@/lib/core/supabase-client'

export type AuditAction =
  | 'LOGIN_SUCCESS'
  | 'LOGIN_FAILURE'
  | 'PASSWORD_RESET_REQUEST'
  | 'PASSWORD_CHANGE'
  | 'UPDATE_PROFILE'
  // #941: someone was put on the CMS team, with the role they got. Granting `admin` is the
  // widest privilege in the CMS, so the row says who granted it.
  | 'INVITE_CMS_USER'
  | 'CREATE_POI'
  | 'UPDATE_POI'
  | 'DELETE_POI'
  // Hour-credit ledger (epic #283). `core.audit_logs.action` is free text — the only
  // CHECK on the table is on `status` — so a value added here reaches the row as written.
  | 'GRANT_TIME_CREDIT'
  // #945, BR-ROTA-006: the CMS turns an app user's route publishing on or off (App Store 1.2 block).
  | 'SET_ROUTE_PUBLISHING'
  // A period grant is two transactions: the access period committed and the ledger row did
  // not. The right exists with no grant row behind it, so this row is the only record of
  // who applied it — and of the fact that it must not be applied again.
  | 'GRANT_TIME_CREDIT_UNRECORDED'
  | 'REVOKE_TIME_CREDIT'
  // Partnership (#341). Promoting and discarding are irreversible acts of the team over a
  // live record, so each one leaves a row saying who, when and over which proposal.
  | 'PROMOTE_PARTNER_PROPOSAL'
  // Same class as `GRANT_TIME_CREDIT_UNRECORDED`: the first write committed and the second did
  // not. The promotion writes `partner.clients` first (BR-B2B-026 — the claim needs a destination
  // in the same statement), so a claim that fails leaves a client record carrying full personal
  // data with no promotion behind it. `partner.clients` has no authorship column, no audit trigger
  // and no unique `tax_id`, so this row is the ONLY thing tying that record to who created it
  // and to the proposal it came from.
  | 'PROMOTE_PARTNER_PROPOSAL_UNCLAIMED'
  | 'DISCARD_PARTNER_PROPOSAL'
  | 'RESTORE_PARTNER_PROPOSAL'
  // The conference annotation. It writes no `status` and reaches no client record, and it is
  // audited anyway: it is the write that decides whether a CONTRACT can be produced
  // (BR-B2B-022 through BR-B2B-030), it is an UPDATE that OVERWRITES the previous operator's
  // assertion, and `reviewed_by` on the row only ever names the last one. Without this row
  // the single write that opens the contract door is the one act on the screen with no
  // history — which is what the security review of 2026-08-16 found (M-2).
  | 'REVIEW_PARTNER_PROPOSAL'
  // The same annotation, against the CLIENT, and it exists for the reason the one above did
  // not cover: a client registered directly has no proposal, so the door the line above guards
  // had no key at all for 10 of the 12 clients that existed on 2026-08-21. Same overwrite, same
  // `reviewed_by` naming only the last operator, same need for the row that keeps the earlier
  // assertion. See `lib/services/client-conference-service.ts`.
  | 'REVIEW_CLIENT_CONFERENCE'
  // BR-B2B-056 (#872): who issued an acceptance link, and whether it went by e-mail.
  | 'ISSUE_ACCEPTANCE_LINK'
  // BR-B2B-060 (#1054): an admin cancelled a place's paid plan at the partner's written request.
  // The database records the operator on the cancellation; this row ties it to the CMS session.
  | 'SUPPORT_CANCEL_PLACE_PLAN'
  // The creator activation (#1594): the shadow profile made from a public post, passed to the creator's account,
  // or taken off the air. The transfer row is also how the CMS lists an activation after it stopped being `unclaimed`.
  | 'CREATE_CREATOR_ACTIVATION'
  | 'TRANSFER_CREATOR_ACTIVATION'
  | 'REMOVE_CREATOR_ACTIVATION'
  // The place the approval creates (#360). It is a write into a catalogue of 2.2 million rows
  // made by a side-effect and not by the Places screen, so the row that says which approval
  // produced which POI is the only way back from one to the other.
  | 'CREATE_PARTNER_PLACE'
  // The operator's three decisions on a Portal Locais submission (#812). The state machine keeps
  // its own transition log; this row is what ties the decision to the CMS session that made it.
  | 'APPROVE_PORTAL_SUBMISSION'
  | 'REQUEST_PORTAL_CHANGES'
  | 'REJECT_PORTAL_SUBMISSION'
  // The tour guide's public profile (#936, BR-B2B-064 items 10 and 11): publishing it, hiding or
  // showing it in the app, and the curator's rewrite of the bio. #1179: "Aparece no app" on and
  // off, and the curator's meeting point.
  | 'PUBLISH_GUIDE_PROFILE'
  | 'HIDE_GUIDE_PROFILE'
  | 'SHOW_GUIDE_PROFILE'
  | 'UPDATE_GUIDE_BIO'
  | 'LIST_GUIDE_PROFILE'
  | 'UNLIST_GUIDE_PROFILE'
  | 'UPDATE_GUIDE_MEETING_POINT'
  // The whole CPF of a portal signer, shown on the operator's explicit click (#812): the screen
  // carries only the mask, and this row is who saw the number and when.
  | 'REVEAL_PORTAL_CPF'
  // #996: "Ver como o lojista". Issuing says which admin asked to see which submission; opening is
  // the access being spent, and its row is written with `id` = the access's jti, so a second
  // opening collides on the primary key and is refused (`portal-view-service.ts`).
  | 'ISSUE_PORTAL_VIEW_ACCESS'
  | 'OPEN_PORTAL_VIEW'
  // #1430 (BR-B2B-062 item 4.d): one save the admin made in the view, as the partner. Written by the
  // database (`partner.portal_view_write_as`) in the same transaction as the save, with the function
  // and the field names, never a value; the CMS only reads it.
  | 'PORTAL_VIEW_WRITE'
  // Pointing the client at a place the catalogue ALREADY carried (#409), which is the ordinary
  // act and not the exception: the three clients that used `CREATE_PARTNER_PLACE` each got an
  // empty second row beside an establishment that was already published. This row is what
  // distinguishes "the operator recognised the existing POI" from "a POI was born here", and
  // the two answer different questions when somebody asks why a partner has two addresses.
  | 'LINK_PARTNER_PLACE'
  // Soltar o local do parceiro (2026-08-26). É o par de `LINK_PARTNER_PLACE`, e existe pela
  // mesma razão que ele: `partner_client_id` é a única coluna por onde a esteira, a fila e o
  // faturamento enxergam de quem é o estabelecimento, e desfazê-la some com o local da tela do
  // cliente sem deixar rastro nenhum no registro — que continua no catálogo, intacto e no ar.
  // Sem esta linha, "por que este parceiro não tem mais local?" não tem resposta.
  | 'UNLINK_PARTNER_PLACE'
  // `Puxar dados do cadastro` (#885): the client's registration merged into a place already
  // linked to it (BR-B2B-033, item 5). Overwrites the operational facts, so it leaves a row.
  | 'PULL_PARTNER_REGISTRATION'
  // Which of the client's places greets the tourist on `/d/{slug}`. It is a separate action
  // from the link because it is a separate question: linking says whose place it is, this says
  // which one speaks first. Written by hand only when the client has more than one place —
  // linking the first adopts it — and never again by pasting a UUID into a text field.
  | 'SET_PARTNER_WELCOME_POI'
  // Apagar um local do catálogo (#409). A linha fica porque o registro não fica: `DELETE` em
  // `core.attractions` propaga para 17 tabelas, e o que sobra de que aquilo existiu é isto.
  // Só chega aqui um local sem visita, sem feedback, sem sessão, sem recusa de triagem e sem
  // parceiro vinculado — `lib/core/place-delete` recusa o resto.
  | 'DELETE_PLACE'
  // The 4 → 5 act of the pipeline (#359), and its reverse. Publishing is what starts the
  // monthly fee of the paid tier (BR-B2B-018, item 1), so "who put this place in front of
  // tourists, and when" is the only record of when money began — the fee itself is frozen on
  // the contract, and nothing on the client record moves when the place goes live.
  | 'PUBLISH_PARTNER_PLACE'
  | 'UNPUBLISH_PARTNER_PLACE'
  // The other outcome of the triage (#377), and the two acts are deliberately two rows.
  // `partner.partner_triage_refusals` is append-only and already carries who decided and when, so
  // these rows are not the record of the refusal — they are the record of the DECISION HAVING
  // BEEN TAKEN IN THE CMS, next to the publication it is the alternative to, on the one screen
  // that shows the whole trail. The communication is separate because it is a separate act:
  // BR-B2B-010, item 4, stops the 72h clock at the communication and not at the decision.
  | 'REFUSE_PARTNER_PLACE_AT_TRIAGE'
  | 'COMMUNICATE_PARTNER_PLACE_TRIAGE_REFUSAL'
  // Furar a régua da faixa gratuita (2026-08-26). BR-B2B-016, item 1, diz que o local de um
  // parceiro gratuito é só o nome; o operador pode abrir exceção caso a caso, e pediu, na mesma
  // frase, que a decisão ficasse gravada. As colunas em `core.attractions` guardam a exceção EM
  // VIGOR — quem furou, quando e por quê —, mas elas são um UPDATE: fechar e reabrir apaga a
  // anterior. Estas duas linhas são o histórico, que é o que responde "quantas vezes este local
  // já entrou e saiu da regra, e com que motivo cada vez".
  | 'PARTNER_DESCRIPTION_EXCEPTION_OPENED'
  | 'PARTNER_DESCRIPTION_EXCEPTION_CLOSED'

/**
 * `CLIENT` is the record the promotion writes; `PARTNER_PROPOSAL` is the thing outside the
 * client that the act happened to. Two entities and not one,
 * because "who changed this client" and "what happened to this proposal" are two questions
 * the audit page is asked separately.
 */  // Financeiro (#módulo finance). Todo lançamento de dinheiro é auditado porque nenhuma das
  // tabelas de `finance` tem coluna de autoria própria além de `created_by`, e porque um preço
  // de compra reescreve o custo de todo parceiro que consumir depois dele: quem cadastrou e
  // quando é a única forma de reconstituir por que um total mudou de um dia para o outro.
  // As tabelas de lançamento não aceitam `delete` no grant, então não existe ação de exclusão.
  | 'CREATE_FINANCE_PURCHASE'
  | 'CREATE_FINANCE_FIXED_COST'
  // Encerrar, remover e corrigir são três fatos diferentes, e por isso três ações no log: um
  // verbo só o tornaria incapaz de responder qual das três aconteceu.
  | 'AMEND_FINANCE_FIXED_COST'
  // Encerrar e remover são dois fatos, e por isso são duas ações aqui também: uma diz que
  // um custo real acabou, a outra que a linha foi um erro. Um verbo só tornaria o log
  // incapaz de responder qual das duas coisas aconteceu.
  | 'END_FINANCE_FIXED_COST'
  | 'VOID_FINANCE_FIXED_COST'
  | 'RESTORE_FINANCE_FIXED_COST'
  | 'CREATE_FINANCE_CLIENT_COST'
  | 'CREATE_FINANCE_SHIPMENT'
  // A compra é o único registro de `finance` que se edita e se apaga, porque é o registro de uma
  // NOTA e não um custo apurado — ver `20260901_04_finance_purchase_edit.sql`. Por isso os dois
  // atos são auditados: eles mudam o custo por peça de tudo que for derivado daqui em diante.
  | 'UPDATE_FINANCE_PURCHASE'
  | 'DELETE_FINANCE_PURCHASE'
  // Apagar uma regra de receita ou embalagem, e recalcular o custo de um pedido. Os dois mudam
  // dinheiro já apurado ou o que será apurado, e nenhum tem oposto — por isso deixam rastro.
  | 'DELETE_FINANCE_RULE'
  | 'RECOMPUTE_FINANCE_CONSUMPTION'
  | 'UPDATE_FINANCE_CATALOG'
  // O preco declarado do passe e as contas de teste. Os dois mudam numero financeiro sem tocar
  // em lancamento nenhum: o primeiro e a unica fonte de receita do app que o CMS enxerga
  // (BR-MONETIZACAO-048), e o segundo tira uma conta inteira de toda soma da Visao geral.
  // `RESTORE` existe porque desfazer e escrever `removed_at`, nunca apagar a linha — e uma conta
  // que volta a contar muda o total tanto quanto uma que saiu.
  | 'CREATE_FINANCE_PASS_PRICE'
  | 'CREATE_FINANCE_EXCLUSION'
  | 'RESTORE_FINANCE_EXCLUSION'
  // #903: the place payout. Releasing moves money out (Pix); calculating fixes what is owed.
  | 'CALCULATE_FINANCE_PAYOUTS'
  | 'RELEASE_FINANCE_PAYOUT'
  | 'RECORD_FINANCE_PAYOUT_INVOICE'
  // #1139, BR-B2B-066 item 2: the decision on a request of a partner without a place from the app.
  // Approving creates the partner record with its rate and its commission mark.
  | 'APPROVE_PARTNER_REQUEST'
  | 'REFUSE_PARTNER_REQUEST'
  // #1426, BR-B2B-066 item 6.e: the decision on a partner person's document change, and the whole
  // number of a document of the history, shown on the curator's click (6.e.vi).
  | 'APPROVE_DOCUMENT_CHANGE'
  | 'REFUSE_DOCUMENT_CHANGE'
  | 'CANCEL_DOCUMENT_CHANGE'
  | 'REVEAL_PARTNER_DOCUMENT'
  // #1144, BR-USUARIO-051 items 1, 5 and 6, BR-USUARIO-050 item 7: the moderation of public names.
  // No reported value, name or term in the description: ids and the field are enough.
  | 'DECIDE_PUBLIC_IDENTITY_REPORT'
  | 'RESET_PUBLIC_IDENTITY'
  | 'SET_PUBLIC_IDENTITY_LOCK'
  | 'ADD_RESERVED_PUBLIC_NAME'
  | 'REMOVE_RESERVED_PUBLIC_NAME'
  | 'ADD_TEXT_FILTER_TERM'
  | 'REMOVE_TEXT_FILTER_TERM'
  // #1257, BR-B2B-070 items 2 and 9: the curator decides a partner logo, sets a pilot, prices a
  // gift package. Ids and the outcome in the description, never the refusal reason.
  | 'DECIDE_PARTNER_LOGO'
  | 'SET_PARTNER_PILOT'
  // #1620: the admin sends the logo in the partner's name (approved on the spot) and sets the gift days.
  | 'UPLOAD_PARTNER_LOGO'
  | 'SET_PARTNER_GIFT_DAYS'
  | 'SET_GIFT_PACKAGE_PRICE'
  // #1261, BR-B2B-073 item 3.b: the curator answers a partner's place suggestion (link, created,
  // refuse). Ids and the answer in the description, never the refusal reason.
  | 'DECIDE_PARTNER_PICK_SUGGESTION'
  // #1264, BR-COMUNICACAO-026 items 6.a and 6.b: the curator writes, approves, refuses, schedules,
  // unschedules or cancels a partner message. Ids and the act only, never a text or a reason.
  | 'SAVE_PARTNER_MESSAGE'
  | 'DECIDE_PARTNER_MESSAGE'

export type AuditEntity = 'USER' | 'POI' | 'AUTH' | 'CLIENT' | 'PARTNER_PROPOSAL' | 'FINANCE'

interface AuditLogInput {
  request: NextRequest
  action: AuditAction
  entity: AuditEntity
  description: string
  userId?: string | null
  userEmail?: string | null
  entityId?: string | null
  /** The row's own id, for a caller that needs the insert to be unique (#996, single-use access). */
  id?: string
}

/**
 * O SEGREDO É O VALOR, NÃO A PALAVRA — e é por isso que só o valor é apagado.
 *
 * Antes de 2026-09-03 isto era `[/password/i, /token/i, /secret/i]` testado contra a descrição
 * INTEIRA, e qualquer acerto trocava a descrição toda por "Sensitive details omitted". O efeito
 * era o contrário do pretendido: um fornecedor chamado "Token Papelaria", ou uma assinatura do
 * 1Password na linha de ferramentas, apagava o próprio registro de auditoria que provava quem
 * mexeu no dinheiro. O log ficava mais fraco justamente por causa de um nome inocente.
 *
 * A FORMA DE UM VAZAMENTO É UMA ATRIBUIÇÃO: `token: abc123`, `password=hunter2`. É ela que este
 * padrão persegue — a palavra-chave, o separador `:` ou `=`, e o valor logo depois. O valor sai;
 * a palavra fica, para o log continuar dizendo que houve um segredo ali.
 *
 * E UMA MENÇÃO SOLTA NÃO É VAZAMENTO. "Token Papelaria" não tem separador, não casa, e sobrevive
 * inteira. A troca é deliberada: sem separador, o que se perderia era um registro legítimo, e
 * com separador, o que se perde é o segredo.
 *
 * Nenhuma descrição deste repositório é montada com texto livre de fora — todas saem de campos
 * já validados. Este padrão é a rede sob o dia em que alguma passar a ser.
 */
const SENSITIVE_ASSIGNMENT = /\b(password|senha|token|secret|api[_-]?key)\b\s*[:=]\s*\S+/gi

function sanitizeDescription(description: string): string {
  if (!description) return ''
  return description.replace(SENSITIVE_ASSIGNMENT, (_match, keyword: string) => `${keyword}: [omitido]`)
}

export function getRequestIp(request: NextRequest): string {
  const cfConnectingIp = request.headers.get('cf-connecting-ip')
  if (cfConnectingIp) return cfConnectingIp

  const forwardedFor = request.headers.get('x-forwarded-for')
  if (forwardedFor) return forwardedFor.split(',')[0].trim()

  const realIp = request.headers.get('x-real-ip')
  if (realIp) return realIp

  return 'unknown'
}

export function getUserAgent(request: NextRequest): string | null {
  return request.headers.get('user-agent') || null
}

/**
 * Centralized audit logger.
 * Errors are swallowed to avoid breaking the main flow.
 */
/**
 * Returns whether the row was written. Most callers tolerate a failed write and ignore the result;
 * a caller whose response is only acceptable WITH the audit row (e.g. revealing a CPF) must check it.
 */
export async function logAuditEvent(input: AuditLogInput): Promise<boolean> {
  try {
    const supabase = getSupabase('service')
    const { error } = await supabase
      .schema('core')
      .from('audit_logs')
      .insert({
        ...(input.id ? { id: input.id } : {}),
        user_id: input.userId ?? null,
        user_email: input.userEmail ?? null,
        action: input.action,
        entity: input.entity,
        entity_id: input.entityId ?? null,
        description: sanitizeDescription(input.description),
        ip_address: getRequestIp(input.request),
        user_agent: getUserAgent(input.request),
        request_ip: getRequestIp(input.request),
        resource_type: input.entity,
        resource_id: input.entityId ?? null
      })
    if (error) {
      console.error('Audit log insert failed:', error.code)
      return false
    }
    return true
  } catch (error) {
    console.error('Audit log insert failed:', error)
    return false
  }
}
