/**
 * O MENU, UMA VEZ SÓ — dados, sem React.
 *
 * Este módulo devolve a árvore de navegação para um usuário. Quem desenha é
 * `components/ui/Header.tsx`, e ele desenha DUAS vezes (barra e gaveta do celular) a partir
 * desta mesma árvore. Antes de 2026-09-01 as duas eram escritas à mão em paralelo, e a segunda
 * já tinha apodrecido: o bloco mobile carregava o ternário
 * `cat === 'dashboard' ? 'main' : cat === 'admin' ? 'admin' : cat`, cujo primeiro ramo era
 * inalcançável e o segundo era identidade. Resíduo de uma versão anterior que ninguém tinha
 * como notar, porque manter duas árvores à mão é exatamente isso.
 *
 * ─── O QUE DECIDE QUEM VÊ O QUÊ ───────────────────────────────────────────────────────────
 *
 * `canReach` de `lib/navigation/access.ts`, e nada mais. Nenhum item deste arquivo carrega
 * `isAdmin` ou `role === 'x'` na condição. A regra é uma frase:
 *
 *     item visível  ⇔  o proxy admite este usuário naquele caminho
 *
 * Isso não é elegância, é a correção de um defeito medido. O menu antigo decidia por conta
 * própria e discordava do portão em três lugares ao mesmo tempo: um `editor` via "Dashboard",
 * "Pontos de Interesse" e "Rotas Customizadas", e os três respondiam `/unauthorized` — porque
 * `proxy.ts` só consulta `ALLOWED_CLIENT_PATHS` dentro do bloco `isClient`, e editor não é
 * client. Um `viewer` via os mesmos três links quebrados. Perguntando ao mesmo módulo que o
 * proxy consulta, essa classe inteira de defeito deixa de ser possível — não porque alguém se
 * lembrou de sincronizar, mas porque não há duas respostas para sincronizar.
 *
 * ─── POR QUE OS GRUPOS SÃO ESTES ──────────────────────────────────────────────────────────
 *
 * Agrupamento por OBJETO de domínio, nunca por permissão. `Admin` era um dropdown de dez itens
 * de cinco naturezas — pipeline de ingestão, diagnóstico, conteúdo, comercial e operação da
 * ferramenta — reunidos pela única coisa que tinham em comum: quem podia vê-los. Categoria e
 * permissão são eixos ortogonais, e usar um como o outro produz uma gaveta que só cresce.
 * `Parcerias`, que é o objeto comercial de uso diário, estava a dois cliques dentro dela, entre
 * um importador de OSM e um log de auditoria.
 *
 * Permissão virou filtro aplicado DEPOIS (`canReach`), que é o lugar dela.
 *
 * ─── DECISÕES ANTERIORES QUE ESTE ARQUIVO PRESERVA ────────────────────────────────────────
 *
 * Cada uma custou um defeito ou uma decisão do operador, e continua valendo:
 *
 *  1. `Parcerias` é UMA entrada, e abre a lista inteira — sem `?state=in_progress`. Aquele
 *     filtro esvaziava as colunas de desfecho do quadro, e quem acabava de publicar um local
 *     não achava o card em lugar nenhum. Travado em `client-board-surface.test.ts`.
 *  2. `Material` é IRMÃ de `Parcerias`, nunca filha: o objeto da tela é o pedido, não o
 *     parceiro, e "quantos displays imprimir e para quais cidades" não tem resposta dentro de
 *     uma ficha. O grupo `partners` as põe lado a lado sem aninhar uma na outra.
 *  3. `Financeiro` é entrada de TOPO e não item de grupo, porque é gateado por MÓDULO enquanto
 *     os grupos administrativos são gateados por role. No dia em que um editor receber o
 *     módulo, ele precisa achar a tela.
 *  4. `Dashboard` some para o coordenador, que usa `Minha rede`.
 *  5. A Overview global (`/dashboard`) não é oferecida a `client`: ela é global por construção
 *     (10 das 14 chamadas não aceitam dono), e o item dele é `/clients/dashboard`, escrito
 *     como tal em vez de deixar o proxy redirecionar.
 */

