/**
 * #1495 (BR-ROTA-009 item 7.a, BR-ROTA-010 item 2.d): `core.poi_category_vocabulary()` is the
 * database copy of the Tuggi list of POI categories, the validator of the route draft and of the
 * category suggestion. The CMS owns the list (`lib/shared/poi-taxonomy.ts`); this test fails when the
 * two drift: a category added, removed, renamed, moved to another group or reordered on either side.
 *
 * The database side is the literal of the function's LAST definition in the db-tuggiApp migrations,
 * read as text: it runs without a key or a connection, and it is what every migration applies. A
 * definition that stops being a single JSON literal fails here too, so the test never passes by
 * reading nothing. The repo is found as in `setup/app-schema.ts` (DB_TUGGIAPP_DIR or the sibling
 * folder); without it the test skips with APP_SCHEMA_SKIP, the convention of the suite.
 *
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks \
 *   --test tests/api/poi-category-vocabulary-1495.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { APP_SCHEMA_SKIP } from './setup/app-schema'
import { CATEGORY_GROUPS, GROUP_CATEGORIES, SPECIFIC_TO_GROUP } from '@/lib/shared/poi-taxonomy'

const MIGRATIONS = join(
  process.env.DB_TUGGIAPP_DIR ?? resolve(import.meta.dirname, '../../../db-tuggiApp'),
  'supabase/migrations'
)
const DEFINITION = 'CREATE OR REPLACE FUNCTION core.poi_category_vocabulary()'

/** The `{group: [category]}` of the last migration that defines the function, parsed in file order. */
function databaseVocabulary(): Record<string, string[]> {
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()
  let body: string | null = null
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8')
    const start = sql.lastIndexOf(DEFINITION)
    if (start < 0) continue
    const open = sql.indexOf('$function$', start)
    body = sql.slice(open, sql.indexOf('$function$', open + 1))
  }
  assert.ok(body, `${DEFINITION} is in no migration`)
  const literal = /SELECT\s+'(\{[\s\S]*\})'::jsonb/.exec(body)
  assert.ok(literal, 'the body is one JSON literal')
  return JSON.parse(literal[1].replace(/''/g, "'"))
}

test('BR-ROTA-010 item 2.d (#1495): the database list of categories is the CMS list, group by group, in the order of SPECIFIC_TO_GROUP', { skip: APP_SCHEMA_SKIP }, () => {
  const db = databaseVocabulary()
  assert.deepEqual(Object.keys(db), CATEGORY_GROUPS, 'the 10 groups, in the order of CATEGORY_GROUPS')
  for (const group of CATEGORY_GROUPS) assert.deepEqual(db[group], GROUP_CATEGORIES[group], group)
  const all = Object.values(db).flat()
  assert.equal(all.length, 99)
  assert.equal(all.length, Object.keys(SPECIFIC_TO_GROUP).length)
  assert.equal(new Set(all).size, all.length, 'no category in two groups')
  for (const [category, group] of Object.entries(SPECIFIC_TO_GROUP)) assert.ok(db[group]?.includes(category), `${category} in ${group}`)
})
