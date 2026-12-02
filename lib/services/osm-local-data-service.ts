import Database from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';
import { heightFromTags } from './trigger-points-google/config/visibility-class';
import { importAdminBoundaries, type AdminBoundaryImport, type MunicipalSeatScan } from './admin-boundaries';
import type { RegionPolygon } from './local-osm-regions';

/**
 * Lines of a GeoJSON Sequence, split on "\n" only. `readline` also ends a line at U+2028/U+2029,
 * which JSON allows unescaped inside strings — one OSM name carrying U+2028 (Portugal, node
 * 5616265535) cut a feature in half and rolled back the whole country import.
 */
export async function* splitOnLineFeed(input: NodeJS.ReadableStream): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8');
  let pending = '';
  for await (const chunk of input as AsyncIterable<Buffer | string>) {
    pending += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = pending.indexOf('\n')) >= 0) {
      yield pending.slice(0, end).replace(/\r$/, '');
      pending = pending.slice(end + 1);
    }
  }
  pending += decoder.decode();
  if (pending) yield pending.replace(/\r$/, '');
}

/**
 * `buildings.height` of the local OSM db: the engine's one floor ruler (INV-E3, #778), 6 m when
 * the element carries no height. Readers prefer the tags, so this only feeds the untagged case.
 */
export function storedBuildingHeightM(tags: Record<string, unknown>): number {
  return heightFromTags(tags)?.heightM ?? 6;
}

/**
 * The relation half of `boundary-choice#sameIdentityWaysQuery` (INV-E1a), kept locally: one row
 * per way member of a `type=bridge` or `type=waterway` relation. Only those two classes; every
 * other relation stays out. A region database WITHOUT this table predates it (the engine then asks
 * Overpass the relation half); WITH it and no row for a way, the way is in no such relation.
 * Created only by `importIdentityRelations`, never by `init()`: opening an old base for
 * `--import-admin` must not make it look complete.
 */
export const IDENTITY_RELATION_TABLE = 'identity_relation_ways';
export const IDENTITY_RELATION_TYPES = ['bridge', 'waterway'] as const;
export type IdentityRelationType = (typeof IDENTITY_RELATION_TYPES)[number];

/**
 * The way members of the identity relations, from `osmium cat -f opl,add_metadata=false` over the
 * extract filtered to `r/type=bridge,waterway`. OPL escapes `,` `=` `@` and space inside values
 * (`%2c%`…), so splitting on them is safe. Any role counts: `sameIdentityWaysQuery` reads `way(r.r)`.
 */
export async function scanIdentityRelations(lines: AsyncIterable<string>): Promise<Array<{ relationId: number; type: IdentityRelationType; wayIds: number[] }>> {
  const out: Array<{ relationId: number; type: IdentityRelationType; wayIds: number[] }> = [];
  for await (const raw of lines) {
    const line = raw.trim();
    if (line[0] !== 'r') continue;
    const fields = line.split(' ');
    const tags = fields.find(f => f.startsWith('T'))?.slice(1) ?? '';
    const type = /(?:^|,)type=([^,]*)/.exec(tags)?.[1];
    if (!(IDENTITY_RELATION_TYPES as readonly string[]).includes(type ?? '')) continue;
    const wayIds = (fields.find(f => f.startsWith('M'))?.slice(1) ?? '').split(',')
      .map(m => /^w(\d+)@/.exec(m)?.[1]).filter((id): id is string => id !== undefined).map(Number);
    if (wayIds.length > 0) out.push({ relationId: Number(fields[0].slice(1)), type: type as IdentityRelationType, wayIds });
  }
  return out;
}

/**
 * Writes and queries ONE local OSM region database (`local-osm-regions#regionDbPath`, #833).
 * The importer behind `scripts/manage-osm.ts --import-pbf`; the engine reads through
 * `LocalOSMFetcher`.
 */
