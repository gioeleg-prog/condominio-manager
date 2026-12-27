// Archivio Documenti nel browser, con regole e file veri degli emulatori: riservato, condiviso, nuova versione.
const { test, expect } = require('@playwright/test');
const { sorveglia, accedi, vaiA, axe } = require('./aiuti');

const pdf = (nome) => ({ name: nome, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 ' + nome) });
const fermo = (page) => expect.poll(() => page.evaluate(() => salvataggiInCorso())).toBe(0);
// Come farebbe un condomino che conosce il percorso del file: 'aperto' oppure il codice dell'errore.
const prova = (page, percorso) => page.evaluate(async (p) => {
  const { storage, ref, getBytes } = window._fb;
  try { await getBytes(ref(storage, p)); return 'aperto'; } catch (e) { return e.code; }
}, percorso);

test('Documenti: nasce riservato, si mostra a tutti, si aggiorna e torna riservato, scheda e file', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const problemi = sorveglia(page);
  const titolo = 'Polizza globale ' + Date.now();
  await accedi(page, 'admin1@qa.test');
  await vaiA(page, 'documenti');
  await page.locator('#btn-nuovo-documento').click();
  await page.locator('#file-input').setInputFiles(pdf('polizza-2026.pdf'));
  await expect(page.locator('#allegati-pending')).toContainText('polizza-2026.pdf');
  await page.locator('#doc-titolo').fill(titolo);
  await page.locator('#doc-categoria').selectOption('assicurazione');
  await page.locator('#doc-data').fill('2026-01-01');
  await page.locator('#doc-fine').fill('2030-12-31');
  await expect(page.locator('#doc-vede-admin')).toBeChecked();
  expect(await axe(page)).toEqual([]);
  if (process.env.FOTO) await page.locator('.modal').screenshot({ path: process.env.FOTO + '-scheda.png' });
  await page.locator('#btn-save-documento').click();

  // Propone la scadenza, avvisando che la vedono tutti.
  await page.getByRole('dialog').getByRole('button', { name: 'Apri la scadenza' }).click();
  await expect(page.locator('#sc-riservato')).toBeVisible();
  await expect(page.locator('#sc-data')).toHaveValue('2030-12-31');
  await page.locator('#sc-titolo').fill('Rinnovo assicurazione ' + titolo.slice(-6));
  await page.locator('#btn-save-scadenza').click();
  await fermo(page);
  await vaiA(page, 'documenti');
  const scheda = page.locator('[data-documento]', { hasText: titolo });
  await expect(scheda).toContainText('Solo amministratori');
  expect(await axe(page)).toEqual([]);
  if (process.env.FOTO) await page.screenshot({ path: process.env.FOTO + '-pagina.png' });
  await scheda.locator('[data-view-allegato]').first().click();
  await expect(page.locator('#viewer-overlay iframe')).toBeVisible();
  await page.locator('#viewer-close').click();
  const percorsi = () => page.evaluate((t) => state.documenti.find((d) => d.titolo === t).allegati.map((a) => a.storagePath), titolo);
  const [primo] = await percorsi();

  // Un condomino e un editor non vedono né la scheda né il file.
  const altri = [];
  for (const chi of ['member1@qa.test', 'editor1@qa.test']) {
    const p = await (await browser.newContext()).newPage();
    await accedi(p, chi);
    altri.push(p);
    await vaiA(p, 'documenti');
    await expect(p.locator('[data-documento]', { hasText: titolo })).toHaveCount(0);
    await expect(p.locator('#btn-nuovo-documento')).toHaveCount(0);
    expect(await prova(p, primo)).toBe('storage/unauthorized');
  }

  // Mostrato a tutti, con una nuova versione: si aprono entrambe.
  await scheda.locator('[data-edit-documento]').click();
  await page.locator('#doc-vede-tutti').check();
  await page.locator('#btn-save-documento').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mostra a tutti' }).click();
  await expect(scheda).toContainText('Tutto il condominio');
  await fermo(page);
  await scheda.locator('[data-versione-documento]').click();
  await page.locator('#file-input').setInputFiles(pdf('polizza-2027.pdf'));
  await expect(page.locator('#allegati-pending')).toContainText('polizza-2027.pdf');
  await page.locator('#doc-data').fill('2026-12-20');
  await page.locator('#btn-save-documento').click();
  await expect(scheda).toContainText('Versioni precedenti (1)');
  await expect(scheda).toContainText('polizza-2027.pdf');
  await fermo(page);
  const tutti = await percorsi();
  expect(tutti).toHaveLength(2);
  const [condomino] = altri;
  for (const p of tutti) await expect.poll(() => prova(condomino, p), { timeout: 15_000 }).toBe('aperto'); // lo apre il server
  await condomino.reload();
  await vaiA(condomino, 'documenti');
  const vista = condomino.locator('[data-documento]', { hasText: titolo });
  await expect(vista).toContainText('polizza-2027.pdf');
  await expect(vista.locator('[data-edit-documento], [data-del-documento], [data-versione-documento], [data-del-allegato]')).toHaveCount(0);

  // Di nuovo riservato: il condomino non apre più nemmeno i file di cui conosce il percorso.
  await scheda.locator('[data-edit-documento]').click();
  await page.locator('#doc-vede-admin').check();
  await page.locator('#btn-save-documento').click();
  await expect(scheda).toContainText('Solo amministratori');
  await fermo(page);
  for (const p of tutti) await expect.poll(() => prova(condomino, p), { timeout: 15_000 }).toBe('storage/unauthorized');
  await page.waitForTimeout(3000); // il server ha finito: resta chiuso
  for (const p of tutti) expect(await prova(condomino, p)).toBe('storage/unauthorized');

  // Ricerca, poi eliminazione della scheda e dei file.
  await page.locator('#doc-q').fill('non esiste');
  await expect(page.locator('.empty')).toContainText('Nessun documento con questi filtri');
  await page.locator('#doc-q').fill(titolo);
  await expect(page.locator('#doc-q')).toBeFocused();
  await scheda.locator('[data-del-documento]').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Elimina' }).click();
  await expect(scheda).toHaveCount(0);
  await expect.poll(() => prova(page, tutti[0])).toBe('storage/object-not-found');
  expect(problemi).toEqual([]);
  for (const p of altri) await p.context().close();
});
