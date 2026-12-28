// File senza scheda, svuotamento e backup manuale, con regole e archivio veri. Un condominio inventato apposta: gli altri test non lo vedono.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const { PROJECT } = require('../seed');   // imposta anche gli indirizzi degli emulatori
const { adminDb, getStorage } = require('../../scripts/lib/firebase-admin');
const { sorveglia, accedi, vaiA } = require('./aiuti');

const db = adminDb(PROJECT), ED = 77, B = 'buildings/' + ED;
const bucket = () => getStorage().bucket('demo-qa.appspot.com');
const firma = { _createdAt: new Date(), _createdBy: 'u-super', _updatedAt: new Date(), _updatedBy: 'u-super', _deleted: false };
const pulisci = async () => { await db.recursiveDelete(db.doc(B)); await bucket().deleteFiles({ prefix: B + '/', force: true }); };
test.beforeEach(async () => {
  await pulisci();
  await db.doc(B).set({ id: ED, nome: 'Condominio di prova pulizia', ...firma });
  const spesa = (id, x) => db.doc(`${B}/expenses/${id}`).set({ id, edificioId: ED, titolo: 'Spesa ' + id, data: '2026-05-01', categoria: 'altro', tipoSpesa: 'ordinaria', preventivo: '10', consuntivo: '', split: [], ...firma, ...x });
  await spesa(1, { allegati: [{ id: 1, nome: 'usata.pdf', mime: 'application/pdf', size: 3, storagePath: B + '/allegati/1_usata.pdf' }] });
  await spesa(2, { _deleted: true, allegati: [{ id: 2, nome: 'vecchia.pdf', mime: 'application/pdf', size: 3, storagePath: B + '/allegati/2_vecchia.pdf' }] });
  await db.doc(B + '/impostazioni/cassa').set({ minimo: 250, aggiornatoDa: 'u-super', aggiornatoIl: new Date() });
  await db.doc(B + '/impostazioni/preventivo2027').set({ annoBase: 2026, aumento: 5, voci: [], manuali: [], nota: 'bozza', pdfTotale: 0, pdfIl: '', confermatoIl: '', aggiornatoDa: 'u-super', aggiornatoIl: new Date() });
  for (const n of ['1_usata.pdf', '2_vecchia.pdf']) await bucket().file(B + '/allegati/' + n).save('abc', { contentType: 'application/pdf', resumable: false });
});
test.afterEach(pulisci);

test('elenco e pulizia dei file senza scheda, backup con le impostazioni, svuotamento completo', async ({ page }) => {
  const problemi = sorveglia(page);
  // I file dei test sono appena nati: si sposta avanti l'orologio della pagina solo per il calcolo dell'età.
  await accedi(page, 'superadmin@qa.test');
  await page.evaluate((id) => { const vera = cercaFileOrfani; cercaFileOrfani = (e) => vera(e, Date.now() + 8 * 86400000); setState({ edificioAttivo: id }); }, ED);
  await vaiA(page, 'impostazioni');

  const [scaricato] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Scarica backup JSON' }).click()]);
  const backup = JSON.parse(fs.readFileSync(await scaricato.path(), 'utf8'));
  expect(backup.impostazioni[ED].cassa).toEqual({ minimo: 250 });
  expect(backup.impostazioni[ED].preventivo2027.nota).toBe('bozza');

  await page.locator('[data-ops-load="orfani"]').click();
  const righe = page.locator('[data-orf]');
  await expect(righe).toHaveCount(1);
  await expect(page.locator('tr', { has: righe })).toContainText('vecchia.pdf');
  await page.screenshot({ path: test.info().outputPath('orfani.png'), fullPage: true });
  await expect(page.locator('#orf-elimina')).toBeDisabled();
  await righe.check();
  await page.locator('#orf-elimina').click();
  await page.locator('dialog.dialogo [data-dlg="si"]').click();
  await expect.poll(async () => (await bucket().file(B + '/allegati/2_vecchia.pdf').exists())[0]).toBe(false);
  expect((await bucket().file(B + '/allegati/1_usata.pdf').exists())[0]).toBe(true);

  // Una voce aggiunta da un'altra persona dopo l'accesso: va svuotata anche quella.
  await db.doc(B + '/notices/5').set({ id: 5, edificioId: ED, titolo: 'Aggiunto dopo', testo: 'x', data: '2026-06-01', ...firma });
  const esito = await page.evaluate((id) => svuotaCondominio(id), ED);
  expect(esito).toEqual([]);
  for (const p of ['/expenses/1', '/notices/5']) expect((await db.doc(B + p).get()).data()._deleted).toBe(true);
  expect((await db.doc(B + '/impostazioni/preventivo2027').get()).data()).toMatchObject({ nota: '', aumento: 0 });
  expect((await db.doc(B + '/impostazioni/cassa').get()).data().minimo).toBe(250);
  expect(await page.evaluate(() => state.spese.some((s) => s.edificioId === 77))).toBe(false);
  // Il ripristino dal file rimette anche la bozza.
  expect(await page.evaluate((i) => ripristinaImpostazioni(i), backup.impostazioni)).toBe(0);
  expect((await db.doc(B + '/impostazioni/preventivo2027').get()).data().nota).toBe('bozza');
  expect(problemi).toEqual([]);
});
