/**
 * #1497 (BR-ROTA-009 item 7.a, BR-ROTA-010 item 2.d): the curator reads the categories a creator
 * marked on a POI stop, and the category suggestions, by their Portuguese label. One label per
 * category of SPECIFIC_TO_GROUP, none extra, none empty: a category added to the list without a
 * label fails here before it shows as an id on the screen.
 *
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks \
 *   --test tests/api/poi-category-labels-1497.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CATEGORY_LABELS_PT, SPECIFIC_TO_GROUP, categoryLabel } from '@/lib/shared/poi-taxonomy'

test('#1497 BR-ROTA-009 item 7.a: every category of the list has one Portuguese label, and no label is off the list', () => {
  const categories = Object.keys(SPECIFIC_TO_GROUP).sort()
  assert.equal(categories.length, 99, 'the 99 categories of core.poi_category_vocabulary')
  assert.deepEqual(Object.keys(CATEGORY_LABELS_PT).sort(), categories)
  for (const [id, label] of Object.entries(CATEGORY_LABELS_PT)) {
    assert.ok(label.trim().length > 0, id)
    assert.notEqual(label, id, `${id} shows a word, not its id`)
  }
})

test('#1497 BR-ROTA-010 item 2.d: categoryLabel names a listed category and shows an id off the list as it is', () => {
  assert.equal(categoryLabel('waterfall'), 'Cachoeira')
  assert.equal(categoryLabel('viewpoint'), 'Mirante')
  assert.equal(categoryLabel('hot_spring'), 'Fonte termal')
  assert.equal(categoryLabel('some_osm_value'), 'some_osm_value')
  assert.equal(categoryLabel('toString'), 'toString', 'a key of Object.prototype is not a label')
})
