// Incassi e delibere a cavallo dell'anno, nel browser e con le regole vere: data dell'incasso, arretrati di chi è uscito, delibera collegata.
const { test, expect } = require('@playwright/test');
const { sorveglia, accedi, vaiA, axe, attendiSalvataggi } = require('./aiuti');

const Y = new Date().getFullYear();
const foto = async (l, nome) => { if (process.env.FOTO_FA) await l.screenshot({ path: `${process.env.FOTO_FA}-${nome}.png` }); };
// Rata prevista per ieri, salvata davvero sul server di prova.
const creaRata = (page, desc) => page.evaluate(async (d) => {
  const ieri = new Date(); ieri.setDate(ieri.getDate() - 1);
  const e = { id: newId(), condominoId: 102, importo: '123', data: ymdLocale(ieri), descrizione: d, categoria: 'quote', edificioId: 1, previsionale: true };
  const entrate = [...state.entrate, e], ok = await save('cm_entrate', entrate);
  setState({ entrate, filterAnno: ieri.getFullYear() });
  return { id: e.id, ieri: e.data, oggi: ymdLocale(new Date()), ok };
}, desc);
const letta = (page, id) => page.evaluate((i) => { const e = state.entrate.find((x) => x.id === i); return e && [e.previsionale, e.data]; }, id);

test('rata prevista: "Valida" e la matita chiedono quando è arrivato il pagamento', async ({ page }) => {
  const problemi = sorveglia(page);
  await accedi(page, 'admin1@qa.test');
  await vaiA(page, 'entrate');
  const a = await creaRata(page, 'Valida ' + Date.now()), b = await creaRata(page, 'Matita ' + Date.now());
  expect([a.ok, b.ok]).toEqual([true, true]);
  const dlg = page.getByRole('dialog');

  await page.locator(`[data-valida-entrata="${a.id}"]:visible`).click();
  await expect(dlg.getByLabel('Data del pagamento')).toHaveValue(a.oggi);
  expect(await axe(page)).toEqual([]);
  await foto(page, 'valida');
  await page.keyboard.press('Escape');
  expect(await letta(page, a.id)).toEqual([true, a.ieri]);
  await page.locator(`[data-valida-entrata="${a.id}"]:visible`).click();
  await dlg.getByLabel('Data del pagamento').fill(`${Y + 1}-12-31`);     // futura: la finestra non si chiude
  await dlg.getByRole('button', { name: 'Valida' }).click();
  await expect(dlg).toBeVisible();
  await dlg.getByLabel('Data del pagamento').fill(a.oggi);
  await dlg.getByRole('button', { name: 'Valida' }).click();
  await expect(dlg).toHaveCount(0);

  await page.locator(`[data-edit-entrata="${b.id}"]:visible`).click();
  await foto(page.locator('.modal'), 'matita');
  await page.locator('#m-importo-s').fill('130');
  await page.locator('#modal-salva-prevista').click();
  await expect(page.locator('.modal')).toHaveCount(0);
  expect(await letta(page, b.id)).toEqual([true, b.ieri]);
  await page.locator(`[data-edit-entrata="${b.id}"]:visible`).click();
  await page.locator('#modal-save').click();
  await dlg.getByRole('button', { name: 'Valida' }).click();
  await expect(page.locator('.modal')).toHaveCount(0);

  await attendiSalvataggi(page);
  await page.reload();
  await expect(page.locator('.page-title').first()).toBeVisible();
  await expect.poll(() => letta(page, a.id)).toEqual([false, a.oggi]);
  expect(await letta(page, b.id)).toEqual([false, b.oggi]);
  expect(problemi).toEqual([]);
});

test('versamento di chi non è più attivo; la delibera resta sulla spesa anche "In corso"', async ({ page }) => {
  const problemi = sorveglia(page);
  await accedi(page, 'admin1@qa.test');
  const nome = 'Uscito di prova ' + Date.now();
  const id = await page.evaluate(async (n) => {
    const c = { id: newId(), nome: n, appartamento: 'Int. 99', edificioId: 1, disabled: true, color: '#3B82F6', dataIngresso: '2020-01-01', dataUscita: '2020-06-01' };
    const condomini = [...state.condomini, c], ok = await save('cm_condomini', condomini);
    setState({ condomini }); return ok && c.id;
  }, nome);
  expect(id).toBeTruthy();
  await vaiA(page, 'entrate');
  await page.getByRole('button', { name: 'Registra versamento' }).first().click();
  await page.locator('#m-condo-s').selectOption({ label: `${nome} — Int. 99 (non più attivo)` });
  await page.locator('#m-importo-s').fill('77');
  await page.locator('#modal-save').click();
  await expect(page.locator('.modal')).toHaveCount(0);
  await attendiSalvataggi(page);

  const r = await page.evaluate(async (y) => {
    const d = { id: newId(), descrizioneSintetica: 'Delibera di prova', dataApprovazione: `${y + 1}-01-10`, stato: 'in_corso', edificioId: 1 };
    const s = { id: newId(), titolo: 'Lavoro di prova', categoria: 'tetto', tipoSpesa: 'straordinaria', preventivo: '1000', consuntivo: '', data: `${y + 1}-06-15`, allegati: [], split: [{ id: 101, perc: 100, locked: true }], edificioId: 1, delibereRifId: d.id };
    const delibere = [...state.delibere, d], spese = [...state.spese, s];
    const ok = [await save('cm_delibere', delibere), await save('cm_spese', spese)];
    setState({ delibere, spese, page: 'spese', modal: { type: 'spesa', data: s } });
    return { ok, d: d.id, s: s.id };
  }, Y);
  expect(r.ok).toEqual([true, true]);
  await expect(page.locator('#m-delibera-rif')).toHaveValue(String(r.d));
  await page.locator('#m-cons').fill('950');
  await page.locator('#modal-save').click();
  // Se l'app chiede conferma sulla competenza, si prosegue.
  const avanti = page.locator('dialog [data-dlg="si"]');
  await expect(page.locator('.modal').or(avanti).first()).toBeVisible().catch(() => {});
  if (await avanti.count()) await avanti.click();
  await expect(page.locator('.modal')).toHaveCount(0);
  await attendiSalvataggi(page);
  await page.reload();
  await expect.poll(() => page.evaluate((i) => { const s = state.spese.find((x) => x.id === i); return s && [String(s.delibereRifId), s.consuntivo]; }, r.s)).toEqual([String(r.d), '950']);
  expect(await page.evaluate((i) => state.entrate.filter((e) => e.condominoId === i).map((e) => e.importo), id)).toEqual(['77']);
  // Pulizia: gli altri test contano su questi elenchi.
  await page.evaluate(async ({ id: c, r: x }) => {
    for (const [k, p, f] of [['cm_entrate', 'entrate', (e) => e.condominoId !== c], ['cm_spese', 'spese', (s) => s.id !== x.s], ['cm_delibere', 'delibere', (d) => d.id !== x.d], ['cm_condomini', 'condomini', (m) => m.id !== c]]) {
      const v = state[p].filter(f); await save(k, v); state[p] = v;
    }
  }, { id, r });
  expect(problemi).toEqual([]);
});
