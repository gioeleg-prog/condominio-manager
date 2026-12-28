// Test di integrazione sugli emulatori (auth, firestore, functions) del
// progetto demo-qa: Cloud Functions, regole e migrazione, con il vero SDK
// client di Firebase e utenti reali per ogni ruolo. Ogni test riparte da un
// seed pulito (vecchio formato + migrazione reale). Eseguire con:
//   npm run test:functions
const assert = require('assert');
const { seed, PASSWORD, PROJECT } = require('./seed');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, connectAuthEmulator, signInWithEmailAndPassword } = require('firebase/auth');
const fs = require('firebase/firestore');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');
const { adminDb, getStorage, getAuth: adminAuth } = require('../scripts/lib/firebase-admin');
const fnReq = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'));
const backupLib = fnReq('./backup');
const { backfill, verify, markCutover } = require('../scripts/lib/buildings-migration');

const admin = adminDb(PROJECT);
const apps = [];
let appSeq = 0;

// Un "browser" autenticato come `email`: { db, uid, call(fn, data) }.
async function as(email) {
  const app = initializeApp({ apiKey: 'demo-key', projectId: PROJECT, authDomain: 'demo-qa.firebaseapp.com' }, `u${appSeq++}`);
  apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = fs.getFirestore(app);
  fs.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const fns = getFunctions(app, 'europe-west1');
  connectFunctionsEmulator(fns, '127.0.0.1', 5001);
  const cred = await signInWithEmailAndPassword(auth, email, PASSWORD);
  const call = async (name, data = {}) => {
    try { return { ok: true, data: (await httpsCallable(fns, name)(data)).data }; }
    catch (e) { return { ok: false, code: e.code, message: e.message }; }
  };
  return { db, uid: cred.user.uid, call, user: cred.user };
}
async function anonCall(name) {
  const app = initializeApp({ apiKey: 'demo-key', projectId: PROJECT }, `anon${appSeq++}`);
  apps.push(app);
  const fns = getFunctions(app, 'europe-west1');
  connectFunctionsEmulator(fns, '127.0.0.1', 5001);
  try { await httpsCallable(fns, name)({}); return { ok: true }; } catch (e) { return { ok: false, code: e.code }; }
}
// Scrittura come la fa l'app: record + firma dell'autore. `prev` = documento letto
// con lo stesso SDK client (conserva autore e data di creazione).
function signed(u, rec, prev) {
  return { ...rec, _createdBy: prev ? prev._createdBy : u.uid, _createdAt: prev ? prev._createdAt : fs.serverTimestamp(),
    _updatedBy: u.uid, _updatedAt: fs.serverTimestamp(), _deleted: false };
}
const denied = async (p) => { try { await p; return false; } catch (e) { return /permission/i.test(e.code || e.message); } };
const waitFor = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); }
  return null;
};
const claimsOf = async (uid) => (await adminAuth().getUser(uid)).customClaims || {};
const auditOf = async (recordId) => (await admin.collection('auditEvents').where('recordId', '==', String(recordId)).get()).docs.map((d) => d.data());

// Ogni reset dei dati accoda decine di trigger: prima dei gruppi che li aspettano si lascia smaltire la coda
// (il segno è una scheda di prova che arriva nel registro, e la sua voce è l'ultima).
let _nCoda = 0;
async function codaSmaltita() {
  const id = 990000 + (++_nCoda);
  await admin.doc('buildings/coda/suppliers/' + id).set({ id, nome: 'coda', _updatedBy: 'u-coda' });
  assert.ok(await waitFor(async () => (await admin.collection('auditEvents').where('recordId', '==', String(id)).get()).size > 0, 240000), 'coda dei trigger non smaltita');
}

