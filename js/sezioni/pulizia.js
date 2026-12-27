// File rimasti senza scheda, svuotamento di un condominio e impostazioni nel backup manuale (gruppo 13
// dell'audit 2026-12-27). Solo Super Admin, dalla pagina Impostazioni.
// Script classico: condivide le variabili globali con gli altri file di js/ (ordine in index.html).

// ─── File senza scheda ─────────────────────────────────────────────
// Un file resta nell'archivio quando la sua scheda viene eliminata o quando il salvataggio si è interrotto dopo
// il caricamento. Prima si elencano, poi si eliminano quelli scelti: mai da soli.
//  • Le schede si leggono ORA dal server, di tutti i condomìni: quelle in memoria possono essere vecchie.
//    Se una sola lettura non riesce ci si ferma, altrimenti un file in uso sembrerebbe senza scheda.
//  • Un file recente si lascia stare: può essere di una scheda che qualcuno sta ancora compilando, e deve
//    avere avuto il tempo di finire nella copia notturna sul Drive (dove resta altri 90 giorni).
const GIORNI_FILE_RECENTE = 7;

// Tutti i percorsi di file citati in un record, in qualunque campo.
function percorsiFileIn(v, out = new Set()) {
  if (typeof v === 'string') { if (/^buildings\/[^/]+\/(allegati|documenti)\//.test(v)) out.add(v); }
  else if (Array.isArray(v)) v.forEach(x => percorsiFileIn(x, out));
  else if (v && typeof v === 'object' && typeof v.toMillis !== 'function') Object.values(v).forEach(x => percorsiFileIn(x, out));
  return out;
}

async function cercaFileOrfani(edId, adesso = Date.now()) {
  const { db, collection, getDocsFromServer, storage, ref, listAll, getMetadata } = window._fb;
  const raccolte = Object.values(APPDATA_CONFIG).map(c => c.coll).filter(Boolean);
  const condomini = (await getDocsFromServer(collection(db, 'buildings'))).docs.map(d => d.id);
  const inUso = new Set(), eliminati = new Set();
  await Promise.all(condomini.flatMap(id => raccolte.map(async (c) => {
    (await getDocsFromServer(collection(db, 'buildings', id, c))).docs.forEach(d => {
      const r = d.data();
      percorsiFileIn(r, r._deleted === true ? eliminati : inUso);
    });
  })));
  const elenchi = await Promise.all(['allegati', 'documenti'].map(s => listAll(ref(storage, 'buildings/' + edId + '/' + s))));
  const candidati = elenchi.flatMap(e => e.items).filter(f => !inUso.has(f.fullPath));
  const esito = { edId, file: [], recenti: 0 };
  for (let i = 0; i < candidati.length; i += 20) {
    await Promise.all(candidati.slice(i, i + 20).map(async (f) => {
      let m;
      try { m = await getMetadata(f); } catch (e) { if (e.code === 'storage/object-not-found') return; throw e; }
      if (!(adesso - Date.parse(m.timeCreated) >= GIORNI_FILE_RECENTE * 86400000)) { esito.recenti++; return; }
      esito.file.push({ storagePath: f.fullPath, nome: f.name.replace(/^[\d.]+_/, ''), size: Number(m.size) || 0, mime: m.contentType || '',
        caricato: m.timeCreated, motivo: eliminati.has(f.fullPath) ? 'scheda eliminata' : 'nessuna scheda' });
    }));
  }
  esito.file.sort((a, b) => String(a.caricato).localeCompare(String(b.caricato)) || a.nome.localeCompare(b.nome));
  return esito;
}

// Elimina i file scelti, dopo aver ripetuto la ricerca: uno tornato in uso nel frattempo resta.
async function eliminaFileOrfani(edId, percorsi) {
  const { storage, ref, deleteObject } = window._fb;
  const ancora = new Set((await cercaFileOrfani(edId)).file.map(f => f.storagePath));
  const esito = { eliminati: [], inUso: 0, errori: 0 };
  for (const p of percorsi) {
    if (!ancora.has(p)) { esito.inUso++; continue; }
    try { await deleteObject(ref(storage, p)); esito.eliminati.push(p); }
    catch (e) {
      if (e.code === 'storage/object-not-found') { esito.eliminati.push(p); continue; }
      esito.errori++;
      console.warn('File senza scheda non eliminato:', e.code || e.message);
    }
  }
  return esito;
}

function renderFileOrfani(o) {
  const intro = `<p class="hint">Fatture, foto e documenti rimasti nell'archivio di questo condominio anche se nessuna scheda li mostra più. Si elencano soltanto: scegli tu quali eliminare.</p>`;
  if (!o || String(o.edId) !== String(state.edificioAttivo)) return intro;
  const recenti = o.recenti ? ` ${o.recenti === 1 ? 'Un file caricato' : esc(o.recenti) + ' file caricati'} negli ultimi ${GIORNI_FILE_RECENTE} giorni ${o.recenti === 1 ? 'non è' : 'non sono'} in elenco: ${o.recenti === 1 ? 'potrebbe' : 'potrebbero'} servire a una scheda ancora aperta.` : '';
  if (!o.file.length) return `<div class="alert alert-success" style="font-size:13px">✅ Nessun file senza scheda.${recenti}</div>`;
  return `<p class="hint">${o.file.length === 1 ? 'Un file' : esc(o.file.length) + ' file'} senza scheda, ${esc(fmtSize(o.file.reduce((t, f) => t + f.size, 0)))} in tutto.${recenti}</p>
    <div class="ops-table-wrap" tabindex="0" role="region" aria-label="File senza scheda"><table>
      <thead><tr><th><input type="checkbox" id="orf-tutti" aria-label="Seleziona tutti"></th><th>File</th><th>Caricato</th><th>Peso</th><th>Perché</th><th></th></tr></thead>
      <tbody>${o.file.map((f, i) => `<tr><td><input type="checkbox" data-orf="${i}" aria-label="${esc('Seleziona ' + f.nome)}"></td><td style="overflow-wrap:anywhere">${esc(f.nome)}</td>
        <td style="white-space:nowrap">${esc(opsWhen(f.caricato))}</td><td style="white-space:nowrap">${esc(fmtSize(f.size))}</td><td>${esc(f.motivo)}</td>
        <td><button class="btn btn-secondary btn-sm" data-orf-scarica="${i}" aria-label="${esc('Scarica ' + f.nome)}">⬇ Scarica</button></td></tr>`).join('')}</tbody>
    </table></div>
    <button class="btn btn-danger btn-sm" id="orf-elimina" style="margin-top:.5rem" disabled>🗑 Elimina i file selezionati</button>`;
}

function bindFileOrfani() {
  const o = ops.orfani, btn = document.getElementById('orf-elimina');
  if (!o || !btn) return;
  const caselle = [...document.querySelectorAll('[data-orf]')], tutti = document.getElementById('orf-tutti');
  const scelti = () => caselle.filter(c => c.checked).map(c => o.file[Number(c.dataset.orf)]);
  const aggiorna = () => { btn.disabled = !scelti().length; tutti.checked = scelti().length === caselle.length; };
  caselle.forEach(c => { c.onchange = aggiorna; });
  tutti.onchange = () => { caselle.forEach(c => { c.checked = tutti.checked; }); aggiorna(); };
  document.querySelectorAll('[data-orf-scarica]').forEach(b => { b.onclick = () => downloadAllegato(o.file[Number(b.dataset.orfScarica)]); });
  btn.onclick = () => unClicAllaVolta(btn, async () => {
    const lista = scelti();
    if (!lista.length || !isSuperAdmin(state.user)) return;
    if (!await chiedi(`Eliminare ${lista.length === 1 ? 'il file selezionato' : 'i ' + lista.length + ' file selezionati'}?\n\nDall'app non si ${lista.length === 1 ? 'recupera' : 'recuperano'}. Quelli già copiati su Google Drive restano lì altri 90 giorni.`
      + (lista.length >= 20 ? '\n\nDomattina riceverai l\'avviso automatico "file spariti": sono questi.' : ''), { titolo: 'Eliminare i file?', conferma: 'Elimina' })) return;
    try {
      const e = await eliminaFileOrfani(o.edId, lista.map(f => f.storagePath));
      const via = new Set(e.eliminati);
      ops.orfani = { ...o, file: o.file.filter(f => !via.has(f.storagePath)) };
      avvisa((e.errori ? '⚠️ ' : '✅ ') + (e.eliminati.length === 1 ? 'Un file eliminato.' : e.eliminati.length + ' file eliminati.')
        + (e.inUso ? ` ${e.inUso} lasciati: nel frattempo non risultano più senza scheda.` : '') + (e.errori ? ` ${e.errori} non eliminati: riprova.` : ''));
    } catch (e) { avvisa('Nessun file eliminato: ' + (e.message || e)); }
    setState({});
  });
}

// ─── Svuotamento di un condominio ──────────────────────────────────
const SEZIONI_SVUOTA = [['cm_spese', 'spese'], ['cm_entrate', 'entrate'], ['cm_fornitori', 'fornitori'], ['cm_bacheca', 'bacheca'],
  ['cm_verbali', 'verbali'], ['cm_lavori', 'lavori'], ['cm_delibere', 'delibere'], ['cm_scadenze', 'scadenze'], ['cm_documenti', 'documenti']];

// Rilegge i dati dal server (altri possono aver aggiunto voci dopo l'accesso), svuota ogni sezione, azzera le
// bozze del preventivo e alla fine ricontrolla. Restituisce le parti non svuotate (vuoto = tutto fatto).
async function svuotaCondominio(edId) {
  if (salvataggiInCorso()) throw new Error('c\'è un salvataggio in corso. Aspetta che finisca e ripeti.');
  await fbLoadBuildings(state.user);
  if (_documentiNonLetti) throw new Error('i documenti non si leggono. Riprova.');
  applyLoadedDataFromCache();
  const patch = {}, suo = r => String(r.edificioId) === String(edId);
  const esiti = SEZIONI_SVUOTA.map(([key, prop]) => {
    patch[prop] = state[prop].filter(r => !suo(r));
    return save(key, patch[prop], { aBlocchi: true });
  });
  setState(patch);
  // Il successo si annuncia solo se ogni sezione è stata confermata dal server
  // (audit 2026-10-24, ADV-TECH-002); una sezione rifiutata torna com'era.
  const riusciti = await Promise.all(esiti);
  const restano = new Set(SEZIONI_SVUOTA.filter((_, i) => riusciti[i] === false).map(([, prop]) => prop));
  try { await azzeraBozzePreventivo(edId); } catch (e) { console.warn('Bozze non azzerate:', e.code || e.message); restano.add('bozze del preventivo'); }
  const dopo = await fbLoadBuildings(state.user, { soloLettura: true });
  SEZIONI_SVUOTA.forEach(([key, prop]) => { if ((dopo.perKey[key] || []).some(suo)) restano.add(prop); });
  return [...restano];
}

async function azzeraBozzePreventivo(edId) {
  const { db, collection, getDocsFromServer, auth, serverTimestamp } = window._fb;
  for (const d of (await getDocsFromServer(collection(db, 'buildings', String(edId), 'impostazioni'))).docs) {
    const anno = Number(/^preventivo(20\d{2})$/.exec(d.id)?.[1]);
    if (anno) await scriviImpostazione(edId, d.id, { ...bozzaPrevVuota(anno), aggiornatoDa: auth.currentUser?.uid, aggiornatoIl: serverTimestamp() }, firmaImpostazione({ exists: () => true, data: () => d.data() }));
  }
  _prev = null; // la pagina Prepara preventivo rilegge
}

// ─── Impostazioni nel backup manuale ───────────────────────────────
// buildings/{b}/impostazioni non sta fra i dati in memoria: si legge al momento. { condominio: { nome: dati } }
async function leggiImpostazioniBackup() {
  const { db, collection, getDocsFromServer } = window._fb, out = {};
  await Promise.all(state.edifici.map(async (ed) => {
    out[ed.id] = Object.fromEntries((await getDocsFromServer(collection(db, 'buildings', String(ed.id), 'impostazioni'))).docs
      .map(d => { const { aggiornatoDa, aggiornatoIl, ...dati } = d.data(); return [d.id, dati]; }));
  }));
  return out;
}
// Rimette le impostazioni di un backup, solo per i condomìni che ci sono. Restituisce quante non sono riuscite.
async function ripristinaImpostazioni(tutte) {
  const { auth, serverTimestamp } = window._fb, noti = new Set(state.edifici.map(e => String(e.id)));
  let errori = 0;
  for (const [edId, voci] of Object.entries(tutte || {})) {
    if (!noti.has(String(edId))) continue;
    for (const [nome, dati] of Object.entries(voci || {})) {
      try { await scriviImpostazione(edId, nome, { ...dati, aggiornatoDa: auth.currentUser?.uid, aggiornatoIl: serverTimestamp() }); }
      catch (e) { errori++; console.warn('Impostazione non ripristinata:', nome, e.code || e.message); }
    }
  }
  // Le copie in memoria sono vecchie: si rileggono.
  [_fondo, _affitti, _millesimi].forEach(m => Object.keys(m).forEach(k => delete m[k]));
  _prev = null; _bozzaMill = null; _impWaDi = null;
  return errori;
}
