import type { Locator, Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import lz from 'lz-string'
import { fixturePresets, mockGeneratorResources } from './fixtures'

const GENERATOR_TIMEOUT = 30_000

async function openGenerator(page: Page, path = '/loot-table/') {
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

async function chooseMenuAction(trigger: Locator, label: string) {
	const item = trigger.locator('xpath=..').locator('.btn-group .btn', { hasText: label })
	if (!(await item.isVisible())) {
		await trigger.click()
	}
	await item.click()
}

async function selectVersion(page: Page, version: string) {
	await page.locator('.version-switcher .btn[aria-label="Switch version"]').click()
	await page.locator('.version-switcher .btn-group .btn', { hasText: new RegExp(`^${version}$`) }).click()
	await expect(page.locator('.version-switcher .btn[aria-label="Switch version"]')).toContainText(version)
	await expect(page.locator('.file-view.node-root')).toBeVisible({ timeout: GENERATOR_TIMEOUT })
}

async function editType(page: Page, value: string) {
	const input = rootNode(page, 'Type').locator('input.long-input')
	const current = await readSourceJson(page)
	// @ts-expect-error
	const currentType = current && typeof current === 'object' && 'type' in current && typeof current.type === 'string' ? current.type : ''
	await expect(input).toHaveValue(currentType)
	await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
	await input.fill(value)
	await input.press('Enter')
	await expectSourceJson(page, { type: value })
}

async function openProjectPanel(page: Page) {
	await page.locator('.action-project').click()
	const panel = page.locator('.popup-project')
	await expect(panel).toHaveClass(/shown/)
	return panel
}

async function createProject(page: Page, name: string, namespace: string) {
	const panel = await openProjectPanel(page)
	const projectMenu = page.locator('.project-controls > .btn-menu').nth(1)
	await projectMenu.locator('.btn').first().click()
	await projectMenu.locator('.btn-group .btn', { hasText: 'New project' }).click()
	const modal = page.locator('.modal.project-creation')
	await expect(modal).toBeVisible()
	const nameInput = modal.getByPlaceholder('Project name')
	await nameInput.fill(name)
	await nameInput.blur()
	const namespaceInput = modal.getByPlaceholder('Default namespace')
	await namespaceInput.fill(namespace)
	await namespaceInput.blur()
	await modal.locator('.btn', { hasText: 'Create!' }).click()
	await expect(modal).toBeHidden()
	await expect(page.locator('.project-controls .btn[aria-label="Switch project"]')).toContainText(name)
	await openGenerator(page, page.url())
	await expect(panel).toHaveClass(/shown/)
	return panel
}

async function saveCurrentAs(page: Page, resource: string) {
	const more = page.locator('.generator-controls .btn[aria-label="More"]')
	await chooseMenuAction(more, 'Save as')
	const modal = page.locator('.modal.file-modal')
	await expect(modal).toBeVisible()
	const input = modal.getByPlaceholder('Resource location')
	await input.fill(resource)
	await input.blur()
	await modal.locator('.btn', { hasText: 'Save as' }).click()
	await expect(modal).toBeHidden()
	await expect(page.locator('.file-view.node-root')).toBeVisible({ timeout: GENERATOR_TIMEOUT })
}

async function switchGenerator(page: Page, search: string, label: string, url: RegExp) {
	await page.locator('header .title h1').click()
	const menu = page.locator('header .title .fancy-menu:not(.hidden)')
	await expect(menu).toBeVisible()
	await menu.locator('input[placeholder="Search generators"]').fill(search)
	await menu.getByRole('link', { name: label, exact: true }).click()
	await expect(page).toHaveURL(url)
	await expect(page).toHaveTitle(new RegExp(`^${label} Generator`))
	await expect(page.locator('.file-view.node-root')).toBeVisible({ timeout: GENERATOR_TIMEOUT })
}

async function expectPresetParam(page: Page, id: string | null) {
	await expect.poll(() => new URL(page.url()).searchParams.get('preset')).toBe(id)
}

async function selectPreset(page: Page, id: string) {
	await page.locator('.generator-controls .btn', { hasText: 'Presets' }).click()
	const menu = page.locator('.fancy-menu:not(.hidden)')
	await expect(menu).toBeVisible()
	await menu.locator('input[placeholder="Search"]').fill(id)
	await menu.getByRole('button', { name: id, exact: true }).click()
	await expect(menu).toBeHidden()
	await expectPresetParam(page, id)
}

test.beforeEach(async ({ page }) => {
	test.setTimeout(60_000)
	await page.addInitScript(() => {
		localStorage.setItem('output_highlighting', 'false')
	})
	await mockGeneratorResources(page)
})

test.describe('Editing', () => {
	test('loads the loot table generator and edits mcdoc root fields', async ({ page }) => {
		await openGenerator(page)
		await expect(page).toHaveTitle(/^Loot Table Generator - Minecraft/)
		await expect(page.locator('.version-switcher .btn[aria-label="Switch version"]')).toContainText('26.3')
		for (const field of ['Type', 'Pools', 'Modifier', 'Random sequence']) {
			await expect(rootNode(page, field)).toBeVisible()
		}
		await expectSourceJson(page, {})

		const typeInput = rootNode(page, 'Type').locator('input.long-input')
		await typeInput.fill('minecraft:chest')
		await typeInput.press('Enter')
		await expectSourceJson(page, { type: 'minecraft:chest' })

		const more = page.locator('.generator-controls .btn[aria-label="More"]')
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, {})
		await expect(typeInput).toHaveValue('')

		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await expect(typeInput).toHaveValue('minecraft:chest')

		await typeInput.fill('minecraft:entity')
		await typeInput.press('Enter')
		await expectSourceJson(page, { type: 'minecraft:entity' })

		await page.keyboard.press('Control+z')
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await page.keyboard.press('Control+y')
		await expectSourceJson(page, { type: 'minecraft:entity' })
	})

	test('edits the JSON source and updates the mcdoc editor', async ({ page }) => {
		await openGenerator(page)
		const source = page.locator('.popup-source textarea.source')
		await expect(source).toHaveValue('{}')

		const edited = {
			type: 'minecraft:entity',
			pools: [],
		}
		await source.fill(JSON.stringify(edited, null, 2))
		await source.blur()

		await expectSourceJson(page, edited)
		await expect(rootNode(page, 'Type').locator('input.long-input')).toHaveValue('minecraft:entity')
		await expect(page.locator('.error')).toHaveCount(0)
	})

	test('reformats the source when pasting the same content again', async ({ page }) => {
		await openGenerator(page)
		const source = page.locator('.popup-source textarea.source')
		const raw = '{"type":"minecraft:chest","pools":[]}'
		const formatted = JSON.stringify(JSON.parse(raw), null, 2)

		await source.fill(raw)
		await source.blur()
		await expect(source).toHaveValue(formatted)

		await source.fill(raw)
		await source.blur()
		await expect(source).toHaveValue(formatted)
		await expect(page.locator('.error')).toHaveCount(0)
	})

	test('does not add an undo step when resetting unchanged content', async ({ page }) => {
		await openGenerator(page)
		await expectSourceJson(page, {})

		const more = page.locator('.generator-controls .btn[aria-label="More"]')
		await chooseMenuAction(more, 'Reset to default')
		await editType(page, 'minecraft:chest')

		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, {})
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, {})
		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, { type: 'minecraft:chest' })
	})

	test('switches generators with separate drafts and undo histories', async ({ page }) => {
		await openGenerator(page)
		await editType(page, 'minecraft:chest')

		await switchGenerator(page, 'advancement', 'Advancement', /\/advancement\/$/)
		await expectSourceJson(page, { criteria: {} })
		const advancementSource = page.locator('.popup-source textarea.source')
		const advancementText = JSON.stringify({ criteria: {}, sends_telemetry_event: true }, null, 2)
		await advancementSource.fill(advancementText)
		await advancementSource.blur()
		await expectSourceJson(page, { criteria: {}, sends_telemetry_event: true })

		await switchGenerator(page, 'loot', 'Loot Table', /\/loot-table\/$/)
		await expectSourceJson(page, { type: 'minecraft:chest' })
		const more = page.locator('.generator-controls .btn[aria-label="More"]')
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, {})
		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, { type: 'minecraft:chest' })

		await switchGenerator(page, 'advancement', 'Advancement', /\/advancement\/$/)
		await expectSourceJson(page, { criteria: {}, sends_telemetry_event: true })
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, { criteria: {} })
		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, { criteria: {}, sends_telemetry_event: true })

		await switchGenerator(page, 'loot', 'Loot Table', /\/loot-table\/$/)
		await expectSourceJson(page, { type: 'minecraft:chest' })
	})

	test('keeps editing after blurring an unchanged numeric field', async ({ page }) => {
		await openGenerator(page, '/loot-table/?preset=chests/simple_dungeon')
		const rolls = page.locator('.file-view.node-root input[type="number"]').first()
		await expect(rolls).toHaveValue('1')

		await rolls.fill('2')
		await rolls.press('Enter')
		await expect.poll(async () => {
			const source = await readSourceJson(page) as { pools?: { rolls?: number }[] }
			return source.pools?.[0]?.rolls
		}).toBe(2)

		await rolls.click()
		await rolls.press('Tab')

		await rolls.fill('3')
		await rolls.press('Enter')
		await expect.poll(async () => {
			const source = await readSourceJson(page) as { pools?: { rolls?: number }[] }
			return source.pools?.[0]?.rolls
		}).toBe(3)
		await expect(page.locator('.error-panel')).toHaveCount(0)
	})
})

