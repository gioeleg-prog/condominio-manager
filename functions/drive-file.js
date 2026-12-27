// Copia dei FILE caricati nell'app (allegati di spese, verbali, scadenze…) su Google Drive.
// Il backup delle 3 (backup.js, drive.js) salva i dati ma non i file: questa copia li completa.
// Gira da sola alle 3:20 (copiaFile in index.js), così un suo problema non tocca il backup dei dati.
//
//  • Cartella "File Condominio" dello stesso Drive. Ogni file porta come nome il suo percorso
//    completo (buildings/1/allegati/123_fattura.pdf): basta quello per rimetterlo al suo posto.
//  • Si caricano solo i file nuovi: uno già copiato (stesso percorso e stesso contenuto) si salta.
//  • Un file che non c'è più nell'app non si cancella subito: si segna con la data (proprietà
//    "sparitoIl") e si toglie dal Drive dopo GIORNI_SPARITI giorni. Se ricompare, il segno va via.
//  • Se il tempo non basta (prima copia) si ferma, lo registra e riprende la notte dopo.
//  • Se l'archivio risulta vuoto ma sul Drive ci sono copie, non si segna nulla: è un guasto da guardare.
// Esito in appSettings/fileBackupStatus: solo numeri, mai nomi di file. Lo mostra "Stato del
// servizio" e lo controlla controllo.js alle 7:30. Ripristino: scripts/restore-file-drive.js.
const crypto = require('crypto');
const { API, UPLOAD, json, accesso, cartella } = require('./drive');

const CARTELLA_FILE = 'File Condominio';
const PREFISSO_FILE = 'buildings/';
const GIORNI_SPARITI = 90;
const LIMITE_FILE_MS = 440000;   // la funzione ne ha 540 secondi: resta il margine per registrare l'esito
const INSIEME = 3;               // file in memoria nello stesso momento
const FILE_NON_CONCLUSA = 'Copia dei file non conclusa (in corso, oppure la funzione si è interrotta)';

const md5Esa = (base64) => base64 ? Buffer.from(base64, 'base64').toString('hex') : '';
// Un errore di Google può citare il percorso del file, che contiene il nome: fuori dall'esito e dai log.
const senzaNomi = (e, n) => String(e?.message || e).replace(/buildings(\/|%2F)[^"'\n]*/gi, '[file]').slice(0, n);
const giornoItaliano = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const giorniTra = (da, a) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(da + 'T12:00:00Z')) / 86400000);
const credenziali = (credJson) => {
  let c; try { c = JSON.parse(credJson || ''); } catch (e) { c = null; }
  return c?.client_id && c?.client_secret && c?.refresh_token ? c : null;
};

// Google a volte risponde 429 o 5xx: un secondo tentativo dopo una pausa.
async function chiama(url, opz, cosa, pausaMs) {
  return json(await chiamaGrezza(url, opz, pausaMs), cosa);
}
async function chiamaGrezza(url, opz, pausaMs = 2000) {
  let r = await fetch(url, opz);
  if (r.status === 429 || r.status >= 500) {
    await new Promise((ok) => setTimeout(ok, pausaMs));
    r = await fetch(url, opz);
  }
  return r;
}

async function elencoDrive(token, idCartella, signal) {
  const q = encodeURIComponent(`'${idCartella}' in parents and trashed=false`);
  const tutti = [];
  let pagina = '';
  do {
    const r = await chiama(`${API}/files?q=${q}&fields=nextPageToken,files(id,name,size,md5Checksum,mimeType,createdTime,appProperties)&pageSize=1000&spaces=drive${pagina ? '&pageToken=' + encodeURIComponent(pagina) : ''}`,
      { headers: { Authorization: 'Bearer ' + token }, signal }, 'Elenco dei file sul Drive');
    tutti.push(...(r.files || []));
    pagina = r.nextPageToken || '';
  } while (pagina);
  return tutti;
}

async function elencoArchivio(bucket) {
  const [files] = await bucket.getFiles({ prefix: PREFISSO_FILE });
  return files.filter((f) => !f.name.endsWith('/'))
    .map((f) => ({ f, name: f.name, size: Number(f.metadata?.size) || 0, md5: md5Esa(f.metadata?.md5Hash), mime: f.metadata?.contentType || 'application/octet-stream' }));
}

// Stesso percorso e stesso contenuto (la dimensione, se l'archivio non dà l'impronta).
const uguale = (a, d) => a.name === d.name && (a.md5 && d.md5Checksum ? a.md5 === d.md5Checksum : a.size === Number(d.size));

