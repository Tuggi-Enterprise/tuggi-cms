'use client'

/**
 * EntityManagementDrawer — chrome do "modal de POI management" reaproveitado para
 * Eventos e Locais. Drawer lateral (como POIDetailsModal) com navegação de abas:
 *   • Details              — form específico do módulo (passado via children)
 *   • Boundary & Triggers  — reusa a aba unificada components/poi-management/tabs/TriggerPointsTab
 *                            (um mapa com toggle Triggers|Boundary — boundary embutido)
 * As abas de POI leem tudo de POIModalContext, alimentado por useEntityModalContext
 * (keyed por attraction_id). Boundary/TP só aparecem em modo edição (precisam do id).
 *
 * The frame is the record drawer of padrao-paginas-cms §2 (#1320 lote 8): `RecordShell`,
 * `RecordTabs` and `useDialogShell` (Escape, focus, the page behind locked). Opened over the
 * client record (the place under Parceria), one Escape closes only this drawer.
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Info, Target, Save, Loader2, FileText, Volume2, Link2, MapPin } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DRAWER_OVERLAY, DRAWER_PANEL, SAVE_ACTION, SECONDARY_ACTION } from '@/components/ui/page-shell'
import { RecordShell } from '@/components/admin/clients/shared/RecordShell'
import { RecordTabs, type RecordTab } from '@/components/admin/clients/shared/RecordTabs'
import { useDialogShell } from '@/lib/hooks/use-dialog-shell'
import { useIsDesktop } from '@/lib/hooks/use-media-query'
import { POIModalProvider } from '@/components/poi-management/POIModalContext'
import { TriggerPointsTab } from '@/components/poi-management/tabs/TriggerPointsTab'
import { DescriptionTab } from '@/components/poi-management/tabs/DescriptionTab'
import { NarrationAudioTab } from '@/components/poi-management/tabs/NarrationAudioTab'
import { useEntityModalContext } from './useEntityModalContext'
import {
  type EntityTab as Tab,
  resolveOpeningTab,
  tabNeedsCoordinate,
} from '@/lib/entity-management/coordinate-gate'

interface Props {
  /** Which tab the drawer opens on. Absent means `details`, which is what a click opens. */
  initialTab?: Tab
  isOpen: boolean
  isEdit: boolean
  entityId: string
  name: string
  coordinates?: { latitude: number; longitude: number }
  canEdit: boolean
  loading?: boolean
  saving?: boolean
  title: string
  HeaderIcon: React.ComponentType<{ className?: string }>
  /** Evento vinculado a um POI anfitrião: desabilita a autoria de trigger points
   *  (quem narra é o POI). Só eventos passam isso; POI/local ficam undefined. */
  venueLinked?: boolean
  venueName?: string
  /**
   * Publicação (aprovado / ativo / prioridade), no rodapé da barra lateral. Fica AQUI e não no
   * formulário porque no formulário ficava abaixo da dobra — e é renderizado só na aba Details,
   * a única com o rodapé de Salvar: separá-los deixaria o operador marcar `Aprovado` numa aba
   * sem nenhum botão para gravar, e a marca se perderia ao fechar.
   */
  sidebarFooter?: React.ReactNode
  /** Read-only content under the description tab. Events show the credit of the source there (#1082). */
  descriptionFooter?: React.ReactNode
  onClose: () => void
  onSave: () => void
  invalidate: () => void
  children: React.ReactNode
}