export class OSMLocalDataService {
  private db: Database.Database;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.init();
  }

  public close(): void {
    this.db.close();
  }

  private init() {
    // Table for streets
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS streets (
        id TEXT PRIMARY KEY,
        name TEXT,
        type TEXT,
        geometry_json TEXT,
        min_lat REAL,
        max_lat REAL,
        min_lng REAL,
        max_lng REAL,
        tags_json TEXT
      )
    `);

    // Table for buildings
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS buildings (
        id TEXT PRIMARY KEY,
        geometry_json TEXT,
        height REAL,
        min_lat REAL,
        max_lat REAL,
        min_lng REAL,
        max_lng REAL,
        tags_json TEXT
      )
    `);

    // Table for POIs and generic boundaries (amenities, leisure, water, etc)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pois (
        id TEXT PRIMARY KEY,
        osm_type TEXT,
        osm_id TEXT,
        geometry_json TEXT,
        min_lat REAL,
        max_lat REAL,
        min_lng REAL,
        max_lng REAL,
        tags_json TEXT
      )
    `);

    // Spatial indexes (bounding box)
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_streets_bbox ON streets(min_lat, max_lat, min_lng, max_lng)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_buildings_bbox ON buildings(min_lat, max_lat, min_lng, max_lng)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_pois_bbox ON pois(min_lat, max_lat, min_lng, max_lng)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_pois_osm ON pois(osm_type, osm_id)`);
  }

  /**
   * Imports a GeoJSON Sequence file (line-delimited JSON) into the local database
   */
  public async importGeoJSONSeq(input: string | NodeJS.ReadableStream): Promise<void> {
    // A stream lets `osmium export -o -` feed the import without a temp file of several GB.
    const rl = splitOnLineFeed(typeof input === 'string' ? fs.createReadStream(input) : input);

    const insertStreet = this.db.prepare(`
      INSERT OR REPLACE INTO streets (id, name, type, geometry_json, min_lat, max_lat, min_lng, max_lng, tags_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertBuilding = this.db.prepare(`
      INSERT OR REPLACE INTO buildings (id, geometry_json, height, min_lat, max_lat, min_lng, max_lng, tags_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertPOI = this.db.prepare(`
      INSERT OR REPLACE INTO pois (id, osm_type, osm_id, geometry_json, min_lat, max_lat, min_lng, max_lng, tags_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let count = 0;
    this.db.exec('BEGIN TRANSACTION');

    try {
      for await (const line of rl) {
        if (!line.trim()) continue;
        
        let cleanLine = line.trim();
        if (cleanLine.startsWith('\x1e')) cleanLine = cleanLine.substring(1);
        
        const feature = JSON.parse(cleanLine);
        
        // Extract OSM type and ID. osmium's geojsonseq puts @type/@id INSIDE
        // properties, not at the feature top level — so we must check both.
        const props = feature.properties || {};
        const rawFeatureId =
          feature.id ??
          feature['@id'] ??
          props['@id'] ??
          props.id;
        let osmType: string = feature['@type'] || props['@type'] || 'unknown';
        let osmId: string | null = null;

        // Format "way/12345" (some exporters)
        if (typeof rawFeatureId === 'string' && rawFeatureId.includes('/')) {
          const parts = rawFeatureId.split('/');
          osmType = parts[0];
          osmId = parts[1];
        } else if (rawFeatureId !== undefined && rawFeatureId !== null) {
          osmId = String(rawFeatureId);
        }

        // Skip features without a real OSM id — random hashes break the
        // (osm_type, osm_id) lookup path used by the trigger-points pipeline.
        if (!osmId) {
          continue;
        }

        const tags = feature.properties || {};
        const geometry = feature.geometry;

        if (!geometry || !geometry.coordinates) continue;

        // Calculate BBox
        let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
        const flatCoords: any[] = [];
        
        const processCoords = (coords: any) => {
          if (Array.isArray(coords[0])) {
            coords.forEach(processCoords);
          } else {
            const [lng, lat] = coords;
            minLat = Math.min(minLat, lat);
            maxLat = Math.max(maxLat, lat);
            minLng = Math.min(minLng, lng);
            maxLng = Math.max(maxLng, lng);
            flatCoords.push({ lat, lng });
          }
        };
        processCoords(geometry.coordinates);
        
        const stringifiedTags = JSON.stringify(tags);
        const stringifiedCoords = JSON.stringify(flatCoords);

        let insertedAsMain = false;

        if (tags.highway) {
          insertStreet.run(
            `osm_way_${osmId}`,
            tags.name || tags.ref || 'Unnamed Street',
            tags.highway,
            stringifiedCoords,
            minLat, maxLat, minLng, maxLng,
            stringifiedTags
          );
          insertedAsMain = true;
        }

        // Non-road routes: ferry/waterway, railway, aerialway.
        // Stored in streets table so LocalOSMFetcher.queryStreets picks them up for TP generation.
        //
        // Railway: above-ground rail, light rail, tram, monorail — all offer POI views.
        //   Underground subway (tunnel=yes) will be rejected by isStreetAccessible.
        // Ferry/waterway: maritime taxi, ferries, navigable rivers/canals.
        // Aerialway: cable cars / gondolas approaching mountain/landmark POIs.
        const NAVIGABLE_WATERWAYS = ['river', 'canal', 'tidal_channel', 'drain'];
        const SCENIC_RAILWAYS = ['rail', 'light_rail', 'tram', 'monorail', 'subway', 'narrow_gauge', 'preserved'];
        const AERIALWAY_TYPES = ['cable_car', 'gondola', 'chair_lift', 'mixed_lift'];

        const isFerry = tags.route === 'ferry' || tags.ferry === 'yes';
        const isNavigableWaterway = tags.waterway && NAVIGABLE_WATERWAYS.includes(tags.waterway);
        const isScenicRailway = tags.railway && SCENIC_RAILWAYS.includes(tags.railway);
        const isAerialway = tags.aerialway && AERIALWAY_TYPES.includes(tags.aerialway);

        if (!insertedAsMain && (isFerry || isNavigableWaterway || isScenicRailway || isAerialway)) {
          let routeType: string;
          if (isFerry) routeType = 'ferry';
          else if (isNavigableWaterway) routeType = 'waterway';
          else if (isScenicRailway) routeType = `railway_${tags.railway}`;
          else routeType = `aerialway_${tags.aerialway}`;

          insertStreet.run(
            `osm_way_${osmId}`,
            tags.name || tags.ref || routeType,
            routeType,
            stringifiedCoords,
            minLat, maxLat, minLng, maxLng,
            stringifiedTags
          );
          insertedAsMain = true;
        }
        
        if (tags.building || tags.natural === 'wood' || tags.landuse === 'forest') {
          const height = storedBuildingHeightM(tags);

          insertBuilding.run(
            `osm_building_${osmId}`,
            stringifiedCoords,
            height,
            minLat, maxLat, minLng, maxLng,
            stringifiedTags
          );
          insertedAsMain = true;
        }
        
        // Anything that has POI-related tags goes to POI table
        const isPOI = tags.amenity || tags.leisure || tags.tourism || tags.historic || 
                      tags.natural || tags.water || tags.waterway || tags.shop ||
                      tags.aeroway || tags.railway || tags.man_made || tags.place || tags.landuse;
                      
        if (isPOI || !insertedAsMain) {
          insertPOI.run(
            `osm_poi_${osmType}_${osmId}`,
            osmType,
            osmId,
            stringifiedCoords,
            minLat, maxLat, minLng, maxLng,
            stringifiedTags
          );
        }

        count++;
        if (count % 10000 === 0) {
          console.log(`   Imported ${count.toLocaleString()} features...`);
        }
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Municipal borders, whole (BR-POI-010): `admin-boundaries#importAdminBoundaries` on this database. */
  public importAdminBoundaries(lines: AsyncIterable<string>, opts: { region: RegionPolygon; seatScan?: MunicipalSeatScan; countryFallback?: string }): Promise<AdminBoundaryImport> {
    return importAdminBoundaries(this.db, lines, opts);
  }

  /**
   * Replaces `IDENTITY_RELATION_TABLE` with the relations of `scanIdentityRelations(lines)`, in one
   * transaction. Returns the count per relation type and the member rows written.
   */
  public async importIdentityRelations(lines: AsyncIterable<string>): Promise<{ relations: Record<IdentityRelationType, number>; members: number }> {
    const scanned = await scanIdentityRelations(lines);
    const relations: Record<IdentityRelationType, number> = { bridge: 0, waterway: 0 };
    let members = 0;
    this.db.transaction(() => {
      this.db.exec(`DROP TABLE IF EXISTS ${IDENTITY_RELATION_TABLE}`);
      this.db.exec(`
        CREATE TABLE ${IDENTITY_RELATION_TABLE} (
          way_id INTEGER NOT NULL,
          relation_id INTEGER NOT NULL,
          relation_type TEXT NOT NULL,
          PRIMARY KEY (way_id, relation_id)
        ) WITHOUT ROWID
      `);
      this.db.exec(`CREATE INDEX idx_${IDENTITY_RELATION_TABLE}_relation ON ${IDENTITY_RELATION_TABLE}(relation_id)`);
      const insert = this.db.prepare(`INSERT OR IGNORE INTO ${IDENTITY_RELATION_TABLE} (way_id, relation_id, relation_type) VALUES (?, ?, ?)`);
      for (const r of scanned) {
        relations[r.type]++;
        for (const wayId of r.wayIds) members += insert.run(wayId, r.relationId, r.type).changes;
      }
    })();
    return { relations, members };
  }

  /**
   * Finds streets "around" a point within a radius (approximate using BBox)
   */
  public findStreetsAround(lat: number, lng: number, radiusMeters: number): any[] {
    const offset = radiusMeters / 111320; // Approx conversion
    const stmt = this.db.prepare(`
      SELECT * FROM streets 
      WHERE max_lat >= ? AND min_lat <= ? 
        AND max_lng >= ? AND min_lng <= ?
    `);
    
    return stmt.all(lat - offset, lat + offset, lng - offset, lng + offset);
  }

  /**
   * Finds buildings "around" a point within a radius
   */
  public findBuildingsAround(lat: number, lng: number, radiusMeters: number): any[] {
    const offset = radiusMeters / 111320;
    const stmt = this.db.prepare(`
      SELECT * FROM buildings 
      WHERE max_lat >= ? AND min_lat <= ? 
        AND max_lng >= ? AND min_lng <= ?
    `);
    
    return stmt.all(lat - offset, lat + offset, lng - offset, lng + offset);
  }

  public hasData(): boolean {
    const row = this.db.prepare('SELECT count(*) as count FROM streets').get() as { count: number };
    return row.count > 0;
  }

  public clearAll(): void {
    this.db.exec(`DELETE FROM streets`);
    this.db.exec(`DELETE FROM buildings`);
    this.db.exec(`DELETE FROM pois`);
  }
  
  /**
   * Look up a boundary exactly by its OSM ID and OSM Type.
   * Checks the pois table first, then buildings, then streets.
   */
  public getBoundaryByID(osmType: string, osmId: string): any {
    try {
      // 1. Check POIs table (most likely for attractions)
      const stmtPoi = this.db.prepare(`
        SELECT osm_type, osm_id, geometry_json, tags_json
        FROM pois
        WHERE osm_type = ? AND osm_id = ?
      `);
      const poiResult = stmtPoi.get(osmType, osmId) as any;
      if (poiResult) {
        return {
          id: poiResult.osm_id,
          type: poiResult.osm_type,
          geometry: JSON.parse(poiResult.geometry_json),
          tags: JSON.parse(poiResult.tags_json)
        };
      }
      
      // 2. Check buildings table (ID was prefixed with osm_building_)
      const stmtBuilding = this.db.prepare(`
        SELECT id, geometry_json, tags_json
        FROM buildings
        WHERE id = ? OR id = ?
      `);
      const buildingResult = stmtBuilding.get(`osm_building_${osmId}`, `osm_building_${osmType}/${osmId}`) as any;
      if (buildingResult) {
        return {
          id: osmId,
          type: osmType,
          geometry: JSON.parse(buildingResult.geometry_json),
          tags: JSON.parse(buildingResult.tags_json)
        };
      }
      
      // 3. Check streets table
      const stmtStreet = this.db.prepare(`
        SELECT id, geometry_json, tags_json
        FROM streets
        WHERE id = ? OR id = ?
      `);
      const streetResult = stmtStreet.get(`osm_way_${osmId}`, `osm_way_${osmType}/${osmId}`) as any;
      if (streetResult) {
        return {
          id: osmId,
          type: osmType,
          geometry: JSON.parse(streetResult.geometry_json),
          tags: JSON.parse(streetResult.tags_json)
        };
      }
      
      return null;
    } catch (e) {
      console.warn(`[OSMLocalDataService] Failed to lookup boundary ${osmType}/${osmId}:`, e);
      return null;
    }
  }
}
