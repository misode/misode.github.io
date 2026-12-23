import { expect, test } from '@playwright/test'

test('home page shows generators', async ({ page }) => {
	await page.goto('/')

	await expect(page).toHaveTitle(/^Misode's Generators/)
	await expect(page.getByPlaceholder('Search generators')).toBeVisible()
	await expect(page.getByRole('link', { name: /Loot Table/ })).toBeVisible()
})

test('searching filters the generator list', async ({ page }) => {
	await page.goto('/')

	await page.getByPlaceholder('Search generators').fill('loot table')

	await expect(page.getByRole('link', { name: /Loot Table/ })).toBeVisible()
	await expect(page.getByRole('link', { name: /Advancement/ })).toHaveCount(0)
})

test('can open a generator', async ({ page }) => {
	await page.goto('/')

	await page.getByRole('link', { name: /Loot Table/ }).click()

	await expect(page).toHaveURL(/\/loot-table\/?$/)
	await expect(page).toHaveTitle(/Loot Table Generator/)
})
