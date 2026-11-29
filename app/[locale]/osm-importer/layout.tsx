/**
 * OSM Importer Layout
 * 
 * Layout wrapper for OSM Importer with proper metadata and navigation
 * 
 * @module app/osm-importer/layout
 */

import { Header } from '@/components/ui/Header'
import { GROUP_FRAME, GROUP_MAIN } from '@/components/ui/page-shell'
import { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'OSM Data Manager | Tuggi CMS',
  description: 'Manage and import OpenStreetMap data with advanced filtering and visualization tools',
  keywords: ['OSM', 'OpenStreetMap', 'GeoJSON', 'POI', 'Import', 'Data Management'],
}

export default function OSMImporterLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div className={GROUP_FRAME}>
      <Header />
      <main className={GROUP_MAIN}>{children}</main>
    </div>
  )
}