describe('INTEGRAZIONE — modello per edificio su emulatori', function () {
  this.timeout(40000);
  beforeEach(async () => { await seed(); });
  afterEach(async () => { while (apps.length) await deleteApp(apps.pop()).catch(() => {}); });

  describe('migrazione dal vecchio formato', () => {
    it('MIG-01 copia tutti i record con conteggi, id e somme identici', async () => {
      assert.ok(await verify(admin), 'verifica fallita dopo il seed');
      const e = (await admin.doc('buildings/1/expenses/1003').get()).data();
      assert.strictEqual(e.titolo, 'Facciata');
      assert.strictEqual(e._createdBy, 'backfill');
      // Privacy: l'email è nei contatti, non più nel record del condomino (seed: separaContatti).
      assert.strictEqual((await admin.doc('buildings/1/contatti/103').get()).data().emailLower, 'member1@qa.test');
      assert.ok(!('email' in (await admin.doc('buildings/1/members/103').get()).data()));
    });
    it('MIG-02 rieseguirla non duplica nulla (idempotente)', async () => {
      await backfill(admin);
      assert.ok(await verify(admin));
      assert.strictEqual((await admin.collection('buildings/1/expenses').get()).size, 3);
    });
    it('MIG-03 si ferma senza scrivere se trova dati incoerenti', async () => {
      await seed({ legacyOnly: true });
      const ref = admin.collection('appdata').doc('cm_spese');
      const arr = JSON.parse((await ref.get()).data().value);
      arr.push({ id: 9999, titolo: 'Orfana', edificioId: 42 });
      await ref.set({ value: JSON.stringify(arr) });
      await assert.rejects(backfill(admin), /ABORTITA/);
      assert.strictEqual((await admin.collection('buildings').get()).size, 0);
    });
    it('MIG-05 sostituisce le copie di una prova precedente (metadati vecchi, record non più esistenti)', async () => {
      await admin.doc('buildings/1/expenses/1001').set({ id: 1001, titolo: 'vecchia copia', version: 1, createdAt: new Date() });
      await admin.doc('buildings/1/expenses/555').set({ id: 555, titolo: 'non più esistente' });
      await admin.doc('buildings/77').set({ id: 77, nome: 'edificio fantasma' });
      await admin.doc('buildings/77/expenses/1').set({ id: 1 });
      await backfill(admin);
      const e = (await admin.doc('buildings/1/expenses/1001').get()).data();
      assert.strictEqual(e.titolo, 'Pulizie scale');
      assert.ok(!('version' in e) && !('createdAt' in e));
      assert.ok(!(await admin.doc('buildings/1/expenses/555').get()).exists);
      assert.ok(!(await admin.doc('buildings/77').get()).exists && !(await admin.doc('buildings/77/expenses/1').get()).exists);
      assert.ok(await verify(admin));
    });
    it('MIG-06 dopo il cutover la copia dal vecchio formato è bloccata', async () => {
      await markCutover(admin, 'test');
      await assert.rejects(backfill(admin), /già conclusa/);
    });
    it('MIG-04 il blob originale resta intatto', async () => {
      const blob = JSON.parse((await admin.collection('appdata').doc('cm_spese').get()).data().value);
      assert.strictEqual(blob.length, 4);
    });
  });

  describe('whoami — identificazione al login', () => {
    it('FT-AUTH-01 superAdmin (da cm_config) riceve il profilo sintetico', async () => {
      const r = await (await as('superadmin@qa.test')).call('whoami');
      assert.ok(r.ok && r.data.isSuperAdmin, r.message);
    });
    it('FT-AUTH-02 adminEdificio riceve SOLO il proprio record, senza metadati né flag superAdmin', async () => {
      const r = await (await as('admin1@qa.test')).call('whoami');
      assert.ok(r.ok, r.message);
      assert.strictEqual(r.data.profile.id, 101);
      assert.ok(!('superAdmin' in r.data.profile) && !Object.keys(r.data.profile).some((k) => k.startsWith('_')));
      assert.strictEqual(r.data.profile.email, 'admin1@qa.test', 'la propria email arriva dall\'account');
    });
    it('FT-AUTH-03 primo accesso: collega uid e provisiona il ruolo dai flag legacy', async () => {
      const u = await as('newbie@qa.test');
      const r = await u.call('whoami');
      assert.ok(r.ok, r.message);
      assert.strictEqual((await admin.doc('buildings/1/members/104').get()).data().uid, 'u-newbie');
      await u.user.getIdToken(true);
      const claims = (await u.user.getIdTokenResult()).claims;
      assert.strictEqual(claims.role, 'editor');
      assert.strictEqual(claims.buildingId, '1');
    });
    it('FT-AUTH-04 account senza profilo → not-found', async () => {
      assert.strictEqual((await (await as('stranger@qa.test')).call('whoami')).code, 'functions/not-found');
    });
    // Decisione del 2026-10-15: un'email vale per un solo condominio, quello che l'ha inserita per primo.
    it('FT-AUTH-05 email presente in due condomini: vale il profilo inserito per primo, l\'altro resta libero', async () => {
      await admin.doc('buildings/2/members/203').update({ _createdAt: new Date('2025-01-01T10:00:00Z') });
      await admin.doc('buildings/1/members/105').update({ _createdAt: new Date('2026-01-01T10:00:00Z') });
      const u = await as('dup@qa.test');
      const r = await u.call('whoami');
      assert.ok(r.ok, r.message);
      assert.strictEqual(r.data.profile.id, 203);
      assert.strictEqual((await admin.doc('buildings/2/members/203').get()).data().uid, 'u-dup');
      assert.ok(!(await admin.doc('buildings/1/members/105').get()).data().uid, 'collegato anche il profilo inserito dopo');
      await u.user.getIdToken(true);
      assert.strictEqual((await u.user.getIdTokenResult()).claims.buildingId, '2');
    });
    it('FT-AUTH-05b due profili con la stessa email inseriti nello stesso istante → rifiuto esplicito', async () => {
      const t = new Date('2026-01-01T10:00:00Z');
      await admin.doc('buildings/2/members/203').update({ _createdAt: t });
      await admin.doc('buildings/1/members/105').update({ _createdAt: t });
      assert.strictEqual((await (await as('dup@qa.test')).call('whoami')).code, 'functions/failed-precondition');
    });
    it('FT-AUTH-13 uscito da un condominio ed entrato in un altro con la stessa email: entra nel nuovo', async () => {
      await admin.doc('buildings/2/members/202').update({ disabled: true, _updatedBy: 'u-admin2' });
      assert.ok(await waitFor(async () => !(await claimsOf('u-member2')).role, 30000), 'permessi del vecchio condominio non tolti');
      const meta = { _createdAt: new Date(), _createdBy: 'u-admin1', _updatedBy: 'u-admin1', _updatedAt: new Date(), _deleted: false };
      await admin.doc('buildings/1/members/108').set({ id: 108, nome: 'Bice Member2', appartamento: 'Int. 8', edificioId: 1, canEdit: false, isAdmin: false, superAdmin: false, ...meta });
      await admin.doc('buildings/1/contatti/108').set({ id: 108, edificioId: 1, email: 'member2@qa.test', emailLower: 'member2@qa.test', ...meta });
      const u = await as('member2@qa.test');
      const r = await u.call('whoami');
      assert.ok(r.ok && !r.data.profile.disabled, r.message);
      assert.strictEqual(r.data.profile.id, 108);
      await u.user.getIdToken(true);
      assert.deepStrictEqual([(await u.user.getIdTokenResult()).claims.role, (await u.user.getIdTokenResult()).claims.buildingId], ['member', '1']);
    });
    // Audit 2026-12-26: chi ha perso l'accesso non rientra con una scheda preparata da sé.
    const scheda = async (id, membro, contatto = {}, email = 'admin1@qa.test') => {
      const t = new Date(), firma = (u) => ({ _createdAt: t, _createdBy: u, _updatedAt: t, _updatedBy: u, _deleted: false });
      await admin.doc(`buildings/1/members/${id}`).set({ id, nome: 'Seconda scheda', appartamento: 'Int. 9', edificioId: 1, isAdmin: true, canEdit: true, superAdmin: false, ...firma('u-super'), ...membro });
      await admin.doc(`buildings/1/contatti/${id}`).set({ id, edificioId: 1, email, emailLower: email, ...firma('u-super'), ...contatto });
    };
    const senzaRuolo = async () => assert.ok(await waitFor(async () => !(await claimsOf('u-admin1')).role, 30000), 'permessi non tolti');
    it('FT-AUTH-15 amministratore disattivato: non rientra con una scheda creata o modificata da sé; con una fatta da altri sì', async () => {
      await scheda(120, { _createdBy: 'u-admin1' });
      await scheda(121, { _updatedBy: 'u-admin1' });
      await scheda(122, {}, { _updatedBy: 'u-admin1' });
      await admin.doc('buildings/1/members/101').update({ disabled: true, _updatedBy: 'u-super', _updatedAt: new Date() });
      await senzaRuolo();
      const r = await (await as('admin1@qa.test')).call('whoami');
      assert.ok(r.ok && r.data.profile.disabled === true, r.message || 'rientrato con ' + r.data?.profile?.id);
      assert.ok(!(await claimsOf('u-admin1')).role, 'ruolo riassegnato');
      for (const id of [120, 121, 122]) assert.ok(!(await admin.doc(`buildings/1/members/${id}`).get()).data().uid, 'collegata la scheda ' + id);
      await scheda(123, { isAdmin: false, canEdit: false });
      const s = await (await as('admin1@qa.test')).call('whoami');
      assert.ok(s.ok && !s.data.profile.disabled, s.message);
      assert.strictEqual(s.data.profile.id, 123);
      assert.strictEqual((await claimsOf('u-admin1')).role, 'member');
    });
    it('FT-AUTH-16 scheda eliminata: la seconda scheda creata da sé non fa rientrare', async () => {
      await scheda(120, { _createdBy: 'u-admin1' });
      await admin.doc('buildings/1/members/101').update({ _deleted: true, _deletedBy: 'u-super', _updatedBy: 'u-super', _updatedAt: new Date() });
      await senzaRuolo();
      assert.strictEqual((await (await as('admin1@qa.test')).call('whoami')).code, 'functions/not-found');
      assert.ok(!(await claimsOf('u-admin1')).role);
    });
    it('FT-AUTH-17 stessa email con un account nuovo: la scheda preparata dal vecchio account non vale', async () => {
      await scheda(130, { isAdmin: false, canEdit: false, disabled: true, uid: 'u-vecchio' }, {}, 'stranger@qa.test');
      await scheda(131, { _createdBy: 'u-vecchio' }, {}, 'stranger@qa.test');
      const r = await (await as('stranger@qa.test')).call('whoami');
      assert.ok(!r.ok || r.data.profile.disabled, 'entrato con ' + r.data?.profile?.id);
      assert.ok(!(await claimsOf('u-stranger')).role);
    });
    it('FT-AUTH-14 verificaEmail: avvisa l\'amministratore se l\'email è già in un altro condominio, senza dire quale', async () => {
      const a = await as('admin1@qa.test');
      const altro = await a.call('verificaEmail', { buildingId: '1', email: 'Member2@QA.test' });
      assert.ok(altro.ok, altro.message);
      assert.deepStrictEqual(altro.data, { altroCondominio: true });
      assert.deepStrictEqual((await a.call('verificaEmail', { buildingId: '1', email: 'member1@qa.test' })).data, { altroCondominio: false });
      assert.deepStrictEqual((await a.call('verificaEmail', { buildingId: '1', email: 'nessuno@qa.test' })).data, { altroCondominio: false });
      // un profilo archiviato nell'altro condominio non conta
      await admin.doc('buildings/2/members/202').update({ disabled: true });
      assert.deepStrictEqual((await a.call('verificaEmail', { buildingId: '1', email: 'member2@qa.test' })).data, { altroCondominio: false });
      assert.strictEqual((await a.call('verificaEmail', { buildingId: '2', email: 'admin2@qa.test' })).code, 'functions/permission-denied');
      assert.strictEqual((await (await as('member1@qa.test')).call('verificaEmail', { buildingId: '1', email: 'x@qa.test' })).code, 'functions/permission-denied');
    });
    it('FT-AUTH-06 profilo già collegato a un altro account → already-exists', async () => {
      assert.strictEqual((await (await as('hijack@qa.test')).call('whoami')).code, 'functions/already-exists');
    });
    it('FT-AUTH-07 chiamata non autenticata → unauthenticated', async () => {
      assert.strictEqual((await anonCall('whoami')).code, 'functions/unauthenticated');
    });
    it('FT-AUTH-08 profilo disabilitato restituito con disabled:true (il client lo blocca) e senza più permessi', async () => {
      const r = await (await as('disabled@qa.test')).call('whoami');
      assert.ok(r.ok && r.data.profile.disabled === true);
      assert.ok(!(await claimsOf('u-disabled')).role, 'il condomino disattivato ha ancora un ruolo');
      assert.strictEqual((await admin.doc('roles/u-disabled').get()).data().role, null);
    });
    it('FT-AUTH-12 superAdmin per email (cm_config) solo con email verificata', async () => {
      await admin.doc('appdata/cm_config').set({ superAdminUid: 'u-super', superAdminEmail: 'stranger@qa.test' });
      await adminAuth().updateUser('u-stranger', { emailVerified: false });
      assert.strictEqual((await (await as('stranger@qa.test')).call('whoami')).code, 'functions/not-found');
      assert.ok(!(await claimsOf('u-stranger')).role, 'email non verificata promossa a superAdmin');
      await adminAuth().updateUser('u-stranger', { emailVerified: true });
      const r = await (await as('stranger@qa.test')).call('whoami');
      assert.ok(r.ok && r.data.isSuperAdmin, r.message);
    });
    // Audit 2026-10-30: il registro accessi è per id; un condomino con id 0 non sostituisce la riga del Super Admin e un nome enorme è troncato.
    it('SEC-WHO-03 registro accessi: id 0 non sovrascrive il Super Admin; nome troncato', async () => {
      assert.ok((await (await as('superadmin@qa.test')).call('whoami')).ok);
      await admin.doc('buildings/1/members/0').set({ id: 0, edificioId: 1, nome: 'INTRUSO', isAdmin: true, _createdAt: new Date(), _createdBy: 'test' });
      await admin.doc('buildings/1/contatti/0').set({ id: 0, edificioId: 1, emailLower: 'stranger@qa.test', email: 'stranger@qa.test' });
      await (await as('stranger@qa.test')).call('whoami');
      await admin.doc('buildings/1/members/104').update({ nome: 'x'.repeat(500) });
      assert.ok((await (await as('newbie@qa.test')).call('whoami')).ok);
      const stats = JSON.parse((await admin.collection('appdata').doc('cm_login_stats').get()).data().value);
      assert.strictEqual(stats['0'].nome, 'Super Admin');
      assert.strictEqual(stats['0'].superAdmin, true);
      assert.strictEqual(stats['104'].nome.length, 100);
    });
    // Audit 2026-10-30: richiediEmailVerificata (spento di default) impedisce di collegarsi a un profilo con un'email non confermata.
    it('SEC-WHO-01 richiediEmailVerificata: email non confermata non collega il profilo; confermata sì; opzione spenta come prima', async () => {
      await adminAuth().updateUser('u-newbie', { emailVerified: false });
      await admin.doc('appdata/cm_config').set({ superAdminUid: 'u-super', richiediEmailVerificata: true });
      const r = await (await as('newbie@qa.test')).call('whoami');
      assert.strictEqual(r.code, 'functions/failed-precondition');
      assert.ok(!(await admin.doc('buildings/1/members/104').get()).data().uid, 'profilo collegato senza email confermata');
      assert.ok(!(await claimsOf('u-newbie')).role, 'ruolo dato senza email confermata');
      await admin.doc('appdata/cm_config').set({ superAdminUid: 'u-super' });
      assert.ok((await (await as('newbie@qa.test')).call('whoami')).ok, 'opzione spenta: collega come prima');
    });
    it('SEC-WHO-02 richiediEmailVerificata: con l\'email confermata il primo accesso funziona', async () => {
      await admin.doc('appdata/cm_config').set({ superAdminUid: 'u-super', richiediEmailVerificata: true });
      const r = await (await as('newbie@qa.test')).call('whoami');
      assert.ok(r.ok, r.message);
      assert.strictEqual((await admin.doc('buildings/1/members/104').get()).data().uid, 'u-newbie');
    });
    // Audit 2026-12-27: chi ha già avuto una scheda e si presenta con un'email cambiata e mai confermata.
    it('SEC-WHO-04 ex condomino con l\'email cambiata: senza conferma non prende la scheda di un invitato', async () => {
      await adminAuth().deleteUser('u-newbie');
      await admin.doc('buildings/1/members/103').update({ disabled: true, _updatedBy: 'u-super', _updatedAt: new Date() });
      assert.ok(await waitFor(async () => !(await claimsOf('u-member1')).role, 30000), 'permessi non tolti');
      await adminAuth().updateUser('u-member1', { email: 'newbie@qa.test', emailVerified: false });
      const r = await (await as('newbie@qa.test')).call('whoami');
      assert.ok(r.ok && r.data.profile.disabled === true && r.data.profile.id === 103, r.message || 'entrato con ' + r.data?.profile?.id);
      assert.ok(!(await admin.doc('buildings/1/members/104').get()).data().uid, 'scheda dell\'invitato collegata');
      assert.ok(!(await claimsOf('u-member1')).role);
      // Con l'indirizzo confermato è davvero il suo: entra.
      await adminAuth().updateUser('u-member1', { emailVerified: true });
      const s = await (await as('newbie@qa.test')).call('whoami');
      assert.ok(s.ok && s.data.profile.id === 104 && !s.data.profile.disabled, s.message);
    });
    it('FT-AUTH-11 condomino uscito (data di uscita passata): niente ruolo al primo accesso', async () => {
      await admin.doc('buildings/1/members/104').update({ dataUscita: '2000-01-01' });
      const r = await (await as('newbie@qa.test')).call('whoami');
      assert.ok(r.ok && r.data.profile.disabled === true, r.message);
      assert.ok(!(await claimsOf('u-newbie')).role);
      const stats = JSON.parse((await admin.collection('appdata').doc('cm_login_stats').get()).data().value);
      assert.ok(!stats['104'], 'accesso registrato per un condomino uscito');
    });
    it('FT-AUTH-09 ogni accesso viene registrato lato server', async () => {
      const u = await as('member1@qa.test');
      await u.call('whoami'); await u.call('whoami');
      const stats = JSON.parse((await admin.collection('appdata').doc('cm_login_stats').get()).data().value);
      assert.strictEqual(stats['103'].totale, 2);
    });
    it('FT-AUTH-10 un profilo cancellato non consente l\'accesso', async () => {
      await admin.doc('buildings/1/members/103').update({ _deleted: true });
      assert.strictEqual((await (await as('member1@qa.test')).call('whoami')).code, 'functions/not-found');
    });
  });

  describe('isolamento tra edifici', () => {
    it('SEC-ISO-01 un member legge il proprio edificio e non l\'altro', async () => {
      const u = await as('member1@qa.test');
      const mine = await fs.getDocs(fs.collection(u.db, 'buildings/1/expenses'));
      assert.strictEqual(mine.size, 3);
      assert.ok(await denied(fs.getDocs(fs.collection(u.db, 'buildings/2/expenses'))));
      assert.ok(await denied(fs.getDoc(fs.doc(u.db, 'buildings/2'))));
    });
    it('SEC-ISO-02 un member non può cercare profili in tutti gli edifici', async () => {
      const u = await as('member1@qa.test');
      assert.ok(await denied(fs.getDocs(fs.query(fs.collectionGroup(u.db, 'members'), fs.where('emailLower', '==', 'admin2@qa.test')))));
    });
    it('SEC-ISO-03 il superAdmin legge tutti gli edifici', async () => {
      const u = await as('superadmin@qa.test');
      assert.strictEqual((await fs.getDocs(fs.collection(u.db, 'buildings'))).size, 2);
      assert.strictEqual((await fs.getDocs(fs.collection(u.db, 'buildings/2/expenses'))).size, 1);
    });
  });

  describe('scritture e matrice ruoli', () => {
    it('FT-SAVE-01 un editor salva una spesa; un member no; un editor non scrive la bacheca', async () => {
      const ed = await as('editor1@qa.test');
      await fs.setDoc(fs.doc(ed.db, 'buildings/1/expenses/1099'), signed(ed, { id: 1099, titolo: 'Nuova', edificioId: 1 }));
      const m = await as('member1@qa.test');
      assert.ok(await denied(fs.setDoc(fs.doc(m.db, 'buildings/1/expenses/1098'), signed(m, { id: 1098, titolo: 'X', edificioId: 1 }))));
      assert.ok(await denied(fs.setDoc(fs.doc(ed.db, 'buildings/1/notices/7099'), signed(ed, { id: 7099, titolo: 'X', edificioId: 1 }))));
    });
    it('SEC-SAVE-02 un admin non scrive nell\'altro edificio', async () => {
      const a = await as('admin1@qa.test');
      assert.ok(await denied(fs.setDoc(fs.doc(a.db, 'buildings/2/expenses/2099'), signed(a, { id: 2099, titolo: 'X', edificioId: 2 }))));
    });
    it('SEC-SAVE-03 un admin non promuove un condomino a superAdmin né ne cambia l\'account', async () => {
      const a = await as('admin1@qa.test');
      const prev = (await fs.getDoc(fs.doc(a.db, 'buildings/1/members/103'))).data();
      const ref = fs.doc(a.db, 'buildings/1/members/103');
      assert.ok(await denied(fs.setDoc(ref, signed(a, { ...prev, superAdmin: true }, prev))));
      assert.ok(await denied(fs.setDoc(ref, signed(a, { ...prev, uid: 'u-attaccante' }, prev))));
      await fs.setDoc(ref, signed(a, { ...prev, nome: 'Marta M.' }, prev));
    });
    it('REL-SAVE-04 admin ed editor che inseriscono insieme non si cancellano i dati', async () => {
      const [a, e] = await Promise.all([as('admin1@qa.test'), as('editor1@qa.test')]);
      await Promise.all([
        fs.setDoc(fs.doc(a.db, 'buildings/1/expenses/1801'), signed(a, { id: 1801, titolo: 'Admin', edificioId: 1 })),
        fs.setDoc(fs.doc(e.db, 'buildings/1/expenses/1802'), signed(e, { id: 1802, titolo: 'Editor', edificioId: 1 })),
      ]);
      const ids = (await admin.collection('buildings/1/expenses').get()).docs.map((d) => d.id);
      assert.ok(ids.includes('1801') && ids.includes('1802') && ids.length === 5);
    });
    it('ROB-SAVE-05 testo con < > accettato; campi di forma sbagliata rifiutati', async () => {
      const a = await as('admin1@qa.test');
      await fs.setDoc(fs.doc(a.db, 'buildings/1/notices/7100'), signed(a, { id: 7100, titolo: 'Quota 5 > 3', edificioId: 1 }));
      assert.ok(await denied(fs.setDoc(fs.doc(a.db, 'buildings/1/minutes/8100'), signed(a, { id: 8100, titolo: 'X', argomenti: 'bilancio', edificioId: 1 }))));
    });
  });

  describe('auditTrail — registro delle modifiche', () => {
    before(async function () { this.timeout(250000); await codaSmaltita(); });
    it('AUD-01 creazione, modifica e cancellazione con autore e valori prima/dopo', async function () {
      this.timeout(90000);
      const ed = await as('editor1@qa.test');
      const ref = fs.doc(ed.db, 'buildings/1/expenses/1500');
      await fs.setDoc(ref, signed(ed, { id: 1500, titolo: 'Ascensore', consuntivo: '100', edificioId: 1 }));
      const created = (await fs.getDoc(ref)).data();
      await fs.setDoc(ref, signed(ed, { id: 1500, titolo: 'Ascensore', consuntivo: '120', edificioId: 1 }, created));
      await fs.setDoc(ref, { ...signed(ed, { id: 1500, titolo: 'Ascensore', consuntivo: '120', edificioId: 1 }, created), _deleted: true, _deletedBy: ed.uid });
      // Attesa lunga: nella suite completa i reset precedenti accodano molti trigger
      // (sul primo test del gruppo l'attesa supera già i 25 secondi).
      const evs = await waitFor(async () => { const e = await auditOf(1500); return e.length >= 3 ? e : null; }, 75000);
      assert.ok(evs, 'eventi di audit non registrati');
      const byType = Object.fromEntries(evs.map((e) => [e.type, e]));
      assert.strictEqual(byType['record.created'].actorUid, 'u-editor1');
      assert.deepStrictEqual(byType['record.updated'].changes.consuntivo, { from: '100', to: '120' });
      assert.strictEqual(byType['record.deleted'].actorUid, 'u-editor1');
      assert.strictEqual(byType['record.updated'].collection, 'expenses');
    });
    it('AUD-08 impostazioni: la voce dice chi le ha salvate, senza i campi tecnici; un salvataggio senza cambi non fa voci', async () => {
      const a = await as('admin1@qa.test');
      const ref = fs.doc(a.db, 'buildings/1/impostazioni/email');
      const salva = (g) => fs.setDoc(ref, { promemoriaAuto: true, giorniPreavviso: g, aggiornatoDa: a.uid, aggiornatoIl: fs.serverTimestamp() });
      await salva(3); await salva(3); await salva(5);
      const evs = await waitFor(async () => { const l = (await auditOf('email')); return l.some((e) => e.changes?.giorniPreavviso?.to === 5) && l.some((e) => e.type === 'record.created') ? l : null; }, 60000);
      assert.ok(evs, 'eventi non registrati');
      assert.ok(evs.every((e) => e.actorUid === a.uid), 'autore mancante');
      const mod = evs.filter((e) => e.type === 'record.updated');
      assert.strictEqual(mod.length, 1);
      assert.deepStrictEqual(Object.keys(mod[0].changes), ['giorniPreavviso']);
    });
    it('AUD-04 le delibere compaiono nel registro con la loro descrizione sintetica', async () => {
      const a = await as('admin1@qa.test');
      await fs.setDoc(fs.doc(a.db, 'buildings/1/resolutions/9600'), signed(a, { id: 9600, descrizioneSintetica: 'Rifacimento tetto', stato: 'approvata', edificioId: 1 }));
      const ev = await waitFor(async () => (await auditOf(9600))[0], 30000);
      assert.ok(ev, 'evento non registrato');
      assert.strictEqual(ev.titolo, 'Rifacimento tetto');
    });
    it('AUD-07 l\'autore di una cancellazione è _updatedBy, non _deletedBy (metadato non attendibile)', async () => {
      const t = new Date();
      await admin.doc('buildings/1/expenses/9610').set({ id: 9610, edificioId: 1, titolo: 'Da cancellare', _createdBy: 'u-editor1', _createdAt: t, _updatedBy: 'u-editor1', _updatedAt: t, _deleted: false });
      await admin.doc('buildings/1/expenses/9610').set({ id: 9610, edificioId: 1, titolo: 'Da cancellare', _createdBy: 'u-editor1', _createdAt: t,
        _updatedBy: 'u-editor1', _updatedAt: new Date(), _deleted: true, _deletedBy: 'u-altro-finto' });
      const ev = await waitFor(async () => (await auditOf(9610)).find((e) => e.type === 'record.deleted'), 30000);
      assert.ok(ev, 'evento di cancellazione non registrato');
      assert.strictEqual(ev.actorUid, 'u-editor1');
    });
    it('AUD-02 la migrazione non genera eventi', async () => {
      await new Promise((r) => setTimeout(r, 1500));
      // (gli eventi role.* sono permessi tolti al condomino già disattivato del seed)
      assert.strictEqual((await admin.collection('auditEvents').where('actorUid', '==', 'backfill').get()).docs.filter((d) => d.data().type.startsWith('record.')).length, 0);
      // (il reset degli emulatori tra un test e l'altro genera eventi 'purged', esclusi)
      assert.strictEqual((await auditOf(1001)).filter((e) => e.type !== 'record.purged').length, 0);
    });
    it('AUD-05 un amministratore che nomina un altro amministratore lascia una voce "Nomina" con il suo nome', async () => {
      const a = await as('admin1@qa.test');
      const ref = fs.doc(a.db, 'buildings/1/members/103');
      const prev = (await fs.getDoc(ref)).data();
      await fs.setDoc(ref, signed(a, { ...prev, isAdmin: true, canEdit: true }, prev));
      const ev = await waitFor(async () => (await admin.collection('auditEvents').where('type', '==', 'role.nominated').get()).docs[0]?.data(), 30000);
      assert.ok(ev, 'nomina non registrata');
      assert.deepStrictEqual([ev.recordId, ev.titolo, ev.role, ev.previousRole, ev.actorUid, ev.buildingId], ['103', 'Marta Member', 'adminEdificio', 'member', 'u-admin1', '1']);
      // togliere il ruolo non è una nomina
      const dopo = (await fs.getDoc(ref)).data();
      await fs.setDoc(ref, signed(a, { ...dopo, isAdmin: false, canEdit: false }, dopo));
      await new Promise((r) => setTimeout(r, 3000));
      assert.strictEqual((await admin.collection('auditEvents').where('type', '==', 'role.nominated').get()).size, 1);
    });
    // QA-CONS-045 (ADV-TECH-011): un trigger riconsegnato per lo stesso evento non duplica la voce del registro.
    it('AUD-06 la stessa consegna registrata due volte lascia una sola voce; voce di nomina e voce di modifica restano distinte', async () => {
      const { scriviEvento } = fnReq('./eventi');
      await scriviEvento(admin, 'evt-prova-1', '', { type: 'record.updated', recordId: 'dup-prova' });
      await scriviEvento(admin, 'evt-prova-1', '', { type: 'record.updated', recordId: 'dup-prova' });
      await scriviEvento(admin, 'evt-prova-1', 'nomina', { type: 'role.nominated', recordId: 'dup-prova' });
      await scriviEvento(admin, 'evt-prova-1', 'nomina', { type: 'role.nominated', recordId: 'dup-prova' });
      assert.deepStrictEqual((await auditOf('dup-prova')).map((e) => e.type).sort(), ['record.updated', 'role.nominated']);
      await scriviEvento(admin, '', '', { type: 'record.updated', recordId: 'dup-prova' }); // senza id dell'evento: come prima
      assert.strictEqual((await auditOf('dup-prova')).length, 3);
    });
    it('AUD-03 un adminEdificio legge solo le voci del suo condominio e non può scrivere nel registro', async () => {
      const a = await as('admin1@qa.test');
      // Voci proprie: quelle dei dati di prova le scrive il trigger, con un ritardo variabile.
      for (const buildingId of ['1', '2']) await admin.collection('auditEvents').doc('aud03-' + buildingId).set({ type: 'record.updated', recordId: 'aud03', buildingId, at: new Date() });
      const reg = fs.collection(a.db, 'auditEvents');
      const sue = await fs.getDocs(fs.query(reg, fs.where('buildingId', '==', '1'), fs.orderBy('at', 'desc'), fs.limit(200)));
      assert.ok(sue.docs.some((d) => d.id === 'aud03-1'), 'la voce del suo condominio non si legge');
      assert.deepStrictEqual(sue.docs.filter((d) => d.data().buildingId !== '1').map((d) => d.id), []);
      assert.ok(await denied(fs.getDocs(reg)));
      assert.ok(await denied(fs.getDocs(fs.query(reg, fs.where('buildingId', '==', '2')))));
      assert.ok(await denied(fs.addDoc(reg, { type: 'falso', buildingId: '1' })));
    });
    it('AUD-09 scheda del condominio e configurazione: voce con autore e contenuto; il Super Admin è indicato come gestore', async () => {
      const s = await as('superadmin@qa.test');
      await fs.setDoc(fs.doc(s.db, 'buildings/1'), { indirizzo: 'Via Prova 9', _updatedBy: s.uid, _updatedAt: fs.serverTimestamp() }, { merge: true });
      await fs.setDoc(fs.doc(s.db, 'appdata/cm_categorie'), { value: JSON.stringify([{ id: 'x', label: 'Prova' }]), _updatedBy: s.uid });
      await fs.setDoc(fs.doc(s.db, 'buildings/1/expenses/9630'), signed(s, { id: 9630, titolo: 'Del gestore', consuntivo: '5', edificioId: 1 }));
      const trova = (id, f) => waitFor(async () => (await auditOf(id)).find((e) => e.actorUid === s.uid && f(e)), 60000);
      const [ed, conf, spesa] = await Promise.all([trova('1', (e) => e.collection === 'buildings'), trova('cm_categorie', () => true), trova(9630, () => true)]);
      assert.ok(ed && conf && spesa, 'voce mancante');
      assert.deepStrictEqual([ed.buildingId, ed.changes.indirizzo.to, ed.gestore, spesa.gestore], ['1', 'Via Prova 9', true, true]);
      assert.deepStrictEqual([conf.buildingId, conf.collection, conf.gestore], [null, 'appdata', true]);
      if (conf.type === 'record.updated') assert.ok(JSON.stringify(conf.changes.valore.to).includes('Prova'));
      const a = await as('admin1@qa.test');
      await fs.setDoc(fs.doc(a.db, 'buildings/1/expenses/9631'), signed(a, { id: 9631, titolo: 'Amm', consuntivo: '5', edificioId: 1 }));
      assert.strictEqual((await waitFor(async () => (await auditOf(9631))[0], 30000)).gestore, undefined);
    });
    it('AUD-10 conTentativi: riprova un intoppo passeggero, non nasconde un errore che resta', async () => {
      const { conTentativi } = fnReq('./eventi');
      let n = 0;
      assert.strictEqual(await conTentativi(async () => { if (++n < 3) throw new Error('passeggero'); return 'ok'; }, [1, 1, 1]), 'ok');
      n = 0;
      await assert.rejects(conTentativi(async () => { n++; throw new Error('resta'); }, [1, 1]), /resta/);
      assert.strictEqual(n, 3);
    });
    it('AUD-11 nomina e revoca di un amministratore: una email ciascuna al Super Admin, con chi l\'ha fatta', async () => {
      const a = await as('admin1@qa.test');
      const ref = fs.doc(a.db, 'buildings/1/members/103');
      const avvisi = async () => (await admin.collection('serviceAlerts').get()).docs.map((d) => d.data()).filter((v) => v.tipo === 'ruolo' && v.stato === 'simulata');
      const prev = (await fs.getDoc(ref)).data();
      await fs.setDoc(ref, signed(a, { ...prev, isAdmin: true, canEdit: true }, prev));
      const [su] = await waitFor(async () => { const l = await avvisi(); return l.length ? l : null; }, 40000) || [];
      assert.ok(su, 'avviso di nomina mancante');
      assert.match(su.oggetto, /nuovo amministratore/);
      assert.deepStrictEqual(su.destinatari, ['superadmin@qa.test']);
      const dopo = (await fs.getDoc(ref)).data();
      await fs.setDoc(ref, signed(a, { ...dopo, username: 'Zeta' }, dopo)); // una modifica qualunque non avvisa
      await fs.setDoc(ref, signed(a, { ...dopo, isAdmin: false, canEdit: false }, dopo));
      const due = await waitFor(async () => { const l = await avvisi(); return l.length >= 2 ? l : null; }, 40000);
      assert.ok(due?.some((v) => /revocato/.test(v.oggetto)), 'avviso di revoca mancante');
      assert.strictEqual(due.length, 2);
    });
    it('AUD-12 avvisi sulle nomine: stessa consegna una sola email, non più di 20 in un giorno', async () => {
      process.env.FUNCTIONS_EMULATOR = 'true';
      const { avvisaRuolo, MAX_GIORNO } = fnReq('./avvisi-ruoli');
      const v = (id) => avvisaRuolo({ id, buildingId: '1', persona: 'P', attore: 'A', nominato: true });
      assert.strictEqual(await v('e1'), 'inviata');
      assert.strictEqual(await v('e1'), 'già inviata');
      await Promise.all(Array.from({ length: MAX_GIORNO }, (_, i) => admin.doc('serviceAlerts/ruolo_z' + i).set({ tipo: 'ruolo', stato: 'simulata', creatoIl: new Date() })));
      assert.strictEqual(await v('e2'), 'troppi');
    });
    it('AUD-07 quote: solo le righe cambiate, intere anche con 60 condomini; riepilogo di importo e persona', async () => {
      const t = new Date();
      const split = Array.from({ length: 60 }, (_, i) => ({ id: 1700000000000 + i, perc: 1.66, locked: false }));
      const base = { id: 9620, edificioId: 1, titolo: 'Tante quote', data: '2026-05-01', preventivo: '100', _createdBy: 'u-editor1', _createdAt: t, _updatedBy: 'u-editor1', _deleted: false };
      await admin.doc('buildings/1/expenses/9620').set({ ...base, split, _updatedAt: t });
      const dopo = split.map((x, i) => i === 40 ? { ...x, perc: 2.5 } : x).filter((x, i) => i !== 59);
      await admin.doc('buildings/1/expenses/9620').set({ ...base, split: dopo, _updatedAt: new Date() });
      const ev = await waitFor(async () => (await auditOf(9620)).find((e) => e.type === 'record.updated'), 30000);
      assert.deepStrictEqual(ev.changes.split, { from: [{ id: 1700000000040, perc: 1.66 }, { id: 1700000000059, perc: 1.66 }], to: [{ id: 1700000000040, perc: 2.5 }] });
      assert.deepStrictEqual(ev.riepilogo, { data: '2026-05-01', preventivo: '100' });
      await admin.doc('buildings/1/payments/9621').set({ id: 9621, edificioId: 1, condominoId: 103, importo: '50', data: '2026-05-02', descrizione: 'Rata', _createdBy: 'u-editor1', _createdAt: t, _updatedBy: 'u-editor1', _updatedAt: t, _deleted: false });
      const ver = await waitFor(async () => (await auditOf(9621))[0], 30000);
      assert.deepStrictEqual([ver.type, ver.titolo, ver.riepilogo], ['record.created', 'Rata', { data: '2026-05-02', importo: '50', condominoId: 103 }]);
    });
  });

  describe('backup giornaliero e ripristino', () => {
    before(async function () { this.timeout(250000); await codaSmaltita(); });
    const bucket = () => getStorage().bucket('demo-qa.appspot.com');
    it('BAK-01 backup, database svuotato, ripristino: dati identici e nessun falso evento di audit', async () => {
      // Il seed di questo test ha appena accodato i suoi trigger: se la voce "creata" di cm_config arrivasse nel registro
      // dopo lo svuotamento sembrerebbe generata dal ripristino (falso allarme, circa 1 volta su 6).
      assert.ok(await waitFor(async () => (await auditOf('cm_config')).length > 0, 60000), 'voce del seed non arrivata');
      await codaSmaltita();
      const prima = (await admin.doc('buildings/1/expenses/1003').get()).data();
      const res = await backupLib.runBackup(admin, bucket());
      assert.ok(res.docs > 40, 'backup troppo piccolo: ' + res.docs);
      const [buf] = await bucket().file(res.file).download();
      const backup = JSON.parse(buf.toString());
      // svuota tutto il database
      await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
      assert.strictEqual((await admin.collection('buildings').get()).size, 0);
      await backupLib.restoreBackup(admin, backup);
      const dopo = (await admin.doc('buildings/1/expenses/1003').get()).data();
      assert.strictEqual(dopo.titolo, prima.titolo);
      assert.deepStrictEqual(dopo.split, prima.split);
      assert.strictEqual(dopo._createdAt.toMillis(), prima._createdAt.toMillis());
      assert.ok(await verify(admin), 'dopo il ripristino i dati non combaciano');
      assert.ok((await admin.doc('appdata/cm_config').get()).exists);
      await new Promise((r) => setTimeout(r, 4000));
      const giaNelBackup = new Set(Object.keys(backup.collections.auditEvents || {})); // voci vere di prima, tornate con il ripristino
      const falsi = (await admin.collection('auditEvents').get()).docs.filter((d) => !giaNelBackup.has(d.id)).map((d) => d.data()).filter((e) => e.type === 'record.created').map((e) => e.collection + '/' + e.recordId);
      assert.deepStrictEqual(falsi, [], 'il ripristino ha generato eventi di creazione');
    });
    it('BAK-07 più documenti insieme, mai oltre 50 richieste: stesso contenuto e stesso ordine', async () => {
      const finto = (path, livello) => ({ id: path.split('/').pop(), path, get: async () => ({ docs: Array.from({ length: livello ? 7 : 130 }, (_, i) => ({ id: 'd' + i, data: () => ({ n: i }), ref: { listCollections: async () => {
        attive++; massimo = Math.max(massimo, attive); await new Promise((r) => setTimeout(r, 2)); attive--;
        return livello ? [] : [finto(path + '/d' + i + '/figli', 1)];
      } } })) }) });
      let attive = 0, massimo = 0;
      const b = await backupLib.buildBackup({ listCollections: async () => [finto('radice', 0)] });
      assert.strictEqual(b.docs, 130 + 130 * 7);
      assert.ok(massimo > 10 && massimo <= 50, 'insieme: ' + massimo);
      assert.deepStrictEqual(Object.keys(b.collections.radice).slice(0, 3), ['d0', 'd1', 'd2']);
      assert.deepStrictEqual(b.collections.radice.d129.subcollections.figli.d6, { data: { n: 6 } });
      const rotto = { listCollections: async () => [{ id: 'x', get: async () => ({ docs: [{ id: 'a', data: () => ({}), ref: { listCollections: async () => { throw new Error('rete'); } } }] }) }] };
      await assert.rejects(backupLib.buildBackup(rotto), /rete/, 'un documento non letto fa fallire il backup, non lo lascia a metà');
    });
    it('BAK-02 tiene 30 giorni di copie e cancella le più vecchie', async () => {
      await bucket().file('backups/2020-01-01.json').save('{}');
      await bucket().file('backups/altro-file.txt').save('x');
      const res = await backupLib.runBackup(admin, bucket());
      assert.strictEqual(res.removed, 1);
      assert.ok(!(await bucket().file('backups/2020-01-01.json').exists())[0]);
      assert.ok((await bucket().file('backups/altro-file.txt').exists())[0], 'cancellato un file che non è un backup');
    });
    it('BAK-03 un file che non è un backup viene rifiutato dal ripristino', async () => {
      await assert.rejects(backupLib.restoreBackup(admin, { collections: {} }), /non riconosciuto/);
    });
    // QA-CONS-013 (ADV-TECH-006): ripristinando un database vuoto nessun avviso già inviato riparte per email.
    it('BAK-06 un avviso già inviato e poi corretto, dopo backup, svuotamento e ripristino, non rispedisce l\'email', async () => {
      const a = await as('admin1@qa.test');
      const invii = async () => (await admin.collection('buildings/1/invii').get()).docs.map((d) => d.id);
      const avviso = (extra) => ({ id: 9101, titolo: 'Acqua chiusa', testo: 'Martedì.', edificioId: 1, notificaEmail: 'c1', notificaDestinatari: [103], ...extra });
      const ref = fs.doc(a.db, 'buildings', '1', 'notices', '9101');
      await fs.setDoc(ref, signed(a, avviso({})));
      assert.ok(await waitFor(async () => (await invii()).length === 1, 30000), 'primo invio non registrato');
      await new Promise((r) => setTimeout(r, 1500));
      const prev = (await fs.getDoc(ref)).data();
      await fs.setDoc(ref, signed(a, avviso({ testo: 'Mercoledì.' }), prev)); // stesso codice: solo correzione, _updatedAt cambia
      await new Promise((r) => setTimeout(r, 2500));
      const res = await backupLib.runBackup(admin, bucket());
      const [buf] = await bucket().file(res.file).download();
      await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
      await backupLib.restoreBackup(admin, JSON.parse(buf.toString()));
      await new Promise((r) => setTimeout(r, 6000));
      assert.strictEqual((await invii()).length, 1, 'il ripristino ha rispedito l\'email: ' + (await invii()).join(', '));
    });
    it('BAK-04 backup notturno: esito salvato prima della copia su Drive; copia fallita non annulla il backup', async () => {
      const status = () => admin.doc('appSettings/backupStatus').get().then((s) => s.data());
      let durante;
      const drive = await backupLib.backupNotturno(admin, bucket(), { copia: async (body, giorno) => {
        durante = await status();
        assert.ok(JSON.parse(body).collections, 'la copia riceve il backup');
        assert.match(giorno, /^\d{4}-\d{2}-\d{2}$/);
        return { ok: true, configurata: true, file: `condominio-${giorno}.json.gz` };
      } });
      // se la funzione venisse interrotta durante la copia, resterebbe questo
      assert.strictEqual(durante.ok, true);
      assert.strictEqual(durante.drive.ok, false);
      assert.strictEqual(durante.drive.error, backupLib.COPIA_NON_CONCLUSA);
      assert.strictEqual(drive.ok, true);
      const dopo = await status();
      assert.strictEqual(dopo.ok, true);
      assert.deepStrictEqual([dopo.drive.ok, dopo.drive.error], [true, undefined]);
      assert.ok(dopo.secondi >= 0 && dopo.secondi < 60, 'durata: ' + dopo.secondi);
      assert.ok(!('body' in dopo), 'il contenuto del backup non va nell\'esito');

      await backupLib.backupNotturno(admin, bucket(), { copia: async () => { throw new Error('Google Drive non ha risposto entro 120 secondi'); } });
      const fallita = await status();
      assert.strictEqual(fallita.ok, true, 'il backup principale resta riuscito');
      assert.deepStrictEqual([fallita.drive.ok, fallita.drive.configurata], [false, true]);
      assert.match(fallita.drive.error, /120 secondi/);
    });
    it('BAK-05 una pulizia che fallisce non fa fallire il backup né salta la copia su Drive', async () => {
      const status = () => admin.doc('appSettings/backupStatus').get().then((s) => s.data());
      let copiato = false;
      await backupLib.backupNotturno(admin, bucket(), {
        pulisci: async () => { throw new Error('indice mancante'); },
        copia: async () => { copiato = true; return { ok: true, configurata: true, file: 'x.json.gz' }; },
      });
      const s = await status();
      assert.strictEqual(copiato, true, 'la copia su Drive è partita');
      assert.strictEqual(s.ok, true, 'il backup resta riuscito');
      assert.strictEqual(s.drive.ok, true);
      assert.deepStrictEqual([s.pulizia.ok, s.pulizia.error], [false, 'indice mancante']);
    });
  });

  describe('setUserRole', () => {
    // Decisione del 2026-10-15: l'amministratore nomina nel proprio condominio, con limiti.
    it('SEC-ROLE-01 un adminEdificio assegna ruoli solo nel suo condominio, mai superAdmin, mai a chi sta altrove', async () => {
      const a = await as('admin1@qa.test');
      const ok = await a.call('setUserRole', { targetUid: 'u-member1', role: 'editor', buildingId: '1' });
      assert.ok(ok.ok, ok.message);
      assert.deepStrictEqual(await claimsOf('u-member1'), { role: 'editor', buildingId: '1' });
      const ev = (await admin.collection('auditEvents').where('targetUid', '==', 'u-member1').where('type', '==', 'role.assigned').get()).docs[0]?.data();
      assert.strictEqual(ev?.actorUid, 'u-admin1');
      const negato = async (dati) => (await a.call('setUserRole', dati)).code;
      assert.strictEqual(await negato({ targetUid: 'u-member1', role: 'superAdmin' }), 'functions/permission-denied');
      assert.strictEqual(await negato({ targetUid: 'u-member2', role: 'editor', buildingId: '2' }), 'functions/permission-denied');
      assert.strictEqual(await negato({ targetUid: 'u-member2', role: 'editor', buildingId: '1' }), 'functions/permission-denied');
      assert.strictEqual(await negato({ targetUid: 'u-super', role: 'member', buildingId: '1' }), 'functions/permission-denied');
      assert.strictEqual(await negato({ targetUid: 'u-disabled', role: 'editor', buildingId: '1' }), 'functions/permission-denied');
      assert.strictEqual(await negato({ targetUid: 'u-admin1', role: 'member', buildingId: '1' }), 'functions/permission-denied');
      assert.strictEqual((await claimsOf('u-admin1')).role, 'adminEdificio');
      const m = await (await as('editor1@qa.test')).call('setUserRole', { targetUid: 'u-member1', role: 'adminEdificio', buildingId: '1' });
      assert.strictEqual(m.code, 'functions/permission-denied');
    });
    it('FT-ROLE-02 il superAdmin assegna un ruolo e lascia traccia', async () => {
      const r = await (await as('superadmin@qa.test')).call('setUserRole', { targetUid: 'u-member1', role: 'editor', buildingId: '1' });
      assert.ok(r.ok, r.message);
      assert.strictEqual((await admin.collection('auditEvents').where('type', '==', 'role.assigned').get()).size, 1);
    });
    it('FT-ROLE-03 edificio inesistente → invalid-argument', async () => {
      const r = await (await as('superadmin@qa.test')).call('setUserRole', { targetUid: 'u-member1', role: 'member', buildingId: '99' });
      assert.strictEqual(r.code, 'functions/invalid-argument');
    });
    // QA-CONS-011 (ADV-TECH-008, ADV-FUNC-023): le operazioni sensibili rileggono il ruolo dal
    // database. Il token resta quello di prima (claim ancora validi), come nella finestra di un'ora.
    it('SEC-ROLE-02 amministratore declassato con il token ancora valido: niente ruoli, niente email, niente verifica', async () => {
      const a = await as('admin1@qa.test');
      assert.strictEqual((await a.call('verificaEmail', { buildingId: '1', email: 'x@qa.test' })).ok, true, 'prima del declassamento funziona');
      await admin.doc('buildings/1/members/101').update({ isAdmin: false, canEdit: false });
      const set = await a.call('setUserRole', { targetUid: 'u-member1', role: 'editor', buildingId: '1' });
      assert.strictEqual(set.code, 'functions/permission-denied');
      assert.strictEqual((await claimsOf('u-member1')).role, 'member', 'nessun ruolo cambiato');
      const PDF = Buffer.from('%PDF-1.4\n%prova\n%%EOF').toString('base64');
      const mail = await a.call('inviaEmail', { tipo: 'rendiconto', buildingId: '1', destinatari: [103], allegato: { nome: 'x.pdf', base64: PDF } });
      assert.strictEqual(mail.code, 'functions/permission-denied');
      assert.strictEqual((await a.call('verificaEmail', { buildingId: '1', email: 'x@qa.test' })).code, 'functions/permission-denied');
    });
    it('SEC-ROLE-03 amministratore uscito (data di uscita passata) con il token ancora valido: stesso blocco', async () => {
      const a = await as('admin1@qa.test');
      await admin.doc('buildings/1/members/101').update({ dataUscita: '2020-01-01' });
      const set = await a.call('setUserRole', { targetUid: 'u-member1', role: 'editor', buildingId: '1' });
      assert.strictEqual(set.code, 'functions/permission-denied');
    });
    it('SEC-ROLE-04 superAdmin che non risulta più né in cm_config né in roles: bloccato; chi lo è ancora, no', async () => {
      const s = await as('superadmin@qa.test');
      assert.ok((await s.call('setUserRole', { targetUid: 'u-member1', role: 'member', buildingId: '1' })).ok);
      await admin.doc('appdata/cm_config').set({ superAdminUid: 'altro' });
      assert.ok((await s.call('setUserRole', { targetUid: 'u-member1', role: 'member', buildingId: '1' })).ok, 'roles/ lo conferma ancora');
      await admin.doc('roles/u-super').set({ role: 'member', buildingId: '1' });
      assert.strictEqual((await s.call('setUserRole', { targetUid: 'u-member1', role: 'member', buildingId: '1' })).code, 'functions/permission-denied');
    });
    // QA-CONS-002: con superAdminSoloGoogle attivo la password non basta più al Super Admin.
    it('SEC-ROLE-05 superAdminSoloGoogle: con la password il Super Admin è bloccato, senza l\'opzione no', async () => {
      const s = await as('superadmin@qa.test');
      const dati = { targetUid: 'u-member1', role: 'member', buildingId: '1' };
      assert.ok((await s.call('setUserRole', dati)).ok, 'senza opzione funziona');
      await admin.doc('appdata/cm_config').set({ superAdminUid: s.uid, superAdminSoloGoogle: true });
      assert.strictEqual((await s.call('setUserRole', dati)).code, 'functions/permission-denied');
      await admin.doc('appdata/cm_config').set({ superAdminUid: s.uid, superAdminSoloGoogle: false });
      assert.ok((await s.call('setUserRole', dati)).ok, 'opzione spenta: di nuovo ammesso');
    });
    it('SEC-ROLE-07 nemmeno il Super Admin cambia il proprio ruolo', async () => {
      const s = await as('superadmin@qa.test');
      for (const dati of [{ role: 'member', buildingId: '1' }, { role: 'superAdmin' }]) {
        assert.strictEqual((await s.call('setUserRole', { targetUid: s.uid, ...dati })).code, 'functions/permission-denied');
      }
      assert.strictEqual((await claimsOf(s.uid)).role, 'superAdmin');
    });
    it('SEC-ROLE-06 providerAmmesso: solo google.com passa quando l\'opzione è attiva', () => {
      // In un processo a parte: caricare ruolo.js qui metterebbe in cache notifiche.js prima degli altri test.
      const script = [
        "const { providerAmmesso: p } = require('./ruolo');",
        "const on = { superAdminSoloGoogle: true };",
        "const g = { firebase: { sign_in_provider: 'google.com' } }, pw = { firebase: { sign_in_provider: 'password' } };",
        "console.log(JSON.stringify([p(g, on), p(pw, on), p({}, on), p(pw, {}), p(pw, undefined)]));",
      ].join('\n');
      const out = require('child_process').execFileSync(process.execPath, ['-e', script],
        { cwd: require('path').join(__dirname, '..', 'functions'), env: { ...process.env, FUNCTIONS_EMULATOR: 'true' } }).toString();
      assert.deepStrictEqual(JSON.parse(out.trim().split('\n').pop()), [true, false, false, true, true]);
    });
  });

  // Audit 2026-10-15: cambiare il record di un condomino allinea i permessi del
  // suo account (functions/permessi.js), ma solo verso il basso.
  describe('permessi dei condomini archiviati o declassati', () => {
    // permessi.js carica notifiche.js: nessuna email reale (come negli altri test)
    const permessi = () => { process.env.FUNCTIONS_EMULATOR = 'true'; return fnReq('./permessi')._test; };
    const modifica = async (a, id, cambi) => {
      const ref = fs.doc(a.db, `buildings/1/members/${id}`);
      const prev = (await fs.getDoc(ref)).data();
      await fs.setDoc(ref, signed(a, { ...prev, ...cambi }, prev));
    };
    it('PERM-01 archiviato dall\'amministratore: permessi tolti, token revocati, traccia nel registro', async () => {
      const a = await as('admin1@qa.test');
      const prima = (await adminAuth().getUser('u-member1')).tokensValidAfterTime;
      // tokensValidAfterTime ha la precisione del secondo: senza attesa, su una
      // macchina veloce la revoca può cadere nello stesso secondo del seed.
      await new Promise((r) => setTimeout(r, 1100));
      await modifica(a, 103, { disabled: true, dataUscita: '2026-01-01' });
      assert.ok(await waitFor(async () => !(await claimsOf('u-member1')).role, 30000), 'permessi non tolti');
      assert.strictEqual((await admin.doc('roles/u-member1').get()).data().role, null);
      assert.notStrictEqual((await adminAuth().getUser('u-member1')).tokensValidAfterTime, prima, 'token non revocati');
      const ev = await waitFor(async () => (await admin.collection('auditEvents').where('targetUid', '==', 'u-member1').get()).docs[0]?.data());
      assert.deepStrictEqual([ev.type, ev.previousRole, ev.actorUid], ['role.revoked', 'member', 'u-admin1']);
    });
    it('PERM-02 tolto "Modifica" a un editor: diventa member dello stesso edificio', async () => {
      await modifica(await as('admin1@qa.test'), 102, { canEdit: false });
      const c = await waitFor(async () => { const x = await claimsOf('u-editor1'); return x.role === 'member' ? x : null; }, 30000);
      assert.deepStrictEqual(c, { role: 'member', buildingId: '1' });
    });
    it('PERM-03 nessun aumento di permessi dal record: un admin che segna "isAdmin" non promuove', async () => {
      const a = await as('admin1@qa.test');
      await modifica(a, 103, { isAdmin: true, canEdit: true });
      await modifica(a, 103, { nome: 'Marta M.' }); // seconda scrittura: quando arriva il suo trigger, il primo è passato
      await new Promise((r) => setTimeout(r, 4000));
      assert.deepStrictEqual(await claimsOf('u-member1'), { role: 'member', buildingId: '1' });
    });
    it('PERM-04 non tocca il superAdmin né chi ha i permessi di un altro edificio', async () => {
      const { riduciPermessi } = permessi();
      assert.strictEqual(await riduciPermessi('u-super', '1', null, 'test'), false);
      assert.strictEqual(await riduciPermessi('u-member2', '1', null, 'test'), false);
      assert.deepStrictEqual(await claimsOf('u-member2'), { role: 'member', buildingId: '2' });
      assert.strictEqual((await claimsOf('u-super')).role, 'superAdmin');
    });
    it('PERM-05 controllo notturno: chi arriva alla data di uscita perde i permessi', async () => {
      await admin.doc('buildings/1/members/103').update({ dataUscita: '2999-01-01' });
      await new Promise((r) => setTimeout(r, 2000));
      assert.strictEqual((await claimsOf('u-member1')).role, 'member', 'uscita futura: permessi ancora validi');
      const { revocaUsciti } = permessi();
      assert.ok(await revocaUsciti('2999-01-01') >= 1);
      assert.ok(!(await claimsOf('u-member1')).role);
      assert.strictEqual((await claimsOf('u-admin1')).role, 'adminEdificio');
    });
    // Non regressione: l'uso normale non deve togliere permessi né scollegare nessuno.
    it('PERM-06 modifica qualunque di un condomino attivo: stessi permessi, nessuna revoca dei token', async () => {
      const prima = (await adminAuth().getUser('u-editor1')).tokensValidAfterTime;
      await modifica(await as('admin1@qa.test'), 102, { note: 'nuovo numero' });
      await new Promise((r) => setTimeout(r, 4000));
      assert.deepStrictEqual(await claimsOf('u-editor1'), { role: 'editor', buildingId: '1' });
      assert.strictEqual((await adminAuth().getUser('u-editor1')).tokensValidAfterTime, prima, 'token revocati senza motivo');
    });
    it('PERM-07 promozione dall\'app (setUserRole, poi record salvato): il permesso nuovo resta', async () => {
      // I trigger delle scritture del seed (migrazione e separazione dei contatti)
      // allineano i permessi al record di allora: devono finire prima della promozione.
      await new Promise((r) => setTimeout(r, 4000));
      const r = await (await as('superadmin@qa.test')).call('setUserRole', { targetUid: 'u-member1', role: 'editor', buildingId: '1' });
      assert.ok(r.ok, r.message);
      await modifica(await as('superadmin@qa.test'), 103, { canEdit: true });
      await modifica(await as('admin1@qa.test'), 103, { nome: 'Marta M.' }); // scrittura successiva qualunque
      await new Promise((r) => setTimeout(r, 4000));
      assert.deepStrictEqual(await claimsOf('u-member1'), { role: 'editor', buildingId: '1' });
    });
    // Due schede collegate allo stesso account nello stesso condominio: una vecchia chiusa e una nuova attiva.
    // La vecchia non deve togliere i permessi che dà la nuova (emerso da FT-AUTH-15, rosso solo ogni tanto).
    const dueSchede = async (uid, vecchia, nuova, edificio = '1') => {
      const ora = new Date(), rif = admin.doc(`buildings/1/members/${vecchia}`), prima = (await rif.get()).data();
      await admin.doc(`buildings/${edificio}/members/140`).set({ id: 140, nome: 'Scheda nuova', appartamento: 'Int. 9', edificioId: Number(edificio), isAdmin: false, canEdit: false, superAdmin: false, uid,
        _createdAt: ora, _createdBy: 'u-super', _updatedAt: ora, _updatedBy: 'u-super', _deleted: false, ...nuova });
      await rif.update({ disabled: true, _updatedBy: 'u-super', _updatedAt: new Date() });
      return { rif, prima };
    };
    it('PERM-10 vecchia scheda chiusa, nuova attiva: né il trigger né il controllo notturno tolgono i permessi', async () => {
      const { rif, prima } = await dueSchede('u-editor1', 102, { canEdit: true });
      await codaSmaltita();
      const token = (await adminAuth().getUser('u-editor1')).tokensValidAfterTime;
      await permessi().allineaPermessi(rif, prima);
      assert.deepStrictEqual(await claimsOf('u-editor1'), { role: 'editor', buildingId: '1' }, 'tolti dal trigger');
      await permessi().revocaUsciti();
      assert.deepStrictEqual(await claimsOf('u-editor1'), { role: 'editor', buildingId: '1' }, 'tolti dal controllo notturno');
      // Account scollegato dalla vecchia scheda: vale ancora la nuova.
      await rif.update({ uid: null, _updatedAt: new Date() });
      await permessi().allineaPermessi(rif, prima);
      assert.deepStrictEqual(await claimsOf('u-editor1'), { role: 'editor', buildingId: '1' }, 'tolti scollegando la vecchia scheda');
      assert.strictEqual((await adminAuth().getUser('u-editor1')).tokensValidAfterTime, token, 'token revocati senza motivo');
    });
    it('PERM-11 amministratore disattivato con una seconda scheda di sola lettura: scende a member, non resta amministratore', async () => {
      const { rif, prima } = await dueSchede('u-admin1', 101, {});
      await permessi().allineaPermessi(rif, prima);
      assert.deepStrictEqual(await claimsOf('u-admin1'), { role: 'member', buildingId: '1' });
      // Stesso esito dal controllo notturno, anche se il ruolo risulta assegnato dopo l'ultima scrittura delle schede.
      await codaSmaltita();
      await adminAuth().setCustomUserClaims('u-admin1', { role: 'adminEdificio', buildingId: '1' });
      await admin.doc('roles/u-admin1').set({ role: 'adminEdificio', buildingId: '1', updatedAt: new Date() });
      await permessi().revocaUsciti();
      assert.deepStrictEqual(await claimsOf('u-admin1'), { role: 'member', buildingId: '1' });
    });
    it('PERM-12 seconda scheda chiusa, eliminata o di un altro condominio: i permessi si perdono', async () => {
      for (const [nuova, edificio] of [[{ disabled: true }, '1'], [{ _deleted: true }, '1'], [{ dataUscita: '2026-01-01' }, '1'], [{}, '2']]) {
        await seed();
        const { rif, prima } = await dueSchede('u-editor1', 102, nuova, edificio);
        await permessi().allineaPermessi(rif, prima);
        assert.ok(!(await claimsOf('u-editor1')).role, 'permessi rimasti con ' + JSON.stringify(nuova) + ' in ' + edificio);
      }
    });
    it('PERM-13 ruolo assegnato dopo la chiusura della vecchia scheda: un suo trigger in ritardo non lo abbassa', async () => {
      const { rif, prima } = await dueSchede('u-editor1', 102, {});
      await codaSmaltita();
      const r = await (await as('superadmin@qa.test')).call('setUserRole', { targetUid: 'u-editor1', role: 'editor', buildingId: '1' });
      assert.ok(r.ok, r.message);
      await permessi().allineaPermessi(rif, prima);
      assert.deepStrictEqual(await claimsOf('u-editor1'), { role: 'editor', buildingId: '1' });
    });
  });

  // Audit 2026-12-27: i permessi stanno fuori dal database, quindi un ripristino non li riporta indietro da solo.
  describe('permessi dopo un ripristino', () => {
    it('PERM-09 si riportano alle schede ripristinate, solo in meno, anche se il ruolo risulta assegnato dopo', async () => {
      await new Promise((r) => setTimeout(r, 3000)); // trigger delle prove precedenti
      const { riallineaDopoRipristino } = fnReq('./permessi')._test;
      const claims = async (uid) => (await adminAuth().getUser(uid)).customClaims || {};
      const scheda = admin.doc('buildings/1/members/103'), ruolo = admin.doc('roles/u-member1');
      const [s0, r0, c0] = [(await scheda.get()).data(), (await ruolo.get()).data(), await claims('u-member1')];
      const daQui = Date.now();
      try {
        // Scheda del backup (condomino semplice, scritta tempo fa); account promosso dopo quel backup.
        await scheda.set({ ...s0, isAdmin: false, canEdit: false, disabled: false, dataUscita: null, _deleted: false, uid: 'u-member1', _updatedAt: new Date(daQui - 86400000), _restoredAt: new Date() });
        await new Promise((r) => setTimeout(r, 3000));
        await adminAuth().setCustomUserClaims('u-member1', { role: 'adminEdificio', buildingId: '1' });
        await ruolo.set({ role: 'adminEdificio', buildingId: '1', updatedAt: new Date() });
        const altri = { admin: await claims('u-admin1'), editor: await claims('u-editor1'), sup: await claims('u-super') };
        const e = await riallineaDopoRipristino('prova');
        assert.deepStrictEqual(e.ridotti.filter((x) => x.uid === 'u-member1'), [{ uid: 'u-member1', da: 'adminEdificio', a: 'member' }]);
        assert.deepStrictEqual(await claims('u-member1'), { role: 'member', buildingId: '1' });
        assert.deepStrictEqual({ admin: await claims('u-admin1'), editor: await claims('u-editor1'), sup: await claims('u-super') }, altri, 'gli altri non cambiano');
        assert.deepStrictEqual((await riallineaDopoRipristino('prova')).ridotti, [], 'la seconda volta non c\'è più niente da fare');
        // La scheda dice di più: si elenca, non si alza da solo.
        await scheda.update({ isAdmin: true });
        assert.deepStrictEqual((await riallineaDopoRipristino('prova')).daAlzare.filter((x) => x.uid === 'u-member1'), [{ uid: 'u-member1', da: 'member', a: 'adminEdificio', buildingId: '1' }]);
        assert.strictEqual((await claims('u-member1')).role, 'member');
        // Scheda cancellata: nessun permesso.
        await scheda.update({ _deleted: true });
        await riallineaDopoRipristino('prova');
        assert.ok(!(await claims('u-member1')).role);
      } finally {
        await scheda.set(s0); await new Promise((r) => setTimeout(r, 3000));
        if (r0) await ruolo.set(r0); await adminAuth().setCustomUserClaims('u-member1', c0);
      }
    });
  });

  // QA-CONS-012 (ADV-TECH-005): senza attese, con il trigger che arriva in ritardo sul record ancora vecchio.
  describe('permessi: promozione e trigger in ritardo', () => {
    const permessi = () => { process.env.FUNCTIONS_EMULATOR = 'true'; return fnReq('./permessi')._test; };
    it('PERM-08 setUserRole, poi allineaPermessi sul record ancora vecchio: resta editor; un declassamento successivo del record vale', async () => {
      const { allineaPermessi } = permessi();
      const ref = admin.doc('buildings/1/members/103');
      const prima = (await ref.get()).data();
      const r = await (await as('superadmin@qa.test')).call('setUserRole', { targetUid: 'u-member1', role: 'editor', buildingId: '1' });
      assert.ok(r.ok, r.message);
      await allineaPermessi(ref, prima); // il trigger di una scrittura precedente arriva ora
      assert.deepStrictEqual(await claimsOf('u-member1'), { role: 'editor', buildingId: '1' });
      await new Promise((r2) => setTimeout(r2, 100));
      await ref.update({ canEdit: true, _updatedBy: 'u-admin1', _updatedAt: new Date() }); // il record salvato dall'app
      await allineaPermessi(ref, prima);
      assert.deepStrictEqual(await claimsOf('u-member1'), { role: 'editor', buildingId: '1' });
      await new Promise((r2) => setTimeout(r2, 100));
      await ref.update({ canEdit: false, _updatedBy: 'u-admin1', _updatedAt: new Date() }); // declassamento deciso dopo
      await allineaPermessi(ref, prima);
      assert.deepStrictEqual(await claimsOf('u-member1'), { role: 'member', buildingId: '1' });
    });
  });

  // QA-CONS-023 (ADV-FUNC-010, decisione RA-3/D3): subentro a data futura. Chi esce resta attivo fino alla
  // data (la pagina scrive solo dataUscita), chi entra non ha accesso né email prima della data di ingresso.
  describe('subentro a data futura: ingresso e uscita', () => {
    const permessi = () => { process.env.FUNCTIONS_EMULATOR = 'true'; return fnReq('./permessi'); };
    it('SUB-01 membroAttivo: dataIngresso nel futuro = non ancora attivo; chi esce resta attivo fino alla data', () => {
      const { membroAttivo } = permessi();
      assert.strictEqual(membroAttivo({ dataIngresso: '2026-12-01' }, '2026-11-30'), false);
      assert.strictEqual(membroAttivo({ dataIngresso: '2026-12-01' }, '2026-12-01'), true);
      assert.strictEqual(membroAttivo({ dataIngresso: '2020-01-01' }, '2026-11-30'), true);
      assert.strictEqual(membroAttivo({}, '2026-11-30'), true); // senza data di ingresso: come prima
      const esce = { dataUscita: '2026-12-01' }; // senza "disabled", come lo scrive la pagina
      assert.strictEqual(membroAttivo(esce, '2026-11-30'), true);
      assert.strictEqual(membroAttivo(esce, '2026-12-01'), false);
    });
    it('SUB-02 motivoEsclusione: chi non è ancora entrato non riceve email; chi esce le riceve fino alla data', () => {
      const { motivoEsclusione } = fnReq('./notifiche')._test;
      const base = { email: 'a@qa.test' };
      assert.strictEqual(motivoEsclusione({ ...base, dataIngresso: '2026-12-01' }, '2026-11-30'), 'non ancora entrato');
      assert.strictEqual(motivoEsclusione({ ...base, dataIngresso: '2026-12-01' }, '2026-12-01'), null);
      assert.strictEqual(motivoEsclusione({ ...base, dataUscita: '2026-12-01' }, '2026-11-30'), null);
      assert.strictEqual(motivoEsclusione({ ...base, dataUscita: '2026-12-01' }, '2026-12-01'), 'archiviato');
    });
    it('SUB-03 controllo notturno: chi non è ancora entrato non ha permessi; chi esce li tiene fino alla data (la perdita quel giorno è già in PERM-05)', async () => {
      const { revocaUsciti } = permessi()._test;
      await admin.doc('buildings/1/members/103').update({ dataUscita: '2026-12-01' });
      await revocaUsciti('2026-11-30');
      assert.strictEqual((await claimsOf('u-member1')).role, 'member', 'chi esce deve restare attivo fino alla data');
      await admin.doc('buildings/1/members/103').update({ dataUscita: '' , dataIngresso: '2026-12-01' });
      await revocaUsciti('2026-11-30');
      assert.ok(!(await claimsOf('u-member1')).role, 'chi non è ancora entrato non deve avere permessi');
    });
  });

  // Privacy (decisione del 2026-10-15): un condomino semplice vede degli altri solo nomi e quote.
  describe('privacy: contatti dei condomini', () => {
    const { separaContatti, verificaContatti } = require('../scripts/lib/contatti-migration');
    it('PRIV-02 un member legge i condomini senza email né telefono; amministratore ed editor leggono i contatti', async () => {
      const m = await as('member1@qa.test');
      const membri = (await fs.getDocs(fs.collection(m.db, 'buildings/1/members'))).docs.map((d) => d.data());
      assert.ok(membri.length >= 5);
      assert.ok(membri.every((x) => !('email' in x) && !('emailLower' in x) && !('telefono' in x)), 'email visibili a un condomino');
      assert.ok(await denied(fs.getDocs(fs.collection(m.db, 'buildings/1/contatti'))));
      for (const chi of ['admin1@qa.test', 'editor1@qa.test']) {
        const c = (await fs.getDocs(fs.collection((await as(chi)).db, 'buildings/1/contatti'))).docs.map((d) => d.data());
        assert.ok(c.some((x) => x.email === 'member1@qa.test'), chi + ' non legge i contatti');
      }
    });
    it('MIG-07 separazione dei contatti: idempotente, verifica pulita, si ferma su un conflitto senza toccare il condomino', async () => {
      assert.deepStrictEqual(await verificaContatti(admin), []);
      const ancora = await separaContatti(admin);
      assert.deepStrictEqual([ancora.daSpostare, ancora.creati, ancora.ripuliti], [0, 0, 0]);
      // record vecchio (non migrato) con un'email diversa da quella dei contatti
      await admin.doc('buildings/1/members/103').update({ email: 'altra@qa.test', emailLower: 'altra@qa.test', telefono: '333' });
      const prova = await separaContatti(admin, { dryRun: true });
      assert.strictEqual(prova.conflitti.length, 1);
      assert.strictEqual((await admin.doc('buildings/1/members/103').get()).data().email, 'altra@qa.test', 'la prova ha scritto');
      const esito = await separaContatti(admin);
      assert.strictEqual(esito.conflitti.length, 1);
      assert.strictEqual((await admin.doc('buildings/1/members/103').get()).data().email, 'altra@qa.test', 'condomino in conflitto toccato');
      assert.strictEqual((await admin.doc('buildings/1/contatti/103').get()).data().email, 'member1@qa.test');
      // record vecchio con la stessa email e un telefono: il telefono passa nei contatti
      await admin.doc('buildings/1/members/103').update({ email: 'member1@qa.test', emailLower: 'member1@qa.test' });
      await separaContatti(admin);
      assert.strictEqual((await admin.doc('buildings/1/contatti/103').get()).data().telefono, '333');
      assert.ok(!('telefono' in (await admin.doc('buildings/1/members/103').get()).data()));
      assert.deepStrictEqual(await verificaContatti(admin), []);
    });
    it('MIG-08 la separazione non crea voci nel registro modifiche', async () => {
      await admin.doc('buildings/1/members/102').update({ email: 'editor1@qa.test', emailLower: 'editor1@qa.test', telefono: '0541' });
      await separaContatti(admin);
      await new Promise((r) => setTimeout(r, 3000));
      const ev = (await admin.collection('auditEvents').where('recordId', '==', '102').get()).docs.map((d) => d.data())
        .filter((e) => e.actorUid === 'migrazione-contatti');
      assert.strictEqual(ev.length, 0);
    });
    it('MIG-09 email di un condomino cambiata dall\'amministratore: whoami e le email usano quella nuova', async () => {
      const a = await as('admin1@qa.test');
      const ref = fs.doc(a.db, 'buildings/1/contatti/104');
      const prev = (await fs.getDoc(ref)).data();
      await fs.setDoc(ref, signed(a, { id: 104, edificioId: 1, email: 'Nuovo@QA.test', emailLower: 'nuovo@qa.test' }, prev));
      await adminAuth().updateUser('u-newbie', { email: 'nuovo@qa.test' });
      const r = await (await as('nuovo@qa.test')).call('whoami');
      assert.ok(r.ok, r.message);
      assert.strictEqual(r.data.profile.id, 104);
    });
  });

  describe('dati globali (appdata)', () => {
    it('PRIV-01 un member non legge registro accessi né cm_config', async () => {
      const u = await as('member1@qa.test');
      assert.ok(await denied(fs.getDoc(fs.doc(u.db, 'appdata/cm_login_stats'))));
      assert.ok(await denied(fs.getDoc(fs.doc(u.db, 'appdata/cm_config'))));
    });
    it('INT-02 nessuno scrive più nel vecchio formato, nemmeno il superAdmin', async () => {
      const s = await as('superadmin@qa.test');
      assert.ok(await denied(fs.setDoc(fs.doc(s.db, 'appdata/cm_spese'), { value: '[]' })));
      const m = await as('member1@qa.test');
      assert.ok(await denied(fs.setDoc(fs.doc(m.db, 'appdata/cm_login_stats'), { value: '{}' })));
    });
    it('FT-GLOB-03 le vecchie funzioni ponte non esistono più', async () => {
      const r = await (await as('admin1@qa.test')).call('saveBuildingData', { key: 'cm_spese', records: [] });
      assert.ok(!r.ok);
    });
  });

  // Lotto B (2026-10-25)
  describe('lotto B: data di ingresso, setUserRole e region dei trigger', () => {
    const permessi = () => { process.env.FUNCTIONS_EMULATOR = 'true'; return fnReq('./permessi'); };

    // DAT-001
    it('DAT-001 membroAttivo e motivoEsclusione: una data di ingresso non ISO o impossibile vale "nessuna data"', () => {
      const { membroAttivo } = permessi();
      const { motivoEsclusione } = fnReq('./notifiche')._test;
      const oggi = '2026-11-30';
      const male = ['25/12/2099', '2099', '2099-12', '2099-1-5', '31-12-2099', '2099-13-45', '2099-02-30', '2099-12-01T10:00', ' 2099-12-01', 'domani', '', 20991201, true, { a: 1 }, ['2099-12-01']];
      for (const dataIngresso of male) {
        assert.strictEqual(membroAttivo({ dataIngresso }, oggi), true, 'bloccato da ' + JSON.stringify(dataIngresso));
        assert.strictEqual(motivoEsclusione({ email: 'a@qa.test', dataIngresso }, oggi), null, 'escluso da ' + JSON.stringify(dataIngresso));
      }
      // una data ISO futura continua a escludere, una passata o di oggi no
      assert.strictEqual(membroAttivo({ dataIngresso: '2099-12-01' }, oggi), false);
      assert.strictEqual(motivoEsclusione({ email: 'a@qa.test', dataIngresso: '2099-12-01' }, oggi), 'non ancora entrato');
      assert.strictEqual(membroAttivo({ dataIngresso: '2026-11-30' }, oggi), true);
      assert.strictEqual(membroAttivo({ dataIngresso: '2024-02-29' }, oggi), true);
      assert.strictEqual(membroAttivo({ dataIngresso: '2099-02-29' }, oggi), true, '29 febbraio inesistente: data malformata');
    });
    it('DAT-001 controllo notturno: una data di ingresso non ISO non toglie permessi; una ISO futura sì', async () => {
      const { revocaUsciti } = permessi()._test;
      await admin.doc('buildings/1/members/103').update({ dataIngresso: '01/12/2099' });
      await revocaUsciti('2026-11-30');
      assert.strictEqual((await claimsOf('u-member1')).role, 'member', 'revocato per una data non ISO');
      await admin.doc('buildings/1/members/103').update({ dataIngresso: '2099-12-01' });
      await revocaUsciti('2026-11-30');
      assert.ok(!(await claimsOf('u-member1')).role, 'una data ISO futura deve togliere i permessi');
    });
    it('DAT-001 whoami: chi ha una data di ingresso non ISO accede come prima', async () => {
      await admin.doc('buildings/1/members/103').update({ dataIngresso: '25/12/2099' });
      const r = await (await as('member1@qa.test')).call('whoami');
      assert.ok(r.ok, r.message);
      assert.strictEqual(r.data.profile.id, 103);
    });

    // ADV-TECH-025
    it('ADV-TECH-025 membroAttivo e motivoEsclusione: una data di uscita non ISO vale "nessuna data"', () => {
      const { membroAttivo } = permessi();
      const { motivoEsclusione, uscitaArrivata } = fnReq('./notifiche')._test;
      const oggi = '2026-11-30';
      const male = ['01/12/2099', '25/12/2099', '2099', '2099-12', '2099-1-5', '2099-13-45', '2099-02-30', '2099-12-01T10:00', ' 2099-12-01', 'domani', '', 20991201, true, { a: 1 }, ['2099-12-01']];
      for (const dataUscita of male) {
        assert.strictEqual(uscitaArrivata({ dataUscita }, oggi), false, JSON.stringify(dataUscita));
        assert.strictEqual(membroAttivo({ dataUscita }, oggi), true, 'bloccato da ' + JSON.stringify(dataUscita));
        assert.strictEqual(motivoEsclusione({ email: 'a@qa.test', dataUscita }, oggi), null, 'escluso da ' + JSON.stringify(dataUscita));
      }
      // una data ISO arrivata (oggi compreso) esclude ancora, una futura no
      assert.strictEqual(membroAttivo({ dataUscita: '2026-11-30' }, oggi), false);
      assert.strictEqual(motivoEsclusione({ email: 'a@qa.test', dataUscita: '2026-11-29' }, oggi), 'archiviato');
      assert.strictEqual(membroAttivo({ dataUscita: '2099-12-01' }, oggi), true);
    });
    it('ADV-TECH-025 controllo notturno e trigger: una data di uscita non ISO non toglie i permessi; una ISO passata sì', async () => {
      const { revocaUsciti } = permessi()._test;
      await admin.doc('buildings/1/members/103').update({ dataUscita: '01/12/2099' });
      await new Promise((r) => setTimeout(r, 1500)); // il trigger della scrittura ha il tempo di girare
      assert.strictEqual((await claimsOf('u-member1')).role, 'member', 'revocato dal trigger per una data non ISO');
      await revocaUsciti('2026-11-30');
      assert.strictEqual((await claimsOf('u-member1')).role, 'member', 'revocato dal controllo notturno per una data non ISO');
      await admin.doc('buildings/1/members/103').update({ dataUscita: '2026-11-29' });
      await revocaUsciti('2026-11-30');
      assert.ok(!(await claimsOf('u-member1')).role, 'una data ISO passata deve togliere i permessi');
    });

    // DAT-007
    it('DAT-007 setUserRole senza accesso risponde unauthenticated, come le altre callable', async () => {
      const r = await anonCall('setUserRole');
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.code, 'functions/unauthenticated');
      assert.strictEqual((await anonCall('whoami')).code, 'functions/unauthenticated');
      // un utente senza ruolo di amministratore resta permission-denied
      const m = await (await as('member1@qa.test')).call('setUserRole', { targetUid: 'u-member1', role: 'editor', buildingId: '1' });
      assert.strictEqual(m.code, 'functions/permission-denied');
    });

    // ADV-TECH-021
    describe('ADV-TECH-021: setUserRole aggiorna anche la scheda del condomino', () => {
      const scheda = async (id = 103) => (await admin.doc(`buildings/1/members/${id}`).get()).data();
      it('promozione a editor e ad amministratore, poi declassamento: la scheda segue subito, senza nessun salvataggio dal client', async () => {
        await new Promise((r) => setTimeout(r, 4000)); // i trigger delle scritture del seed
        const a = await as('admin1@qa.test');
        assert.ok((await a.call('setUserRole', { targetUid: 'u-member1', role: 'editor', buildingId: '1' })).ok);
        let s = await scheda();
        assert.deepStrictEqual([!!s.isAdmin, !!s.canEdit, s._updatedBy], [false, true, 'u-admin1']);
        assert.deepStrictEqual(await claimsOf('u-member1'), { role: 'editor', buildingId: '1' });
        assert.ok((await a.call('setUserRole', { targetUid: 'u-member1', role: 'adminEdificio', buildingId: '1' })).ok);
        s = await scheda();
        assert.deepStrictEqual([!!s.isAdmin, !!s.canEdit], [true, true]);
        assert.ok((await a.call('setUserRole', { targetUid: 'u-member1', role: 'member', buildingId: '1' })).ok);
        s = await scheda();
        assert.deepStrictEqual([!!s.isAdmin, !!s.canEdit], [false, false]);
        // il trigger che parte dopo le scritture non annulla né abbassa nulla (ADV-TECH-005 resta valido)
        await new Promise((r) => setTimeout(r, 4000));
        assert.deepStrictEqual(await claimsOf('u-member1'), { role: 'member', buildingId: '1' });
      });
      it('promozione dopo che un altro amministratore ha tolto "Modifica" (pagina vecchia): claim, scheda e roles/ restano coerenti', async () => {
        await new Promise((r) => setTimeout(r, 4000));
        await admin.doc('buildings/1/members/102').update({ canEdit: false, _updatedBy: 'u-admin1', _updatedAt: new Date() }); // A toglie "Modifica"
        await new Promise((r) => setTimeout(r, 4000));
        assert.strictEqual((await claimsOf('u-editor1')).role, 'member');
        const b = await as('admin1@qa.test'); // B, con la pagina vecchia, lo rimette editor
        assert.ok((await b.call('setUserRole', { targetUid: 'u-editor1', role: 'editor', buildingId: '1' })).ok);
        const s = await scheda(102);
        assert.strictEqual(!!s.canEdit, true, 'la scheda deve mostrare quello che hanno i claim');
        await new Promise((r) => setTimeout(r, 4000));
        assert.deepStrictEqual(await claimsOf('u-editor1'), { role: 'editor', buildingId: '1' });
        assert.strictEqual((await admin.doc('roles/u-editor1').get()).data().role, 'editor');
      });
      it('se la scheda è già al ruolo chiesto non si scrive nulla (nessuna versione nuova, nessuna voce di registro)', async () => {
        const prima = await scheda();
        const r = await (await as('admin1@qa.test')).call('setUserRole', { targetUid: 'u-member1', role: 'member', buildingId: '1' });
        assert.ok(r.ok, r.message);
        const dopo = await scheda();
        assert.strictEqual(dopo._updatedAt.toMillis(), prima._updatedAt.toMillis());
      });
      it('non tocca le schede cancellate o uscite di quella persona né quelle di altri condomini', async () => {
        await admin.doc('buildings/1/members/103').update({ _deleted: true });
        const altri = await scheda(102);
        const r = await (await as('superadmin@qa.test')).call('setUserRole', { targetUid: 'u-member1', role: 'adminEdificio', buildingId: '1' });
        assert.ok(r.ok, r.message);
        assert.strictEqual(!!(await scheda()).isAdmin, false, 'scheda cancellata toccata');
        assert.deepStrictEqual(await scheda(102), altri);
      });
      it('il superAdmin che promuove un altro superAdmin non scrive nessuna scheda', async () => {
        const prima = await scheda();
        const r = await (await as('superadmin@qa.test')).call('setUserRole', { targetUid: 'u-member1', role: 'superAdmin' });
        assert.ok(r.ok, r.message);
        assert.deepStrictEqual(await scheda(), prima);
      });
    });

    // SEC-012
    it('SEC-012 tutte le funzioni esportate, trigger compresi, dichiarano la region europe-west1', () => {
      const { execFileSync } = require('child_process');
      const script = "const f=require('./index.js');process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(f).map(([n,v])=>[n,v.__endpoint&&v.__endpoint.region]))))";
      const out = JSON.parse(execFileSync(process.execPath, ['-e', script], { cwd: require('path').join(__dirname, '..', 'functions'),
        env: { ...process.env, FUNCTIONS_EMULATOR: 'true', GCLOUD_PROJECT: PROJECT } }).toString());
      for (const nome of ['auditTrail', 'notificaVita']) assert.ok(nome in out, nome + ' non esportata');
      for (const [nome, region] of Object.entries(out)) assert.deepStrictEqual(region, ['europe-west1'], nome + ': ' + JSON.stringify(region));
    });
  });
});