test.describe('Presets', () => {
	test('selects presets, shares preset URLs, and reports preset load errors', async ({ page }) => {
		const presetObject = fixturePresets.loot_table['chests/simple_dungeon']
		let brokenPresetRequested = false
		await page.route('**/26.3-data/data/minecraft/loot_table/chests/village/village_blacksmith.json', route => {
			brokenPresetRequested = true
			return route.abort()
		})

		await openGenerator(page)

		await page.locator('.generator-controls .btn', { hasText: 'Presets' }).click()
		const menu = page.locator('.fancy-menu:not(.hidden)')
		await expect(menu).toBeVisible()
		await menu.locator('input[placeholder="Search"]').fill('simple_dungeon')
		await menu.getByRole('button', { name: 'chests/simple_dungeon' }).click()

		await expect(page).toHaveURL(/[?&]preset=chests\/simple_dungeon/)
		await expect(page).toHaveURL(/[?&]version=26\.3/)
		await expectSourceJson(page, presetObject)
		await expect(rootNode(page, 'Type').locator('input.long-input')).toHaveValue('minecraft:chest')

		await page.locator('.action-share').click()
		const sharePopup = page.locator('.popup-share.shown')
		await expect(sharePopup).toBeVisible()
		const origin = new URL(page.url()).origin
		await expect(sharePopup.locator('input')).toHaveValue(
			`${origin}/loot-table/?version=26.3&preset=chests/simple_dungeon`,
		)

		await page.locator('.generator-controls .btn', { hasText: 'Presets' }).click()
		await expect(menu).toBeVisible()
		await menu.locator('input[placeholder="Search"]').fill('blacksmith')
		await menu.getByRole('button', { name: 'chests/village/village_blacksmith' }).click()
		await expect.poll(() => brokenPresetRequested).toBe(true)
		await expect(page.locator('.error')).toContainText(
			'Cannot load preset chests/village/village_blacksmith in 26.3',
		)
		await expect(page).not.toHaveURL(/preset=/)
		await expectSourceJson(page, presetObject)
	})

	test('undoes and redoes preset content across project files', async ({ page }) => {
		const presetObject = fixturePresets.loot_table['entities/zombie']

		await openGenerator(page, '/loot-table/?version=26.3')
		const panel = await createProject(page, 'Preset Project', 'test')

		await editType(page, 'minecraft:chest')
		await saveCurrentAs(page, 'preset_loot')
		const firstFile = panel.locator('.entry', { hasText: 'preset_loot.json' })
		await expect(firstFile).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })

		await selectPreset(page, 'entities/zombie')
		await expectSourceJson(page, presetObject)

		const more = page.locator('.generator-controls .btn[aria-label="More"]')
		await chooseMenuAction(more, 'Undo')
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await expectPresetParam(page, null)

		await saveCurrentAs(page, 'second_loot')
		const secondFile = panel.locator('.entry', { hasText: 'second_loot.json' })
		await expect(secondFile).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await editType(page, 'minecraft:fishing')

		await firstFile.click()
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, presetObject)
		await expectPresetParam(page, null)

		await secondFile.click()
		await expectSourceJson(page, { type: 'minecraft:fishing' })
	})

	test('undoes and redoes across preset selections and a reset', async ({ page }) => {
		const presetA = fixturePresets.loot_table['chests/abandoned_mineshaft']
		const presetB = fixturePresets.loot_table['gameplay/fishing']

		await openGenerator(page, '/loot-table/?version=26.3')
		await selectPreset(page, 'chests/abandoned_mineshaft')
		await expectSourceJson(page, presetA)
		await selectPreset(page, 'gameplay/fishing')
		await expectSourceJson(page, presetB)

		const more = page.locator('.generator-controls .btn[aria-label="More"]')
		await chooseMenuAction(more, 'Reset to default')
		await expectSourceJson(page, {})
		await expectPresetParam(page, null)

		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, presetB)
		await expectPresetParam(page, null)
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, presetA)
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, {})
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, {})

		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, presetA)
		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, presetB)
		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, {})
		await expectPresetParam(page, null)
	})

	test('loads presets for another generator category', async ({ page }) => {
		const presetObject = fixturePresets.recipe['oak_planks']
		await openGenerator(page, '/recipe/?version=26.3')
		await selectPreset(page, 'oak_planks')
		await expectSourceJson(page, presetObject)
		await expect(page).toHaveURL(/[?&]preset=oak_planks/)
	})

	test('loads a preset from the URL and ignores a conflicting share parameter', async ({ page }) => {
		const presetObject = fixturePresets.loot_table['entities/zombie']
		let snippetRequested = false
		await page.route(/^https:\/\/snippets\.misode\.workers\.dev\//, route => {
			snippetRequested = true
			return route.abort()
		})

		await openGenerator(page, '/loot-table/?version=26.3&preset=entities/zombie&share=ignored-id')
		await expectSourceJson(page, presetObject)
		await expectPresetParam(page, 'entities/zombie')
		await expect.poll(() => new URL(page.url()).searchParams.get('share')).toBeNull()
		expect(snippetRequested).toBe(false)

		await page.locator('.action-share').click()
		const sharePopup = page.locator('.popup-share.shown')
		await expect(sharePopup).toBeVisible()
		const origin = new URL(page.url()).origin
		await expect(sharePopup.locator('input')).toHaveValue(
			`${origin}/loot-table/?version=26.3&preset=entities/zombie`,
		)
	})

	test('reports an error and falls back to default for an unknown preset URL', async ({ page }) => {
		let missingPresetRequested = false
		await page.route('**/26.3-data/data/minecraft/loot_table/chests/missing.json', route => {
			missingPresetRequested = true
			return route.abort()
		})

		await openGenerator(page, '/loot-table/?version=26.3&preset=chests/missing')
		await expect.poll(() => missingPresetRequested).toBe(true)
		await expect(page.locator('.error')).toContainText('Cannot load preset chests/missing in 26.3')
		await expectPresetParam(page, null)
		await expectSourceJson(page, {})

		await page.locator('.error-dismiss').click()
		await expect(page.locator('.error')).toHaveCount(0)
		await editType(page, 'minecraft:chest')
	})
})

