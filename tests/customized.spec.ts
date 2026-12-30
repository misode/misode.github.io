import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js'
import { readFile } from 'node:fs/promises'
import { mockGeneratorResources } from './fixtures'

const SLOPED_CHEESE = 'minecraft:overworld/sloped_cheese'
const NOODLE = 'minecraft:overworld/caves/noodle'

const one = (type: string, argument: unknown) => ({ type: `minecraft:${type}`, argument })
const two = (type: string, argument1: unknown, argument2: unknown) => ({ type: `minecraft:${type}`, argument1, argument2 })
const gradient = { type: 'minecraft:y_clamped_gradient', from_y: -64, from_value: 0, to_y: -40, to_value: 1 }

function slide(density: unknown) {
	return two('add', 0.1171875, two('mul', gradient, two('add', -0.1171875, two('add', -0.078125, two('mul', gradient, two('add', 0.078125, density))))))
}

function withCaves(input: unknown) {
	return {
		type: 'minecraft:range_choice',
		input,
		min_inclusive: -1000000,
		max_exclusive: 1.5625,
		when_in_range: input,
		when_out_of_range: 'minecraft:overworld/caves/pillars',
	}
}

function finalDensity261(terrain: unknown, noodle: unknown) {
	return two('min', one('squeeze', two('mul', 0.64, one('interpolated', one('blend_density', slide(terrain))))), noodle)
}

function finalDensity262(terrain: unknown, noodle: unknown) {
	return two('min', one('squeeze', one('interpolated', two('mul', 0.64, one('blend_density', slide(terrain))))), noodle)
}

function finalDensity263(terrain: unknown, noodle: unknown) {
	const blended = { type: 'minecraft:blend_density', input: terrain }
	const interpolated = { type: 'minecraft:interpolated', input: { type: 'minecraft:mul', left: blended, right: 0.64 } }
	return {
		type: 'minecraft:add',
		left: { type: 'minecraft:min', left: { type: 'minecraft:squeeze', input: interpolated }, right: noodle },
		right: { type: 'minecraft:beardifier' },
	}
}

async function mockOverworld(page: Page, finalDensity: unknown, densityFunctions: Record<string, unknown> = {}) {
	await page.route('**/*-summary/data/worldgen/noise_settings/data.min.json', route => {
		return route.fulfill({ json: { overworld: { noise_router: { final_density: finalDensity } } } })
	})
	await page.route('**/*-summary/data/worldgen/density_function/data.min.json', route => {
		return route.fulfill({ json: densityFunctions })
	})
	await page.route('**/*-summary/blocks/data.min.json', route => {
		return route.fulfill({ json: { water: [{ level: ['0', '1'] }, { level: '0' }] } })
	})
}

async function createWithoutNoiseCaves(page: Page, version: string) {
	await page.goto(`/customized/?version=${version}`)
	await expect(page.locator('.version-switcher .btn[aria-label="Switch version"]')).toContainText(version)
	const noiseCaves = page.locator('.customized-childs .customized-input', { hasText: 'Noise caves' })
	await noiseCaves.getByRole('button', { name: 'No', exact: true }).click()

	const downloadPromise = page.waitForEvent('download')
	await page.locator('.customized-create').click()
	const download = await downloadPromise
	const data = new Uint8Array(await readFile(await download.path()))
	const entries = await new ZipReader(new Uint8ArrayReader(data), { useWebWorkers: false }).getEntries()
	const entry = entries.find(e => e.filename === 'data/minecraft/worldgen/noise_settings/overworld.json')
	return JSON.parse(await entry!.getData!(new TextWriter()))
}

test.beforeEach(async ({ page }) => {
	await mockGeneratorResources(page)
})

test('disables noise caves in 26.1', async ({ page }) => {
	await mockOverworld(page, finalDensity261(withCaves(SLOPED_CHEESE), NOODLE))
	const settings = await createWithoutNoiseCaves(page, '26.1')
	expect(settings.noise_router.final_density).toEqual(finalDensity261(SLOPED_CHEESE, 1))
	expect(settings.default_fluid).toEqual({ Name: 'minecraft:water', Properties: { level: '0' } })
})

test('disables noise caves in 26.2', async ({ page }) => {
	const cachedCheese = one('cache_once', SLOPED_CHEESE)
	await mockOverworld(page, finalDensity262(withCaves(cachedCheese), NOODLE))
	const settings = await createWithoutNoiseCaves(page, '26.2')
	expect(settings.noise_router.final_density).toEqual(finalDensity262(cachedCheese, 1))
	expect(settings.default_fluid).toEqual({ Name: 'minecraft:water', Properties: { level: '0' } })
})

test('disables noise caves in 26.3', async ({ page }) => {
	await mockOverworld(page, 'minecraft:overworld/final_density', {
		'overworld/final_density': finalDensity263(withCaves(SLOPED_CHEESE), NOODLE),
	})
	const settings = await createWithoutNoiseCaves(page, '26.3')
	expect(settings.noise_router.final_density).toEqual(finalDensity263(SLOPED_CHEESE, 1))
	expect(settings.default_fluid).toEqual({ id: 'minecraft:water', properties: { level: '0' } })
})