// Cosa fare, senza toccare nulla (funzione pura: la usano anche i test).
function pianoCopia(archivio, drive, oggi) {
  const perNome = new Map();
  drive.forEach((d) => perNome.set(d.name, [...(perNome.get(d.name) || []), d]));
  const vivi = new Set(), daCaricare = [], doppie = [];
  archivio.forEach((a) => {
    const copie = (perNome.get(a.name) || []).filter((d) => uguale(a, d));
    if (copie.length) copie.forEach((d) => vivi.add(d.id)); else daCaricare.push(a);
    // Copie in più dello stesso file con la stessa impronta: resta la più vecchia. Senza impronta non si tocca nulla.
    const certe = copie.filter((d) => a.md5 && d.md5Checksum === a.md5).sort((x, y) => String(x.createdTime).localeCompare(String(y.createdTime)));
    doppie.push(...certe.slice(1));
  });
  const spariti = drive.filter((d) => !vivi.has(d.id));
  const da = (d) => d.appProperties?.sparitoIl;
  const inPiu = new Set(doppie.map((d) => d.id));
  return {
    daCaricare,
    doppie,
    daSegnare: spariti.filter((d) => !da(d)),
    daTogliere: spariti.filter((d) => da(d) && giorniTra(da(d), oggi) >= GIORNI_SPARITI),
    ricomparsi: drive.filter((d) => vivi.has(d.id) && da(d) && !inPiu.has(d.id)),
    inAttesa: spariti.filter((d) => da(d) && giorniTra(da(d), oggi) < GIORNI_SPARITI).length,
  };
}

async function caricaFile(token, idCartella, a, signal) {
  let dati;
  try { [dati] = await a.f.download(); } catch (e) { if (e.code === 404) return null; throw e; } // tolto nel frattempo
  if (dati.length > GRANDE) return caricaGrande(token, idCartella, a, dati, signal);
  const confine = 'confine' + crypto.randomBytes(12).toString('hex');
  const corpo = Buffer.concat([
    Buffer.from(`--${confine}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: a.name, parents: [idCartella] })}\r\n--${confine}\r\nContent-Type: ${a.mime.replace(/[^\w.+/-]/g, '')}\r\n\r\n`),
    dati, Buffer.from(`\r\n--${confine}--`),
  ]);
  const r = await chiama(`${UPLOAD}/files?uploadType=multipart&fields=id,size,md5Checksum`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': `multipart/related; boundary=${confine}` }, body: corpo, signal,
  }, 'Caricamento');
  return verificato(r, dati);
}
function verificato(r, dati) {
  if (!r.id || r.md5Checksum !== crypto.createHash('md5').update(dati).digest('hex')) throw new Error('Caricamento incompleto: il contenuto registrato dal Drive non corrisponde');
  return dati.length;
}

// Oltre 5 MB Google non accetta di norma il caricamento in un colpo solo (audit 2026-12-27; i documenti arrivano
// a 10): si apre una sessione, si riceve un indirizzo e il contenuto si manda lì. Se va male (429 o 5xx) si
// ricomincia una volta con una sessione nuova.
const GRANDE = 5 * 1024 * 1024;
async function caricaGrande(token, idCartella, a, dati, signal, pausaMs = 2000) {
  for (let tentativo = 1; ; tentativo++) {
    const s = await chiamaGrezza(`${UPLOAD}/files?uploadType=resumable&fields=id,size,md5Checksum`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': a.mime.replace(/[^\w.+/-]/g, ''), 'X-Upload-Content-Length': String(dati.length) },
      body: JSON.stringify({ name: a.name, parents: [idCartella] }), signal,
    });
    if (!s.ok) await json(s, 'Caricamento (apertura)');
    const dove = s.headers.get('location') || '';
    // Il contenuto va solo a Google, qualunque cosa ci sia nella risposta.
    if (!/^https:\/\/([\w-]+\.)*googleapis\.com\//.test(dove)) throw new Error('Caricamento: Google non ha indicato dove mandare il file');
    const r = await fetch(dove, { method: 'PUT', body: dati, signal });
    if ((r.status === 429 || r.status >= 500) && tentativo === 1) { await new Promise((ok) => setTimeout(ok, pausaMs)); continue; }
    return verificato(await json(r, 'Caricamento'), dati);
  }
}

