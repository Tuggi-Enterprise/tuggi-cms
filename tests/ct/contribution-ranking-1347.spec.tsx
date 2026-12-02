/**
 * #1347 (BR-ROTA-011 item 5): the contribution ranking as the team reads it, position, @, points and
 * level in the database order, the state selector, the empty line and the error with a retry.
 * Mounted as a component (see `playwright-ct.config.ts`); the captures go to `test-results/1347/`.
 */

import { test, expect } from '@playwright/experimental-ct-react'
import { RankingWrapper } from './contribution-ranking-1347-helpers'
import { ContributionRankingView } from '@/components/admin/contribution-ranking/ContributionRankingPageContent'
import type { ContributionRankingRow, ContributionSubdivision } from '@/lib/contribution-ranking/contribution-ranking'
import { axeClean } from './axe-brand-fill'
import ptMessages from '@/messages/pt.json'

const T = ptMessages.Pages.ContributionRanking
const id = (n: number) => `11111111-2222-4333-8444-${String(n).padStart(12, '0')}`

const ROWS: ContributionRankingRow[] = [
  { rank_position: 1, user_id: id(1), nickname: 'bia', points: 1540, level: 6, reached_at: '2026-11-20T10:00:00Z' },
  { rank_position: 2, user_id: id(2), nickname: 'caio.paraty', points: 25, level: 2, reached_at: '2026-11-02T09:00:00Z' },
  { rank_position: 3, user_id: id(3), nickname: 'ana', points: 25, level: 2, reached_at: '2026-11-05T09:00:00Z' },
  { rank_position: 4, user_id: id(4), nickname: null, points: 5, level: 1, reached_at: '2026-11-06T09:00:00Z' },
]
const STATES: ContributionSubdivision[] = [
  { subdivision_code: 'BR-SP', contributors: 2, points: 1550 },
  { subdivision_code: 'BR-RJ', contributors: 1, points: 15 },
]

type Props = Parameters<typeof ContributionRankingView>[0]

function mountRanking(mount: Parameters<Parameters<typeof test>[2]>[0]['mount'], events: unknown[], extra: Partial<Props> = {}) {
  return mount(
    <RankingWrapper>
      <ContributionRankingView
        rows={ROWS}
        subdivisions={STATES}
        subdivision={null}
        loading={false}
        error={null}
        onSubdivision={(code) => events.push(['state', code])}
        onRetry={() => events.push('retry')}
        {...extra}
      />
    </RankingWrapper>
  )
}

for (const width of [1440, 390]) {
  test(`#1347 BR-ROTA-011 item 5: position, @, points and level in the database order, never the id (${width})`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 })
    const events: unknown[] = []
    const c = await mountRanking(mount, events)
    const body = c.locator('tbody tr')
    await expect(body).toHaveCount(4)
    await expect(body.nth(0)).toContainText('1@bia1.5406')
    await expect(body.nth(1)).toContainText('2@caio.paraty252')
    await expect(body.nth(2)).toContainText('3@ana252')
    await expect(body.nth(3)).toContainText(`4${T.no_handle}51`)
    await expect(c.getByRole('columnheader')).toHaveText([T.col_position, T.col_handle, T.col_points, T.col_level])
    for (const r of ROWS) await expect(c).not.toContainText(r.user_id.slice(0, 8))
    await expect(c.getByRole('button', { name: 'bia' })).toHaveAttribute('aria-haspopup', 'dialog')
    await axeClean(page)
    await page.screenshot({ path: `test-results/1347/ranking-${width}.png`, fullPage: true })
  })
}

test('#1347 BR-ROTA-011 item 5: the selector lists overall and the states, and choosing one reports its code', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const events: unknown[] = []
  const c = await mountRanking(mount, events)
  const select = c.getByRole('combobox', { name: T.scope_label })
  await expect(select.locator('option')).toHaveText([T.scope_all, 'BR-SP (2 pessoas)', 'BR-RJ (1 pessoa)'])
  await select.selectOption('BR-RJ')
  await select.selectOption('')
  expect(events).toEqual([['state', 'BR-RJ'], ['state', null]])
  await expect(c.getByRole('button', { name: T.clear })).toHaveCount(0)
})

test('#1347: a state chosen from the URL without points stays selected, with its empty line and the way back', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const events: unknown[] = []
  const c = await mountRanking(mount, events, { rows: [], subdivision: 'BR-AM' })
  await expect(c.getByRole('combobox', { name: T.scope_label })).toHaveValue('BR-AM')
  await expect(c.getByText('Ainda não há contribuição aprovada em BR-AM.')).toBeVisible()
  await c.getByRole('button', { name: T.clear }).click()
  expect(events).toEqual([['state', null]])
})

test('#1347: no contribution yet says so in one line', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const c = await mountRanking(mount, [], { rows: [], subdivisions: [] })
  await expect(c.getByText(T.empty, { exact: true })).toBeVisible()
  await expect(c.locator('table')).toHaveCount(0)
})

test('#1347: a failed read is an alert with "Tentar de novo", and the migration not applied says so', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const events: unknown[] = []
  const c = await mountRanking(mount, events, { rows: [], error: 'failed' })
  await expect(c.getByRole('alert')).toContainText(T.error)
  await c.getByRole('button', { name: T.retry }).click()
  expect(events).toEqual(['retry'])
  await c.update(
    <RankingWrapper>
      <ContributionRankingView rows={[]} subdivisions={[]} subdivision={null} loading={false} error="not_available" onSubdivision={() => {}} onRetry={() => {}} />
    </RankingWrapper>
  )
  await expect(c.getByRole('alert')).toContainText(T.not_available)
  await axeClean(page)
  await page.screenshot({ path: 'test-results/1347/ranking-error-1440.png', fullPage: true })
})
