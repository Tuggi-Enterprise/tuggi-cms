'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { Loader2, AlertCircle, CheckCircle2, Play, Filter, Database, Settings, Sparkles, Target, ArrowRight, Zap, Globe, Mic2, ChevronDown, StopCircle, Layers } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useTranslations } from 'next-intl'
import { usePOIProcessing } from '@/lib/hooks/use-poi-processing'
import { locationService } from '@/lib/core/location-service'
import { poiService } from '@/lib/core/poi-service'
import { useLocationData } from '@/lib/hooks/use-location-data'
import { WidgetCard } from '@/components/dashboard/WidgetCard'
import { CELL, DenseTableScroller, DIM, HEAD_SOLO, ROW_HEAD } from '@/components/ui/dense-table'
import {
  CHECKBOX,
  ICON_BOX,
  PRIMARY_ACTION,
  REPORT_ICON,
  REPORT_PAGE,
  REPORT_SUBTITLE,
  REPORT_TITLE,
  SIDEBAR_HEADING,
  SIDEBAR_SELECT,
  STATUS_PILL,
  TABLE_ROW,
} from '@/components/ui/page-shell'

interface MigrationResult {
  poi_uuid_id: string
  poi_name: string
  success: boolean
  attraction_id?: string
  error?: string
  steps?: any[]
  skipped?: boolean
}

interface LocationOption {
  value: string
  label: string
  count?: number
}

// Pipeline step configuration
const PIPELINE_MODES = {
  'enrichment_migration_triggers': {
    name: 'Enrich + Migrate + Triggers',
    description: 'Recommended flow for production',
    steps: ['Enrichment', 'Migration', 'Trigger Points', 'Activation'],
    icon: Zap,
    recommended: true
  },
  'migration_only': {
    name: 'Migration Only',
    description: 'Quick migration without processing',
    steps: ['Migration'],
    icon: Database,
    recommended: false
  },
  'migration_description': {
    name: 'Migration + Description',
    description: 'Includes AI-generated descriptions',
    steps: ['Migration', 'Description'],
    icon: Sparkles,
    recommended: false
  },
  'migration_description_audio': {
    name: 'Migration + Description + Audio',
    description: 'Full content generation',
    steps: ['Migration', 'Description', 'Audio'],
    icon: Mic2,
    recommended: false
  },
  'full': {
    name: 'Full Pipeline',
    description: 'Legacy: All steps including approval',
    steps: ['Migration', 'Description', 'Audio', 'Triggers', 'Approval'],
    icon: Target,
    recommended: false
  },
  'reprocess_triggers_core': {
    name: 'Reprocess Trigger Points (Core)',
    description: 'Regenerate triggers for existing POIs',
    steps: ['Fetch Core', 'Trigger Points', 'Save'],
    icon: Target,
    recommended: false
  }
}

const LANGUAGES = [
  { code: 'pt-br', label: 'Português (BR)', flag: '🇧🇷' },
  { code: 'pt-pt', label: 'Português (PT)', flag: '🇵🇹' },
  { code: 'en-us', label: 'English (US)', flag: '🇺🇸' },
  // BCP 47 (RFC 5646 §2.2.4): the region subtag is the ISO 3166-1 alpha-2 code, so British
  // English is `en-gb`. `UK` is a reserved synonym of `GB`, absent from the IANA registry; the
  // tag this screen used to send was rejected with 400 by the Edge Function zod gate and the
  // operator saw only "failed". BR-IDIOMA-001.
  { code: 'en-gb', label: 'English (UK)', flag: '🇬🇧' },
  { code: 'es-es', label: 'Español', flag: '🇪🇸' },
  { code: 'de-de', label: 'Deutsch', flag: '🇩🇪' },
  { code: 'fr-fr', label: 'Français', flag: '🇫🇷' },
  { code: 'it-it', label: 'Italiano', flag: '🇮🇹' },
  { code: 'ja-jp', label: '日本語', flag: '🇯🇵' },
  { code: 'cmn-cn', label: '中文', flag: '🇨🇳' },
  { code: 'ko-kr', label: '한국어', flag: '🇰🇷' },
  { code: 'ru-ru', label: 'Русский', flag: '🇷🇺' }
]

