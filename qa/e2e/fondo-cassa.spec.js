// Fondo cassa minimo: dalle Impostazioni all'avviso e al piano rate, con le regole vere. Dati inventati.
const { test, expect } = require('@playwright/test');
const { PROJECT } = require('../seed');   // imposta anche gli indirizzi degli emulatori
const { adminDb } = require('../../scripts/lib/firebase-admin');
const { sorveglia, accedi, vaiA } = require('./aiuti');

const doc = adminDb(PROJECT).doc('buildings/1/impostazioni/cassa');
test.afterEach(async () => { await doc.delete(); }); // gli altri test partono senza fondo

test('l\'amministratore lo imposta, l\'avviso compare a tutti e il piano rate lo tiene in cassa', async ({ page, browser }) => {
  const problemi = sorveglia(page);
  await accedi(page, 'admin1@qa.test');
  await expect(page.locator('.avviso-fondo')).toHaveCount(0);
  const cassa = await page.evaluate(() => getSaldoStimatoInizioAnno(new Date().getFullYear() + 1).stimato);
  const minimo = Math.max(0, Math.ceil(cassa)) + 300;
  await vaiA(page, 'impostazioni');
  await page.locator('#fondo-minimo').fill('-5');
  await page.locator('#fondo-salva').click();
  await expect(page.locator('#fondo-err')).toBeVisible();
  await page.locator('#fondo-minimo').fill(String(minimo));
  await page.locator('#fondo-salva').click();
  await expect.poll(async () => (await doc.get()).data()?.minimo).toBe(minimo);
  await page.reload();
  await vaiA(page, 'impostazioni');
  await expect(page.locator('#fondo-minimo')).toHaveValue(String(minimo));

  const piano = await page.evaluate(() => {
    const anno = new Date().getFullYear() + 1, p = calcolaPianoRate(anno);
    setState({ page: 'entrate', filterAnno: anno, filterAnni: [anno] });
    return { fondo: p.fondo, perFondo: p.perFondo, prima: p.rate[0].importoTotale };
  });
  expect(piano.fondo).toBe(minimo);
  expect(piano.prima).toBeGreaterThanOrEqual(piano.perFondo);
  await expect(page.locator('.alert', { hasText: 'al fondo cassa minimo di' })).toBeVisible();

  const tel = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const altra = await tel.newPage();
  await accedi(altra, 'member1@qa.test');
  // Un condomino vede l'avviso, non le impostazioni; sul telefono i riquadri in fondo compaiono scorrendo.
  await altra.evaluate(() => setState({ filterAnno: new Date().getFullYear(), page: 'dashboard' }));
  await altra.locator('.avviso-fondo').scrollIntoViewIfNeeded();
  await expect(altra.locator('.avviso-fondo')).toContainText('fondo cassa', { ignoreCase: true });
  await altra.screenshot({ path: test.info().outputPath('telefono.png') });
  await altra.locator('.dash > :last-child').scrollIntoViewIfNeeded();
  await expect(altra.locator('.dash > :last-child')).toBeInViewport();
  expect(await altra.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await tel.close();
  expect(problemi).toEqual([]);
});
