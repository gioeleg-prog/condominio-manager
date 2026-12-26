// Preventivo guidato nel browser: bozza riservata, straordinaria a mano, PDF, conferma, e cosa vede un condomino.
const { test, expect } = require('@playwright/test');
const { sorveglia, accedi, vaiA, axe } = require('./aiuti');

test('Prepara preventivo: bozza salvata, PDF, conferma e spese visibili solo dopo', async ({ page, browser }) => {
  const problemi = sorveglia(page);
  const titolo = 'Terrazzo di prova ' + Date.now();
  await accedi(page, 'admin1@qa.test');
  const anno = await page.evaluate(() => new Date().getFullYear() + 1);
  await vaiA(page, 'bilancio');
  await page.locator('#btn-prepara-preventivo').click();
  await expect(page.locator('#pv-base')).toBeVisible();
  await page.locator('#pv-anno').selectOption(String(anno));
  await expect(page.locator('#pv-base')).toBeVisible();
  // Una riga per categoria: due spese della luce con nomi diversi stanno insieme, si dividono e si riuniscono.
  await page.evaluate(() => {
    const luce = state.spese.find((s) => s.categoria === 'luce_comuni' && annoDi(s.data) === _prev.b.annoBase);
    state.spese = [...state.spese, { ...luce, id: 'prova-enel', titolo: 'Enel' }]; render();
  });
  const totale = page.locator('#pv-riepilogo .pv-val').first(), prima0 = await totale.textContent();
  await expect(page.locator('.pv-unite').first()).toContainText('Enel');
  if (process.env.FOTO) await page.screenshot({ path: process.env.FOTO, fullPage: true });
  await page.locator('[data-pv-dividi="o|luce_comuni|*"]').click();
  await expect(totale).toHaveText(prima0);
  await page.locator('[data-pv-unisci="o|luce_comuni|*"]').click();
  await expect(page.locator('[data-pv-dividi="o|luce_comuni|*"]')).toBeVisible();
  await page.evaluate(() => { state.spese = state.spese.filter((s) => s.id !== 'prova-enel'); render(); });
  await page.locator('[data-pv-aggiungi="straordinaria"]').click();
  await page.locator('#pv-conferma').click();
  await expect(page.locator('body')).toContainText('Completa titolo e importo');
  const riga = page.locator('[data-prev-riga]').filter({ has: page.locator('[data-pv="titolo"]') }).last();
  await riga.locator('[data-pv="titolo"]').fill(titolo);
  const straordinarie = () => page.evaluate(() => componiPreventivo(_prev.anno, _prev.b).totStr);
  const prima = await straordinarie();
  await riga.locator('[data-pv="importo"]').fill('1200');
  await expect(riga.locator('[data-pv="importo"]')).toBeFocused();
  expect(await straordinarie()).toBe(prima + 1200);
  await expect(page.locator('#pv-riepilogo')).toContainText('Straordinarie' + await page.evaluate((n) => fmt(n), prima + 1200));
  expect(await axe(page)).toEqual([]);
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.locator('#pv-pdf').click()]);
  expect(pdf.suggestedFilename()).toContain('Bozza-preventivo_' + anno);

  // Salvata davvero (il PDF la salva), ma un condomino non vede ancora nulla.
  await page.reload();
  await vaiA(page, 'bilancio');
  await page.locator('#btn-prepara-preventivo').click();
  await expect(page.locator('#pv-base')).toBeVisible();
  await page.locator('#pv-anno').selectOption(String(anno));
  await expect(page.locator('[data-pv="titolo"]').last()).toHaveValue(titolo);
  const contesto = await browser.newContext();
  const altro = await contesto.newPage();
  await accedi(altro, 'member1@qa.test');
  expect(await altro.evaluate((t) => state.spese.some((s) => s.titolo === t), titolo)).toBe(false);
  await vaiA(altro, 'bilancio');
  await expect(altro.locator('#btn-prepara-preventivo')).toHaveCount(0);

  await page.locator('#pv-conferma').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Crea le spese', exact: true }).click();
  await expect(page.locator('.alert-success')).toContainText('Confermato il');
  await expect.poll(() => page.evaluate(() => salvataggiInCorso())).toBe(0);
  await altro.reload();
  await expect.poll(() => altro.evaluate((t) => state.spese.filter((s) => s.titolo === t).map((s) => s.preventivo).join(), titolo)).toBe('1200');
  await contesto.close();

  // Una seconda conferma non raddoppia.
  await page.locator('#pv-conferma').click();
  await expect(page.locator('body')).toContainText('niente da creare');
  expect(problemi).toEqual([]);
});
