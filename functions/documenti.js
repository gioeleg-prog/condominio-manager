// Archivio Documenti: chi può aprire un file lo decide il server, dalla scheda (audit 2026-12-27).
// Le storage.rules lasciano aprire un file di buildings/{b}/documenti/ al resto del condominio solo se nei
// suoi metadati c'è condiviso = 'si'. Quel segno prima lo metteva la pagina: con due amministratori insieme, o
// dopo un ripristino, poteva restare diverso dalla scheda. Ora lo mette il server a ogni scrittura di una
// scheda (auditTrail in index.js) e ricontrolla tutto ogni notte. Nel dubbio il file resta chiuso.
const percorsiDi = (d, buildingId) => (Array.isArray(d?.allegati) ? d.allegati : []).map((a) => a?.storagePath)
  .filter((p) => typeof p === 'string' && p.startsWith(`buildings/${buildingId}/documenti/`));
const condiviso = (d) => !!d && d.riservato === false && d._deleted !== true;

// Chiudendo un file si toglie anche il suo link permanente (firebaseStorageDownloadTokens): chi l'aveva aperto
// quando era condiviso poteva averlo salvato, e quel link non passa dalle regole (audit 2026-12-27). L'app non lo usa.
async function segna(bucket, percorso, valore) {
  const f = bucket.file(percorso);
  try {
    const [m] = await f.getMetadata();
    const chiuso = valore === 'no', link = !!m.metadata?.firebaseStorageDownloadTokens;
    if ((m.metadata?.condiviso === 'si' ? 'si' : 'no') === valore && !(chiuso && link)) return false;
    await f.setMetadata({ metadata: { condiviso: valore, ...(chiuso && link ? { firebaseStorageDownloadTokens: null } : {}) } });
    return true;
  } catch (e) {
    if (e.code === 404) return false; // file tolto: non c'è niente da chiudere
    throw e;
  }
}

// Porta i file di una scheda allo stato scritto ORA nella scheda (gli eventi possono arrivare in ritardo o
// fuori ordine), poi la rilegge: se nel frattempo è cambiata ripete. `prima`: la scheda com'era, per chiudere
// i file che non cita più.
async function allineaFile(bucket, ref, prima = null) {
  const buildingId = ref.parent.parent.id;
  let cambiati = 0;
  for (let giro = 0; giro < 4; giro++) {
    const ora = (await ref.get()).data() || null;
    const suoi = percorsiDi(ora, buildingId), aperti = condiviso(ora) ? suoi : [];
    for (const p of new Set([...suoi, ...percorsiDi(prima, buildingId)])) {
      if (await segna(bucket, p, aperti.includes(p) ? 'si' : 'no')) cambiati++;
    }
    const dopo = (await ref.get()).data() || null;
    if (condiviso(dopo) === condiviso(ora) && percorsiDi(dopo, buildingId).join() === suoi.join()) return cambiati;
    prima = ora;
  }
  return cambiati;
}

// Tutte le schede di tutti i condomini (ogni notte). Una che non riesce non ferma le altre.
async function allineaTutti(db, bucket) {
  let cambiati = 0;
  const errori = [];
  for (const e of await db.collection('buildings').listDocuments()) {
    for (const d of (await e.collection('documents').get()).docs) {
      try { cambiati += await allineaFile(bucket, d.ref); } catch (err) { errori.push(`${e.id}/${d.id}: ${err.code || err.message}`); }
    }
  }
  if (errori.length) console.error('allineaTutti', errori.length, errori.slice(0, 5).join('; '));
  return { cambiati, errori: errori.length };
}

module.exports = { allineaFile, allineaTutti };
