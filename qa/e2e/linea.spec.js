// Linea che cade, risposte perse e caricamenti lenti (audit 2026-12-26). Dati inventati.
const { test, expect } = require('@playwright/test');
const { sorveglia, accedi, vaiA, attendiSalvataggi } = require('./aiuti');

const Y = new Date().getFullYear();
const nuovaSpesa = async (page, titolo) => {
  await page.evaluate(async ([t, data]) => {
    const spese = [...state.spese, { id: newId(), titolo: t, data, categoria: 'altro', preventivo: '900', consuntivo: '', edificioId: state.edificioAttivo }];
    save('cm_spese', spese); setState({ spese });
  }, [titolo, Y + '-06-10']);
};
const cambia = (page, da, campi) => page.evaluate(([t, c]) => {
  const spese = state.spese.map((s) => (s.titolo === t ? { ...s, ...c } : s));
  window.__esito = save('cm_spese', spese); setState({ spese });
}, [da, campi]);
const leggi = (page, id) => page.evaluate(async (i) => {
  const s = await window._fb.getDocFromServer(window._fb.doc(window._fb.db, 'buildings', String(state.edificioAttivo), 'expenses', String(i)));
  return s.exists() ? { titolo: s.data().titolo, consuntivo: s.data().consuntivo } : null;
}, id);

test('una modifica fatta senza linea non cancella quella di un altro; una senza conflitti si salva da sé', async ({ page, browser }) => {
  const problemi = sorveglia(page);
  const titolo = 'Linea ' + Date.now();
  await accedi(page, 'admin1@qa.test');
  await vaiA(page, 'spese');
  await nuovaSpesa(page, titolo);
  await attendiSalvataggi(page);
  const id = await page.evaluate((t) => state.spese.find((s) => s.titolo === t).id, titolo);
  const ctx = await browser.newContext(), altro = await ctx.newPage();
  await accedi(altro, 'admin1@qa.test');

  const striscia = page.locator('#striscia-linea');
  await page.context().setOffline(true);
  await expect(striscia).toContainText('Senza linea');
  await cambia(page, titolo, { titolo: titolo + ' corretto' });
  await expect(striscia).toContainText('l\'ultima modifica non è ancora salvata');
  await cambia(altro, titolo, { consuntivo: '950' });
  await attendiSalvataggi(altro);
  await page.context().setOffline(false);
  await expect(page.locator('body')).toContainText('modificata da un\'altra persona', { timeout: 20_000 });
  expect(await leggi(page, id)).toEqual({ titolo, consuntivo: '950' });
  await expect(striscia).toBeHidden();
  await page.reload();
  await expect(page.locator('.page-title').first()).toBeVisible();

  await page.context().setOffline(true);
  await cambia(page, titolo, { titolo: titolo + ' bis' });
  await expect(striscia).toContainText('non è ancora salvata');
  await page.context().setOffline(false);
  expect(await page.evaluate(() => window.__esito)).toBe(true);
  expect(await leggi(page, id)).toEqual({ titolo: titolo + ' bis', consuntivo: '950' });
  await expect(striscia).toBeHidden();
  await ctx.close();
  expect(problemi).toEqual([]);
});

test('risposta persa dopo il salvataggio: nessun errore falso e un solo record', async ({ page }) => {
  await accedi(page, 'admin1@qa.test');
  await vaiA(page, 'spese');
  const titolo = 'Persa ' + Date.now();
  let perse = 0;
  await page.route('**/documents:commit*', async (route) => {
    if (route.request().method() !== 'POST' || perse) return route.continue();
    perse++;
    await route.fetch(); // il server registra…
    return route.abort('connectionreset'); // …ma la risposta non arriva
  });
  for (const passo of ['nuova', 'modifica']) {
    perse = 0;
    if (passo === 'nuova') { await nuovaSpesa(page, titolo); await attendiSalvataggi(page); }
    else { await cambia(page, titolo, { consuntivo: '77' }); expect(await page.evaluate(() => window.__esito)).toBe(true); }
    expect(perse).toBe(1);
    await expect(page.locator('body')).not.toContainText('Salvataggio non riuscito');
  }
  const doc = await page.evaluate((t) => state.spese.filter((s) => s.titolo === t).map((s) => s.id), titolo);
  expect(doc.length).toBe(1);
  expect(await leggi(page, doc[0])).toEqual({ titolo, consuntivo: '77' });
});

test('mentre il file sale la scheda non si salva; se la chiudi il file non finisce in quella dopo', async ({ page }) => {
  await accedi(page, 'admin1@qa.test');
  await vaiA(page, 'spese');
  let via; const attesa = new Promise((ok) => { via = ok; });
  let caricato = null;
  await page.route(/\/o\?.*name=/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await attesa;
    const r = await route.fetch();
    caricato = decodeURIComponent(/name=([^&]+)/.exec(route.request().url())[1]);
    return route.fulfill({ response: r });
  });
  const apri = () => page.evaluate(() => setState({ modal: { type: 'spesa', data: null }, pendingFiles: [] }));
  await apri();
  await page.locator('#file-input').setInputFiles({ name: 'lento.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 x') });
  await expect(page.locator('#modal-save')).toBeDisabled();
  await expect(page.locator('#modal-save')).toContainText('Caricamento');
  await page.locator('#modal-cancel').click();
  await apri();
  await expect(page.locator('#modal-save')).toBeEnabled();
  via();
  await expect.poll(() => caricato).not.toBeNull();
  await page.waitForFunction(() => _caricamentiInCorso === 0);
  await expect(page.locator('[data-remove-pending]')).toHaveCount(0);
  await expect.poll(() => page.evaluate((p) => window._fb.getBytes(window._fb.ref(window._fb.storage, p)).then(() => 'c\'è', (e) => e.code), caricato)).toBe('storage/object-not-found');
  // Scheda rimasta aperta: finito il caricamento si salva.
  await page.locator('#file-input').setInputFiles({ name: 'ok.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 y') });
  await expect(page.locator('[data-remove-pending]')).toHaveCount(1);
  await expect(page.locator('#modal-save')).toBeEnabled();
  await expect(page.locator('#modal-save')).toContainText('Aggiungi spesa');
});