export function EntityManagementDrawer({
  isOpen, isEdit, entityId, name, coordinates, canEdit,
  loading = false, saving = false, title, HeaderIcon,
  venueLinked = false, venueName, sidebarFooter, descriptionFooter, initialTab,
  onClose, onSave, invalidate, children,
}: Props) {
  const t = useTranslations('Modals.POIDetails')
  const tc = useTranslations('Common')
  /**
   * `initialTab` is what a DEEP LINK asks for — the pipeline sends the operator here to resolve
   * one named pendency, and landing on `details` makes them hunt for the panel that answers it
   * (DS-LAYOUT-006, point 1: open the tool ON the object, and on the part of it that is owed).
   * It only ever seeds: once the drawer is open the tabs are the operator's.
   */
  const [activeTab, setActiveTab] = useState<Tab>(initialTab ?? 'details')

  useEffect(() => { if (!isOpen) setActiveTab(initialTab ?? 'details') }, [isOpen, initialTab])

  /**
   * A COORDENADA É PRÉ-REQUISITO, e o deep link não sabe disso. O local que a aprovação do
   * parceiro cria nasce sem coordenada, e a esteira manda o operador para `Limite & Triggers`
   * pela pendência `Nenhum ponto de disparo ativo` — uma aba que, sem centro, não tem de onde
   * partir. `resolveOpeningTab` rebaixa esse pedido para `Detalhes`, onde o mapa abre sobre o
   * endereço e o clique vira a coordenada.
   *
   * UMA VEZ POR ABERTURA, e o `seeded` é o que garante isso: `coordinates` é um objeto novo a
   * cada render de quem chama, então um efeito sem trava reagiria ao clique do operador e o
   * devolveria à aba semeada. E espera o `loading`: durante a carga `coordinates` é `undefined`
   * para todo registro, inclusive os que têm coordenada, e agir ali jogaria todos a `Detalhes`.
   */
  const hasCoordinate = !!coordinates
  const seeded = useRef(false)
  useEffect(() => { if (!isOpen) seeded.current = false }, [isOpen])
  useEffect(() => {
    if (!isOpen || loading || !initialTab || seeded.current) return
    seeded.current = true
    setActiveTab(resolveOpeningTab({ requested: initialTab, hasCoordinate }))
  }, [isOpen, loading, initialTab, hasCoordinate])

  const ctx = useEntityModalContext({ entityId, name, coordinates, canEdit, onClose, invalidate })
  const closeRef = useDialogShell(isOpen, onClose) as React.RefObject<HTMLButtonElement | null>
  /**
   * The rail footer (publication) sits at the bottom of the tab rail on a monitor. Below `lg` the rail is a strip with no footer, so the same block
   * goes under the details form instead, rendered once: `PlaceDeleteControl` inside it carries an
   * id and its own state.
   */
  const isDesktop = useIsDesktop()

  if (!isOpen) return null

  const tabs: RecordTab<Tab>[] = [
    { id: 'details', label: t('tabs.details'), icon: Info },
    ...(isEdit ? [
      { id: 'description' as Tab, label: t('tabs.description'), icon: FileText },
      { id: 'narration-audio' as Tab, label: t('tabs.narration'), icon: Volume2 },
      { id: 'trigger-points' as Tab, label: t('tabs.boundary_and_triggers'), icon: Target },
    ] : []),
  ]

  const showPublishing = !!sidebarFooter && activeTab === 'details'
  const railFooter = showPublishing ? sidebarFooter : null

  return (
    <div
      className={DRAWER_OVERLAY}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <RecordShell
        role="dialog"
        aria-modal="true"
        aria-labelledby="entity-drawer-title"
        className={DRAWER_PANEL}
        icon={<HeaderIcon className="h-5 w-5 text-tuggi-blue" />}
        title={title}
        titleId="entity-drawer-title"
        closeLabel={tc('actions.cancel')}
        onClose={onClose}
        closeRef={closeRef}
      >
        <RecordTabs
          tabs={tabs}
          active={activeTab}
          onSelect={setActiveTab}
          heading={t('sidebar.navigation')}
          footer={isDesktop ? railFooter : null}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <main className="flex-1 overflow-y-auto">
            {activeTab === 'details' && (
              loading ? (
                <div className="flex items-center justify-center py-24"><Loader2 className="w-8 h-8 animate-spin text-tuggi-blue" /></div>
              ) : (
                <div className="p-4 lg:p-8 space-y-6">
                  {children}
                  {!isDesktop && railFooter ? <div className="space-y-3">{railFooter}</div> : null}
                </div>
              )
            )}
            {activeTab === 'description' && (
              <>
                <POIModalProvider value={ctx}><DescriptionTab /></POIModalProvider>
                {descriptionFooter && <div className="px-8 pb-8">{descriptionFooter}</div>}
              </>
            )}
            {activeTab === 'narration-audio' && (
              <POIModalProvider value={ctx}><NarrationAudioTab /></POIModalProvider>
            )}
            {activeTab === 'trigger-points' && (
              /* SEM COORDENADA NÃO HÁ DE ONDE PARTIR: o trigger point é distância e rumo A PARTIR
                 do local, e o limite é um polígono em volta dele. Aqui ficava o painel vermelho de
                 `TriggerPointsManager` chamando de `erro de sistema do fetch` o estado normal do
                 local recém-criado pela aprovação do parceiro — e sem mapa nenhum. A aba continua
                 clicável, e o botão leva ao único lugar que grava a coordenada. */
              !hasCoordinate && tabNeedsCoordinate('trigger-points') ? (
                <div className="p-4 lg:p-8">
                  <div className="max-w-xl mx-auto text-center py-16">
                    <div className="inline-flex p-4 bg-tuggi-blue/10 rounded-2xl mb-5">
                      <MapPin className="h-8 w-8 text-tuggi-blue" />
                    </div>
                    <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-2">{t('coordinate_required.title')}</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">{t('coordinate_required.body')}</p>
                    <button type="button" onClick={() => setActiveTab('details')} className={cn('mt-6', SAVE_ACTION)}>
                      <Info className="h-4 w-4" />
                      {t('coordinate_required.action')}
                    </button>
                  </div>
                </div>
              ) : venueLinked ? (
                <div className="p-4 lg:p-8">
                  <div className="max-w-xl mx-auto text-center py-16">
                    <div className="inline-flex p-4 bg-amber-100 dark:bg-amber-900/20 rounded-2xl mb-5">
                      <Link2 className="h-8 w-8 text-amber-600 dark:text-amber-400" />
                    </div>
                    <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-2">{t('trigger_disabled.title')}</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">{t('trigger_disabled.body', { venue: venueName || '—' })}</p>
                  </div>
                </div>
              ) : (
                <POIModalProvider value={ctx}><TriggerPointsTab /></POIModalProvider>
              )
            )}
          </main>

          {/* Footer (Details only, the other tabs save on their own). The state of the record
              sits on the left in a polite live region, beside the button it is about (padrao
              §2, Salvar; #1320): on a new record, that it needs a location on the map. */}
          {activeTab === 'details' && (
            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 px-4 py-4 dark:border-gray-800 lg:px-8 lg:py-5">
              <p aria-live="polite" className="min-w-0 flex-1 text-xs text-gray-500 dark:text-gray-400">
                {!isEdit ? t('validation.location_required') : null}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={onClose} className={SECONDARY_ACTION}>
                  {tc('actions.cancel')}
                </button>
                {canEdit && (
                  <button type="button" onClick={onSave} disabled={saving} className={SAVE_ACTION}>
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                    {saving ? tc('actions.saving') : (isEdit ? tc('actions.save') : tc('actions.create'))}
                  </button>
                )}
              </div>
            </footer>
          )}
        </div>
      </RecordShell>
    </div>
  )
}
