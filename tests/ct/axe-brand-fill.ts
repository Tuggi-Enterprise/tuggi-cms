/**
 * axe for a CMS screen, shared by the specs that measure contrast (#1319, #1320).
 *
 * DS-COR-002: the brand blue fill carries white ink, decided by identity knowing it measures
 * 2.70:1 (the primary button, the active item of `RecordTabs` and of the finance navigation).
 * That exact pair, and only it, passes axe's color-contrast; any other failure still fails.
 */
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

const BRAND_FILL = { fgColor: '#ffffff', bgColor: '#00a8e8' }

/** Waits for the finite animations and transitions (slide-in, tab color) and takes the pointer off any hover. */
export async function settle(page: Page) {
  await page.mouse.move(0, 0)
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)
  )
}

/**
 * No axe violation inside the mounted component, `tags` narrowing the rules when given and
 * `include` narrowing the scan to one part of it (the drawer on top of another).
 */
export async function axeClean(page: Page, tags?: string[], include = '#root') {
  await settle(page)
  const builder = new AxeBuilder({ page }).include(include)
  const axe = await (tags ? builder.withTags(tags) : builder).analyze()
  const violations = axe.violations
    .map((v) =>
      v.id !== 'color-contrast'
        ? v
        : {
            ...v,
            nodes: v.nodes.filter((n) => {
              const data = n.any[0]?.data as { fgColor?: string; bgColor?: string } | undefined
              return !(data?.fgColor === BRAND_FILL.fgColor && data?.bgColor === BRAND_FILL.bgColor)
            }),
          }
    )
    .filter((v) => v.nodes.length > 0)
  const where = (n: (typeof violations)[number]['nodes'][number]) => {
    const data = n.any[0]?.data as { fgColor?: string; bgColor?: string } | undefined
    return data?.fgColor ? `${n.target.join(' ')} (${data.fgColor} on ${data.bgColor})` : n.target.join(' ')
  }
  expect(violations.map((v) => `${v.id}: ${v.nodes.map(where).join(', ')}`)).toEqual([])
}
