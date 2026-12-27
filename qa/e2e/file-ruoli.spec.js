// File e ruoli con le regole vere: chi ha "Modifica" allega e cancella i file delle spese, non quelli dei verbali.
const { test, expect } = require('@playwright/test');
const { sorveglia, accedi, vaiA, attendiSalvataggi } = require('./aiuti');

test('chi ha "Modifica" allega e toglie il file di una spesa; il file di un verbale non si cancella né si sostituisce', async ({ page, browser }) => {
  const problemi = sorveglia(page);
  const pdf = { name: 'prova.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 prova') };
  const ctx = await browser.newContext(), capo = await ctx.newPage();
  await accedi(capo, 'admin1@qa.test');
  await capo.evaluate(() => setState({ page: 'vita', vitaTab: 'verbali', modal: { type: 'verbale', data: null }, pendingFiles: [] }));
  await capo.locator('#file-input').setInputFiles(pdf);
  await expect(capo.locator('[data-remove-pending]')).toHaveCount(1);
  const verbale = await capo.evaluate(() => state.pendingFiles[0].storagePath);

  await accedi(page, 'editor1@qa.test');
  const prova = (p) => page.evaluate(async (path) => {
    const { storage, ref, deleteObject, uploadBytes, updateMetadata } = window._fb, r = ref(storage, path);
    const esito = (f) => f().then(() => 'ok', (e) => e.code);
    return [await esito(() => updateMetadata(r, { customMetadata: { contabile: 'si' } })), await esito(() => uploadBytes(r, new Blob(['x']), { contentType: 'application/pdf' })), await esito(() => deleteObject(r))];
  }, p);
  expect(await prova(verbale)).toEqual(['storage/unauthorized', 'storage/unauthorized', 'storage/unauthorized']);

  await vaiA(page, 'spese');
  const titolo = 'Con allegato ' + Date.now();
  await page.evaluate(() => setState({ modal: { type: 'spesa', data: null }, pendingFiles: [] }));
  await page.locator('#m-titolo').fill(titolo);
  await page.locator('#m-cat').selectOption({ index: 1 });
  await page.locator('#m-cons').fill('10');
  await page.locator('#m-data').fill(new Date().getFullYear() + '-06-15');
  await page.locator('#file-input').setInputFiles(pdf);
  await expect(page.locator('[data-remove-pending]')).toHaveCount(1);
  await page.locator('#modal-save').click();
  await expect(page.locator('.modal')).toHaveCount(0);
  await attendiSalvataggi(page);
  const dati = () => page.evaluate((t) => { const s = state.spese.find((x) => x.titolo === t); return s && { id: s.id, file: s.allegati.map((a) => a.storagePath) }; }, titolo);
  const s = await dati();
  expect(s.file.length).toBe(1);
  await page.evaluate((id) => setState({ modal: { type: 'spesa', data: { ...state.spese.find((x) => x.id === id) } }, pendingFiles: [] }), s.id);
  await page.locator('.modal [data-del-allegato]').click();
  await page.locator('dialog [data-dlg="si"]').click();
  await expect.poll(async () => (await dati()).file.length).toBe(0);
  await attendiSalvataggi(page);
  await expect.poll(() => page.evaluate((p) => window._fb.getBytes(window._fb.ref(window._fb.storage, p)).then(() => 'c\'è', (e) => e.code), s.file[0])).toBe('storage/object-not-found');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await capo.locator('[data-remove-pending]').click();
  await expect(capo.locator('[data-remove-pending]')).toHaveCount(0);
  await ctx.close();
  expect(problemi.filter((x) => !/40[34]/.test(x))).toEqual([]);
});