export default function PoiMigrationPage() {
  const t = useTranslations('Pages.POIMigration')
  const tCommon = useTranslations('Common')

  // Form state
  const [country, setCountry] = useState('')
  const [state, setState] = useState('')
  const [city, setCity] = useState('')
  const [processingStatus, setProcessingStatus] = useState('pending')
  const [batchSize, setBatchSize] = useState(25)
  const [mode, setMode] = useState<keyof typeof PIPELINE_MODES>('enrichment_migration_triggers')
  const [autoGenerateAudio, setAutoGenerateAudio] = useState(false)
  const [autoApprove, setAutoApprove] = useState(false)
  const [skipIfExists, setSkipIfExists] = useState(true)
  const [selectedLanguages, setSelectedLanguages] = useState<string[]>(['pt-br'])
  const [voiceGender, setVoiceGender] = useState<'male' | 'female'>('male')
  

  
  // UI state
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false)
  const isMounted = useRef(true)

  // POI Processing Hook
  const {
    isProcessing,
    progress: processingProgress,
    processMigration,
    cancelProcessing,
    reset: resetProcessing,
    error: processingError
  } = usePOIProcessing({
    batchSize: 1, // We process one by one in the backend pipeline anyway
    onProgress: (p) => {
      // Logic handled by the loop for global progress
    }
  })

  // Location data
  const isReprocessingCore = mode === 'reprocess_triggers_core'
  const locationData = useLocationData({ 
    autoLoadCountries: true,
    schema: isReprocessingCore ? 'core' : 'homolog'
  })

  // Data state
  const [previewCount, setPreviewCount] = useState<number | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [results, setResults] = useState<MigrationResult[]>([])
  const [progress, setProgress] = useState<{
    total: number
    processed: number
    successful: number
    failed: number
    skipped: number
    percentage: number
  } | null>(null)

  // Check if mode requires description/audio
  const showLanguageOptions = ['migration_description', 'migration_description_audio', 'full'].includes(mode)
  const showVoiceOptions = ['migration_description_audio', 'full'].includes(mode)

  // Load states when country changes
  useEffect(() => {
    if (country) {
      locationData.loadStates(country)
      setState('')
      setCity('')
    }
  }, [country, locationData.loadStates])

  // Load cities when state changes
  useEffect(() => {
    if (country && state) {
      locationData.loadCities(country, state === 'all' ? undefined : state)
      setCity('')
    }
  }, [country, state, locationData.loadCities])

  // Reset locations when mode changes (schema changes)
  useEffect(() => {
    locationData.reset()
    setCountry('')
    setState('')
    setCity('')
    locationData.loadCountries()
  }, [mode])

  // Current POI being processed (for live feedback)
  const [currentPoi, setCurrentPoi] = useState<{ name: string; step?: string } | null>(null)

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      isMounted.current = false
    }
  }, [])

  // Start migration with Chunked Loop
  const startMigration = useCallback(async (isResume: boolean = false) => {
    setError(null)
    setSuccess(null)
    resetProcessing()
    
    if (!isResume) {
      setResults([])
      setCurrentPoi(null)
      setProgress({
        total: 0,
        processed: 0,
        successful: 0,
        failed: 0,
        skipped: 0,
        percentage: 0
      })
    }

    try {
      let currentProcessed = isResume ? (progress?.processed || 0) : 0
      let currentSuccessful = isResume ? (progress?.successful || 0) : 0
      let currentFailed = isResume ? (progress?.failed || 0) : 0
      let currentSkipped = isResume ? ((progress as any)?.skipped || 0) : 0
      let hasMore = true
      
      const chunkLimit = 50 // Fetch 50 candidates at a time

      while (hasMore && isMounted.current) {
        // 1. Fetch Candidates (next chunk)
        const candidatesResult = await poiService.getMigrationCandidates({
          country: country || undefined,
          state: state || undefined,
          city: city || undefined,
          processingStatus: processingStatus,
          limit: chunkLimit,
          source: mode === 'reprocess_triggers_core' ? 'core' : 'homolog'
        })

        if (!candidatesResult.success || !candidatesResult.data || candidatesResult.data.length === 0) {
          hasMore = false
          if (currentProcessed > 0) {
            setSuccess(t('alerts.migration_complete'))
          }
          break
        }

        // 1.5. Shuffle candidate IDs to improve parallelism 
        // (Prevents multiple workers from clashing on the same ID in sequence)
        const candidateIds = candidatesResult.data.map(c => c.id).sort(() => Math.random() - 0.5)
        
        // Update total (at least for this chunk)
        setProgress(prev => {
          const total = prev?.total || 0
          return {
            total: total > 0 ? total : candidatesResult.data.length,
            processed: prev?.processed || 0,
            successful: prev?.successful || 0,
            failed: prev?.failed || 0,
            skipped: prev?.skipped || 0,
            percentage: prev?.percentage || 0
          }
        })

        // 2. Process this chunk
        console.log(`🚀 Processing chunk of ${candidateIds.length} POIs...`)
        
        const result = await processMigration(candidateIds, {
          mode,
          autoGenerateAudio,
          autoApprove,
          skipIfExists,
          languages: selectedLanguages,
          voiceGender,
          // Inner progress handler
          onProgress: (p) => {
             if (p.lastResult) {
               const res = p.lastResult
               setCurrentPoi({ name: res.poiName || res.poiId })
               
               // Update global counters locally
               currentProcessed++
               if (res.data?.skipped) currentSkipped++
               else if (res.success) currentSuccessful++
               else currentFailed++

               // Update results list (keep last 50)
               setResults(prev => [...prev.slice(-49), {
                 poi_uuid_id: res.poiId,
                 poi_name: res.poiName || res.poiId,
                 success: res.success,
                 skipped: res.data?.skipped,
                 attraction_id: res.data?.attraction_id,
                  error: res.errors?.[0] || res.message,
                 steps: res.data?.steps
               }])

               // Update global progress state
               setProgress(prev => {
                 const total = prev?.total || 0
                 return {
                   total: Math.max(total, currentProcessed),
                   processed: currentProcessed,
                   successful: currentSuccessful,
                   failed: currentFailed,
                   skipped: currentSkipped,
                   percentage: total > 0 ? Math.min(100, Math.round((currentProcessed / total) * 100)) : 0
                 }
               })
             }
          }
        })

        // Check if we finished or were cancelled
        if (result.cancelled || candidatesResult.data.length < chunkLimit) {
           hasMore = false
           if (!result.cancelled && currentProcessed > 0) {
               setSuccess(t('alerts.migration_complete'))
           }
        }
        
        // Brief delay before next chunk to allow UI to breathe
        if (hasMore) {
          await new Promise(resolve => setTimeout(resolve, 500))
        }
      }

    } catch (err: any) {
      console.error('Migration loop error:', err)
      setError(err instanceof Error ? err.message : 'Unknown error during migration loop')
    }
  }, [country, state, city, processingStatus, mode, autoGenerateAudio, autoApprove, skipIfExists, selectedLanguages, voiceGender, progress, processMigration, t, resetProcessing])

  const currentMode = PIPELINE_MODES[mode]
  const ModeIcon = currentMode.icon

  return (
    <div className={REPORT_PAGE}>
        
        {/* Header: the tool frame of section 3, the h1 with the loose icon of the menu entry. */}
        <div>
          <h1 className={REPORT_TITLE}>
            <Database className={REPORT_ICON} aria-hidden="true" />
            {t('title')}
          </h1>
          <p className={REPORT_SUBTITLE}>{t('subtitle')}</p>
        </div>

        {/* Main Grid Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          
          {/* Left Column - Filters & Options */}
          <div className="lg:col-span-1 space-y-6">
            
            {/* Filters Card */}
            <WidgetCard padded={false} className="overflow-hidden">
              <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                <div className="flex items-center gap-2">
                  <Filter className="w-4 h-4 text-gray-500" />
                  <h2 className="font-semibold text-gray-900 dark:text-white">{t('filters.title')}</h2>
                </div>
              </div>
              
              <div className="p-5 space-y-4">
                {/* Country */}
                <div>
                  <label htmlFor="poi-processing-country" className={cn(SIDEBAR_HEADING, 'mb-1.5 block')}>
                    {t('filters.country')}
                  </label>
                  <select
                    id="poi-processing-country"
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                    className={cn(SIDEBAR_SELECT, 'disabled:opacity-50 disabled:cursor-not-allowed')}
                    disabled={isProcessing || locationData.countriesLoading}
                  >
                    <option value="">{t('filters.all_countries')}</option>
                    <option value="__missing__">⚠️ {t('filters.missing_location')}</option>
                    {locationData.countriesLoading ? (
                      <option disabled>{tCommon('status.loading')}</option>
                    ) : (
                      locationData.countries.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name} {c.totalPOIs ? `(${c.totalPOIs})` : ''}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                {/* State */}
                <div>
                  <label htmlFor="poi-processing-state" className={cn(SIDEBAR_HEADING, 'mb-1.5 block')}>
                    {t('filters.state')}
                  </label>
                  <select
                    id="poi-processing-state"
                    value={state}
                    onChange={(e) => setState(e.target.value)}
                    className={cn(SIDEBAR_SELECT, 'disabled:opacity-50 disabled:cursor-not-allowed')}
                    disabled={isProcessing || !country || country === 'all' || locationData.statesLoading}
                  >
                    <option value="">{t('filters.all_states')}</option>
                    {locationData.statesLoading ? (
                      <option disabled>{tCommon('status.loading')}</option>
                    ) : (
                      locationData.states.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label} {s.totalPOIs ? `(${s.totalPOIs})` : ''}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                {/* City */}
                <div>
                  <label htmlFor="poi-processing-city" className={cn(SIDEBAR_HEADING, 'mb-1.5 block')}>
                    {t('filters.city')}
                  </label>
                  <select
                    id="poi-processing-city"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className={cn(SIDEBAR_SELECT, 'disabled:opacity-50 disabled:cursor-not-allowed')}
                    disabled={isProcessing || !state || state === 'all' || locationData.citiesLoading}
                  >
                    <option value="">{t('filters.all_cities')}</option>
                    {locationData.citiesLoading ? (
                      <option disabled>{tCommon('status.loading')}</option>
                    ) : (
                      locationData.cities.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name} {c.totalPOIs ? `(${c.totalPOIs})` : ''}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                {/* Processing Status */}
                <div>
                  <label htmlFor="poi-processing-status" className={cn(SIDEBAR_HEADING, 'mb-1.5 block')}>
                    {t('filters.status')}
                  </label>
                  <select
                    id="poi-processing-status"
                    value={processingStatus}
                    onChange={(e) => setProcessingStatus(e.target.value)}
                    className={cn(SIDEBAR_SELECT, 'disabled:opacity-50 disabled:cursor-not-allowed')}
                    disabled={isProcessing}
                  >
                    <option value="all">{t('filters.all_status')}</option>
                    <option value="pending">{tCommon('status.pending')}</option>
                    <option value="processing">{tCommon('status.processing')}</option>
                    <option value="migrated">{tCommon('status.migrated')}</option>
                    <option value="failed">{tCommon('status.error')}</option>
                    <option value="skipped">{tCommon('status.skipped')}</option>
                  </select>
                </div>

                {/* Batch Size */}
                <div>
                  <label htmlFor="poi-processing-batch" className={cn(SIDEBAR_HEADING, 'mb-1.5 block')}>
                    Batch Size
                  </label>
                  <select
                    id="poi-processing-batch"
                    value={batchSize}
                    onChange={(e) => setBatchSize(Number(e.target.value))}
                    className={cn(SIDEBAR_SELECT, 'disabled:opacity-50 disabled:cursor-not-allowed')}
                    disabled={isProcessing}
                  >
                    <option value={10}>{t('filters.pois_count', { count: 10 })}</option>
                    <option value={25}>{t('filters.pois_count', { count: 25 })}</option>
                    <option value={50}>{t('filters.pois_count', { count: 50 })}</option>
                    <option value={100}>{t('filters.pois_count', { count: 100 })}</option>
                    <option value={0}>🔄 {t('filters.all_pois_continuous')}</option>
                  </select>
                  {batchSize === 0 && (
                    <p className="text-xs text-amber-800 dark:text-amber-300 mt-1">
                      ⚠️ {t('filters.continuous_hint')}
                    </p>
                  )}
                </div>
              </div>
            </WidgetCard>

            {/* Advanced Options */}
            <WidgetCard padded={false} className="overflow-hidden">
              <button
                type="button"
                onClick={() => setShowAdvancedOptions(!showAdvancedOptions)}
                aria-expanded={showAdvancedOptions}
                className="w-full px-5 py-4 flex items-center justify-between hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Settings className="w-4 h-4 text-gray-500" />
                  <span className="font-semibold text-gray-900 dark:text-white">{t('advanced.title')}</span>
                </div>
                <ChevronDown className={cn("w-4 h-4 text-gray-500 transition-transform", showAdvancedOptions && "rotate-180")} />
              </button>
              
              {showAdvancedOptions && (
                <div className="p-5 space-y-3 border-t border-gray-100 dark:border-gray-800">
                  <label className="flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800/50 cursor-pointer transition-colors">
                    <input
                      type="checkbox"
                      checked={skipIfExists}
                      onChange={(e) => setSkipIfExists(e.target.checked)}
                      disabled={isProcessing}
                      className={CHECKBOX}
                    />
                    <span className="text-sm text-gray-700 dark:text-gray-300">
                      {t('advanced.skip_existing')}
                    </span>
                  </label>

                  <label className="flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800/50 cursor-pointer transition-colors">
                    <input
                      type="checkbox"
                      checked={autoApprove}
                      onChange={(e) => setAutoApprove(e.target.checked)}
                      disabled={isProcessing}
                      className={CHECKBOX}
                    />
                    <span className="text-sm text-gray-700 dark:text-gray-300">
                      {t('advanced.auto_approve')}
                    </span>
                  </label>

                  <label className="flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800/50 cursor-pointer transition-colors">
                    <input
                      type="checkbox"
                      checked={autoGenerateAudio}
                      onChange={(e) => setAutoGenerateAudio(e.target.checked)}
                      disabled={isProcessing}
                      className={CHECKBOX}
                    />
                    <span className="text-sm text-gray-700 dark:text-gray-300">
                      {t('advanced.auto_generate_audio')}
                    </span>
                  </label>
                </div>
              )}
            </WidgetCard>

            {/* Parallel Processing Info */}
            <div className="rounded-xl border border-tuggi-blue/20 bg-tuggi-blue/5 overflow-hidden">
              <div className="px-5 py-4 flex items-start gap-3">
                <Layers className="w-5 h-5 text-tuggi-blue mt-0.5 flex-shrink-0" aria-hidden="true" />
                <div>
                  <h3 className="font-semibold text-gray-900 dark:text-white text-sm">Parallel Processing</h3>
                  <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                    💡 You can open multiple tabs of this page and click START in each one. Each tab will automatically pick different POIs to process — no configuration needed.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column - Mode Selection & Actions */}
          <div className="lg:col-span-2 space-y-6">
            
            {/* Pipeline Mode Selection */}
            <WidgetCard padded={false} className="overflow-hidden">
              <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                <h2 className="font-semibold text-gray-900 dark:text-white">{t('pipeline.title')}</h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">{t('pipeline.subtitle')}</p>
              </div>
              
              <div className="p-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {Object.entries(PIPELINE_MODES).map(([key, config]) => {
                    const Icon = config.icon
                    const isSelected = mode === key
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setMode(key as keyof typeof PIPELINE_MODES)}
                        disabled={isProcessing}
                        aria-pressed={isSelected}
                        className={cn(
                          "relative p-4 rounded-xl border-2 text-left transition-all",
                          isSelected
                            ? "border-transparent ring-2 ring-tuggi-blue bg-tuggi-blue/5"
                            : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800/50"
                        )}
                      >
                        {config.recommended && (
                          <span className={cn(STATUS_PILL.base, STATUS_PILL.on, 'absolute -top-2 -right-2 bg-white dark:bg-gray-900')}>
                            {t('pipeline.recommended')}
                          </span>
                        )}
                        <div className="flex items-start gap-3">
                          <div className={ICON_BOX}>
                            <Icon className="w-4 h-4 text-tuggi-blue" aria-hidden="true" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="font-medium text-gray-900 dark:text-white text-sm">
                              {t(`pipeline.modes.${key}.name` as any)}
                            </div>
                            <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                              {t(`pipeline.modes.${key}.description` as any)}
                            </div>
                          </div>
                        </div>
                        
                        {/* Steps indicator */}
                        <div className="mt-3 flex items-center gap-1 flex-wrap">
                          {config.steps.map((step, idx) => (
                            <span key={step} className="flex items-center">
                              <span className="px-2 py-0.5 bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 text-[10px] rounded-md">
                                {t(`pipeline.steps.${step.toLowerCase().replace(/ /g, '_')}` as any)}
                              </span>
                              {idx < config.steps.length - 1 && (
                                <ArrowRight className="w-3 h-3 text-gray-500 dark:text-gray-400 mx-0.5" aria-hidden="true" />
                              )}
                            </span>
                          ))}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            </WidgetCard>

            {/* Language Selection (conditional) */}
            {showLanguageOptions && (
              <WidgetCard padded={false} className="overflow-hidden animate-in slide-in-from-top-2 duration-300">
                <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                  <div className="flex items-center gap-2">
                    <Globe className="w-4 h-4 text-gray-500" />
                    <h2 className="font-semibold text-gray-900 dark:text-white">{t('languages.title')}</h2>
                  </div>
                  <p className="text-sm text-gray-500 dark:text-gray-400">{t('languages.subtitle')}</p>
                </div>
                
                <div className="p-5">
                  <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
                    {LANGUAGES.map((lang) => (
                      <button
                        key={lang.code}
                        type="button"
                        aria-pressed={selectedLanguages.includes(lang.code)}
                        onClick={() => {
                          if (selectedLanguages.includes(lang.code)) {
                            setSelectedLanguages(selectedLanguages.filter(l => l !== lang.code))
                          } else {
                            setSelectedLanguages([...selectedLanguages, lang.code])
                          }
                        }}
                        disabled={isProcessing}
                        className={cn(
                          "flex items-center gap-2 p-3 rounded-xl border transition-all",
                          selectedLanguages.includes(lang.code)
                            ? "border-tuggi-blue bg-tuggi-blue/5"
                            : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800/50"
                        )}
                      >
                        <span className="text-xl">{lang.flag}</span>
                        <span className="text-xs font-medium text-gray-700 dark:text-gray-300 truncate">{lang.label}</span>
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-3">
                    {t('languages.selected_count', { count: selectedLanguages.length })}
                  </p>
                </div>
              </WidgetCard>
            )}

            {/* Voice Gender Selection (conditional) */}
            {showVoiceOptions && (
              <WidgetCard padded={false} className="overflow-hidden animate-in slide-in-from-top-2 duration-300">
                <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                  <div className="flex items-center gap-2">
                    <Mic2 className="w-4 h-4 text-gray-500" />
                    <h2 className="font-semibold text-gray-900 dark:text-white">{t('voice.title')}</h2>
                  </div>
                </div>
                
                <div className="p-5">
                  <div className="flex gap-4">
                    {(['male', 'female'] as const).map((gender) => (
                      <button
                        key={gender}
                        type="button"
                        aria-pressed={voiceGender === gender}
                        onClick={() => setVoiceGender(gender)}
                        disabled={isProcessing}
                        className={cn(
                          "flex-1 p-4 rounded-xl border-2 transition-all text-center",
                          voiceGender === gender
                            ? "border-tuggi-blue bg-tuggi-blue/5"
                            : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                        )}
                      >
                        <div className="text-2xl mb-1">{gender === 'male' ? '👨' : '👩'}</div>
                        <div className="font-medium text-gray-900 dark:text-white capitalize">{t(`voice.${gender}` as any)}</div>
                      </button>
                    ))}
                  </div>
                </div>
              </WidgetCard>
            )}

            {/* Start Migration Button */}
            {isProcessing ? (
              <button
                type="button"
                onClick={() => cancelProcessing()}
                className="w-full flex items-center justify-center gap-3 px-6 py-4 rounded-2xl font-semibold text-base bg-red-600 text-white hover:bg-red-700 transition-colors shadow-lg"
              >
                <StopCircle className="w-5 h-5" />
                {tCommon('actions.cancel')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => startMigration()}
                disabled={isLoading}
                className={cn(PRIMARY_ACTION, 'w-full justify-center gap-3 py-4 text-base disabled:opacity-50 disabled:cursor-not-allowed')}
              >
                <Play className="w-5 h-5" />
                {t('actions.start')}
              </button>
            )}

            {/* Progress Section */}
            {(progress && (progress.total > 0 || progress.processed > 0)) && (
              <WidgetCard padded={false} className="overflow-hidden animate-in slide-in-from-bottom-2 duration-300">
                <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                  <h2 className="font-semibold text-gray-900 dark:text-white">{t('progress.title')}</h2>
                </div>
                
                <div className="p-5">
                  <div className="mb-4">
                    <div className="flex justify-between text-sm text-gray-600 dark:text-gray-400 mb-2">
                      <span>{t('progress.label')}</span>
                      {batchSize === 0 ? (
                        <span className="font-medium">{t('progress.processed_count', { count: progress.processed })}</span>
                      ) : (
                        <span className="font-medium">{progress.percentage}%</span>
                      )}
                    </div>
                    <div className="w-full h-3 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                      {batchSize === 0 ? (
                        // Indeterminate progress bar for continuous mode
                        <div className="h-full w-1/3 bg-tuggi-blue rounded-full animate-[shimmer_1.5s_ease-in-out_infinite]" 
                          style={{ animation: 'shimmer 1.5s ease-in-out infinite' }}
                        />
                      ) : (
                        <div
                          className="h-full bg-tuggi-blue rounded-full transition-all duration-500"
                          style={{ width: `${progress.percentage}%` }}
                        />
                      )}
                    </div>
                    {/* Current POI indicator */}
                    {currentPoi && (
                      <div className="mt-3 flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400 animate-pulse">
                        <Loader2 className="w-4 h-4 animate-spin text-tuggi-blue" aria-hidden="true" />
                        <span className="truncate">
                          {t('progress.processing_poi', { name: currentPoi.name })}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-4">
                    <div className="text-center p-3 bg-gray-50 dark:bg-gray-700/50 rounded-xl">
                      <div className="text-2xl font-bold text-gray-900 dark:text-white">{progress.processed}</div>
                      <div className="text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wide">{tCommon('status.processed')}</div>
                    </div>
                    <div className="text-center p-3 bg-emerald-50 dark:bg-emerald-900/20 rounded-xl">
                      <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{progress.successful}</div>
                      <div className="text-xs text-emerald-600/70 dark:text-emerald-400/70 uppercase tracking-wide">{t('results.successful')}</div>
                    </div>
                    <div className="text-center p-3 bg-red-50 dark:bg-red-900/20 rounded-xl">
                      <div className="text-2xl font-bold text-red-600 dark:text-red-400">{progress.failed}</div>
                      <div className="text-xs text-red-600/70 dark:text-red-400/70 uppercase tracking-wide">{t('results.failed')}</div>
                    </div>
                    <div className="text-center p-3 bg-amber-50 dark:bg-amber-900/20 rounded-xl">
                      <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">{(progress as any).skipped || 0}</div>
                      <div className="text-xs text-amber-600/70 dark:text-amber-400/70 uppercase tracking-wide">{t('results.skipped') || 'Skipped'}</div>
                    </div>
                  </div>
                </div>
              </WidgetCard>
            )}

            {/* Messages */}
            {error && (
              <div role="alert" className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl p-4 flex items-center gap-3 animate-in slide-in-from-top-2">
                <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0" />
                <span className="text-red-800 dark:text-red-200">{error}</span>
              </div>
            )}

            {success && (
              <div role="status" className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-xl p-4 flex items-center gap-3 animate-in slide-in-from-top-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
                <span className="text-emerald-800 dark:text-emerald-200">{success}</span>
              </div>
            )}

            {/* Results Table */}
            {results.length > 0 && (
              <WidgetCard padded={false} className="overflow-hidden">
                <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                  <h2 className="font-semibold text-gray-900 dark:text-white">{t('results.title')}</h2>
                </div>
                
                <DenseTableScroller label={t('results.title')}>
                  <table className="w-full border-collapse">
                    <thead>
                      <tr>
                        <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('results.poi_name')}</th>
                        <th scope="col" className={HEAD_SOLO}>{t('results.status')}</th>
                        <th scope="col" className={HEAD_SOLO}>{t('results.attraction_id')}</th>
                        <th scope="col" className={HEAD_SOLO}>{t('results.output')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {results.map((result, idx) => (
                        <tr key={idx} className={TABLE_ROW}>
                          <th scope="row" className={cn(ROW_HEAD, 'text-sm font-medium text-gray-900 dark:text-white')}>{result.poi_name}</th>
                          <td className={CELL}>
                            {result.skipped ? (
                              <span className={cn(STATUS_PILL.base, STATUS_PILL.pending, 'inline-flex items-center gap-1')}>
                                <Zap className="w-3 h-3" aria-hidden="true" />
                                {tCommon('status.skipped')}
                              </span>
                            ) : result.success ? (
                              <span className={cn(STATUS_PILL.base, STATUS_PILL.on, 'inline-flex items-center gap-1')}>
                                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                {t('results.successful')}
                              </span>
                            ) : (
                              <span className={cn(STATUS_PILL.base, 'inline-flex items-center gap-1 border-red-500/20 bg-red-500/10 text-red-700 dark:text-red-400')}>
                                <AlertCircle className="w-3 h-3" aria-hidden="true" />
                                {t('results.failed')}
                              </span>
                            )}
                          </td>
                          <td className={cn(CELL, DIM, 'font-mono text-xs')}>
                            {result.attraction_id ? result.attraction_id.slice(0, 8) + '...' : '-'}
                          </td>
                          <td className={cn(CELL, 'text-xs text-red-700 dark:text-red-400')}>
                            {result.error || '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DenseTableScroller>
              </WidgetCard>
            )}
          </div>
        </div>
    </div>
  )
}