// Ritorna l'esito (solo numeri). Gli errori sul singolo file si contano e non fermano gli altri.
async function copiaFileSuDrive(credJson, bucket, { now = new Date(), limiteMs = LIMITE_FILE_MS } = {}) {
  const cred = credenziali(credJson);
  if (!cred) return { ok: false, configurata: false, error: 'Copia su Drive non configurata' };
  const signal = AbortSignal.timeout(limiteMs), oggi = giornoItaliano(now);
  try {
    const token = await accesso(cred, signal), auth = { Authorization: 'Bearer ' + token };
    const idCartella = await cartella(token, signal, CARTELLA_FILE);
    const [archivio, drive] = [await elencoArchivio(bucket), await elencoDrive(token, idCartella, signal)];
    if (!archivio.length && drive.some((d) => !d.appProperties?.sparitoIl)) {
      return { ok: false, configurata: true, error: `L'archivio dei file risulta vuoto, ma sul Drive ci sono ${drive.length} copie: non ho segnato né cancellato nulla` };
    }
    const p = pianoCopia(archivio, drive, oggi);
    const esito = { copiati: 0, rimasti: 0, errori: 0, segnati: 0, tolti: 0, doppieTolte: 0 };
    let primoErrore = '';
    const sbaglio = (cosa, e) => {
      esito.errori++;
      if (!primoErrore) primoErrore = `${cosa}: ${senzaNomi(e, 250)}`;
      console.error('copiaFile', cosa, senzaNomi(e, 300));
    };
    const coda = [...p.daCaricare];
    await Promise.all(Array.from({ length: INSIEME }, async () => {
      while (coda.length && !signal.aborted) {
        const a = coda.shift();
        try { if (await caricaFile(token, idCartella, a, signal) !== null) esito.copiati++; }
        catch (e) { if (signal.aborted) esito.rimasti++; else sbaglio('Copia di un file', e); }
      }
    }));
    esito.rimasti += coda.length;
    const segna = (d, valore) => chiama(`${API}/files/${d.id}?fields=id`, { method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ appProperties: { sparitoIl: valore } }), signal }, 'Aggiornamento');
    // Prima i ricomparsi: se poi manca il tempo, un file tornato nell'app non resta tra quelli da togliere.
    for (const d of p.ricomparsi) { if (signal.aborted) break; try { await segna(d, null); } catch (e) { if (!signal.aborted) sbaglio('Aggiornamento di un file', e); } }
    for (const d of p.daSegnare) { if (signal.aborted) break; try { await segna(d, oggi); esito.segnati++; } catch (e) { if (!signal.aborted) sbaglio('Aggiornamento di un file', e); } }
    for (const d of [...p.daTogliere, ...p.doppie]) {
      if (signal.aborted) break;
      try {
        const r = await fetch(`${API}/files/${d.id}`, { method: 'DELETE', headers: auth, signal });
        if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
        if (p.doppie.includes(d)) esito.doppieTolte++; else esito.tolti++;
      } catch (e) { if (!signal.aborted) sbaglio('Cancellazione di una copia', e); }
    }
    // Spazio del Drive: solo informativo, se non si legge la copia resta valida.
    let liberoMB = null;
    try {
      const { storageQuota: s } = await chiama(`${API}/about?fields=storageQuota(limit,usage)`, { headers: auth, signal }, 'Spazio del Drive');
      if (s?.limit) liberoMB = Math.max(0, Math.round((Number(s.limit) - Number(s.usage)) / 1048576));
    } catch (e) { console.error('copiaFile spazio', String(e.message || e).slice(0, 200)); }
    return { ok: !esito.errori, configurata: true, ...esito, totale: archivio.length, totaleMB: Math.round(archivio.reduce((t, a) => t + a.size, 0) / 104857.6) / 10,
      inAttesa: p.inAttesa + esito.segnati, liberoMB, error: primoErrore || null };
  } catch (e) {
    if (e.name === 'TimeoutError' || signal.aborted) throw new Error(`Google Drive non ha risposto entro ${Math.round(limiteMs / 1000)} secondi`);
    throw e;
  }
}

// Esecuzione notturna: "non conclusa" prima di cominciare, così un'interruzione si vede.
async function copiaFileNotturna(db, copia) {
  const stato = db.doc('appSettings/fileBackupStatus');
  // Notti di fila in cui il tempo non è bastato: dopo qualcuna avvisa controllo.js.
  const prima = (await stato.get()).data()?.nottiIncomplete || 0;
  await stato.set({ ok: false, configurata: true, error: FILE_NON_CONCLUSA, nottiIncomplete: prima, at: new Date() });
  let esito;
  try { esito = await copia(); }
  catch (e) { console.error('copiaFile', senzaNomi(e, 300)); esito = { ok: false, configurata: true, error: senzaNomi(e, 300) }; }
  await stato.set({ ...esito, nottiIncomplete: esito.rimasti > 0 ? prima + 1 : esito.ok ? 0 : prima, at: new Date() });
  return esito;
}

