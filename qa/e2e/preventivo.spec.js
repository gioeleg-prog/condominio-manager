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
  // Quando si paga: quante spese e di quanto, con le cifre che si ritoccano e il totale che segue.
  const luce = page.locator('[data-prev-riga="o|luce_comuni|*"]'), quante = () => page.evaluate(() => { const c = componiPreventivo(_prev.anno, _prev.b); return singoleSpese(c.anno, c.righe.find((r) => r.k === 'o|luce_comuni|*')).map((s) => s.importo); });
  await luce.locator('[data-pv="cadenza"]').selectOption('m1');
  await expect(luce.locator('.pv-volte')).toContainText('12 spese da');
  await luce.locator('[data-pv-ognuna]').fill('50');
  await expect(luce.locator('[data-pv-ognuna]')).toBeFocused();
  await expect(luce.locator('[data-pv="importo"]')).toHaveValue('600');
  await luce.locator('.pv-date summary').click();
  await luce.locator('[data-pv-singola="0"]').fill('80');
  await expect(luce.locator('[data-pv-singola="0"]')).toBeFocused();
  await luce.locator('[data-pv-singola="1"]').fill('0');
  await expect(luce.locator('[data-pv="importo"]')).toHaveValue('580');
  await expect(luce.locator('.pv-volte')).toContainText('11 spese');
  expect(await quante()).toEqual([80, 0, ...Array(10).fill(50)]);
  if (process.env.FOTO2) { await luce.screenshot({ path: process.env.FOTO2 }); await page.setViewportSize({ width: 390, height: 844 }); await luce.screenshot({ path: process.env.FOTO2.replace('.png', '-tel.png') }); await page.setViewportSize({ width: 1280, height: 800 }); }
  await page.locator('#pv-salva').click();
  await expect(page.locator('body')).toContainText('Bozza salvata');
  await page.evaluate(() => { _prev = null; render(); });
  await expect(luce.locator('[data-pv="importo"]')).toHaveValue('580');
  expect(await quante()).toEqual([80, 0, ...Array(10).fill(50)]);
  await luce.locator('.pv-date summary').click();
  await luce.locator('[data-pv-ridividi]').click();
  await expect(luce.locator('.pv-volte')).toContainText('12 spese da');
  await expect(luce.locator('[data-pv-ridividi]')).toHaveCount(0);
  await page.locator('#pv-azzera').click();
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

test('Conferma da due dispositivi, o senza linea: le spese non si creano due volte', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const problemi = sorveglia(page);
  const titolo = 'Grondaie di prova ' + Date.now();
  const apri = async (p) => {
    await vaiA(p, 'bilancio');
    await p.locator('#btn-prepara-preventivo').click();
    await expect(p.locator('#pv-base')).toBeVisible();
    await p.locator('#pv-anno').selectOption(String(new Date().getFullYear() + 1));
    await expect(p.locator('#pv-base')).toBeVisible();
  };
  const crea = (p) => p.getByRole('dialog').getByRole('button', { name: 'Crea le spese', exact: true });
  const quante = (p) => p.evaluate((t) => state.spese.filter((s) => s.titolo === t).length, titolo);
  await accedi(page, 'admin1@qa.test');
  await apri(page);
  await page.locator('[data-pv-aggiungi="straordinaria"]').click();
  const riga = page.locator('[data-prev-riga]').filter({ has: page.locator('[data-pv="titolo"]') }).last();
  await riga.locator('[data-pv="titolo"]').fill(titolo);
  await riga.locator('[data-pv="importo"]').fill('300');
  await page.locator('#pv-salva').click();
  await expect(page.locator('body')).toContainText('Bozza salvata');

  // La linea cade mentre la finestra di conferma è aperta: non nasce nulla.
  await page.locator('#pv-conferma').click();
  await expect(crea(page)).toBeVisible();
  await page.context().setOffline(true);
  await crea(page).click();
  await expect(page.locator('body')).toContainText('non creo nulla', { timeout: 30_000 });
  expect(await quante(page)).toBe(0);
  await page.context().setOffline(false);
  await page.reload();
  await apri(page);

  // Finestra aperta qui, intanto conferma un altro dispositivo.
  await page.locator('#pv-conferma').click();
  await expect(crea(page)).toBeVisible();
  const contesto = await browser.newContext();
  const altro = await contesto.newPage();
  await accedi(altro, 'admin1@qa.test');
  await apri(altro);
  await altro.locator('#pv-conferma').click();
  await crea(altro).click();
  await expect(altro.locator('body')).toContainText('confermato: create');
  await expect.poll(() => altro.evaluate(() => salvataggiInCorso())).toBe(0);
  await crea(page).click();
  await expect(page.locator('body')).toContainText('Nel frattempo');
  expect(await quante(page)).toBe(0);

  // Anche se i due controlli passassero insieme, il numero è lo stesso e il server ne accetta una sola.
  const spesa = await altro.evaluate((t) => state.spese.find((s) => s.titolo === t), titolo);
  // (Identica e dello stesso account risulta già salvata; se è diversa il server la rifiuta e non la sovrascrive.)
  expect(await page.evaluate((s) => fbSaveKey('cm_spese', [...state.spese, { ...s, preventivo: '999' }]), spesa)).toBe(false);
  await altro.reload();
  await expect.poll(() => quante(altro)).toBe(1);
  expect(await altro.evaluate((t) => state.spese.find((s) => s.titolo === t).preventivo, titolo)).toBe('300');
  await contesto.close();
  expect(problemi).toEqual([]);
});
