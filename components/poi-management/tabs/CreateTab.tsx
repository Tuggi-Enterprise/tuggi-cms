'use client'

/**
 * Create tab — manual POI creation flow (name, map location, boundary drawing,
 * category/type, owner/business status). Extracted from POIDetailsModal; reads
 * create state/handlers from POIModalContext. Enrichment/create data access is
 * handled by the parent handlers (handleCreatePOI).
 */

import { useTranslations } from 'next-intl'
import { CheckCircle, Loader2, Plus } from 'lucide-react'
import { GoogleMapComponent, extractPolygonCoordinates } from '@/components/ui/GoogleMapComponent'
import { BOUNDARY_COLOR, BOUNDARY_POLYGON_OPTIONS } from '@/lib/maps-config'
import { cn } from '@/lib/utils'
import { FIELD_HINT, FIELD_INPUT, FIELD_LABEL, SAVE_ACTION, SECONDARY_ACTION, SECTION_CARD, SECTION_TITLE } from '@/components/ui/page-shell'
import { usePOIModalContext } from '../POIModalContext'

export function CreateTab() {
  const t = useTranslations('Modals.POIDetails')
  const tCommon = useTranslations('Common')
  const {
    createName,
    setCreateName,
    createCoordinates,
    setCreateCoordinates,
    createLocation,
    createBoundary,
    setCreateBoundary,
    createCategory,
    setCreateCategory,
    createType,
    setCreateType,
    createOwnerId,
    setCreateOwnerId,
    createBusinessStatus,
    setCreateBusinessStatus,
    createPriorityLevel,
    setCreatePriorityLevel,
    isCreating,
    isGeocoding,
    createError,
    isDrawingEnabled,
    setIsDrawingEnabled,
    clients,
    enhancedCategories,
    handleCreatePOI,
    isAdmin,
    onClose,
  } = usePOIModalContext()

  return (
              <div className="px-6 py-4 max-h-[80vh] overflow-y-auto">
                <div className="space-y-6">
                  <div className={SECTION_CARD}>
                    <h3 className={SECTION_TITLE}>
                      <Plus className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
                      {t('actions.create_poi')}
                    </h3>

                    <div className="space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="create-poi-name" className={FIELD_LABEL}>
                            {t('labels.name')} *
                          </label>
                          <input id="create-poi-name"
                            type="text"
                            value={createName}
                            onChange={(e) => setCreateName(e.target.value)}
                            placeholder={t('placeholders.name')}
                            className={FIELD_INPUT}
                          />
                        </div>
                        <div>
                          <label htmlFor="create-poi-record-type" className={FIELD_LABEL}>
                            {t('labels.record_type')} *
                          </label>
                          <select id="create-poi-record-type"
                            value={createType}
                            onChange={(e) => setCreateType(e.target.value as 'standard' | 'geofence')}
                            className={FIELD_INPUT}
                          >
                            <option value="standard">{t('labels.poi_local')}</option>
                            <option value="geofence">{t('labels.geofence_restricted')}</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor="create-poi-category" className={FIELD_LABEL}>
                            {t('labels.category')} *
                          </label>
                          <select id="create-poi-category"
                            value={createCategory}
                            onChange={(e) => setCreateCategory(e.target.value)}
                            className={FIELD_INPUT}
                          >
                            {enhancedCategories.map(cat => (
                              <option key={cat.value} value={cat.value}>{cat.label}</option>
                            ))}
                          </select>
                        </div>
                        {createType !== 'geofence' && (
                          <div>
                            <label htmlFor="create-poi-priority-level" className={FIELD_LABEL}>
                              {t('labels.priority_level')}
                            </label>
                            <select id="create-poi-priority-level"
                              value={String(createPriorityLevel)}
                              onChange={(e) => setCreatePriorityLevel(parseInt(e.target.value, 10))}
                              className={FIELD_INPUT}
                            >
                              <option value="1">{t('labels.priority_1')}</option>
                              <option value="2">{t('labels.priority_2')}</option>
                              <option value="3">{t('labels.priority_3')}</option>
                            </select>
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-4 bg-orange-50/50 dark:bg-orange-900/10 border border-orange-100 dark:border-orange-800 rounded-lg">
                        <div className={createType === 'geofence' ? '' : 'md:col-span-2'}>
                          <label htmlFor="create-poi-client-owner" className={FIELD_LABEL}>
                            {t('labels.client_owner')} *
                          </label>
                          <select id="create-poi-client-owner"
                            value={createOwnerId}
                            onChange={e => setCreateOwnerId(e.target.value)}
                            disabled={!isAdmin}
                            className={cn(FIELD_INPUT, 'disabled:cursor-not-allowed disabled:opacity-60')}
                          >
                            <option value="" disabled>{t('labels.select_client')}</option>
                            {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </select>
                          {!isAdmin && <p className={FIELD_HINT}>{t('labels.linked_to_current_client')}</p>}
                        </div>
                        
                        {createType === 'geofence' && (
                          <div>
                            <label htmlFor="create-poi-trigger-behavior" className={FIELD_LABEL}>
                              {t('labels.trigger_behavior')}
                            </label>
                            <select id="create-poi-trigger-behavior" 
                              value={createBusinessStatus}
                              onChange={e => setCreateBusinessStatus(e.target.value)}
                              className={FIELD_INPUT}
                            >
                              <option value="ENTER_ONLY">{t('labels.enter_only')}</option>
                              <option value="INSIDE_ONLY">{t('labels.inside_only')}</option>
                              <option value="BOTH">{t('labels.both_enter_inside')}</option>
                            </select>
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <label className={FIELD_LABEL}>
                            {t('labels.location_boundary')} *
                          </label>
                        </div>

                        <p className={cn(FIELD_HINT, 'mb-2')}>
                          {t('labels.location_hint', { hint: isDrawingEnabled ? t('labels.drawing_hint') : t('labels.activate_drawing') })}
                        </p>

                        <div className="h-96 w-full rounded-lg overflow-hidden border border-gray-300 dark:border-gray-600">
                          <GoogleMapComponent
                            componentId="create-poi-map"
                            center={createCoordinates || { lat: -23.5505, lng: -46.6333 }}
                            zoom={createCoordinates ? 18 : 10}
                            height="100%"
                            markers={createCoordinates ? [{
                              id: 'poi-location',
                              position: createCoordinates,
                              title: createName || tCommon('labels.new_location'),
                              color: BOUNDARY_COLOR
                            }] : []}
                            polygon={createBoundary || undefined}
                            enableDrawing={isDrawingEnabled}
                            showDrawingButton={false}
                            onMapClick={(lat: number, lng: number) => {
                              setCreateCoordinates({ lat, lng })
                            }}
                            onPolygonComplete={(polygon: any) => {
                              const coords = extractPolygonCoordinates(polygon)
                              setCreateBoundary(coords)
                              setIsDrawingEnabled(false) // Disable drawing after polygon is complete
                            }}
                            polygonOptions={BOUNDARY_POLYGON_OPTIONS}
                          />
                        </div>
                        {createBoundary && createBoundary.length >= 3 && (
                          <div className="mt-2 p-3 bg-green-50 dark:bg-green-900/20 rounded-md border border-green-200 dark:border-green-800">
                            <div className="flex items-center justify-between text-sm">
                              <div className="text-green-800 dark:text-green-300 flex items-center">
                                <CheckCircle className="h-4 w-4 mr-2" />
                                {t('labels.boundary_drawn', { count: createBoundary.length })}
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setCreateBoundary(null)
                                  setIsDrawingEnabled(true)
                                }}
                                className="text-red-600 hover:text-red-700 dark:text-red-400 text-xs"
                              >
                                {t('actions.clear')}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {isGeocoding && (
                        <div className="flex items-center text-sm text-gray-600 dark:text-gray-400">
                          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                          {t('labels.detecting_location')}
                        </div>
                      )}

                      {createLocation && !isGeocoding && (
                        <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                          <h4 className="text-sm font-medium text-blue-900 dark:text-blue-200 mb-2">
                            {t('labels.location_detected')}
                          </h4>
                          <div className="space-y-1 text-sm text-blue-800 dark:text-blue-300">
                            {createLocation.city && (
                              <p><strong>{t('labels.city')}:</strong> {createLocation.city}</p>
                            )}
                            {createLocation.state && (
                              <p><strong>{t('labels.state')}:</strong> {createLocation.state}</p>
                            )}
                            {createLocation.country && (
                              <p><strong>{t('labels.country')}:</strong> {createLocation.country}</p>
                            )}
                      {createLocation.formatted_address && (
                              <p className="text-xs mt-2 text-blue-600 dark:text-blue-400">
                                {createLocation.formatted_address}
                              </p>
                            )}
                          </div>
                        </div>
                      )}

                      {createError && (
                        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
                          <p className="text-sm text-red-800 dark:text-red-300">{createError}</p>
                        </div>
                      )}

                      <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={onClose} className={SECONDARY_ACTION}>
                          {t('actions.cancel')}
                        </button>
                        <button
                          type="button"
                          onClick={handleCreatePOI}
                          disabled={isCreating || !createName.trim() || !createCoordinates}
                          className={cn(SAVE_ACTION, 'disabled:cursor-not-allowed')}
                        >
                          {isCreating ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              {t('actions.creating')}
                            </>
                          ) : (
                            <>
                              <Plus className="h-4 w-4" />
                              {t('actions.create_poi')}
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
  )
}
