// Percorsi dei file citati dalle schede non cancellate, di tutti i condomìni (audit 2026-12-27). Lo usano gli script di
// ripristino: dopo aver rimesso i dati dicono quali file mancano, e rimettono solo quelli che una scheda mostra.
const E_FILE = /^buildings\/[^/]+\/(allegati|documenti)\//;

function raccogli(v, out) {
  if (typeof v === 'string') { if (E_FILE.test(v)) out.add(v); }
  else if (Array.isArray(v)) v.forEach((x) => raccogli(x, out));
  else if (v && typeof v === 'object' && typeof v.toMillis !== 'function') Object.values(v).forEach((x) => raccogli(x, out));
  return out;
}

async function fileCitati(db) {
  const out = new Set();
  for (const e of await db.collection('buildings').listDocuments()) {
    for (const c of await e.listCollections()) {
      (await c.get()).docs.forEach((d) => { if (d.data()._deleted !== true) raccogli(d.data(), out); });
    }
  }
  return out;
}

// Dei citati, quelli che nell'archivio non ci sono.
async function citatiMancanti(db, bucket) {
  const citati = await fileCitati(db);
  const [files] = await bucket.getFiles({ prefix: 'buildings/' });
  const presenti = new Set(files.map((f) => f.name));
  return [...citati].filter((p) => !presenti.has(p)).sort();
}

module.exports = { fileCitati, citatiMancanti };
