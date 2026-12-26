// Scadenze del condominio nel browser: dall'aggiunta alla chiusura, e cosa vede un condomino.
const { test, expect } = require('@playwright/test');
const { sorveglia, accedi, vaiA, axe } = require('./aiuti');

test('Scadenze: l\'amministratore ne aggiunge una che si ripete e la segna come fatta; il condomino la vede soltanto', async ({ page, browser }) => {
  const problemi = sorveglia(page);
  const titolo = 'Polizza fabbricato ' + Date.now();
  await accedi(page, 'admin1@qa.test');
  await vaiA(page, 'vita');
  await page.locator('[data-vita-tab="scadenze"]').click();
  await page.locator('#btn-nuova-scadenza').click();
  await page.locator('#btn-save-scadenza').click();
  await expect(page.locator('#sc-err')).toContainText('titolo');
  await page.locator('#sc-titolo').fill(titolo);
  await page.locator('#sc-data').fill('2026-01-31');
  await page.locator('#sc-ripeti').selectOption('12');
  expect(await axe(page)).toEqual([]);
  await page.locator('#btn-save-scadenza').click();
  const scheda = page.locator('[data-scadenza]', { hasText: titolo });
  await expect(scheda).toContainText('Scaduta da');
  await scheda.locator('[data-fatta-scadenza]').click();
  await expect(page.locator('#sf-prossima')).toHaveValue(/^20\d\d-01-31$/);
  await page.locator('#btn-conferma-fatta').click();
  await expect(scheda).not.toContainText('Scaduta da');
  await expect(scheda).toContainText('Fatta (scadenza del 31/01/2026)');
  await expect.poll(() => page.evaluate(() => salvataggiInCorso())).toBe(0);
  expect(problemi).toEqual([]);

  // Salvata davvero: un condomino la trova con un altro accesso, senza pulsanti per cambiarla.
  const contesto = await browser.newContext();
  const altro = await contesto.newPage();
  await accedi(altro, 'member1@qa.test');
  await expect(altro.locator('#dash-scadenze')).toBeVisible();
  await vaiA(altro, 'vita');
  await altro.locator('[data-vita-tab="scadenze"]').click();
  await expect(altro.locator('[data-scadenza]', { hasText: titolo })).toBeVisible();
  await expect(altro.locator('#btn-nuova-scadenza, [data-fatta-scadenza], [data-edit-scadenza], [data-del-scadenza]')).toHaveCount(0);
  await contesto.close();
});
