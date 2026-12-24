import type { Page, Route } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function loadFixture<T>(name: string): T {
	const path = fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))
	return JSON.parse(readFileSync(path, 'utf8')) as T
}

export const fixtureVersions = loadFixture<unknown[]>('versions.json')
export const fixtureRegistries = loadFixture<Record<string, string[]>>('registries.json')
export const fixtureSymbols = loadFixture<unknown>('symbols.json')
export const fixturePresets = loadFixture<Record<string, Record<string, unknown>>>('presets.json')

function fulfillJson(route: Route, data: unknown) {
	return route.fulfill({
		status: 200,
		contentType: 'application/json',
		body: JSON.stringify(data),
	})
}

export async function blockExternalResources(page: Page) {
	await page.route(/^https?:\/\/(?!localhost(?::\d+)?(?:\/|$))/, route => route.abort())
}

export async function mockGeneratorResources(page: Page) {
	await blockExternalResources(page)
	await page.route(/^https:\/\/raw\.githubusercontent\.com\/SpyglassMC\/vanilla-mcdoc\/generated\/symbols\.json$/, route => {
		return fulfillJson(route, fixtureSymbols)
	})
	await page.route(/^https:\/\/raw\.githubusercontent\.com\/misode\/mcmeta\//, route => {
		const path = new URL(route.request().url()).pathname.replace(/^\/misode\/mcmeta\//, '')
		if (path === 'summary/versions/data.min.json') {
			return fulfillJson(route, fixtureVersions)
		}
		if (/-summary\/registries\/data\.min\.json$/.test(path)) {
			return fulfillJson(route, fixtureRegistries)
		}
		if (/-summary\/(?:blocks|item_components)\/data\.min\.json$/.test(path)) {
			return fulfillJson(route, {})
		}
		if (/-summary\/(?:data|assets)\/.+\/data\.min\.json$/.test(path)) {
			return fulfillJson(route, {})
		}
		const presetMatch = path.match(/-(?:data|assets)\/(?:data|assets)\/minecraft\/(.+)\.json$/)
		if (presetMatch) {
			for (const [category, presets] of Object.entries(fixturePresets)) {
				const prefix = `${category}/`
				if (!presetMatch[1].startsWith(prefix)) {
					continue
				}
				const id = presetMatch[1].slice(prefix.length)
				if (Object.prototype.hasOwnProperty.call(presets, id)) {
					return fulfillJson(route, presets[id])
				}
				break
			}
		}
		if (/-assets\/assets\/minecraft\/lang\/en_us\.json$/.test(path)) {
			return fulfillJson(route, {})
		}
		if (/-assets\/assets\/minecraft\/lang\/deprecated\.json$/.test(path)) {
			return fulfillJson(route, { removed: [], renamed: {} })
		}
		return route.abort()
	})
}