test.describe('Versions', () => {
	test('switches generator versions', async ({ page }) => {
		await openGenerator(page, '/loot-table/?version=26.3')
		await expect(rootNode(page, 'Modifier')).toBeVisible()

		await selectVersion(page, '26.2')

		await expect(rootNode(page, 'Functions')).toBeVisible()
		await expect(page).toHaveURL(/[?&]version=26\.2/)
		await expect(page.locator('.file-view.node-root')).toBeVisible()
		expect(await page.evaluate(() => localStorage.getItem('schema_version'))).toBe('26.2')
	})
})

test.describe('Projects', () => {
	test('opens and edits a JSON file in a project with a PNG icon', async ({ page }) => {
		await openGenerator(page)
		const panel = await openProjectPanel(page)
		const projectMenu = page.locator('.project-controls > .btn-menu').nth(1)
		await projectMenu.locator('.btn').first().click()
		await projectMenu.locator('.btn-group .btn', { hasText: 'New project' }).click()
		const modal = page.locator('.modal.project-creation')
		const archive = new ZipWriter(new Uint8ArrayWriter(), { level: 0, useWebWorkers: false })
		await archive.add('pack.png', new Uint8ArrayReader(Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBo0AAAAASUVORK5CYII=',
			'base64',
		)))
		await archive.add('data/test/loot_table/with_icon.json', new TextReader('{"type":"minecraft:chest"}'))
		await modal.locator('input[type="file"]').setInputFiles({
			name: 'pack with icon.zip',
			mimeType: 'application/zip',
			buffer: Buffer.from(await archive.close()),
		})
		await modal.locator('.btn', { hasText: 'Create!' }).click()
		await expect(modal).toBeHidden()

		await expect(panel.locator('.entry', { hasText: 'pack.png' })).toBeVisible()
		await panel.locator('.entry', { hasText: 'with_icon.json' }).click()
		await expect(page.locator('.file-view.node-root')).toBeVisible()
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await editType(page, 'minecraft:entity')
	})

	test('creates, switches, saves to, and deletes projects', async ({ page }) => {
		await openGenerator(page)
		await editType(page, 'minecraft:chest')

		await page.locator('.action-project').click()
		const projectPanel = page.locator('.popup-project')
		await expect(projectPanel).toHaveClass(/shown/)
		const switcher = page.locator('.project-controls .btn[aria-label="Switch project"]')
		await expect(switcher).toContainText('Drafts')
		await expect(projectPanel.locator('.project-files')).toContainText('No files')

		const projectMenu = page.locator('.project-controls > .btn-menu').nth(1)
		await projectMenu.locator('.btn').first().click()
		await projectMenu.locator('.btn-group .btn', { hasText: 'New project' }).click()
		const creationModal = page.locator('.modal.project-creation')
		await expect(creationModal).toBeVisible()

		const nameInput = creationModal.getByPlaceholder('Project name')
		await nameInput.fill('Test Project')
		await nameInput.blur()
		const namespaceInput = creationModal.getByPlaceholder('Default namespace')
		await namespaceInput.fill('test')
		await namespaceInput.blur()
		await creationModal.locator('.btn', { hasText: 'Create!' }).click()
		await expect(creationModal).toBeHidden()
		await expect(switcher).toContainText('Test Project')
		await expect(projectPanel.locator('.project-files')).toContainText('No files')

		await openGenerator(page, page.url())
		await saveCurrentAs(page, 'my_loot')

		const fileEntry = projectPanel.locator('.entry', { hasText: 'my_loot.json' })
		await expect(fileEntry).toHaveClass(/active/)

		await switcher.click()
		await page.locator('.btn-group .btn', { hasText: /^Drafts$/ }).click()
		await expect(switcher).toContainText('Drafts')
		await expect(projectPanel.locator('.project-files')).toContainText('No files')

		await switcher.click()
		await page.locator('.btn-group .btn', { hasText: /^Test Project$/ }).click()
		await expect(switcher).toContainText('Test Project')
		await expect(fileEntry).toBeVisible()
		await fileEntry.click()
		await expect(fileEntry).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })

		await projectMenu.locator('.btn').first().click()
		await projectMenu.locator('.btn-group .btn', { hasText: 'Delete project' }).click()
		const deleteModal = page.locator('.modal.file-modal')
		await expect(deleteModal).toContainText('You are about to delete Test Project')
		await deleteModal.locator('.button-group .btn', { hasText: 'Delete project' }).click()
		await expect(deleteModal).toBeHidden()
		await expect(switcher).toContainText('Drafts')

		await switcher.click()
		await expect(page.locator('.btn-group .btn', { hasText: /^Test Project$/ })).toHaveCount(0)
	})

	test('switches between project files with separate content and undo histories', async ({ page }) => {
		await openGenerator(page)
		const panel = await createProject(page, 'File Switch Project', 'test')

		await editType(page, 'minecraft:chest')
		await saveCurrentAs(page, 'first_loot')
		const firstFile = panel.locator('.entry', { hasText: 'first_loot.json' })
		await expect(firstFile).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })

		await editType(page, 'minecraft:entity')
		const tree = await panel.locator('.project-files > .tree-view').elementHandle()
		await saveCurrentAs(page, 'second_loot')
		const secondFile = panel.locator('.entry', { hasText: 'second_loot.json' })
		await expect(secondFile).toHaveClass(/active/)
		await expect(firstFile).not.toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:entity' })
		expect(await tree.evaluate(node => node.isConnected)).toBe(true)
		await tree.dispose()
		await editType(page, 'minecraft:fishing')

		await firstFile.click()
		await expect(firstFile).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:entity' })

		const more = page.locator('.generator-controls .btn[aria-label="More"]')
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, { type: 'minecraft:entity' })

		await secondFile.click()
		await expect(secondFile).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:fishing' })
		await chooseMenuAction(more, 'Undo')
		await expectSourceJson(page, { type: 'minecraft:entity' })
		await chooseMenuAction(more, 'Redo')
		await expectSourceJson(page, { type: 'minecraft:fishing' })
	})

	test('selects the saved project file when saving a preset', async ({ page }) => {
		const preset = 'entities/zombie'
		const presetObject = fixturePresets.loot_table[preset]
		await openGenerator(page, `/loot-table/?version=26.3&preset=${preset}`)
		await expectSourceJson(page, presetObject)
		const panel = await createProject(page, 'Saved Preset Project', 'test')

		await saveCurrentAs(page, 'saved_preset')
		await expect(panel.locator('.entry', { hasText: 'saved_preset.json' })).toHaveClass(/active/)
		await expectPresetParam(page, null)
		await expectSourceJson(page, presetObject)
	})

	test('deletes the active project file and falls back to the unsaved draft', async ({ page }) => {
		await openGenerator(page)
		const panel = await createProject(page, 'Delete File Project', 'test')

		await editType(page, 'minecraft:chest')
		await saveCurrentAs(page, 'doomed_loot')
		const fileEntry = panel.locator('.entry', { hasText: 'doomed_loot.json' })
		await expect(fileEntry).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await editType(page, 'minecraft:entity')

		await fileEntry.click({ button: 'right' })
		const entryMenu = fileEntry.locator('.entry-menu')
		await expect(entryMenu).toBeVisible()
		await entryMenu.locator('.action', { hasText: 'Delete file' }).click()

		await expect(panel.locator('.entry', { hasText: 'doomed_loot.json' })).toHaveCount(0)
		await expect(panel.locator('.entry.active')).toHaveCount(0)
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await expect(rootNode(page, 'Type').locator('input.long-input')).toHaveValue('minecraft:chest')
		await expect(page.locator('.error')).toHaveCount(0)
	})

	test('deletes the active project and falls back to the unsaved draft', async ({ page }) => {
		await openGenerator(page)
		const panel = await createProject(page, 'Delete Project', 'test')

		await editType(page, 'minecraft:chest')
		await saveCurrentAs(page, 'active_loot')
		const fileEntry = panel.locator('.entry', { hasText: 'active_loot.json' })
		await expect(fileEntry).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await editType(page, 'minecraft:entity')

		const projectMenu = page.locator('.project-controls > .btn-menu').nth(1)
		await projectMenu.locator('.btn').first().click()
		await projectMenu.locator('.btn-group .btn', { hasText: 'Delete project' }).click()
		const deleteModal = page.locator('.modal.file-modal')
		await expect(deleteModal).toContainText('You are about to delete Delete Project')
		await deleteModal.locator('.button-group .btn', { hasText: 'Delete project' }).click()
		await expect(deleteModal).toBeHidden()
		await expect(page.locator('.project-controls .btn[aria-label="Switch project"]')).toContainText('Drafts')
		await expect(panel.locator('.entry.active')).toHaveCount(0)
		await expect(panel.locator('.project-files')).toContainText('No files')
		await expectSourceJson(page, { type: 'minecraft:chest' })
		await expect(rootNode(page, 'Type').locator('input.long-input')).toHaveValue('minecraft:chest')
		await expect(page.locator('.error')).toHaveCount(0)

		await editType(page, 'minecraft:fishing')
	})

	test('switches project files across generators from the project panel', async ({ page }) => {
		await openGenerator(page)
		const panel = await createProject(page, 'Cross Generator Project', 'test')

		await editType(page, 'minecraft:chest')
		await saveCurrentAs(page, 'loot_file')
		const lootFile = panel.locator('.entry', { hasText: 'loot_file.json' })
		await expect(lootFile).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })

		await switchGenerator(page, 'recipe', 'Recipe', /\/recipe\/$/)
		const recipeObject = fixturePresets.recipe['oak_planks']
		const recipeSource = page.locator('.popup-source textarea.source')
		await recipeSource.fill(JSON.stringify(recipeObject, null, 2))
		await recipeSource.blur()
		await expectSourceJson(page, recipeObject)
		await expect(page.locator('.file-view.node-root').getByText('Ingredients', { exact: true })).toBeVisible()
		await saveCurrentAs(page, 'recipe_file')
		const recipeFile = panel.locator('.entry', { hasText: 'recipe_file.json' })
		await expect(recipeFile).toHaveClass(/active/)
		await expectSourceJson(page, recipeObject)

		await lootFile.click()
		await expect(page).toHaveURL(/\/loot-table\/$/)
		await expect(page).toHaveTitle(/^Loot Table Generator/)
		await expect(lootFile).toHaveClass(/active/)
		await expect(recipeFile).not.toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })

		await recipeFile.click()
		await expect(page).toHaveURL(/\/recipe\/$/)
		await expect(page).toHaveTitle(/^Recipe Generator/)
		await expect(recipeFile).toHaveClass(/active/)
		await expect(lootFile).not.toHaveClass(/active/)
		await expectSourceJson(page, recipeObject)
	})

	test('starts a new empty draft without changing the active project file', async ({ page }) => {
		await openGenerator(page)
		const panel = await createProject(page, 'New File Project', 'test')

		await editType(page, 'minecraft:chest')
		await saveCurrentAs(page, 'kept_loot')
		const fileEntry = panel.locator('.entry', { hasText: 'kept_loot.json' })
		await expect(fileEntry).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })

		const more = page.locator('.generator-controls .btn[aria-label="More"]')
		await chooseMenuAction(more, 'New empty file')
		await expect(panel.locator('.entry.active')).toHaveCount(0)
		await expectSourceJson(page, {})
		await expect(page.locator('.error')).toHaveCount(0)

		await fileEntry.click()
		await expect(fileEntry).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })
	})

	test('clears the active project file when switching generators', async ({ page }) => {
		await openGenerator(page)
		const panel = await createProject(page, 'Generator Switch Project', 'test')

		await editType(page, 'minecraft:chest')
		await saveCurrentAs(page, 'loot_file')
		const fileEntry = panel.locator('.entry', { hasText: 'loot_file.json' })
		await expect(fileEntry).toHaveClass(/active/)

		await switchGenerator(page, 'recipe', 'Recipe', /\/recipe\/$/)
		await expect(panel.locator('.entry.active')).toHaveCount(0)
		await expect(page.locator('.error')).toHaveCount(0)

		await switchGenerator(page, 'loot', 'Loot Table', /\/loot-table\/$/)
		await expect(panel.locator('.entry.active')).toHaveCount(0)
		await fileEntry.click()
		await expect(fileEntry).toHaveClass(/active/)
		await expectSourceJson(page, { type: 'minecraft:chest' })
	})
})