// ─── Ripristino (scripts/restore-file-drive.js) ────────────────────
// Rimette nell'archivio i file che mancano: uno presente non viene MAI sovrascritto.
// Senza conferma elenca soltanto. filtro: testo contenuto nel percorso; soloPercorsi: Set dei percorsi ammessi
// (i file citati dalle schede, functions/file-citati.js).
// Dello stesso percorso il Drive può avere più copie (il file è stato sostituito): non si indovina quale serve
// (audit 2026-12-27). Con più copie il file resta "daScegliere" finché non si passa la versione, cioè il codice
// della copia; con scarica: true la versione scelta si restituisce (dati) senza toccare l'archivio.
async function ripristinaFile(credJson, bucket, { conferma = false, filtro = '', soloPercorsi = null, versione = '', scarica = false, limiteMs = 3600000 } = {}) {
  const cred = credenziali(credJson);
  if (!cred) throw new Error('Credenziali del Drive mancanti o non valide.');
  const signal = AbortSignal.timeout(limiteMs), token = await accesso(cred, signal);
  const drive = await elencoDrive(token, await cartella(token, signal, CARTELLA_FILE), signal);
  const presenti = new Set((await elencoArchivio(bucket)).map((a) => a.name));
  const perNome = new Map();
  drive.filter((d) => d.name.startsWith(PREFISSO_FILE) && d.name.includes(filtro) && (!soloPercorsi || soloPercorsi.has(d.name)))
    .sort((a, b) => String(b.createdTime).localeCompare(String(a.createdTime))) // dalla più recente
    .forEach((d) => { // due copie con lo stesso contenuto sono la stessa versione
      const l = perNome.get(d.name) || [];
      if (!d.md5Checksum || !l.some((x) => x.md5Checksum === d.md5Checksum)) perNome.set(d.name, [...l, d]);
    });
  const scelta = versione ? drive.find((d) => d.id === versione && d.name.startsWith(PREFISSO_FILE)) : null;
  if (versione && !scelta) throw new Error('Versione non trovata fra le copie sul Drive: ' + versione);
  const prendi = async (d) => {
    const r = await fetch(`${API}/files/${d.id}?alt=media`, { headers: { Authorization: 'Bearer ' + token }, signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const dati = Buffer.from(await r.arrayBuffer());
    if (crypto.createHash('md5').update(dati).digest('hex') !== d.md5Checksum) throw new Error('contenuto scaricato diverso dalla copia');
    return dati;
  };
  if (scarica) {
    if (!scelta) throw new Error('Per scaricare una copia serve la sua versione.');
    return { nome: scelta.name, dati: await prendi(scelta) };
  }
  if (scelta && presenti.has(scelta.name)) throw new Error('Nell\'app c\'è già un file con questo percorso e non si sovrascrive: scarica la versione e ricaricala dall\'app.');
  const versioni = (l) => l.map((d) => ({ versione: d.id, copiataIl: String(d.createdTime || ''), size: Number(d.size) || 0, sparitoIl: d.appProperties?.sparitoIl || '' }));
  const gruppi = scelta ? [[scelta]] : [...perNome.values()].filter((l) => !presenti.has(l[0].name));
  const mancanti = gruppi.map((l) => l[0]);
  const daScegliere = gruppi.filter((l) => l.length > 1).map((l) => ({ nome: l[0].name, versioni: versioni(l) }));
  // File presenti di cui il Drive ha anche una copia precedente: si possono scaricare.
  const sostituiti = scelta ? [] : [...perNome.values()].filter((l) => presenti.has(l[0].name) && l.length > 1).map((l) => ({ nome: l[0].name, versioni: versioni(l) }));
  const errori = [], ripristinati = [];
  if (conferma) for (const [d, ...altre] of gruppi) {
    if (altre.length) continue;
    try {
      const dati = await prendi(d);
      await bucket.file(d.name).save(dati, { contentType: d.mimeType || 'application/octet-stream', resumable: false, preconditionOpts: { ifGenerationMatch: 0 } });
      ripristinati.push(d.name);
    } catch (e) { errori.push(`${d.name}: ${e.message || e}`); }
  }
  return { copie: drive.length, mancanti: mancanti.map((d) => ({ nome: d.name, size: Number(d.size) || 0, sparitoIl: d.appProperties?.sparitoIl || '' })), daScegliere, sostituiti, ripristinati: ripristinati.length, percorsi: ripristinati, errori };
}

module.exports = { copiaFileSuDrive, copiaFileNotturna, ripristinaFile, pianoCopia, CARTELLA_FILE, GIORNI_SPARITI, FILE_NON_CONCLUSA };
