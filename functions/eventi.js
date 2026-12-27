// Voci del registro modifiche (auditEvents) scritte dal trigger auditTrail.
// Un trigger può essere consegnato più di una volta per lo stesso evento
// (riconsegna "at least once"): con un id ricavato dall'id dell'evento la
// seconda scrittura non crea un doppione (audit 2026-10-24, ADV-TECH-011).
async function scriviEvento(db, idEvento, suffisso, dati) {
  const base = String(idEvento || '').replace(/[^\w-]/g, '').slice(0, 100);
  const col = db.collection('auditEvents');
  if (!base) { await col.add(dati); return; } // senza id dell'evento: come prima
  try {
    await col.doc(suffisso ? `${base}-${suffisso}` : base).create(dati);
  } catch (e) {
    // 6 = ALREADY_EXISTS: l'evento è già stato registrato da una consegna precedente.
    if (e.code !== 6 && !/already exists/i.test(e.message || '')) throw e;
  }
}

// Un intoppo passeggero di Firestore non deve far perdere la voce né i permessi: si riprova qui dentro
// (audit 2026-12-27). Solo per azioni ripetibili senza effetti doppi.
async function conTentativi(azione, attese = [500, 2000, 6000]) {
  for (let i = 0; ; i++) {
    try { return await azione(); } catch (e) {
      if (i >= attese.length) throw e;
      console.warn('nuovo tentativo dopo un errore:', e.code || '', String(e.message || e).slice(0, 200));
      await new Promise((ok) => setTimeout(ok, attese[i]));
    }
  }
}

// Il Super Admin non è fra i condomini: l'amministratore che legge il registro lo vedeva come uno sconosciuto.
// Lo dice il server nella voce (gestore: true). La risposta vale per qualche minuto: il ruolo cambia di rado.
const _gestori = new Map();
async function eGestore(db, uid) {
  if (typeof uid !== 'string' || !uid || uid.includes('/')) return false;
  const nota = _gestori.get(uid);
  if (nota && nota.fino > Date.now()) return nota.si;
  try {
    const si = ((await db.doc(`roles/${uid}`).get()).data() || {}).role === 'superAdmin';
    _gestori.set(uid, { si, fino: Date.now() + 300000 });
    return si;
  } catch (e) { console.error('eGestore', e.message); return false; }
}
const conGestore = async (db, voce) => ((await eGestore(db, voce.actorUid)) ? { ...voce, gestore: true } : voce);

module.exports = { scriviEvento, conTentativi, eGestore, conGestore };
