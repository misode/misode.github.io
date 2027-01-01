import type { Locator, Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { mockGeneratorResources } from './fixtures'

const GENERATOR_TIMEOUT = 30_000

async function openGenerator(page: Page, path = '/predicate/') {
	await page.goto(path)
	await expect(page.locator('.file-view.node-root')).toBeVisible({ timeout: GENERATOR_TIMEOUT })
}

function rootNode(page: Page, name: string) {
	return page.locator('.file-view.node-root > .node').filter({
		has: page.locator('.node-header > label > span', { hasText: new RegExp(`^${name}$`) }),
	})
}

async function readSourceJson(page: Page): Promise<unknown> {
	const value = await page.locator('.popup-source textarea.source').inputValue()
	try {
		return JSON.parse(value)
	} catch {
		return value
	}
}

async function expectSourceJson(page: Page, expected: unknown) {
	await expect.poll(() => readSourceJson(page)).toEqual(expected)
}

async function setSourceJson(page: Page, value: unknown) {
	const source = page.locator('.popup-source textarea.source')
	await source.fill(JSON.stringify(value, null, 2))
	await source.blur()
	await expectSourceJson(page, value)
}

async function selectType(node: Locator, value: string) {
	await node.locator('select').first().selectOption(value)
}

test.beforeEach(async ({ page }) => {
	test.setTimeout(60_000)
	await page.addInitScript(() => {
		localStorage.setItem('output_highlighting', 'false')
	})
	await mockGeneratorResources(page)
})

test.describe('Mcdoc editing', () => {
	test('edits packed shadow colors without losing alpha', async ({ page }) => {
		await openGenerator(page, '/text-component/')
		const shadow = rootNode(page, 'Shadow color')
		await selectType(shadow, '0')
		const color = shadow.locator('input[type=color]')
		await color.fill('#ff0000')
		await expectSourceJson(page, { shadow_color: -65536 })

		const alpha = shadow.getByRole('slider', { name: 'Alpha' })
		await alpha.fill('128')
		await expectSourceJson(page, { shadow_color: -2130771968 })
		await color.fill('#0000ff')
		await expectSourceJson(page, { shadow_color: -2147483393 })

		await setSourceJson(page, { shadow_color: -2130771968 })
		await expect(alpha).toHaveValue('128')
		await expect(color).toHaveValue('#ff0000')

		await setSourceJson(page, { shadow_color: 0 })
		await expect(alpha).toHaveValue('0')
		await color.fill('#ff0000')
		await expectSourceJson(page, { shadow_color: 16711680 })
	})

	test('reconciles fields when a dispatcher value changes', async ({ page }) => {
		await openGenerator(page)
		await setSourceJson(page, { type: 'all_of', terms: [] })

		await selectType(rootNode(page, 'Type'), 'minecraft:entity_properties')
		await expectSourceJson(page, { type: 'minecraft:entity_properties', entity: 'this', predicate: {} })

		await selectType(rootNode(page, 'Type'), 'minecraft:all_of')
		await expectSourceJson(page, { type: 'minecraft:all_of', terms: [] })
	})

	test('preserves unknown fields when reconciling dispatcher fields', async ({ page }) => {
		await openGenerator(page)
		await setSourceJson(page, { type: 'all_of', terms: [], custom: { keep: true } })

		await selectType(rootNode(page, 'Type'), 'minecraft:entity_properties')
		await expectSourceJson(page, {
			type: 'minecraft:entity_properties',
			entity: 'this',
			predicate: {},
			custom: { keep: true },
		})
	})

	test('reconciles dispatcher fields in nested objects', async ({ page }) => {
		await openGenerator(page)
		await setSourceJson(page, {
			type: 'all_of',
			terms: [
				{ type: 'all_of', terms: [] },
			],
		})

		const terms = rootNode(page, 'Terms')
		await expect(terms).toBeVisible()
		const nestedType = terms.locator('.node').filter({
			has: page.locator(':scope > .node-header > label > span', { hasText: /^Type$/ }),
		}).last()
		await selectType(nestedType, 'minecraft:entity_properties')

		await expectSourceJson(page, {
			type: 'all_of',
			terms: [
				{ type: 'minecraft:entity_properties', entity: 'this', predicate: {} },
			],
		})
	})

	test('reconciles shared fields against the new schema without touching siblings', async ({ page }) => {
		await openGenerator(page)
		await setSourceJson(page, {
			type: 'all_of',
			terms: [
				{ type: 'location_check', predicate: { custom: 1 } },
			],
			keep: 1,
		})

		const terms = rootNode(page, 'Terms')
		const nestedType = terms.locator('.node').filter({
			has: page.locator(':scope > .node-header > label > span', { hasText: /^Type$/ }),
		}).last()
		await selectType(nestedType, 'minecraft:entity_properties')

		await expectSourceJson(page, {
			type: 'all_of',
			terms: [
				{ type: 'minecraft:entity_properties', entity: 'this', predicate: { custom: 1 } },
			],
			keep: 1,
		})
		await expect(page.locator('.file-view.node-root')).toBeVisible()
	})
})