// Email (functions/notifiche.js). Sugli emulatori nessuna email parte: ogni invio
// è solo registrato in buildings/{b}/invii (simulata: true) con i destinatari.
describe('INTEGRAZIONE — email ai condomini', function () {
  this.timeout(40000);
  before(async function () { this.timeout(250000); await codaSmaltita(); });
  beforeEach(async () => { await seed(); });
  const invii = async (b = '1') => (await admin.collection(`buildings/${b}/invii`).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  // L'invio è registrato prima "in invio" e subito dopo con l'esito: si aspetta l'esito.
  const emails = (v) => (v.destinatari || []).map((d) => d.email);
  const TUTTI = [101, 102, 103, 104, 105, 106, 107];
  const avviso = (id, extra = {}) => ({ id, titolo: 'Acqua chiusa', testo: 'Martedì dalle 9 alle 12.', edificioId: 1, ...extra });
  async function scrivi(u, coll, rec) {
    const ref = fs.doc(u.db, 'buildings', '1', coll, String(rec.id));
    const prev = (await fs.getDoc(ref)).data();
    await fs.setDoc(ref, signed(u, rec, prev));
  }
  const PDF = Buffer.from('%PDF-1.4\n%prova\n%%EOF').toString('base64');

  it('avviso: va solo ai destinatari scelti, mai ad archiviati o a chi ha tolto "Riceve le email"', async () => {
    const a = await as('admin1@qa.test');
    await admin.doc('buildings/1/members/105').update({ emailNotifiche: false });
    await scrivi(a, 'notices', avviso(9001, { notificaEmail: 'c1', notificaDestinatari: [101, 103, 105, 106] }));
    const [v] = await waitFor(async () => { const l = await invii(); return l.length && l.every((x) => x.stato !== 'in invio') ? l : null; }, 30000);
    assert.strictEqual(v.stato, 'simulata');
    assert.strictEqual(v.tipo, 'avviso');
    assert.match(v.oggetto, /^Nuovo avviso: Acqua chiusa$/);
    assert.deepStrictEqual(emails(v).sort(), ['admin1@qa.test', 'member1@qa.test']);
    assert.deepStrictEqual(v.esclusi.map((e) => e.motivo).sort(), ['archiviato', 'ha tolto "Riceve le email"']);
  });

  it('senza elenco o senza casella nessuna email; stesso codice non rispedisce; codice nuovo sì', async () => {
    const a = await as('admin1@qa.test');
    await scrivi(a, 'notices', avviso(9002));
    await scrivi(a, 'notices', avviso(9002, { notificaEmail: 'c0' })); // senza elenco: mai "tutti" implicito
    await new Promise((r) => setTimeout(r, 2500));
    assert.strictEqual((await invii()).length, 0);
    await scrivi(a, 'notices', avviso(9002, { notificaEmail: 'c1', notificaDestinatari: TUTTI }));
    await waitFor(async () => (await invii()).length === 1);
    await scrivi(a, 'notices', avviso(9002, { notificaEmail: 'c1', notificaDestinatari: TUTTI, testo: 'Corretto.' }));
    await new Promise((r) => setTimeout(r, 2500));
    assert.strictEqual((await invii()).length, 1, 'stesso codice: nessun nuovo invio');
    await scrivi(a, 'notices', avviso(9002, { notificaEmail: 'c2', notificaDestinatari: [103] }));
    assert.ok(await waitFor(async () => (await invii()).length === 2), 'codice nuovo: nuovo invio');
  });

  it('avviso di chi non amministra più: nessuna email, e lo storico dice perché; il Super Admin invece può', async () => {
    const a = await as('admin1@qa.test');
    // Il token è ancora quello di prima: le regole accettano l'avviso, l'email no.
    await admin.doc('buildings/1/members/101').update({ isAdmin: false, canEdit: false, _updatedBy: 'u-super', _updatedAt: new Date() });
    await scrivi(a, 'notices', avviso(9020, { notificaEmail: 'c1', notificaDestinatari: [103] }));
    const [v] = await waitFor(async () => { const l = await invii(); return l.length && l.every((x) => x.stato !== 'in invio') ? l : null; }, 30000);
    assert.deepStrictEqual([v.stato, v.n, v.destinatari.length], ['bloccata', 0, 0]);
    assert.match(v.errore, /non è più un amministratore/);
    await scrivi(await as('superadmin@qa.test'), 'notices', avviso(9021, { notificaEmail: 'c1', notificaDestinatari: [103] }));
    assert.ok(await waitFor(async () => (await invii()).some((x) => x.recordId === '9021' && x.stato === 'simulata'), 30000));
  });

  it('verbale: oggetto e destinatari scelti', async () => {
    const a = await as('admin1@qa.test');
    await scrivi(a, 'minutes', { id: 9003, titolo: 'Assemblea ordinaria', data: '2026-09-30', tipo: 'ordinaria', argomenti: [], decisioni: ['Approvato bilancio'], allegati: [], edificioId: 1, notificaEmail: 'v1', notificaDestinatari: [102] });
    const [v] = await waitFor(async () => { const l = await invii(); return l.length && l.every((x) => x.stato !== 'in invio') ? l : null; }, 30000);
    assert.strictEqual(v.tipo, 'verbale');
    assert.deepStrictEqual(emails(v), ['editor1@qa.test']);
  });

  it("rendiconto PDF dall'app: solo l'amministratore del condominio, ai soli selezionati", async () => {
    const a = await as('admin1@qa.test');
    const r = await a.call('inviaEmail', { tipo: 'rendiconto', buildingId: '1', destinatari: [101, 103, 106], oggetto: 'Rendiconto 2026', messaggio: 'In allegato.', allegato: { nome: 'Rendiconto.pdf', base64: PDF } });
    assert.ok(r.ok, r.message);
    assert.strictEqual(r.data.inviati, 2);
    assert.strictEqual(r.data.esclusi.length, 1);
    const [v] = await invii();
    assert.strictEqual(v.tipo, 'rendiconto');
    assert.strictEqual(v.allegato, 'Rendiconto.pdf');
    assert.strictEqual(v.autoreUid, a.uid);
    const m = await (await as('member1@qa.test')).call('inviaEmail', { tipo: 'rendiconto', buildingId: '1', destinatari: [101], allegato: { nome: 'x.pdf', base64: PDF } });
    assert.strictEqual(m.code, 'functions/permission-denied');
    const altro = await (await as('admin2@qa.test')).call('inviaEmail', { tipo: 'rendiconto', buildingId: '1', destinatari: [101], allegato: { nome: 'x.pdf', base64: PDF } });
    assert.strictEqual(altro.code, 'functions/permission-denied');
    const nonPdf = await a.call('inviaEmail', { tipo: 'rendiconto', buildingId: '1', destinatari: [101], allegato: { nome: 'x.pdf', base64: Buffer.from('<html>').toString('base64') } });
    assert.strictEqual(nonPdf.code, 'functions/invalid-argument');
  });

  it("estratti conto e promemoria dall'app: un'email personale a ciascuno", async () => {
    const a = await as('admin1@qa.test');
    const e = await a.call('inviaEmail', { tipo: 'estratti', buildingId: '1', invii: [{ id: 101, anno: 2026, allegato: { nome: 'E1.pdf', base64: PDF } }, { id: 103, anno: 2026, allegato: { nome: 'E3.pdf', base64: PDF } }] });
    assert.ok(e.ok, e.message);
    assert.strictEqual(e.data.inviati, 2);
    const p = await a.call('inviaEmail', { tipo: 'promemoria', buildingId: '1', invii: [{ id: 103, rataImporto: 150, rataData: '2026-11-15', saldo: -300 }] });
    assert.strictEqual(p.data.inviati, 1);
    const tipi = (await invii()).map((v) => v.tipo).sort();
    assert.deepStrictEqual(tipi, ['estratti', 'promemoria']);
  });

  // Limiti (functions/limiti.js): 5 invii all'ora e 50 destinatari in 24 ore per condominio.
  it("limiti: al sesto invio dell'ora errore chiaro all'app e voce \"bloccata\" nello storico; l'altro condominio non è toccato", async () => {
    const a = await as('admin1@qa.test');
    const rend = (u, b) => u.call('inviaEmail', { tipo: 'rendiconto', buildingId: b, destinatari: [101], allegato: { nome: 'R.pdf', base64: PDF } });
    for (let i = 0; i < 5; i++) assert.ok((await rend(a, '1')).ok, 'invio ' + (i + 1));
    assert.deepStrictEqual((await a.call('inviaEmail', { tipo: 'verifica', buildingId: '1', n: 1 })).data.ok, false);
    const sesto = await rend(a, '1');
    assert.strictEqual(sesto.code, 'functions/resource-exhausted');
    assert.match(sesto.message, /Limite di invii raggiunto per questo condominio \(5 all'ora\): riprova tra (59|60) minuti/);
    const bloccate = (await invii()).filter((v) => v.stato === 'bloccata');
    assert.strictEqual(bloccate.length, 1);
    assert.match(bloccate[0].errore, /5 all'ora/);
    const r2 = await rend(await as('admin2@qa.test'), '2');
    assert.ok(r2.ok, r2.message);
  });

  it('limiti: avviso oltre i 50 destinatari del giorno non parte e resta "bloccata"; il codice scelto dal client non decide l\'invio', async () => {
    const a = await as('admin1@qa.test');
    await admin.doc('limitiEmail/1').set({ voci: [{ t: Date.now() - 3600e3 * 2, n: 49, orario: true }] });
    await scrivi(a, 'notices', avviso(9010, { notificaEmail: 'stesso', notificaDestinatari: [101, 103] }));
    const [v] = await waitFor(async () => { const l = await invii(); return l.length && l.every((x) => x.stato !== 'in invio') ? l : null; }, 30000);
    assert.strictEqual(v.stato, 'bloccata');
    assert.match(v.errore, /50 destinatari in 24 ore, già usati 49\): riprova tra circa 22 ore/);
    assert.ok(!v.id.includes('stesso'), 'id dello storico preso dal codice del client: ' + v.id);
  });

  it("storico: lo legge l'amministratore, non un condomino", async () => {
    await admin.doc('buildings/1/invii/x').set({ tipo: 'avviso', buildingId: '1' });
    assert.ok(!(await denied(fs.getDocs(fs.collection((await as('admin1@qa.test')).db, 'buildings/1/invii')))));
    assert.ok(await denied(fs.getDocs(fs.collection((await as('member1@qa.test')).db, 'buildings/1/invii'))));
  });

  it("promemoria automatici: spenti finché l'amministratore non li accende, poi una volta sola", async () => {
    process.env.FUNCTIONS_EMULATOR = 'true'; // nessuna email reale
    const fnReq = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'));
    const { _test } = fnReq('./notifiche');
    const fra3 = _test.dataTraGiorni(3), fra4 = _test.dataTraGiorni(4);
    const rata = (id, data, previsionale = true) => admin.doc(`buildings/1/payments/${id}`).set({ id, condominoId: 103, importo: '150', data, previsionale, edificioId: 1, _deleted: false });
    await Promise.all([rata(7001, fra3), rata(7002, fra4), rata(7003, fra3, false)]);
    await admin.doc('buildings/1/payments/7004').set({ id: 7004, condominoId: 103, importo: '', data: fra3, previsionale: true, edificioId: 1, _deleted: false }); // senza importo
    assert.strictEqual(await _test.inviaPromemoriaRate(), 0, 'spenti di base');
    await admin.doc('buildings/1/impostazioni/email').set({ promemoriaAuto: true, giorniPreavviso: 3 });
    assert.strictEqual(await _test.inviaPromemoriaRate(), 1);
    assert.strictEqual(await _test.inviaPromemoriaRate(), 0, 'seconda esecuzione: già inviato');
    const v = (await invii()).filter((x) => x.tipo === 'promemoria-auto');
    assert.strictEqual(v.length, 1);
    assert.deepStrictEqual(emails(v[0]), ['member1@qa.test']);
    // Rata aggiunta a meno di 3 giorni e invio non riuscito il giorno prima: si recuperano, il resto non riparte.
    await rata(7005, _test.dataTraGiorni(1));
    await admin.doc(`buildings/1/invii/auto_rata_7001_${fra3}`).update({ stato: 'errore', errore: 'x' });
    assert.strictEqual(await _test.inviaPromemoriaRate(), 2);
    assert.strictEqual(await _test.inviaPromemoriaRate(), 0);
    const dopo = (await admin.doc(`buildings/1/invii/auto_rata_7001_${fra3}`).get()).data();
    assert.deepStrictEqual([dopo.stato, dopo.tentativi, dopo.errore], ['simulata', 2, undefined]);
  });
  it('email collettiva con un indirizzo rifiutato: lo storico dice "in parte" e chi non è stato raggiunto', async () => {
    // notifiche.js come in produzione, ma con un trasporto che scrive in memoria: nessuna connessione, nessuna email.
    const nodemailer = fnReq('nodemailer'), file = fnReq.resolve('./notifiche');
    const vero = nodemailer.createTransport, ambiente = { ...process.env }, inCache = require.cache[file];
    nodemailer.createTransport = () => vero({ streamTransport: true, buffer: true });
    delete process.env.FUNCTIONS_EMULATOR; process.env.GMAIL_APP_PASSWORD = 'finta';
    delete require.cache[file];
    try {
      const { _test } = fnReq('./notifiche');
      const p = (id, email) => ({ id, nome: 'Nome ' + id, email });
      const manda = async (nome, destinatari) => {
        const r = await _test.inviaCollettiva('1', nome, { destinatari, oggetto: 'Prova', html: '<p>x</p>', testo: 'x', info: { tipo: 'avviso' } });
        const v = (await admin.doc('buildings/1/invii/' + nome).get()).data();
        return [r.inviati, v.stato, v.errori.map((e) => e.nome)];
      };
      assert.deepStrictEqual(await manda('coll_ok', [p('a', 'a@qa.test'), p('b', 'b@qa.test')]), [2, 'inviata', []]);
      assert.deepStrictEqual(await manda('coll_parte', [p('a', 'a@qa.test'), p('b', 'b@qa..test')]), [1, 'in parte', ['Nome b']]);
      assert.deepStrictEqual(await manda('coll_no', [p('b', 'b@qa..test')]), [0, 'errore', ['Nome b']]);
    } finally {
      nodemailer.createTransport = vero;
      for (const k of ['FUNCTIONS_EMULATOR', 'GMAIL_APP_PASSWORD']) { if (ambiente[k] === undefined) delete process.env[k]; else process.env[k] = ambiente[k]; }
      if (inCache) require.cache[file] = inCache; else delete require.cache[file];
    }
  });
  it('promemoria riuscito in parte: si riprende solo per chi non l\'ha ricevuto, e non all\'infinito', async () => {
    process.env.FUNCTIONS_EMULATOR = 'true';
    const { _test } = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'))('./notifiche');
    const m = (id) => ({ id, nome: id, email: id + '@qa.test', oggetto: 'o', html: '', testo: '' });
    const manda = () => _test.inviaSingole('1', 'prova_parte', { messaggi: [m('a'), m('b')], oggetto: 'o', info: { tipo: 'scadenze' }, orario: false, riprendi: true });
    const ref = admin.doc('buildings/1/invii/prova_parte');
    assert.strictEqual((await manda()).inviati, 2);
    assert.strictEqual((await manda()).saltata, true);
    await ref.update({ stato: 'in parte', errori: [{ id: 'b', errore: 'x' }] });
    assert.strictEqual((await manda()).inviati, 1);
    await ref.update({ stato: 'errore', tentativi: 4 });
    assert.strictEqual((await manda()).saltata, true);
  });

  it('scadenze: un solo messaggio al giorno, solo agli amministratori del condominio, solo nei giorni previsti', async () => {
    process.env.FUNCTIONS_EMULATOR = 'true'; // nessuna email reale
    const { _test } = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'))('./notifiche');
    const g = _test.dataTraGiorni;
    const s = (id, data, extra = {}) => admin.doc(`buildings/1/deadlines/${id}`).set({ id, titolo: 'Voce ' + id, data, promemoria: true, chiusa: false, edificioId: 1, _deleted: false, ...extra });
    // Nessuna di queste va ricordata oggi.
    await Promise.all([s(8001, g(31)), s(8002, g(20)), s(8004, g(7), { chiusa: true }), s(8005, g(7), { promemoria: false }), s(8006, g(7), { _deleted: true }), s(8007, 'domani')]);
    assert.strictEqual(await _test.inviaPromemoriaScadenze(), 0);
    assert.strictEqual((await invii()).filter((x) => x.tipo === 'scadenze').length, 0);
    await Promise.all([s(8010, g(30)), s(8011, g(7)), s(8012, g(-1)), s(8013, g(-8))]);
    assert.strictEqual(await _test.inviaPromemoriaScadenze(), 1);
    assert.strictEqual(await _test.inviaPromemoriaScadenze(), 0, 'seconda esecuzione: già inviato');
    const v = (await invii()).filter((x) => x.tipo === 'scadenze');
    assert.strictEqual(v.length, 1);
    assert.deepStrictEqual(emails(v[0]), ['admin1@qa.test']);
    assert.match(v[0].oggetto, /^4 scadenze/);
  });
  it('scadenze: aggiunta all\'ultimo, giorno stesso, mattina saltata e invio non riuscito', async () => {
    process.env.FUNCTIONS_EMULATOR = 'true';
    const { _test } = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'))('./notifiche');
    const s = (id, data) => admin.doc(`buildings/1/deadlines/${id}`).set({ id, titolo: 'Voce ' + id, data, promemoria: true, chiusa: false, edificioId: 1, _deleted: false });
    const il = async (giorno) => { await _test.inviaPromemoriaScadenze(giorno); return (await admin.doc('buildings/1/invii/auto_scadenze_' + giorno).get()).data(); };
    const quali = (v) => v?.promemoria?.map((x) => x.split('|')[0]).sort().join();
    assert.deepStrictEqual(['2027-03-31', '2027-03-30', '2027-03-24', '2027-03-23', '2027-03-08', '2027-03-07', '2027-03-01', '2027-02-28', '2027-02-22', '2027-02-21'].map((d) => _test.promemoriaDovuto({ data: d }, '2027-02-28')),
      [null, '30', '30', null, null, '7', '7', '0', 'r0', 'r0']);
    await s(8101, '2027-03-05');
    assert.strictEqual(quali(await il('2027-03-01')), '8101', 'aggiunta a 4 giorni: la mattina dopo');
    assert.strictEqual(await il('2027-03-02'), undefined, 'già ricordata');
    await s(8102, '2027-03-10');
    const v3 = await il('2027-03-04'); // saltata la mattina del 3 (7 giorni prima)
    assert.strictEqual(quali(v3), '8102');
    await admin.doc('buildings/1/invii/auto_scadenze_2027-03-04').update({ stato: 'errore' });
    const v5 = await il('2027-03-05');
    assert.strictEqual(quali(v5), '8101,8102', 'il giorno stesso, più quella non riuscita ieri');
    assert.strictEqual(quali(await il('2027-03-06')), '8101', 'scaduta da un giorno');
    assert.strictEqual(await il('2027-03-07'), undefined);
    await s(8101, '2027-03-09'); // data nuova: si ricomincia
    assert.strictEqual(quali(await il('2027-03-08')), '8101');
  });
});

// Avvisi automatici al Super Admin (functions/controllo.js), sugli emulatori: email solo simulate.
describe('INTEGRAZIONE — avvisi automatici al Super Admin', function () {
  this.timeout(40000);
  let _test;
  before(() => {
    process.env.FUNCTIONS_EMULATOR = 'true'; // nessuna email reale
    _test = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'))('./controllo')._test;
  });
  beforeEach(async () => { await seed(); });
  const avvisi = async () => (await admin.collection('serviceAlerts').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const fileOk = () => admin.doc('appSettings/fileBackupStatus').set({ ok: true, configurata: true, at: new Date(), copiati: 0, errori: 0, segnati: 0, liberoMB: 9000 });
  beforeEach(fileOk);
  const backupOk = (oreFa = 4) => admin.doc('appSettings/backupStatus').set({ ok: true, at: new Date(Date.now() - oreFa * 3600000), docs: 50, error: null });
  const errori = (n, oreFa = 1) => Promise.all(Array.from({ length: n }, (_, i) =>
    admin.collection('clientErrors').add({ message: i % 3 ? 'TypeError: x is undefined' : 'Salvataggio rifiutato', uid: 'u', at: new Date(Date.now() - oreFa * 3600000) })));

  it('tutto a posto: nessuna email, esito salvato per la schermata', async () => {
    await backupOk();
    await errori(4, 30); // errori vecchi: non contano
    const r = await _test.eseguiControllo();
    assert.strictEqual(r.ok, true, r.problemi.join('; '));
    assert.strictEqual(r.email, 'non necessaria');
    assert.strictEqual((await avvisi()).length, 0);
    const s = (await admin.doc('appSettings/controlloServizio').get()).data();
    assert.strictEqual(s.ok, true);
  });

  it('backup fallito, errori in aumento, email non partita: una sola email al giorno al Super Admin', async () => {
    await admin.doc('appSettings/backupStatus').set({ ok: false, at: new Date(), error: 'quota superata' });
    await errori(12);
    await admin.doc('buildings/1/invii/x1').set({ tipo: 'avviso', oggetto: 'Nuovo avviso: Acqua', stato: 'errore', errore: 'Invalid login', creatoIl: new Date() });
    await admin.doc('buildings/1/invii/x2').set({ tipo: 'avviso', oggetto: 'Ok', stato: 'inviata', creatoIl: new Date() });
    const r = await _test.eseguiControllo();
    assert.deepStrictEqual(r.problemi, ['Backup notturno non riuscito', "12 errori dell'app nelle ultime 24 ore", '1 email ai condomini non partita']);
    assert.strictEqual(r.email, 'simulata');
    const [a] = await avvisi();
    assert.deepStrictEqual(a.destinatari, ['superadmin@qa.test']);
    assert.match(a.oggetto, /3 problemi da controllare/);
    assert.ok(a.problemi[0].righe[0].includes('quota superata'));
    assert.ok(a.problemi[2].righe[0].includes('Invalid login'));
    // il documento leggibile dall'app ha solo i titoli
    const s = (await admin.doc('appSettings/controlloServizio').get()).data();
    assert.ok(!JSON.stringify(s).includes('quota superata'));
    const r2 = await _test.eseguiControllo();
    assert.strictEqual(r2.email, 'già inviata oggi');
    assert.strictEqual((await avvisi()).length, 1);
  });

  it('backup troppo vecchio e pochi errori stabili', async () => {
    await backupOk(40);
    for (let g = 1; g <= 7; g++) await errori(3, g * 24 + 2); // 3 al giorno nella settimana prima
    await errori(6); // oggi 6: sotto 10 e meno del triplo della media
    const r = await _test.eseguiControllo();
    assert.deepStrictEqual(r.problemi, ['Backup notturno non eseguito']);
  });

  it('backup saltato stanotte: alle 7:30 quello di ieri (28,5 ore) è già segnalato', async () => {
    await backupOk(28.5);
    assert.strictEqual((await _test.controllaBackup(Date.now())).titolo, 'Backup notturno non eseguito');
    await backupOk(25);
    assert.strictEqual(await _test.controllaBackup(Date.now()), null);
  });

  it('avviso del giorno rimasto "in invio" o in errore: il controllo successivo riprova; in invio da poco no', async () => {
    const controlli = [['del backup', async () => ({ titolo: 'Backup notturno non riuscito', righe: [] })]];
    assert.strictEqual((await _test.eseguiControllo({ controlli })).email, 'simulata');
    const [a] = await avvisi();
    const ref = admin.doc('serviceAlerts/' + a.id);
    // funzione interrotta tra la creazione e la spedizione, 20 minuti fa
    await ref.update({ stato: 'in invio', inInvioDal: new Date(Date.now() - 20 * 60000) });
    assert.strictEqual((await _test.eseguiControllo({ controlli })).email, 'simulata');
    assert.deepStrictEqual([(await ref.get()).data().stato, (await ref.get()).data().tentativi], ['simulata', 2]);
    // un'altra esecuzione sta spedendo adesso: non si spedisce due volte
    await ref.update({ stato: 'in invio', inInvioDal: new Date() });
    assert.strictEqual((await _test.eseguiControllo({ controlli })).email, 'già in invio');
    // invio precedente in errore: si riprova e l'errore vecchio sparisce
    await ref.update({ stato: 'errore', errore: 'Invalid login' });
    assert.strictEqual((await _test.eseguiControllo({ controlli })).email, 'simulata');
    const dopo = (await ref.get()).data();
    assert.deepStrictEqual([dopo.stato, dopo.errore, dopo.tentativi], ['simulata', undefined, 3]);
    assert.strictEqual((await avvisi()).length, 1);
  });

  it('email ai condomini rimasta "in invio" da prima delle 24 ore: segnalata comunque', async () => {
    const ore = (h) => new Date(Date.now() - h * 3600000);
    await admin.doc('buildings/1/invii/v1').set({ tipo: 'avviso', oggetto: 'Bloccata', stato: 'in invio', creatoIl: ore(25) });
    await admin.doc('buildings/1/invii/v2').set({ tipo: 'avviso', oggetto: 'Vecchia ok', stato: 'inviata', creatoIl: ore(25) });
    await admin.doc('buildings/1/invii/v3').set({ tipo: 'avviso', oggetto: 'In corso', stato: 'in invio', creatoIl: ore(0.5) });
    await admin.doc('buildings/1/invii/v4').set({ tipo: 'avviso', oggetto: 'Ferma', stato: 'in invio', creatoIl: ore(2) });
    const p = await _test.controllaEmail(Date.now());
    assert.strictEqual(p.titolo, '2 email ai condomini non partite');
    assert.ok(p.righe.some((r) => r.includes('Bloccata')) && p.righe.some((r) => r.includes('Ferma')), p.righe.join('\n'));
  });

  it('un controllo che non riesce diventa un problema e non fa perdere gli altri', async () => {
    const controlli = [
      ['del backup', async () => ({ titolo: 'Backup notturno non riuscito', righe: ['quota superata'] })],
      ['degli errori dell\'app', async () => { throw new Error('Firestore non disponibile'); }],
      ['delle email ai condomini', async () => null],
    ];
    const r = await _test.eseguiControllo({ controlli });
    assert.deepStrictEqual(r.problemi, ['Backup notturno non riuscito', 'Controllo degli errori dell\'app non riuscito']);
    assert.strictEqual(r.email, 'simulata');
    const [a] = await avvisi();
    assert.match(a.problemi[1].righe[0], /Firestore non disponibile/);
  });

  it('destinatari: utente cancellato saltato; Auth in errore senza altri indirizzi = email in errore, non "nessun destinatario"', async () => {
    const controlli = [['del backup', async () => ({ titolo: 'Backup notturno non riuscito', righe: [] })]];
    await admin.doc('appdata/cm_config').set({ superAdminEmail: '' }, { merge: true });
    const conErrore = (code, message) => ({ getUser: async () => { throw Object.assign(new Error(message), { code }); } });
    const cancellato = await _test.eseguiControllo({ controlli, auth: conErrore('auth/user-not-found', 'utente non trovato') });
    assert.strictEqual(cancellato.email, 'nessun destinatario');
    await admin.collection('serviceAlerts').get().then((s) => Promise.all(s.docs.map((d) => d.ref.delete())));
    const r = await _test.eseguiControllo({ controlli, auth: conErrore('auth/internal-error', 'Auth non raggiungibile') });
    assert.strictEqual(r.email, 'errore');
    assert.match(r.errore, /Auth non raggiungibile/);
    const s = (await admin.doc('appSettings/controlloServizio').get()).data();
    assert.strictEqual(s.email, 'errore');
  });

  it('email di prova: solo il Super Admin, parte anche se è tutto a posto', async () => {
    await backupOk();
    const m = await (await as('admin1@qa.test')).call('provaAvvisi');
    assert.strictEqual(m.code, 'functions/permission-denied');
    const s = await (await as('superadmin@qa.test')).call('provaAvvisi');
    assert.ok(s.ok, s.message);
    assert.strictEqual(s.data.email, 'simulata');
    assert.strictEqual(s.data.destinatari, 1);
    const [a] = await avvisi();
    assert.strictEqual(a.prova, true);
    assert.match(a.oggetto, /^\[Prova\]/);
  });

  it("i dettagli degli avvisi non sono leggibili dall'app, nemmeno dal Super Admin", async () => {
    await admin.doc('serviceAlerts/x').set({ oggetto: 'x' });
    assert.ok(await denied(fs.getDoc(fs.doc((await as('superadmin@qa.test')).db, 'serviceAlerts/x'))));
  });
});

// Copia del backup su Google Drive (functions/drive.js): regole di conservazione e
// comportamento senza autorizzazione. Il caricamento vero si prova in produzione.
describe('UNITÀ — limiti alle email', function () {
  const { _test: { valuta }, LIMITI } = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'))('./limiti');
  const ORA = 3600e3, ora = Date.parse('2026-10-15T12:00:00Z');
  const voci = (...l) => l.map(([minFa, n, orario = true]) => ({ t: ora - minFa * 60e3, n, orario }));

  it('limiti scelti il 2026-10-15', () => {
    assert.deepStrictEqual(LIMITI, { inviiOra: 5, destinatariGiorno: 50, casellaGiorno: 400 });
  });
  it("5 invii nell'ultima ora: il sesto aspetta che esca il più vecchio; i promemoria automatici non contano", () => {
    const cinque = voci([50, 1], [40, 1], [30, 1], [20, 1], [10, 1]);
    const r = valuta(cinque, [], 1, {}, ora);
    assert.strictEqual(r.ok, false);
    assert.match(r.messaggio, /riprova tra 10 minuti/);
    assert.ok(valuta(voci([50, 1, false], [40, 1, false], [30, 1, false], [20, 1, false], [10, 1, false]), [], 1, {}, ora).ok);
    assert.ok(valuta(cinque, [], 1, { orario: false }, ora).ok, 'promemoria automatico bloccato dal limite orario');
    assert.ok(valuta(voci([70, 1], [40, 1], [30, 1], [20, 1], [10, 1]), [], 1, {}, ora).ok, 'invio di più di un\'ora fa contato');
  });
  it('50 destinatari in 24 ore, finestra mobile', () => {
    const r = valuta(voci([23 * 60, 30], [60 * 2, 15]), [], 10, {}, ora);
    assert.strictEqual(r.ok, false);
    assert.match(r.messaggio, /già usati 45\): riprova tra (59|60) minuti/);
    assert.ok(valuta(voci([23 * 60, 30], [60 * 2, 15]), [], 5, {}, ora).ok);
    assert.ok(valuta(voci([25 * 60, 50]), [], 50, {}, ora).ok, 'invio di più di 24 ore fa contato');
    assert.match(valuta([], [], 51, {}, ora).messaggio, /Troppi destinatari in un solo invio/);
  });
  it('casella: 400 destinatari in 24 ore per tutti i condomini insieme', () => {
    const r = valuta([], voci([60, 395]), 10, {}, ora);
    assert.strictEqual(r.ok, false);
    assert.match(r.messaggio, /casella delle notifiche/);
    const ok = valuta([], voci([60, 390]), 10, {}, ora);
    assert.ok(ok.ok);
    assert.strictEqual(ok.casella.length, 2);
    assert.strictEqual(ok.edificio.length, 1);
  });
  it('le voci più vecchie di 24 ore vengono tolte', () => {
    const r = valuta(voci([25 * 60, 10], [60, 1]), voci([25 * 60, 10]), 1, {}, ora);
    assert.deepStrictEqual([r.edificio.length, r.casella.length], [2, 1]);
  });
});

describe('UNITÀ — copia del backup su Google Drive', function () {
  const drive = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'))('./drive');
  const nome = (d) => `condominio-${d}.json.gz`;
  const giorni = (da, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(da + 'T12:00:00Z') + i * 86400000).toISOString().slice(0, 10));

  it('tiene 14 giorni, il primo di ogni mese per 12 mesi, il primo di ogni anno per sempre', () => {
    const tutti = giorni('2024-06-15', 900).map(nome); // fino a fine 2026
    const oggi = '2026-12-01';
    const via = new Set(drive.tieniDaCancellare(tutti.concat(['altro.txt']), oggi));
    const resta = tutti.filter((n) => !via.has(n));
    assert.ok(!via.has('altro.txt'), 'mai toccare file che non sono backup');
    for (const d of giorni('2026-11-18', 14)) assert.ok(resta.includes(nome(d)), 'giorno ' + d);
    for (const m of ['2026-01', '2026-06', '2026-11', '2026-12']) assert.ok(resta.some((n) => n.includes(m + '-01')), 'mese ' + m);
    assert.ok(resta.includes(nome('2024-06-15')) && resta.includes(nome('2025-01-01')), 'primo di ogni anno');
    assert.ok(!resta.includes(nome('2025-11-01')), 'mese oltre i 12 mesi tolto (solo il primo dell\'anno resta)');
    assert.ok(via.has(nome('2026-10-15')), 'giorno qualsiasi vecchio tolto');
    assert.ok(resta.length < 40, 'troppi file: ' + resta.length);
  });

  it('senza autorizzazione: copia saltata e segnalata, nessuna chiamata a Google', async () => {
    for (const v of [undefined, '', 'non-configurato', '{"client_id":"x"}']) {
      const r = await drive.copiaSuDrive(v, '{}', '2026-10-13');
      assert.deepStrictEqual([r.ok, r.configurata], [false, false]);
    }
  });

  it('Google che non risponde: la copia si interrompe dopo il tempo massimo con un errore chiaro', async () => {
    const vero = global.fetch;
    // fetch finto che non risponde mai, ma rispetta l'interruzione
    global.fetch = (url, opz) => new Promise((_, rifiuta) => opz.signal.addEventListener('abort', () => rifiuta(opz.signal.reason)));
    try {
      const cred = JSON.stringify({ client_id: 'x', client_secret: 'y', refresh_token: 'z' });
      await assert.rejects(drive.copiaSuDrive(cred, '{}', '2026-10-14', { limiteMs: 100 }), /non ha risposto entro/);
    } finally { global.fetch = vero; }
  });

  // fetch finto di Google Drive: cartella "cart" con i file presenti; caricato(gz)
  // è la risposta al caricamento, cancella[id] lo stato HTTP della DELETE (o 'rete').
  const cred = JSON.stringify({ client_id: 'x', client_secret: 'y', refresh_token: 'z' });
  const conDriveFinto = async ({ presenti = [], caricato, cancella = {} }, prova) => {
    const vero = global.fetch;
    const risposta = (x, status = 200) => new Response(status === 204 ? null : JSON.stringify(x), { status });
    const cancellati = [];
    global.fetch = async (url, opz = {}) => {
      if (url.startsWith('https://oauth2')) return risposta({ access_token: 't' });
      if (opz.method === 'DELETE') {
        const id = url.split('/').pop();
        cancellati.push(id);
        if (cancella[id] === 'rete') throw new TypeError('fetch failed');
        return risposta({}, cancella[id] || 204);
      }
      if (url.includes('/upload/')) {
        const corpo = Buffer.from(opz.body);
        const inizio = corpo.indexOf('application/gzip\r\n\r\n') + 20;
        return risposta(caricato(corpo.subarray(inizio, corpo.lastIndexOf('\r\n--'))));
      }
      if (decodeURIComponent(url).includes("in parents")) return risposta({ files: presenti });
      return risposta({ files: [{ id: 'cart' }] });
    };
    try { return await prova(cancellati); } finally { global.fetch = vero; }
  };

  it('caricamento senza id o con dimensione diversa: copia non riuscita', async () => {
    await conDriveFinto({ caricato: () => ({ name: 'condominio-2026-10-14.json.gz' }) }, () =>
      assert.rejects(drive.copiaSuDrive(cred, '{"a":1}', '2026-10-14'), /Caricamento incompleto: Drive ha registrato nessun file/));
    await conDriveFinto({ caricato: (gz) => ({ id: 'f', name: 'n', size: String(gz.length - 1) }) }, () =>
      assert.rejects(drive.copiaSuDrive(cred, '{"a":1}', '2026-10-14'), /Caricamento incompleto: Drive ha registrato \d+ byte su \d+/));
    await conDriveFinto({ caricato: (gz) => ({ id: 'f', name: 'n', size: String(gz.length) }) }, async () =>
      assert.strictEqual((await drive.copiaSuDrive(cred, '{"a":1}', '2026-10-14')).ok, true));
  });

  it('copie vecchie che Drive non cancella (403, 5xx, rete): contate nell\'esito, la copia resta riuscita', async () => {
    const presenti = ['2026-08-01', '2026-08-10', '2026-08-11', '2026-08-12', '2026-08-13', '2026-08-14'].map((d) => ({ id: d, name: nome(d) }));
    const cancella = { '2026-08-11': 403, '2026-08-12': 503, '2026-08-13': 404, '2026-08-14': 'rete' };
    await conDriveFinto({ presenti, cancella, caricato: (gz) => ({ id: 'f', name: nome('2026-10-14'), size: String(gz.length) }) }, async (cancellati) => {
      const r = await drive.copiaSuDrive(cred, '{"a":1}', '2026-10-14');
      assert.deepStrictEqual(cancellati, ['2026-08-10', '2026-08-11', '2026-08-12', '2026-08-13', '2026-08-14'], 'il primo del mese/anno resta');
      assert.deepStrictEqual([r.ok, r.rimossi, r.nonRimossi], [true, 2, 3]);
    });
  });
});

// Copia dei file (functions/drive-file.js): archivio vero dell'emulatore, Google Drive finto in memoria.
describe('INTEGRAZIONE — copia dei file caricati su Google Drive', function () {
  this.timeout(30000);
  before(async function () { this.timeout(250000); await codaSmaltita(); });
  const crypto = require('crypto');
  const df = fnReq('./drive-file');
  const cred = JSON.stringify({ client_id: 'x', client_secret: 'y', refresh_token: 'z' });
  const bucket = () => getStorage().bucket('demo-qa.appspot.com');
  const P = 'buildings/1/allegati/';
  const metti = (nome, testo, tipo = 'application/pdf') => bucket().file(P + nome).save(Buffer.from(testo), { contentType: tipo, resumable: false });
  const leggi = async (nome) => (await bucket().file(P + nome).download())[0].toString();
  const vero = global.fetch;
  let drive, guasto, caricamenti, sessioni;
  beforeEach(async () => {
    await bucket().deleteFiles({ prefix: 'buildings/', force: true });
    drive = new Map(); guasto = () => null; caricamenti = 0; sessioni = new Map();
    const ris = (x, status = 200) => new Response(status === 204 ? null : typeof x === 'string' || Buffer.isBuffer(x) ? x : JSON.stringify(x), { status });
    global.fetch = async (url, opz = {}) => {
      const u = String(url?.url || url);
      if (!/googleapis\.com/.test(u)) return vero(url, opz);
      if (opz.signal?.aborted) throw opz.signal.reason;
      const g = guasto(u, opz); if (g) return g;
      if (u.startsWith('https://oauth2')) return ris({ access_token: 't' });
      if (u.includes('/about?')) return ris({ storageQuota: { limit: String(15 * 2 ** 30), usage: String(5 * 2 ** 30) } });
      if (u.includes('uploadType=resumable') && opz.method === 'POST') {
        const dove = u + '&upload_id=s' + (sessioni.size + 1);
        sessioni.set(dove, { meta: JSON.parse(opz.body), mime: opz.headers['X-Upload-Content-Type'], attesi: Number(opz.headers['X-Upload-Content-Length']) });
        return new Response('', { status: 200, headers: { location: dove } });
      }
      if (sessioni.has(u)) {
        caricamenti++;
        const { meta, mime, attesi } = sessioni.get(u), dati = Buffer.from(opz.body), id = 'd' + (drive.size + 1) + '-' + caricamenti;
        assert.strictEqual(dati.length, attesi);
        drive.set(id, { id, name: meta.name, size: String(dati.length), md5Checksum: crypto.createHash('md5').update(dati).digest('hex'), mimeType: mime, createdTime: new Date().toISOString(), appProperties: {}, dati });
        return ris(drive.get(id));
      }
      if (u.includes('/upload/')) {
        caricamenti++;
        const corpo = Buffer.from(opz.body), testo = corpo.toString('latin1'), fine = testo.indexOf('\r\n\r\n', testo.indexOf('\r\n\r\n') + 4) + 4;
        const parti = testo.split('\r\n\r\n'), meta = JSON.parse(Buffer.from(parti[1].split('\r\n--')[0], 'latin1').toString('utf8'));
        const dati = corpo.subarray(fine, testo.lastIndexOf('\r\n--')), id = 'd' + (drive.size + 1) + '-' + caricamenti;
        drive.set(id, { id, name: meta.name, size: String(dati.length), md5Checksum: crypto.createHash('md5').update(dati).digest('hex'), mimeType: /Content-Type: (.*)$/.exec(parti[1])[1], createdTime: new Date().toISOString(), appProperties: {}, dati });
        return ris(drive.get(id));
      }
      const id = /\/files\/([^?]+)/.exec(u)?.[1];
      if (opz.method === 'DELETE') { drive.delete(id); return ris({}, 204); }
      if (opz.method === 'PATCH') { const p = JSON.parse(opz.body).appProperties, f = drive.get(id); for (const [k, v] of Object.entries(p)) if (v === null) delete f.appProperties[k]; else f.appProperties[k] = v; return ris({ id }); }
      if (id) return ris(drive.get(id).dati);
      if (decodeURIComponent(u).includes('in parents')) { // una copia per pagina: prova anche lo scorrimento delle pagine
        const tutti = [...drive.values()].map(({ dati, ...f }) => f), n = Number(/pageToken=(\d+)/.exec(u)?.[1] || 0);
        return ris({ files: tutti.slice(n, n + 1), ...(n + 1 < tutti.length ? { nextPageToken: String(n + 1) } : {}) });
      }
      assert.ok(decodeURIComponent(u).includes("name='File Condominio'"), 'cartella sbagliata: ' + u);
      return ris({ files: [{ id: 'cart' }] });
    };
  });
  afterEach(() => { global.fetch = vero; });
  const copia = (opz) => df.copiaFileSuDrive(cred, bucket(), opz);
  it('anche i file della pagina Documenti; il ripristino li riporta chiusi ai condomini', async () => {
    const f = bucket().file('buildings/1/documenti/7_polizza.pdf');
    await f.save(Buffer.from('doc'), { contentType: 'application/pdf', resumable: false, metadata: { metadata: { condiviso: 'si' } } });
    assert.strictEqual((await copia()).copiati, 1);
    await f.delete();
    assert.strictEqual((await df.ripristinaFile(cred, bucket(), { conferma: true })).ripristinati, 1);
    assert.strictEqual((await f.getMetadata())[0].metadata?.condiviso, undefined);
  });
  it('file sopra i 5 MB: caricamento a sessione, un secondo tentativo dopo un errore di Google, il contenuto va solo a Google', async () => {
    const grande = Buffer.alloc(6 * 1024 * 1024, 7), f = bucket().file(P + '9_grande.pdf');
    await f.save(grande, { contentType: 'application/pdf', resumable: false });
    await metti('8_piccolo.pdf', 'piccolo');
    let guasti = 1;
    guasto = (u, o) => (o.method === 'PUT' && guasti-- > 0 ? new Response('occupato', { status: 503 }) : null);
    assert.strictEqual((await copia()).copiati, 2);
    assert.strictEqual(sessioni.size, 2, 'una sessione nuova dopo l\'errore; il file piccolo non ne usa');
    const copiato = [...drive.values()].find((d) => d.name === P + '9_grande.pdf');
    assert.ok(copiato.dati.equals(grande) && copiato.mimeType === 'application/pdf');
    assert.strictEqual((await copia()).copiati, 0, 'già copiato: non si ripete');
    await f.save(Buffer.alloc(6 * 1024 * 1024, 8), { contentType: 'application/pdf', resumable: false });
    let altrove = false;
    guasto = (u, o) => { if (o.method === 'PUT') altrove = true; return u.includes('uploadType=resumable') && o.method === 'POST' ? new Response('', { status: 200, headers: { location: 'https://googleapis.com.example.test/x' } }) : null; };
    const e = await copia();
    assert.deepStrictEqual([e.copiati, e.errori, altrove], [0, 1, false]);
  });
  it('187: copie doppie dello stesso file: ne resta una sola, la più vecchia; una versione diversa non si tocca', async () => {
    await metti('1_a.pdf', 'uno'); await copia();
    const [prima] = [...drive.values()];
    drive.set('dop1', { ...prima, id: 'dop1', createdTime: '2099-01-01T00:00:00Z', appProperties: {} });
    drive.set('dop2', { ...prima, id: 'dop2', createdTime: '2099-01-02T00:00:00Z', appProperties: { sparitoIl: '2020-01-01' } });
    drive.set('altra', { ...prima, id: 'altra', md5Checksum: 'diversa', createdTime: '2020-01-01T00:00:00Z', appProperties: {} });
    const r = await copia();
    assert.deepStrictEqual([r.ok, r.doppieTolte, r.tolti, r.segnati, r.copiati], [true, 2, 0, 1, 0]);
    assert.deepStrictEqual([...drive.keys()].sort(), ['altra', prima.id].sort());
    // Senza impronta non si sa se sono uguali: non si cancella.
    const a = { name: 'x', md5: '', size: 3 }, d = (id) => ({ id, name: 'x', size: '3', createdTime: id });
    assert.deepStrictEqual(df.pianoCopia([a], [d('1'), d('2')], '2026-12-27').doppie, []);
  });
  it('186: dopo un ripristino dei dati dice quali file mancano e rimette solo quelli citati da una scheda viva', async () => {
    const { citatiMancanti, fileCitati } = fnReq('./file-citati');
    await metti('1_citato.pdf', 'uno'); await metti('2_nonpiu.pdf', 'due'); await metti('3_eliminata.pdf', 'tre'); await copia();
    const viva = admin.doc('buildings/1/expenses/990001'), tolta = admin.doc('buildings/1/expenses/990002');
    await viva.set({ id: 990001, _deleted: false, allegati: [{ storagePath: P + '1_citato.pdf' }] });
    await tolta.set({ id: 990002, _deleted: true, allegati: [{ storagePath: P + '3_eliminata.pdf' }] });
    try {
      await bucket().deleteFiles({ prefix: 'buildings/', force: true });
      assert.ok((await citatiMancanti(admin, bucket())).includes(P + '1_citato.pdf'));
      const soloPercorsi = await fileCitati(admin);
      const r = await df.ripristinaFile(cred, bucket(), { conferma: true, soloPercorsi });
      assert.deepStrictEqual(r.percorsi, [P + '1_citato.pdf']);
      assert.ok(!(await citatiMancanti(admin, bucket())).includes(P + '1_citato.pdf'));
    } finally { await viva.delete(); await tolta.delete(); }
  });
  it('file sostituito: non rimette una versione a caso, le elenca e ripristina quella scelta; una presente si può solo scaricare', async () => {
    await metti('1_a.pdf', 'prima versione'); await copia();
    await metti('1_a.pdf', 'seconda versione'); await copia();
    const ids = Object.fromEntries([...drive.values()].map((f) => [f.dati.toString(), f.id]));
    const s = await df.ripristinaFile(cred, bucket());
    assert.deepStrictEqual([s.mancanti.length, s.sostituiti.length, s.sostituiti[0].versioni.length], [0, 1, 2]);
    await assert.rejects(df.ripristinaFile(cred, bucket(), { conferma: true, versione: ids['prima versione'] }), /non si sovrascrive/);
    assert.strictEqual((await df.ripristinaFile(cred, bucket(), { versione: ids['prima versione'], scarica: true })).dati.toString(), 'prima versione');
    assert.strictEqual(await leggi('1_a.pdf'), 'seconda versione');
    await metti('2_b.pdf', 'altro'); await bucket().file(P + '1_a.pdf').delete(); await copia();
    const r = await df.ripristinaFile(cred, bucket(), { conferma: true });
    assert.deepStrictEqual([r.ripristinati, r.daScegliere.length], [0, 1], 'più versioni: si ferma');
    await df.ripristinaFile(cred, bucket(), { conferma: true, versione: ids['prima versione'] });
    assert.strictEqual(await leggi('1_a.pdf'), 'prima versione');
    await assert.rejects(df.ripristinaFile(cred, bucket(), { versione: 'inventata' }), /non trovata/);
  });
  // L'emulatore aggiunge i link permanenti ma non li toglie mai: qui si controlla la richiesta mandata al servizio.
  it('documenti: chiudendo un file si toglie anche il link permanente, aprendolo no', async () => {
    const { allineaFile } = fnReq('./documenti');
    const prova = async (metadata, riservato) => {
      const chieste = [];
      const finto = { file: () => ({ getMetadata: async () => [{ metadata }], setMetadata: async (m) => { chieste.push(m.metadata); Object.assign(metadata, m.metadata); } }) };
      const scheda = { exists: true, data: () => ({ riservato, _deleted: false, allegati: [{ storagePath: 'buildings/1/documenti/a' }] }) };
      const ref = { parent: { parent: { id: '1' } }, get: async () => scheda };
      await allineaFile(finto, ref); await allineaFile(finto, ref); // la seconda volta non c'è più niente da fare
      return chieste;
    };
    const L = 'firebaseStorageDownloadTokens';
    assert.deepStrictEqual(await prova({ condiviso: 'si', [L]: 'x' }, true), [{ condiviso: 'no', [L]: null }]);
    assert.deepStrictEqual(await prova({ condiviso: 'no', [L]: 'x' }, true), [{ condiviso: 'no', [L]: null }]);
    assert.deepStrictEqual(await prova({ condiviso: 'si' }, true), [{ condiviso: 'no' }]);
    assert.deepStrictEqual(await prova({ condiviso: 'no', [L]: 'x' }, false), [{ condiviso: 'si' }]);
    assert.deepStrictEqual(await prova({ condiviso: 'no' }, true), []);
  });
  it('documenti: il file segue la scheda, anche dopo un segno sbagliato, una scheda cancellata o un file non più citato', async function () {
    this.timeout(130000);
    const { allineaFile, allineaTutti } = fnReq('./documenti');
    const via = (n) => 'buildings/1/documenti/' + n;
    const file = (n) => bucket().file(via(n));
    const segno = async (n) => (await file(n).getMetadata())[0].metadata?.condiviso;
    for (const n of ['a', 'b', 'c']) await file(n).save('x', { resumable: false, metadata: { metadata: { condiviso: 'no', altro: 'resta' } } });
    await file('fuori').save('x', { resumable: false });
    const ref = admin.doc('buildings/1/documents/77');
    const scheda = (x) => ({ id: 77, titolo: 'T', riservato: false, _deleted: false, _updatedBy: 'u-admin1', allegati: [{ storagePath: via('a') }, { storagePath: via('b') }, { storagePath: 'buildings/2/documenti/x' }], ...x });
    await ref.set(scheda());
    // Lo fa il trigger, da solo.
    assert.ok(await waitFor(async () => (await segno('a')) === 'si' && (await segno('b')) === 'si', 40000), 'il trigger non apre i file');
    assert.strictEqual((await file('a').getMetadata())[0].metadata.altro, 'resta');
    await ref.set(scheda({ allegati: [{ storagePath: via('a') }] }));
    assert.ok(await waitFor(async () => (await segno('b')) === 'no', 40000), 'file non più citato rimasto aperto');
    await ref.set(scheda({ riservato: true }));
    assert.ok(await waitFor(async () => (await segno('a')) === 'no', 40000), 'file rimasto aperto su una scheda riservata');
    // Rete notturna: un segno rimasto sbagliato torna a posto; un file mancante non è un errore.
    await file('a').setMetadata({ metadata: { condiviso: 'si' } });
    await file('b').delete();
    assert.strictEqual((await allineaTutti(admin, bucket())).errori, 0);
    assert.strictEqual(await segno('a'), 'no');
    await file('a').setMetadata({ metadata: { condiviso: 'si' } });
    await ref.set(scheda({ _deleted: true }));
    await allineaFile(bucket(), ref);
    assert.strictEqual(await segno('a'), 'no');
  });
  const nomi = () => [...drive.values()].map((f) => f.name).sort();

  it('copia solo i file nuovi, con percorso, tipo e contenuto; la notte dopo non ricarica nulla', async () => {
    await metti('1_fattura però.pdf', 'uno'); await metti('2_foto.jpg', 'due', 'image/jpeg');
    await bucket().file('backups/2026-01-01.json').save('{}');
    const r = await copia();
    assert.deepStrictEqual([r.ok, r.copiati, r.totale, r.errori, r.rimasti, r.liberoMB], [true, 2, 2, 0, 0, 10240]);
    assert.deepStrictEqual(nomi(), [P + '1_fattura però.pdf', P + '2_foto.jpg']);
    assert.strictEqual([...drive.values()].find((f) => f.name.endsWith('jpg')).mimeType, 'image/jpeg');
    const r2 = await copia();
    assert.deepStrictEqual([r2.copiati, r2.segnati, caricamenti], [0, 0, 2]);
    assert.ok(!JSON.stringify([r, r2]).includes('fattura'), 'nessun nome di file nell\'esito');
  });
  it('file cancellato dall\'app: segnato, tenuto 90 giorni, poi tolto; se ricompare il segno va via', async () => {
    await metti('1_a.pdf', 'uno'); await metti('2_b.pdf', 'due'); await copia({ now: new Date('2026-01-01T03:20:00Z') });
    await bucket().file(P + '1_a.pdf').delete();
    const r = await copia({ now: new Date('2026-01-02T03:20:00Z') });
    assert.deepStrictEqual([r.segnati, r.inAttesa, r.tolti, drive.size], [1, 1, 0, 2]);
    assert.strictEqual((await copia({ now: new Date('2026-04-01T03:20:00Z') })).tolti, 0, '89 giorni: resta');
    await metti('1_a.pdf', 'uno'); await copia({ now: new Date('2026-04-01T03:30:00Z') });
    assert.ok([...drive.values()].every((f) => !f.appProperties.sparitoIl));
    await bucket().file(P + '1_a.pdf').delete();
    await copia({ now: new Date('2026-05-01T03:20:00Z') });
    assert.strictEqual((await copia({ now: new Date('2026-07-30T03:20:00Z') })).tolti, 1);
    assert.deepStrictEqual(nomi(), [P + '2_b.pdf']);
  });
  it('archivio vuoto con copie sul Drive: errore, nulla di segnato o cancellato', async () => {
    await metti('1_a.pdf', 'uno'); await copia();
    await bucket().file(P + '1_a.pdf').delete();
    const r = await copia();
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /risulta vuoto/);
    assert.deepStrictEqual([...drive.values()][0].appProperties, {});
  });
  it('un file che non si carica non ferma gli altri; un contenuto diverso è un errore', async () => {
    await metti('1_a.pdf', 'uno'); await metti('2_b.pdf', 'due'); await metti('3_c.pdf', 'tre');
    guasto = (u, opz) => !u.includes('/upload/') ? null : Buffer.from(opz.body).includes('1_a.pdf') ? new Response('No such object: demo/buildings/1/allegati/1_a.pdf', { status: 403 })
      : Buffer.from(opz.body).includes('2_b.pdf') ? new Response(JSON.stringify({ id: 'x', md5Checksum: 'altro' })) : null;
    const r = await copia();
    assert.deepStrictEqual([r.ok, r.copiati, r.errori], [false, 1, 2]);
    assert.ok(r.error && !r.error.includes('.pdf'), 'nome di file nell\'esito: ' + r.error);
    guasto = () => null;
    assert.deepStrictEqual([(await copia()).copiati, drive.size], [2, 3], 'la notte dopo riprova');
  });
  it('tempo scaduto a metà: registra quanti ne restano, senza errori; al giro dopo finisce', async () => {
    for (let i = 0; i < 6; i++) await metti(i + '_f.pdf', 'file ' + i);
    let n = 0;
    guasto = (u, opz) => u.includes('/upload/') && ++n > 3 ? new Promise((_, ko) => opz.signal.addEventListener('abort', () => ko(opz.signal.reason))) : null;
    const r = await copia({ limiteMs: 3000 });
    assert.deepStrictEqual([r.ok, r.copiati, r.rimasti, r.errori], [true, 3, 3, 0]);
    guasto = () => null;
    assert.deepStrictEqual([(await copia()).copiati, drive.size], [3, 6]);
  });
  it('esito registrato anche se la copia si rompe; senza autorizzazione nessuna chiamata', async () => {
    const stato = async () => (await admin.doc('appSettings/fileBackupStatus').get()).data();
    await df.copiaFileNotturna(admin, async () => { assert.strictEqual((await stato()).error, df.FILE_NON_CONCLUSA); throw new Error('HTTP 401 invalid_grant'); });
    assert.deepStrictEqual([(await stato()).ok, (await stato()).error], [false, 'HTTP 401 invalid_grant']);
    const notti = async (esito) => { await df.copiaFileNotturna(admin, async () => esito); return (await stato()).nottiIncomplete; };
    assert.deepStrictEqual([await notti({ ok: true, rimasti: 0 }), await notti({ ok: true, rimasti: 9 }), await notti({ ok: true, rimasti: 5 }), await notti({ ok: true, rimasti: 0 })], [0, 1, 2, 0]);
    guasto = () => { throw new Error('chiamata non prevista'); };
    assert.strictEqual((await df.copiaFileSuDrive('non-configurato', bucket())).configurata, false);
  });
  it('ripristino: anteprima senza scritture, poi rimette solo i mancanti e non tocca i presenti', async () => {
    await metti('1_a.pdf', 'uno'); await metti('2_b.pdf', 'due'); await metti('3_c.pdf', 'tre'); await copia();
    await bucket().file(P + '1_a.pdf').delete(); await bucket().file(P + '3_c.pdf').delete(); await copia();
    await metti('2_b.pdf', 'cambiato');
    const prova = await df.ripristinaFile(cred, bucket());
    assert.deepStrictEqual([prova.mancanti.length, prova.ripristinati], [2, 0]);
    assert.strictEqual((await bucket().file(P + '1_a.pdf').exists())[0], false);
    const r = await df.ripristinaFile(cred, bucket(), { conferma: true, filtro: '1_a' });
    assert.deepStrictEqual([r.ripristinati, r.errori], [1, []]);
    assert.strictEqual(await leggi('1_a.pdf'), 'uno');
    assert.strictEqual((await bucket().file(P + '1_a.pdf').getMetadata())[0].contentType, 'application/pdf');
    assert.strictEqual(await leggi('2_b.pdf'), 'cambiato');
    assert.strictEqual((await bucket().file(P + '3_c.pdf').exists())[0], false, 'fuori dal filtro');
  });
  it('controllo delle 7:30: mai eseguita, vecchia, non riuscita, molti spariti, poco spazio, tutto bene', async () => {
    process.env.FUNCTIONS_EMULATOR = 'true';
    const { controllaFile } = fnReq('./controllo')._test;
    const ref = admin.doc('appSettings/fileBackupStatus'), ok = { ok: true, configurata: true, at: new Date(), errori: 0, segnati: 0, liberoMB: 9000 };
    const con = async (x) => { await ref.set({ ...ok, ...x }); return (await controllaFile(Date.now()))?.titolo ?? null; };
    await ref.delete();
    assert.strictEqual((await controllaFile(Date.now())).titolo, 'Copia dei file mai eseguita');
    assert.strictEqual(await con({ at: new Date(Date.now() - 28 * 3600000) }), 'Copia dei file non eseguita');
    assert.strictEqual(await con({ ok: false, errori: 2, error: 'x' }), 'Copia dei file su Google Drive non riuscita');
    assert.strictEqual(await con({ ok: false, configurata: false }), 'Copia dei file su Google Drive non attiva');
    assert.strictEqual(await con({ segnati: 20 }), 'Copia dei file da controllare');
    assert.strictEqual(await con({ liberoMB: 500 }), 'Copia dei file da controllare');
    assert.strictEqual(await con({ rimasti: 5, nottiIncomplete: 2 }), null);
    assert.strictEqual(await con({ rimasti: 5, nottiIncomplete: 3 }), 'Copia dei file da controllare');
  });
});

describe('INTEGRAZIONE — il controllo delle 7:30 segnala la copia su Drive', function () {
  this.timeout(20000);
  let _test;
  before(() => { process.env.FUNCTIONS_EMULATOR = 'true'; _test = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'))('./controllo')._test; });
  beforeEach(async () => { await seed(); });
  it('non attiva e non riuscita sono problemi; riuscita no', async () => {
    const stato = (drive) => admin.doc('appSettings/backupStatus').set({ ok: true, at: new Date(), docs: 50, drive });
    await stato({ ok: false, configurata: false });
    assert.strictEqual((await _test.controllaBackup(Date.now())).titolo, 'Copia del backup su Google Drive non attiva');
    await stato({ ok: false, configurata: true, error: 'HTTP 401 invalid_grant' });
    const p = await _test.controllaBackup(Date.now());
    assert.strictEqual(p.titolo, 'Copia del backup su Google Drive non riuscita');
    assert.match(p.righe[0], /invalid_grant/);
    // funzione interrotta durante la copia: resta lo stato scritto prima della copia
    await stato({ ok: false, configurata: true, error: backupLib.COPIA_NON_CONCLUSA });
    assert.strictEqual((await _test.controllaBackup(Date.now())).titolo, 'Copia del backup su Google Drive non riuscita');
    await stato({ ok: true, configurata: true, file: 'condominio-2026-10-13.json.gz', nonRimossi: 3 });
    const v = await _test.controllaBackup(Date.now());
    assert.strictEqual(v.titolo, 'Backup vecchi su Google Drive non cancellati');
    assert.match(v.righe[0], /^3 copie/);
    await stato({ ok: true, configurata: true, file: 'condominio-2026-10-13.json.gz', nonRimossi: 0 });
    assert.strictEqual(await _test.controllaBackup(Date.now()), null);
  });
});

describe('INTEGRAZIONE — il mio profilo (il condomino corregge i propri dati)', function () {
  this.timeout(40000);
  beforeEach(async () => { await seed(); });
  afterEach(async () => { while (apps.length) await deleteApp(apps.pop()).catch(() => {}); });
  const membro = async () => (await admin.doc('buildings/1/members/103').get()).data();
  const contatti = async () => (await admin.doc('buildings/1/contatti/103').get()).data();

  it('PROF-01 il condomino legge la propria scheda, anche i dati che non può cambiare', async () => {
    const r = await (await as('member1@qa.test')).call('mioProfilo');
    assert.ok(r.ok, r.message);
    assert.strictEqual(r.data.profilo.nome, 'Marta Member');
    assert.strictEqual(r.data.profilo.appartamento, 'Int. 3');
    assert.strictEqual(r.data.profilo.emailAccesso, 'member1@qa.test');
  });
  it('PROF-02 salva nickname, cellulare e preferenze, firmati a suo nome', async () => {
    const r = await (await as('member1@qa.test')).call('mioProfilo', { modifiche: {
      username: 'Marta del 3°', telefono: '333 123 4567', emailNotifiche: false, whatsappNotifiche: true } });
    assert.ok(r.ok, r.message);
    const m = await membro();
    assert.strictEqual(m.nome, 'Marta Member', 'il nome non cambia');
    assert.strictEqual(m.username, 'Marta del 3°');
    assert.strictEqual(m.emailNotifiche, false);
    assert.strictEqual(m._updatedBy, 'u-member1');
    assert.ok(!('telefono' in m), 'il telefono non va nel record visibile a tutti');
    const c = await contatti();
    assert.strictEqual(c.telefono, '333 123 4567');
    assert.strictEqual(c.emailLower, 'member1@qa.test', 'l\'email non cambia');
    assert.strictEqual(r.data.profilo.telefono, '333 123 4567');
    // nickname vuoto = tolto
    await (await as('member1@qa.test')).call('mioProfilo', { modifiche: { username: '' } });
    assert.ok(!('username' in await membro()));
  });
  it('PROF-03 appartamento, ruolo e altri campi non passano', async () => {
    const r = await (await as('member1@qa.test')).call('mioProfilo', { modifiche: {
      username: 'Marta', appartamento: 'Attico', isAdmin: true, canEdit: true, dataUscita: '2000-01-01', superAdmin: true } });
    assert.ok(r.ok, r.message);
    const m = await membro();
    assert.strictEqual(m.appartamento, 'Int. 3');
    assert.ok(!m.isAdmin && !m.canEdit && !m.superAdmin && !m.dataUscita);
    assert.strictEqual((await claimsOf('u-member1')).role, 'member');
  });
  it('PROF-04 rifiuta dati non validi', async () => {
    const u = await as('member1@qa.test');
    for (const modifiche of [{ telefono: '333<script>' }, { telefono: '12' },
      { emailNotifiche: 'no' }, { nuovaEmail: 'non-una-email' }, { username: 'x'.repeat(41) }]) {
      const r = await u.call('mioProfilo', { modifiche });
      assert.strictEqual(r.code, 'functions/invalid-argument', JSON.stringify(modifiche));
    }
    assert.strictEqual((await membro()).nome, 'Marta Member');
  });
  it('PROF-16 al massimo 20 modifiche in un\'ora; leggere resta sempre possibile', async () => {
    const u = await as('member1@qa.test'), ora = Date.now();
    await admin.doc('limitiProfilo/u-member1').set({ voci: [ora - 3700e3, ...Array.from({ length: 19 }, (_, i) => ora - i * 1000)] });
    assert.ok((await u.call('mioProfilo', { modifiche: { username: 'Uno' } })).ok, 'la ventesima passa');
    assert.strictEqual((await u.call('mioProfilo', { modifiche: { username: 'Due' } })).code, 'functions/resource-exhausted');
    assert.strictEqual((await membro()).username, 'Uno');
    assert.ok((await u.call('mioProfilo')).ok);
  });
  it('MIG-NOTE le motivazioni passano nello spazio degli amministratori; la nota del subentro resta; rieseguire non cambia nulla', async () => {
    const { separaNote } = require('../scripts/lib/note-migration');
    const m = (id) => admin.doc('buildings/1/members/' + id), r = (id) => admin.doc('buildings/1/riservati/' + id);
    await m(103).update({ disabledNote: 'Trasferito' });
    await m(105).update({ disabledNote: 'Subentro: Carlo dal 01/06/2027 · Trasloco' });
    await m(106).update({ disabledNote: 'Subentro: Carlo dal 01/06/2027' });
    await m(107).update({ disabledNote: 'Nuova' });
    await r(107).set({ id: 107, edificioId: 1, notaRiservata: 'Già scritta' });
    assert.deepStrictEqual([(await separaNote(admin, { dryRun: true })).daSpostare, (await r(103).get()).exists], [3, false]);
    const e = await separaNote(admin);
    assert.deepStrictEqual([e.spostate, e.conflitti], [2, ['1/107']]);
    assert.deepStrictEqual([(await m(103).get()).data().disabledNote, (await r(103).get()).data().notaRiservata], [null, 'Trasferito']);
    assert.deepStrictEqual([(await m(105).get()).data().disabledNote, (await r(105).get()).data().notaRiservata], ['Subentro: Carlo dal 01/06/2027', 'Trasloco']);
    assert.strictEqual((await r(106).get()).exists, false);
    assert.strictEqual((await m(107).get()).data().disabledNote, 'Nuova');
    assert.strictEqual((await separaNote(admin)).spostate, 0);
  });
  it('PROF-05 niente scheda per Super Admin, account senza profilo o archiviati', async () => {
    assert.strictEqual((await (await as('superadmin@qa.test')).call('mioProfilo')).code, 'functions/failed-precondition');
    assert.strictEqual((await (await as('stranger@qa.test')).call('mioProfilo')).code, 'functions/failed-precondition');
    // Archiviato: rifiutato. Il codice dipende da quando auditTrail gli toglie i
    // permessi dopo il seed (senza claim: failed-precondition, con: not-found).
    assert.ok(['functions/not-found', 'functions/failed-precondition'].includes((await (await as('disabled@qa.test')).call('mioProfilo')).code));
    assert.strictEqual((await anonCall('mioProfilo')).code, 'functions/unauthenticated');
  });
  it('PROF-06 tocca solo la propria scheda, anche per un amministratore', async () => {
    const r = await (await as('admin1@qa.test')).call('mioProfilo', { modifiche: { username: 'Anna Nuova' } });
    assert.ok(r.ok, r.message);
    assert.strictEqual((await admin.doc('buildings/1/members/101').get()).data().username, 'Anna Nuova');
    assert.strictEqual((await membro()).username, undefined);
    assert.strictEqual((await membro()).nome, 'Marta Member');
  });
  it('PROF-07 cambio email: i contatti cambiano solo al rientro con l\'indirizzo chiesto e confermato', async () => {
    const u = await as('member1@qa.test');
    assert.ok((await u.call('mioProfilo', { modifiche: { nuovaEmail: 'Marta.Nuova@qa.test' } })).ok);
    assert.strictEqual((await admin.doc('richiesteEmail/u-member1').get()).data().email, 'marta.nuova@qa.test');
    assert.ok(await denied(fs.getDoc(fs.doc(u.db, 'richiesteEmail', 'u-member1'))), 'la richiesta non è leggibile dall\'app');
    // Firebase cambia l'email dopo il link (qui simulato), ma non ancora confermata: nulla cambia.
    await adminAuth().updateUser('u-member1', { email: 'marta.nuova@qa.test', emailVerified: false });
    assert.ok((await (await as('marta.nuova@qa.test')).call('whoami')).ok);
    assert.strictEqual((await contatti()).emailLower, 'member1@qa.test');
    await adminAuth().updateUser('u-member1', { emailVerified: true });
    const w = await (await as('marta.nuova@qa.test')).call('whoami');
    assert.ok(w.ok, w.message);
    assert.strictEqual(w.data.profile.id, 103);
    const c = await contatti();
    assert.strictEqual(c.email, 'marta.nuova@qa.test');
    assert.strictEqual(c.emailLower, 'marta.nuova@qa.test');
    assert.strictEqual(c._updatedBy, 'u-member1');
    assert.ok(!(await admin.doc('richiesteEmail/u-member1').get()).exists);
  });
  it('PROF-09 contatti cancellati: il nuovo cellulare non riporta in vita la vecchia email', async () => {
    await admin.doc('buildings/1/contatti/103').set({ _deleted: true, telefono: '320 000 0000' }, { merge: true });
    const u = await as('member1@qa.test');
    assert.ok((await u.call('mioProfilo', { modifiche: { telefono: '333 999 8888' } })).ok);
    const c = await contatti();
    assert.strictEqual(c._deleted, false);
    assert.strictEqual(c.telefono, '333 999 8888');
    assert.ok(!('email' in c) && !('emailLower' in c), 'la vecchia email non deve tornare');
    assert.strictEqual((await u.call('mioProfilo', { modifiche: 'nome' })).code, 'functions/invalid-argument');
  });
  it('PROF-08 un\'email confermata ma mai chiesta dal profilo non tocca i contatti', async () => {
    await adminAuth().updateUser('u-member1', { email: 'altra@qa.test', emailVerified: true });
    assert.ok((await (await as('altra@qa.test')).call('whoami')).ok);
    assert.strictEqual((await contatti()).emailLower, 'member1@qa.test');
  });
  it('PROF-18 pagina vecchia in cache: il nome uguale a quello salvato si ignora, il resto si salva', async () => {
    const u = await as('member1@qa.test');
    const r = await u.call('mioProfilo', { modifiche: { nome: ' Marta Member ', username: 'Marta3' } });
    assert.ok(r.ok, r.message);
    const m = await membro();
    assert.strictEqual(m.nome, 'Marta Member');
    assert.strictEqual(m.username, 'Marta3');
  });
  it('PROF-10 il nome anagrafico lo cambia solo l\'amministratore: la richiesta con "nome" è rifiutata (ADV-FUNC-037)', async () => {
    const u = await as('member1@qa.test');
    for (const modifiche of [{ nome: 'Altro Nome' }, { nome: 'Altro Nome', username: 'x' }, { nome: '' }]) {
      const r = await u.call('mioProfilo', { modifiche });
      assert.strictEqual(r.code, 'functions/invalid-argument', JSON.stringify(modifiche));
      assert.match(r.message, /amministratore/);
    }
    const m = await membro();
    assert.strictEqual(m.nome, 'Marta Member');
    assert.ok(!('username' in m), 'una richiesta rifiutata non scrive nulla');
  });
  it('PROF-11 richiesta X poi Y, link di X aperto: i contatti prendono X; con la vecchia email la richiesta resta (ADV-FUNC-038)', async () => {
    const u = await as('member1@qa.test');
    assert.ok((await u.call('mioProfilo', { modifiche: { nuovaEmail: 'x@qa.test' } })).ok);
    assert.ok((await u.call('mioProfilo', { modifiche: { nuovaEmail: 'y@qa.test' } })).ok);
    // Entra ancora con l'email di prima: nulla cambia e la richiesta resta in attesa.
    assert.ok((await (await as('member1@qa.test')).call('whoami')).ok);
    assert.strictEqual((await contatti()).emailLower, 'member1@qa.test');
    assert.strictEqual((await admin.doc('richiesteEmail/u-member1').get()).data().email, 'y@qa.test');
    // Link di X aperto: Firebase porta l'accesso a X, che è confermata.
    await adminAuth().updateUser('u-member1', { email: 'x@qa.test', emailVerified: true });
    assert.ok((await (await as('x@qa.test')).call('whoami')).ok);
    const c = await contatti();
    assert.strictEqual(c.email, 'x@qa.test');
    assert.strictEqual(c.emailLower, 'x@qa.test');
    assert.ok(!(await admin.doc('richiesteEmail/u-member1').get()).exists, 'la richiesta si cancella');
  });
  it('PROF-12 l\'email corretta dall\'amministratore dopo la richiesta non viene sovrascritta (ADV-FUNC-039)', async () => {
    const u = await as('member1@qa.test');
    assert.ok((await u.call('mioProfilo', { modifiche: { nuovaEmail: 'nuova@qa.test' } })).ok);
    await new Promise((r) => setTimeout(r, 150));
    await admin.doc('buildings/1/contatti/103').set({ email: 'scelta.admin@qa.test', emailLower: 'scelta.admin@qa.test',
      _updatedBy: 'u-admin1', _updatedAt: new Date() }, { merge: true });
    await adminAuth().updateUser('u-member1', { email: 'nuova@qa.test', emailVerified: true });
    assert.ok((await (await as('nuova@qa.test')).call('whoami')).ok);
    assert.strictEqual((await contatti()).email, 'scelta.admin@qa.test', 'la correzione dell\'amministratore è stata sovrascritta');
    assert.ok(!(await admin.doc('richiesteEmail/u-member1').get()).exists, 'la richiesta va cancellata');
  });
  it('PROF-13 richiesta di un altro condominio o scheda (spostamento): si cancella senza toccare i contatti (ADV-FUNC-039)', async () => {
    const u = await as('member1@qa.test');
    assert.ok((await u.call('mioProfilo', { modifiche: { nuovaEmail: 'nuova@qa.test' } })).ok);
    await admin.doc('richiesteEmail/u-member1').set({ buildingId: '2', memberId: '103' }, { merge: true });
    await adminAuth().updateUser('u-member1', { email: 'nuova@qa.test', emailVerified: true });
    assert.ok((await (await as('nuova@qa.test')).call('whoami')).ok);
    assert.strictEqual((await contatti()).emailLower, 'member1@qa.test');
    assert.ok(!(await admin.doc('richiesteEmail/u-member1').get()).exists);
  });
  it('PROF-15 se l\'amministratore cambia solo il telefono l\'email nuova verificata allinea comunque i contatti (CR-02)', async () => {
    const u = await as('member1@qa.test');
    assert.ok((await u.call('mioProfilo', { modifiche: { nuovaEmail: 'nuova@qa.test' } })).ok);
    assert.strictEqual((await admin.doc('richiesteEmail/u-member1').get()).data().emailContattiAllaRichiesta, 'member1@qa.test');
    await admin.doc('buildings/1/contatti/103').set({ telefono: '320 111 2222', _updatedBy: 'u-admin1', _updatedAt: new Date() }, { merge: true });
    await adminAuth().updateUser('u-member1', { email: 'nuova@qa.test', emailVerified: true });
    assert.ok((await (await as('nuova@qa.test')).call('whoami')).ok);
    const c = await contatti();
    assert.strictEqual(c.email, 'nuova@qa.test');
    assert.strictEqual(c.telefono, '320 111 2222');
    assert.ok(!(await admin.doc('richiesteEmail/u-member1').get()).exists);
  });
  it('PROF-16 una modifica del condomino (telefono) non maschera il cambio email dell\'amministratore (CR-02)', async () => {
    const u = await as('member1@qa.test');
    assert.ok((await u.call('mioProfilo', { modifiche: { nuovaEmail: 'nuova@qa.test' } })).ok);
    await admin.doc('buildings/1/contatti/103').set({ email: 'scelta.admin@qa.test', emailLower: 'scelta.admin@qa.test', _updatedBy: 'u-admin1', _updatedAt: new Date() }, { merge: true });
    assert.ok((await u.call('mioProfilo', { modifiche: { telefono: '333 999 8888' } })).ok);   // ultima scrittura: del condomino
    await adminAuth().updateUser('u-member1', { email: 'nuova@qa.test', emailVerified: true });
    assert.ok((await (await as('nuova@qa.test')).call('whoami')).ok);
    assert.strictEqual((await contatti()).email, 'scelta.admin@qa.test');
    assert.ok(!(await admin.doc('richiesteEmail/u-member1').get()).exists, 'la richiesta decade');
  });
  it('PROF-17 richiesta vecchia senza i campi nuovi: si scrive solo se l\'email di accesso è quella richiesta (CR-03)', async () => {
    const vecchia = { email: 'chiesta@qa.test', buildingId: '1', memberId: '103', at: new Date() };
    // Accesso con un'altra email confermata: nessuna modifica ai contatti, richiesta lasciata.
    await admin.doc('richiesteEmail/u-member1').set(vecchia);
    await adminAuth().updateUser('u-member1', { email: 'altra@qa.test', emailVerified: true });
    assert.ok((await (await as('altra@qa.test')).call('whoami')).ok);
    assert.strictEqual((await contatti()).emailLower, 'member1@qa.test');
    assert.ok((await admin.doc('richiesteEmail/u-member1').get()).exists, 'la richiesta resta');
    // Accesso con l'email richiesta: i contatti si allineano.
    await adminAuth().updateUser('u-member1', { email: 'chiesta@qa.test', emailVerified: true });
    assert.ok((await (await as('chiesta@qa.test')).call('whoami')).ok);
    assert.strictEqual((await contatti()).email, 'chiesta@qa.test');
    assert.ok(!(await admin.doc('richiesteEmail/u-member1').get()).exists);
  });
  it('PROF-14 mioProfilo restituisce la versione dei documenti, prima e dopo la scrittura (ADV-FUNC-040)', async () => {
    const r = await (await as('member1@qa.test')).call('mioProfilo', { modifiche: { username: 'Mia', telefono: '333 123 4567' } });
    assert.ok(r.ok, r.message);
    const { versioni, versioniPrima } = r.data;
    assert.strictEqual(versioni.members.by, 'u-member1');
    assert.strictEqual(versioni.contatti.by, 'u-member1');
    assert.ok(Number.isFinite(versioni.members.ms) && versioni.members.ms >= (versioniPrima.members.ms || 0));
    assert.strictEqual(versioni.members.ms, (await membro())._updatedAt.toMillis());
    assert.strictEqual(versioni.contatti.ms, (await contatti())._updatedAt.toMillis());
  });
});

// Resoconto della domenica (functions/tecnologia.js): email simulata e fonti finte.
describe('INTEGRAZIONE — controllo settimanale della tecnologia', function () {
  this.timeout(40000);
  let t, c;
  before(() => { process.env.FUNCTIONS_EMULATOR = 'true'; t = fnReq('./tecnologia')._test; c = fnReq('./controllo')._test; });
  beforeEach(async () => { await seed(); });
  const rotto = { prendi: async () => { throw new Error('non risponde <dettaglio>'); } };
  it('email al Super Admin anche con le fonti ferme, una volta sola al giorno; nel database solo i numeri', async () => {
    const r = await t.eseguiControlloTecnologia(rotto);
    assert.strictEqual(r.email, 'simulata');
    assert.ok(r.nonVerificati > 0);
    const a = (await admin.collection('serviceAlerts').get()).docs.map((d) => d.data());
    assert.strictEqual(a.length, 1);
    assert.deepStrictEqual(a[0].destinatari, ['superadmin@qa.test']);
    const s = (await admin.doc('appSettings/controlloTecnologia').get()).data();
    assert.ok(!JSON.stringify([s, a[0]]).includes('dettaglio'));
    assert.strictEqual((await t.eseguiControlloTecnologia(rotto)).email, 'già inviata oggi');
  });
  it('fonti lentissime: si ferma al tempo massimo e l\'email parte lo stesso', async () => {
    const inizio = Date.now();
    const r = await t.eseguiControlloTecnologia({ prendi: () => new Promise(() => {}), limiteMs: 500 });
    assert.ok(Date.now() - inizio < 15000 && r.email === 'simulata' && r.nonVerificati > 0);
  });
  it('controllo delle 7:30: segnala il resoconto saltato o non inviato, non quello mai partito', async () => {
    const d = admin.doc('appSettings/controlloTecnologia'), ora = Date.now(), G = 86400000;
    await d.delete();
    assert.strictEqual(await c.controllaTecnologia(ora), null);
    await d.set({ at: new Date(ora - 7 * G), email: 'inviata' });
    assert.strictEqual(await c.controllaTecnologia(ora), null);
    await d.set({ at: new Date(ora - 9 * G), email: 'inviata' });
    assert.match((await c.controllaTecnologia(ora)).titolo, /non eseguito/);
    await d.set({ at: new Date(ora), email: 'errore', errore: 'Invalid login' });
    assert.match((await c.controllaTecnologia(ora)).titolo, /non inviato/);
    await d.set({ at: new Date(ora - 5 * 3600000), email: 'non conclusa' });
    assert.match((await c.controllaTecnologia(ora)).titolo, /non concluso/);
    await d.set({ at: new Date(ora - 60000), email: 'non conclusa' });
    assert.strictEqual(await c.controllaTecnologia(ora), null, 'ancora in corso');
  });
});
