// Vendita corretta o annullata e appartamento che cambia nome, con le regole vere (audit 2026-12-26). Dati inventati.
const { test, expect } = require('@playwright/test');
const { sorveglia, accedi, vaiA, axe, attendiSalvataggi } = require('./aiuti');

test('vendita annullata prima della data, poi l\'appartamento cambia nome portandosi millesimi e affitto', async ({ page }) => {
  const problemi = sorveglia(page), n = Date.now();
  const vende = 'Vende ' + n, compra = 'Compra ' + n, vecchio = 'Prova ' + n, nuovo = 'Interno ' + n;
  const si = () => page.locator('dialog.dialogo [data-dlg="si"]').click();
  const avviso = (testo) => expect(page.locator('body')).toContainText(testo);
  const scheda = (nome) => page.evaluate((x) => { const c = state.condomini.find((k) => k.nome === x); return c && { id: c.id, apt: c.appartamento, uscita: c.dataUscita || '' }; }, nome);
  await accedi(page, 'admin1@qa.test');
  await vaiA(page, 'condomini');
  // Una persona e una spesa futura tutta sua; millesimi spenti e affitto segnato, legati al nome dell'appartamento.
  await page.evaluate(async ([nome, apt]) => {
    const ed = state.edificioAttivo, id = newId(), k = chiaveApt(apt), y = new Date().getFullYear() + 1;
    const condomini = [...state.condomini, { id, nome, appartamento: apt, edificioId: ed, color: '#000', canEdit: false, isAdmin: false, superAdmin: false }];
    await save('cm_condomini', condomini);
    const spese = [...state.spese, { id: newId(), titolo: 'S ' + nome, data: y + '-10-10', categoria: 'altro', preventivo: '100', consuntivo: '', edificioId: ed, split: [{ id, perc: 100, locked: false }] }];
    await save('cm_spese', spese);
    const f = () => ({ aggiornatoDa: window._fb.auth.currentUser.uid, aggiornatoIl: window._fb.serverTimestamp() });
    await scriviImpostazione(ed, 'millesimi', { attivo: false, dal: y + '-01-01', categorie: {}, tabelle: [{ id: 'generale', nome: 'Generale', valori: { [k]: 77 } }], ...f() });
    await scriviImpostazione(ed, 'affitti', { appartamenti: { [k]: true }, ...f() });
    setState({ condomini, spese });
  }, [vende, vecchio]);
  const { id } = await scheda(vende), Y = new Date().getFullYear() + 1;

  await page.locator(`[data-subentro-cond="${id}"]`).click();
  await page.locator('#sub-data').fill(`${Y}-09-01`);
  await page.locator('#sub-nome').fill(compra);
  await page.locator('#btn-sub-conferma').click();
  await avviso('Subentro registrato');
  await attendiSalvataggi(page);
  const quote = () => page.evaluate((t) => Object.fromEntries(state.spese.find((s) => s.titolo === t).split.map((x) => [state.condomini.find((c) => c.id === x.id)?.nome, x.perc])), 'S ' + vende);
  expect(await quote()).toEqual({ [vende]: 0, [compra]: 100 });

  await page.reload();
  await vaiA(page, 'condomini');
  const annulla = page.locator(`[data-annulla-subentro="${(await scheda(compra)).id}"]`);
  await expect(annulla).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await annulla.click();
  await expect(page.locator('#dlg-testo')).toContainText('Totale: ');
  await si();
  await avviso('Subentro annullato');
  await attendiSalvataggi(page);
  await page.reload();
  await vaiA(page, 'condomini');
  expect(await scheda(compra)).toBeFalsy();
  expect((await scheda(vende)).uscita).toBe('');
  expect(await quote()).toEqual({ [vende]: 100 });

  await page.locator(`[data-edit-cond="${id}"]`).click();
  await page.locator('#m-apt').fill(nuovo);
  await page.locator('#modal-save').click();
  await expect(page.locator('#dlg-testo')).toContainText('Generale 77');
  await si();
  await expect.poll(() => page.evaluate(async () => {
    const m = (await leggiImpostazione(state.edificioAttivo, 'millesimi')).dati, a = (await leggiImpostazione(state.edificioAttivo, 'affitti')).dati;
    return JSON.stringify([m.tabelle[0].valori, a.appartamenti]);
  })).toBe(JSON.stringify([{ [nuovo.toLowerCase()]: 77 }, { [nuovo.toLowerCase()]: true }]));
  await attendiSalvataggi(page);
  await page.reload();
  await vaiA(page, 'condomini');
  expect((await scheda(vende)).apt).toBe(nuovo);

  // Tutto com'era, per gli altri test.
  await page.evaluate(async ([t, i]) => {
    const ed = state.edificioAttivo, f = { aggiornatoDa: window._fb.auth.currentUser.uid, aggiornatoIl: window._fb.serverTimestamp() };
    await save('cm_spese', state.spese.filter((s) => s.titolo !== t));
    await save('cm_condomini', state.condomini.filter((c) => c.id !== i));
    await scriviImpostazione(ed, 'millesimi', { attivo: false, dal: '', categorie: {}, tabelle: [{ id: 'generale', nome: 'Generale', valori: {} }], ...f });
    await scriviImpostazione(ed, 'affitti', { appartamenti: {}, ...f });
  }, ['S ' + vende, id]);
  expect(problemi).toEqual([]);
});
