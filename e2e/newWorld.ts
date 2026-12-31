import { expect, type Page } from '@playwright/test'

export async function startNewWorld(page: Page) {
  const current = page.url()
  await page.getByRole('button', { name: 'Новый мир', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Создать новый мир?' })
  await expect(dialog).toHaveAccessibleDescription(/Текущий мир будет сброшен.*новый мир/)
  await expect(page).toHaveURL(current)
  await dialog.getByRole('button', { name: 'Создать мир', exact: true }).click()
  await expect(dialog).toBeHidden()
}