import {
  Activity,
  BadgeDollarSign,
  ClipboardCheck,
  Lightbulb,
  BadgeCheck,
  Banknote,
  BarChart3,
  Bell,
  BellRing,
  CalendarClock,
  CalendarDays,
  Coins,
  Database,
  Gift,
  Hourglass,
  ToggleRight,
  Inbox,
  MessageSquarePlus,
  Handshake,
  LayoutDashboard,
  ListOrdered,
  Mail,
  Map,
  Megaphone,
  MapPin,
  Network,
  Package,
  Route,
  Smartphone,
  Share2,
  UserPlus,
  ShieldAlert,
  Signpost,
  Store,
  Target,
  ThumbsDown,
  Trophy,
  Flag,
  UserCog,
  Users,
  Volume2,
  type LucideIcon,
} from 'lucide-react'

import { CLIENT_DIRECTORY_PATH } from '@/lib/clients/directory-filter'
import { canReach, CLIENT_HOME, type AccessContext } from './access'

export interface NavItem {
  href: string
  /** Chave do namespace `Navigation`. Presente nos três idiomas — ver `navigation.test.ts`. */
  labelKey: string
  icon: LucideIcon
}

/** Uma fatia nomeada de um grupo. `labelKey` ausente = lista plana, sem cabeçalho. */
export interface NavSection {
  labelKey?: string
  items: NavItem[]
}

export interface NavGroup {
  id: string
  labelKey: string
  sections: NavSection[]
}

/** Uma posição na barra: ou um link direto, ou um dropdown. */
export type NavEntry =
  | { kind: 'link'; item: NavItem }
  | { kind: 'group'; group: NavGroup }

/**
 * A barra, em dois blocos separados por um traço vertical.
 *
 * `basic` é onde o operador começa o dia: a visão geral, a rede dele, os números.
 * `modules` são as áreas em que ele trabalha.
 *
 * ATENÇÃO AO NOME: `modules` é o vocabulário do operador para "as áreas do produto", e NÃO é o
 * conjunto de `lib/modules`. `points`, `partners` e `system` não têm entitlement nenhum — só
 * `marketing` e `finance` (e, dentro de `points`, `events` e `places`) são gateados por módulo.
 * Quem decide entitlement continua sendo `isModuleEnabled`, nunca esta divisão.
 */
export interface NavTree {
  basic: NavEntry[]
  modules: NavEntry[]
}

export interface NavContext extends AccessContext {
  isCoordinator?: boolean
}

const item = (href: string, labelKey: string, icon: LucideIcon): NavItem => ({ href, labelKey, icon })

/**
 * Todos os destinos que o menu conhece, antes de qualquer filtro.
 *
 * A árvore final é esta, podada por `canReach`. Manter o catálogo completo aqui — e não montá-lo
 * condicionalmente — é o que deixa `navigation.test.ts` provar, para cada role, o conjunto exato
 * que sobra: a prova precisa saber o que foi retirado, não só o que ficou.
 */
