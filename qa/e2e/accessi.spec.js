// Note riservate e conferma dell'email al primo ingresso, con le regole e le funzioni vere (audit 2026-12-27). Dati inventati.
const { test, expect } = require('@playwright/test');
const { PASSWORD, PROJECT } = require('../seed');   // imposta anche gli indirizzi degli emulatori
const { adminDb, getAuth } = require('../../scripts/lib/firebase-admin');
const { PAGINA, sorveglia, accedi, vaiA, attendiSalvataggi } = require('./aiuti');

const db = adminDb(PROJECT);
// Le persone di prova si tolgono sempre: gli altri test contano i condomini del seed.
const daTogliere = [];
test.afterEach(async () => {
  while (daTogliere.length) {
    const id = daTogliere.pop();
    await Promise.all(['members', 'contatti', 'riservati'].map((c) => db.doc(`buildings/1/${c}/${id}`).delete()));
  }
});

test('disabilitare una persona: la motivazione la vedono solo gli amministratori', async ({ page, browser }) => {
  const problemi = sorveglia(page), nome = 'Esce ' + Date.now(), motivo = 'Motivo di prova ' + Date.now();
  await accedi(page, 'admin1@qa.test');
  await vaiA(page, 'condomini');
  const id = await page.evaluate(async (n) => {
    const nuovo = { id: newId(), nome: n, appartamento: 'Int. 99', edificioId: state.edificioAttivo, color: '#000', canEdit: false, isAdmin: false, superAdmin: false };
    const condomini = [...state.condomini, nuovo];
    await save('cm_condomini', condomini); setState({ condomini });
    return nuovo.id;
  }, nome);
  daTogliere.push(id);
  await page.locator(`[data-disable-cond="${id}"]`).first().click();
  await page.locator('#disable-note').fill(motivo);
  await page.locator('#btn-confirm-disable').click();
  await attendiSalvataggi(page);
  await page.reload();
  await vaiA(page, 'impostazioni');
  await expect(page.locator('.disabled-banner', { hasText: motivo })).toBeVisible();
  const scheda = (await db.doc('buildings/1/members/' + id).get()).data();
  expect([scheda.disabled, JSON.stringify(scheda).includes(motivo)]).toEqual([true, false]);
  expect((await db.doc('buildings/1/riservati/' + id).get()).data().notaRiservata).toBe(motivo);
  for (const chi of ['editor1@qa.test', 'member1@qa.test']) {
    const altra = await (await browser.newContext()).newPage();
    await accedi(altra, chi);
    expect(await altra.evaluate((m) => JSON.stringify(state.condomini).includes(m), motivo)).toBe(false);
    await altra.context().close();
  }
  // Riattivata: la nota se ne va.
  await page.evaluate((i) => { riattivaCondomino(i); }, id);
  await page.locator('dialog.dialogo [data-dlg="si"]').click();
  await expect.poll(async () => (await db.doc('buildings/1/riservati/' + id).get()).data().notaRiservata).toBeUndefined();
  await attendiSalvataggi(page);
  expect(problemi).toEqual([]);
});

test('primo ingresso con la conferma dell\'email richiesta: arriva il link, dopo la conferma si entra', async ({ page }) => {
  const problemi = sorveglia(page), n = Date.now(), email = `invito${n}@qa.test`;
  const cfg = db.doc('appdata/cm_config'), prima = (await cfg.get()).data();
  const firma = { _createdAt: new Date(), _createdBy: 'u-admin1', _updatedAt: new Date(), _updatedBy: 'u-admin1', _deleted: false };
  daTogliere.push(n);
  await getAuth().createUser({ uid: 'u-inv' + n, email, password: PASSWORD, emailVerified: false });
  await db.doc('buildings/1/members/' + n).set({ id: n, nome: 'Invitato', appartamento: 'Int. 98', edificioId: 1, canEdit: false, isAdmin: false, superAdmin: false, ...firma });
  await db.doc('buildings/1/contatti/' + n).set({ id: n, edificioId: 1, email, emailLower: email, ...firma });
  await cfg.set({ ...prima, richiediEmailVerificata: true });
  try {
    await page.goto(PAGINA);
    await page.locator('#inp-login').fill(email);
    await page.locator('#inp-pw').fill(PASSWORD);
    await page.locator('#inp-pw').press('Enter');
    await expect(page.locator('#login-err')).toContainText('ti abbiamo mandato un\'email con un link');
    const codici = (await (await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/oobCodes`)).json()).oobCodes;
    const mio = codici.find((c) => c.email === email && c.requestType === 'VERIFY_EMAIL');
    expect(mio).toBeTruthy();
    await fetch(mio.oobLink);
    await accedi(page, email);
    expect(problemi).toEqual([]);
  } finally { await cfg.set(prima); }
});
