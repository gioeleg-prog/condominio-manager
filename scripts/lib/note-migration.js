// Note riservate dei condomini (audit 2026-12-27): la motivazione scritta quando si disattiva una persona
// passa da buildings/{b}/members/{id}.disabledNote, che legge tutto il condominio, a
// buildings/{b}/riservati/{id}.notaRiservata, che leggono solo gli amministratori. Nella scheda resta la sola
// nota automatica "Subentro: … dal GG/MM/AAAA", che serve all'app.
// Per ogni condomino le due scritture (posto nuovo e scheda) stanno nella stessa transazione: o tutte e due o nessuna.
// Idempotente. Se nel posto nuovo c'è già una nota diversa non tocca nulla e lo segnala.
// Usata da scripts/separa-note.js e dai test.
const { FieldValue } = require('./firebase-admin');

const AUTORE = 'migrazione-note';
const testo = (v) => (v == null ? '' : String(v).trim());

// Divide la nota in parte automatica (resta) e testo scritto a mano (si sposta).
function dividiNota(nota) {
  const n = testo(nota);
  const m = /^(Subentro: [\s\S]*? dal \d{2}[-/]\d{2}[-/]\d{4})(?:\s*·\s*([\s\S]*))?$/.exec(n);
  if (m) return { resta: m[1], riservata: testo(m[2]) };
  return n.startsWith('Subentro:') ? { resta: n, riservata: '' } : { resta: '', riservata: n };
}

async function separaNote(db, { dryRun = false, log = () => {} } = {}) {
  const esito = { condomini: 0, daSpostare: 0, spostate: 0, conflitti: [] };
  for (const edificio of await db.collection('buildings').listDocuments()) {
    for (const d of (await edificio.collection('members').get()).docs) {
      esito.condomini++;
      const { resta, riservata } = dividiNota(d.data().disabledNote);
      if (!riservata) continue;
      esito.daSpostare++;
      if (dryRun) continue;
      const ref = edificio.collection('riservati').doc(d.id);
      const fatto = await db.runTransaction(async (tx) => {
        const [m, r] = await Promise.all([tx.get(d.ref), tx.get(ref)]);
        const adesso = m.data() || {}, gia = r.exists ? testo(r.data().notaRiservata) : '';
        if (testo(adesso.disabledNote) !== testo(d.data().disabledNote) || (gia && gia !== riservata)) return false;
        const firma = { _updatedAt: FieldValue.serverTimestamp(), _updatedBy: AUTORE };
        tx.set(ref, { id: adesso.id ?? d.id, edificioId: adesso.edificioId ?? edificio.id, notaRiservata: riservata.slice(0, 500), _deleted: adesso._deleted === true,
          ...(adesso._deleted === true && adesso._deletedBy ? { _deletedBy: adesso._deletedBy } : {}),
          ...(r.exists ? {} : { _createdAt: FieldValue.serverTimestamp(), _createdBy: AUTORE }), ...firma }, { merge: true });
        tx.update(d.ref, { disabledNote: resta || null, ...firma });
        return true;
      });
      if (fatto) esito.spostate++; else esito.conflitti.push(`${edificio.id}/${d.id}`);
    }
  }
  log(`Condomini: ${esito.condomini}; con una nota da spostare: ${esito.daSpostare}; spostate: ${esito.spostate}.`);
  esito.conflitti.forEach((c) => log('NON TOCCATO (nota già presente o cambiata) ' + c));
  return esito;
}

module.exports = { separaNote, dividiNota, AUTORE };