function catalogue(): { basic: NavEntry[]; modules: NavEntry[] } {
  const link = (i: NavItem): NavEntry => ({ kind: 'link', item: i })
  const group = (g: NavGroup): NavEntry => ({ kind: 'group', group: g })

  return {
    // O BLOCO BÁSICO — o que se olha, não onde se trabalha. `Relatórios` mora aqui e não do
    // outro lado porque ele é leitura sobre a operação inteira, e não uma área de trabalho.
    basic: [
      link(item('/dashboard', 'dashboard', LayoutDashboard)),
      link(item(CLIENT_HOME, 'dashboard', LayoutDashboard)),
      link(item('/clients/coordinator', 'my_network', Network)),
      group({
        id: 'reports',
        labelKey: 'reports',
        sections: [
          {
            items: [
              item('/dashboard/realtime', 'realtime', Activity),
              item('/dashboard/reports/catalog', 'catalog', Database),
              item('/dashboard/reports/geography', 'geography', MapPin),
              item('/dashboard/reports/acquisition', 'acquisition', BarChart3),
              // Where each install came from, by week (#1373): read right after Acquisition.
              item('/dashboard/reports/install-origin', 'install_origin', Signpost),
              // From install to purchase, by month (#1068): read right after where they came from.
              item('/dashboard/reports/engagement', 'engagement', Activity),
              // Gross revenue of the store purchases, month by month (#1157): read right after conversion.
              item('/dashboard/reports/revenue', 'revenue', Banknote),
              // "Base de Usuários" e não "Usuários": é RELATÓRIO. O rótulo antigo era o mesmo
              // literal de outros dois destinos — o dropdown de topo e `/admin/users` — e a
              // barra não mostra o pai quando o painel está fechado.
              item('/dashboard/reports/users', 'user_base', Users),
              // O placar de pontuação (#741). Depois de `Base de Usuários` porque é leitura
              // SOBRE a mesma base, com uma régua a mais: quem pontuou no período.
              item('/dashboard/reports/ranking', 'ranking', Trophy),
              // Quem iniciou, está em andamento e concluiu cada roteiro (#794).
              item('/dashboard/reports/route-progress', 'route_progress', Flag),
              // Who received and who opened each push (#1051). `Bell`, not the `BellRing` of
              // the push campaigns: one configures, the other reads.
              item('/dashboard/reports/push', 'push_results', Bell),
            ],
          },
        ],
      }),
    ],
    // AS ÁREAS DE TRABALHO. `Financeiro` é um link e não um dropdown porque tem um destino só;
    // fica entre `Marketing` e `Sistema` por ordem do operador.
    modules: [
      group({
        id: 'points',
        labelKey: 'points',
        sections: [
          {
            labelKey: 'section_publish',
            items: [
              item('/pois', 'pois', MapPin),
              item('/events', 'events', CalendarDays),
              item('/places', 'places', Store),
              item('/routes', 'custom_routes', Route),
              // Who brings content (#1347, BR-ROTA-011 item 5): admin, next to the routes, no prize.
              item('/admin/contribution-ranking', 'contribution_ranking', ListOrdered),
              // The approval of user route versions (#1106, BR-ROTA-006 item 3): admin, under /admin.
              item('/admin/route-review', 'route_review', Inbox),
              // The packages of tips (#1612, BR-ROTA-014): their own list and approval, apart from the routes.
              item('/tips', 'tips_packages', Lightbulb),
              item('/admin/tips-review', 'tips_review', ClipboardCheck),
              // The suggestions for a POI that already exists (#1336, BR-ROTA-010 item 3): admin, next to it.
              item('/admin/poi-suggestions', 'poi_suggestions', MessageSquarePlus),
              // Direções e avisos: os clipes que não pertencem a nenhum POI. Saiu de `Admin`
              // porque é conteúdo, não administração — o comentário antigo já dizia isso.
              item('/dashboard/system-audio', 'system_audio', Volume2),
              // Os votos dos turistas nas histórias (#950, BR-CONTEUDO-009 item 5): o que corrigir no texto.
              item('/admin/story-feedback', 'story_feedback', ThumbsDown),
            ],
          },
          {
            labelKey: 'section_diagnostics',
            items: [
              item('/admin/poi-trigger-map', 'poi_trigger_map', Map),
              item('/trail-visualization', 'trail_map', Route),
              item('/trigger-points-single', 'tp_single_test', Target),
            ],
          },
        ],
      }),
      group({
        id: 'partners',
        labelKey: 'partners',
        sections: [
          {
            items: [
              item(CLIENT_DIRECTORY_PATH, 'partnerships', Handshake),
              item('/admin/materials', 'materials', Package),
              item('/admin/coupons', 'coupons', Gift),
              // The Tuggi do parceiro (#1257): logos to approve, the brand term, the switches, the package prices.
              item('/admin/partner-brand', 'partner_brand', BadgeCheck),
            ],
          },
        ],
      }),
      group({
        id: 'marketing',
        labelKey: 'marketing',
        sections: [
          {
            items: [
              item('/dashboard/marketing/newsletter', 'newsletter', Mail),
              item('/dashboard/marketing/notifications', 'notifications', Bell),
              // Every automatic push is a campaign (#1318, BR-COMUNICACAO-019 item 12), next to the one-off push.
              item('/admin/push-campaigns', 'push_campaigns', BellRing),
              // The planned trip and its reminder (#1233): panel, switches, numbers, secrets and sends.
              item('/admin/trip-reminder', 'trip_reminder', CalendarClock),
              // The campaigns of the app (#1192): carousel, launch sheet and Explore card, on and off without a release.
              item('/admin/app-campaigns', 'app_campaigns', Megaphone),
              // The social analytics (#1059): our posts, the competitors and the Instagram funnel.
              item('/admin/social', 'social', Share2),
              // The creator activation (#1594): the route of a creator before the account, behind its module.
              item('/admin/creator-activation', 'creator_activation', UserPlus),
              // The offers of the Tuggi itself (#1612, BR-B2B-079 item 2.c), next to the activation.
              item('/admin/offers', 'tuggi_offers', BadgeDollarSign),
            ],
          },
        ],
      }),
      link(item('/finance', 'finance', Coins)),
      group({
        id: 'system',
        labelKey: 'system',
        sections: [
          {
            items: [
              // `/admin/users` e NÃO `/users/cms`. As duas telas gerenciam `core.cms_users`, e
              // esta passa pela API (`/api/admin/users`, com `withAuth` e validação de
              // `enabled_modules`), enquanto a outra escreve na tabela direto do navegador —
              // inclusive `role`, que a API declara imutável. Oferecer uma só, e a que respeita
              // a regra do servidor. `/users/cms` segue alcançável por URL enquanto a
              // consolidação das duas não for decidida.
              item('/admin/users', 'cms_team', UserCog),
              item('/users/app', 'app_users', Smartphone),
              // The moderation of display name, @ and bio (#1144, BR-USUARIO-051 item 5): reports and filter lists.
              item('/admin/public-names', 'public_names', ShieldAlert),
              item('/admin/audit-logs', 'audit_logs', Activity),
              // What the free account hears, by kind of content, and the sample of a creator's route (#1530).
              item('/admin/content-switches', 'content_switches', ToggleRight),
              // Os números das horas concedidas (#855): escrita só por `drive.set_reward_setting`.
              item('/admin/reward-settings', 'reward_settings', Hourglass),
            ],
          },
        ],
      }),
    ],
  }
}