test.describe('Sharing', () => {
	test('creates and loads shared snippets', async ({ page }) => {
		let postedBody: Record<string, unknown> | undefined
		await page.route(/^https:\/\/snippets\.misode\.workers\.dev\//, async route => {
			const request = route.request()
			if (request.method() === 'POST') {
				postedBody = request.postDataJSON()
				await route.fulfill({
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify({ id: 'mocked-id' }),
				})
			} else {
				await route.abort()
			}
		})

		await openGenerator(page)
		await page.locator('.action-share').click()
		const sharePopup = page.locator('.popup-share.shown')
		await expect(sharePopup).toBeVisible()
		const origin = new URL(page.url()).origin
		await expect(sharePopup.locator('input')).toHaveValue(
			`${origin}/loot-table/?share=mocked-id`,
		)

		expect(postedBody).toBeDefined()
		expect(postedBody?.type).toBe('loot_table')
		expect(postedBody?.version).toBe('26.3')
		expect(typeof postedBody?.show_preview).toBe('boolean')
		const sharedText = lz.decompressFromBase64(postedBody?.data as string) ?? 'null'
		expect(JSON.parse(sharedText)).toEqual(JSON.parse(await page.locator('.popup-source textarea.source').inputValue()))
	})

	test('loads shared snippet content from the share URL', async ({ page }) => {
		const sharedObject = {
			type: 'minecraft:chest',
			pools: [],
		}
		await page.route(/^https:\/\/snippets\.misode\.workers\.dev\//, route => {
			return route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({
					id: 'shared-id',
					type: 'loot_table',
					version: '26.3',
					show_preview: false,
					data: lz.compressToBase64(JSON.stringify(sharedObject)),
				}),
			})
		})

		await openGenerator(page, '/loot-table/?share=shared-id')
		await expectSourceJson(page, sharedObject)
		await expect(rootNode(page, 'Type').locator('input.long-input')).toHaveValue('minecraft:chest')
	})

	test('switches versions when loading a shared snippet from another version', async ({ page }) => {
		const sharedObject = {
			type: 'minecraft:entity',
			pools: [],
		}
		await page.route(/^https:\/\/snippets\.misode\.workers\.dev\//, route => {
			return route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({
					id: 'old-version-id',
					type: 'loot_table',
					version: '26.2',
					show_preview: false,
					data: lz.compressToBase64(JSON.stringify(sharedObject)),
				}),
			})
		})

		await openGenerator(page, '/loot-table/?version=26.3&share=old-version-id')
		await expectSourceJson(page, sharedObject)
		await expect(page.locator('.version-switcher .btn[aria-label="Switch version"]')).toContainText('26.2')
		await expect(page).toHaveURL(/[?&]version=26\.2/)
	})

	test('opens a shared snippet in the generator matching its type', async ({ page }) => {
		const sharedObject = fixturePresets.recipe['oak_planks']
		await page.route(/^https:\/\/snippets\.misode\.workers\.dev\//, route => {
			return route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({
					id: 'recipe-share-id',
					type: 'recipe',
					version: '26.3',
					show_preview: false,
					data: lz.compressToBase64(JSON.stringify(sharedObject)),
				}),
			})
		})

		await openGenerator(page, '/loot-table/?version=26.3&share=recipe-share-id')
		await expect(page).toHaveURL(/\/recipe\/\?.*share=recipe-share-id/)
		await expectSourceJson(page, sharedObject)
	})

	test('clears the share parameter after editing a shared snippet', async ({ page }) => {
		const sharedObject = { type: 'minecraft:chest' }
		await page.route(/^https:\/\/snippets\.misode\.workers\.dev\//, route => {
			return route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({
					id: 'edit-id',
					type: 'loot_table',
					version: '26.3',
					show_preview: false,
					data: lz.compressToBase64(JSON.stringify(sharedObject)),
				}),
			})
		})

		await openGenerator(page, '/loot-table/?version=26.3&share=edit-id')
		await expectSourceJson(page, sharedObject)
		await editType(page, 'minecraft:entity')
		await expect.poll(() => new URL(page.url()).searchParams.get('share')).toBeNull()
		await expectSourceJson(page, { type: 'minecraft:entity' })
	})

	test('reports an error when a shared snippet cannot be loaded', async ({ page }) => {
		await page.route(/^https:\/\/snippets\.misode\.workers\.dev\//, route => {
			return route.fulfill({
				status: 404,
				contentType: 'text/plain',
				body: 'Not found',
			})
		})

		await page.goto('/loot-table/?version=26.3&share=missing-id')
		await expect(page.locator('.error')).toContainText('Error loading shared content: Not found')
	})

	test('reports an error when creating a share link fails', async ({ page }) => {
		await page.route(/^https:\/\/snippets\.misode\.workers\.dev\//, route => {
			return route.fulfill({
				status: 500,
				contentType: 'text/plain',
				body: 'Server error',
			})
		})

		await openGenerator(page)
		await page.locator('.action-share').click()
		await expect(page.locator('.error')).toContainText('Error creating share link: Server error')
		await expect(page.locator('.popup-share.shown')).toHaveCount(0)
	})
})