/**
 * A árvore que este usuário pode ver.
 *
 * Poda em três passos, nesta ordem: item que o portão recusa sai; seção que ficou vazia sai;
 * grupo que ficou sem seção sai. Um grupo vazio na barra é pior que a ausência dele — ele abre
 * um painel em branco e o operador conclui que a ferramenta quebrou.
 */
export function buildNavTree(ctx: NavContext): NavTree {
  const all = catalogue()
  const reachable = (i: NavItem) => canReach(i.href, ctx)

  // A barra tem UM lugar para "a minha home", e três candidatos disputam ele. As regras abaixo
  // são as vigentes desde antes desta refatoração, escritas uma a uma em vez de deduzidas: uma
  // condição esperta aqui trocaria o comportamento de um admin que também é coordenador, que é
  // raro o bastante para ninguém notar e real o bastante para acontecer.
  const seesGlobalOverview = canReach('/dashboard', ctx) // na prática, admin

  const keepLink = (i: NavItem): boolean => {
    if (!reachable(i)) return false
    switch (i.href) {
      // A Overview global é de quem o portão deixa entrar nela, coordenador ou não.
      case '/dashboard':
        return seesGlobalOverview
      // O painel do cliente aparece só para quem NÃO tem a Overview e não é coordenador — o
      // coordenador usa `Minha rede`, decisão do operador.
      case CLIENT_HOME:
        return !seesGlobalOverview && !ctx.isCoordinator
      // `Minha rede` é do coordenador; o admin também a vê, para dar suporte a qualquer guarda-chuva.
      case '/clients/coordinator':
        return Boolean(ctx.isCoordinator) || seesGlobalOverview
      default:
        return true
    }
  }

  const keepGroup = (group: NavGroup): NavGroup | null => {
    // O COORDENADOR NÃO GERENCIA PONTOS, e isso é decisão de produto, não consequência do
    // portão: `canReach` deixaria ele entrar em `/pois` e `/routes` como qualquer `client`.
    // `lib/hooks/useCmsUser.ts` diz a mesma coisa do outro lado — `canManagePois` é
    // `canEdit && !isCoordinator`, ou seja, ele chegaria numa tela onde não pode criar nem
    // editar nada. Oferecer a porta de uma sala onde ele não age é pior que não oferecer.
    if (group.id === 'points' && ctx.isCoordinator) return null

    const sections = group.sections
      .map((section) => ({ ...section, items: section.items.filter(reachable) }))
      .filter((section) => section.items.length > 0)

    // Um grupo vazio na barra é pior que a ausência dele: abre um painel em branco e o operador
    // conclui que a ferramenta quebrou.
    if (sections.length === 0) return null

    // Cabeçalho de seção só serve quando há mais de uma seção para separar. Para um `client`,
    // `Pontos` colapsa em dois itens e um título acima deles seria mobília sem função.
    if (sections.length === 1) return { ...group, sections: [{ items: sections[0].items }] }
    return { ...group, sections }
  }

  const prune = (entries: NavEntry[]): NavEntry[] =>
    entries.flatMap((entry): NavEntry[] => {
      if (entry.kind === 'link') return keepLink(entry.item) ? [entry] : []
      const group = keepGroup(entry.group)
      return group ? [{ kind: 'group' as const, group }] : []
    })

  return { basic: prune(all.basic), modules: prune(all.modules) }
}
