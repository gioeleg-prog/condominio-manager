// Archivio Documenti del condominio: regolamento, polizze, contratti, certificati…
// Script classico: condivide le variabili globali con gli altri file di js/ (ordine in index.html).
//
// Un record in buildings/{b}/documents (chiave cm_documenti): titolo, categoria, data, validoFino,
// fornitoreId, note, riservato e allegati. Il primo allegato è il file attuale, gli altri sono le
// versioni precedenti, dalla più recente, ognuna con la data e la fine validità che aveva.
//
// Riservatezza (decisione del 2026-12-26): un documento nasce riservato agli amministratori. Le
// firestore.rules negano la scheda agli altri; il file sta in buildings/{b}/documenti/ e si apre solo se
// nei suoi metadati c'è condiviso = 'si' (storage.rules). Chi chiude, chiude prima il file e poi la
// scheda; chi apre, prima la scheda e poi il file: se qualcosa si ferma a metà, il file resta chiuso.

const DOC_CATEGORIE = { regolamento: '📘 Regolamento e millesimi', assicurazione: '🛡️ Assicurazione', contratti: '📄 Contratti', impianti: '✅ Impianti e certificati',
  lavori: '🛠️ Lavori', fiscale: '🏛️ Fiscale', altro: '📎 Altro' };
const DOC_MAX_FILE = 8;                 // file attuale + versioni precedenti (stesso limite delle firestore.rules)
const DOC_MAX_BYTE = 10 * 1024 * 1024;  // come storage.rules
// Categoria del documento → tipo della scadenza proposta (SCADENZE_TIPI).
const DOC_TIPO_SCADENZA = { assicurazione: 'assicurazione', contratti: 'contratto', impianti: 'verifica', lavori: 'manutenzione', fiscale: 'fisco' };

function docCategoria(d) { return Object.hasOwn(DOC_CATEGORIE, d?.categoria) ? d.categoria : 'altro'; }
// Riservato finché non è scritto chiaramente il contrario.
function docRiservato(d) { return d?.riservato !== false; }
function docAnno(d) { return /^\d{4}-/.test(d?.data || '') ? d.data.slice(0, 4) : ''; }

function badgeValidita(fine) {
  const g = giorniAllaScadenza(fine);
  if (g === null) return '';
  if (g < 0) return `<span class="badge badge-red">Scaduto il ${esc(dataItaliana(fine))}</span>`;
  if (g <= SCADENZE_VICINA) return `<span class="badge badge-amber">Valido fino al ${esc(dataItaliana(fine))}</span>`;
  return `<span class="badge badge-green">Valido fino al ${esc(dataItaliana(fine))}</span>`;
}

// Documenti che rispondono ai filtri della pagina, dal più recente.
function documentiFiltrati() {
  const parole = normalizzaRicerca(state.docQ).split(/\s+/).filter(Boolean);
  return getDocumentiVisibili().filter(d => {
    if (state.docCat !== 'all' && docCategoria(d) !== state.docCat) return false;
    if (state.docAnno !== 'all' && docAnno(d) !== state.docAnno) return false;
    const testo = normalizzaRicerca([d.titolo, DOC_CATEGORIE[docCategoria(d)], d.note, docAnno(d), docFornitore(d)?.nome, d.allegati?.[0]?.nome].filter(Boolean).join(' '));
    return parole.every(p => testo.includes(p));
  }).sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')));
}

function docFornitore(d) { return d?.fornitoreId ? state.fornitori.find(f => String(f.id) === String(d.fornitoreId)) : null; }

function renderDocumenti() {
  const canManage = canUserAdmin(state.user);
  const tutti = getDocumentiVisibili();
  const trovati = documentiFiltrati();
  const anni = [...new Set(tutti.map(docAnno).filter(Boolean))].sort().reverse();
  const filtrato = !!state.docQ || state.docCat !== 'all' || state.docAnno !== 'all';
  const gruppi = Object.keys(DOC_CATEGORIE).map(c => [c, trovati.filter(d => docCategoria(d) === c)]).filter(([, l]) => l.length);
  return `
  <div>
    <div class="page-header">
      <div><div class="page-title">Documenti ${btnGuida()}</div><div class="page-sub">Regolamento, polizze, contratti e certificati del condominio</div></div>
      ${canManage ? '<button class="btn btn-primary" style="width:auto" id="btn-nuovo-documento">+ Nuovo documento</button>' : ''}
    </div>
    ${_documentiNonLetti ? '<div class="alert alert-warning" role="alert">I documenti non sono stati caricati. Ricarica la pagina; se succede ancora, avvisa l\'amministratore.</div>' : ''}
    ${tutti.length ? `<div style="display:flex;gap:.5rem;flex-wrap:wrap;margin-bottom:1rem;align-items:center">
      <input type="search" class="spese-filter-search" id="doc-q" aria-label="Cerca nei documenti" placeholder="🔍 Cerca…" value="${esc(state.docQ)}" style="flex:1 1 200px;min-width:140px;max-width:320px">
      <select class="spese-filter-sel" id="doc-cat" aria-label="Categoria" style="flex:0 1 210px">
        <option value="all">Tutte le categorie</option>
        ${Object.entries(DOC_CATEGORIE).map(([v, t]) => `<option value="${v}" ${state.docCat === v ? 'selected' : ''}>${t}</option>`).join('')}
      </select>
      <select class="spese-filter-sel" id="doc-anno" aria-label="Anno" style="flex:0 1 130px">
        <option value="all">Tutti gli anni</option>
        ${anni.map(a => `<option value="${esc(a)}" ${state.docAnno === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}
      </select>
      ${filtrato ? '<button class="btn btn-secondary btn-sm" id="doc-reset">✕ Reset</button>' : ''}
      <span style="font-size:13px;color:var(--text2)" role="status">${trovati.length} ${trovati.length === 1 ? 'documento' : 'documenti'}</span>
    </div>` : ''}
    ${gruppi.length ? gruppi.map(([c, l]) => `
    <h3 style="font-size:15px;margin:1.25rem 0 .6rem">${DOC_CATEGORIE[c]}</h3>
    <div style="display:flex;flex-direction:column;gap:.75rem">${l.map(d => renderDocumentoCard(d, canManage)).join('')}</div>`).join('')
      : _documentiNonLetti ? '' : `<div class="empty">${svgEmpty()}<p>${filtrato ? 'Nessun documento con questi filtri' : canManage ? 'Nessun documento in archivio' : 'Nessun documento condiviso con il condominio'}</p></div>`}
  </div>`;
}

function renderDocumentoCard(d, canManage) {
  const [attuale, ...vecchie] = d.allegati || [];
  const fornitore = docFornitore(d);
  const id = esc(d.id);
  return `
  <div class="card" style="margin-bottom:0" data-documento="${id}">
    <div style="padding:1rem 1.25rem">
      <div style="display:flex;justify-content:space-between;gap:.75rem;align-items:flex-start;flex-wrap:wrap">
        <div style="flex:1;min-width:220px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
            ${canManage ? (docRiservato(d) ? '<span class="badge badge-gray">🔒 Solo amministratori</span>' : '<span class="badge badge-blue">👥 Tutto il condominio</span>') : ''}
            ${badgeValidita(d.validoFino)}
            ${d.data ? `<span style="font-size:12px;color:var(--text2)">del ${esc(dataItaliana(d.data))}</span>` : ''}
          </div>
          <div style="font-weight:600;font-size:15px">${esc(d.titolo)}</div>
          ${fornitore ? `<div style="font-size:13px;color:var(--text2);margin-top:4px">🏢 ${esc(fornitore.nome)}</div>` : ''}
          ${d.note ? `<div style="font-size:13.5px;color:var(--text2);white-space:pre-wrap;margin-top:4px">${esc(d.note)}</div>` : ''}
        </div>
        ${canManage ? `
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button class="btn btn-secondary btn-sm" data-versione-documento="${id}">🔄 Nuova versione</button>
          <button class="btn btn-secondary btn-sm" data-edit-documento="${id}" title="Modifica" aria-label="Modifica il documento">✏️</button>
          <button class="btn btn-danger btn-sm" data-del-documento="${id}" title="Elimina" aria-label="Elimina il documento">🗑</button>
        </div>` : ''}
      </div>
      ${attuale ? `<div style="margin-top:10px" class="allegati-list">${renderAllegatoItem(docFile(attuale), false, false, { k: 'documenti', r: d.id })}</div>` : ''}
      ${vecchie.length ? `<details style="margin-top:8px"><summary style="cursor:pointer;font-size:13px;color:var(--accent);padding:4px 0">Versioni precedenti (${vecchie.length})</summary>
        ${vecchie.map(a => `<div style="margin-top:6px"><div style="font-size:12px;color:var(--text2)">${[a.data ? 'del ' + dataItaliana(a.data) : '', a.validoFino ? 'valida fino al ' + dataItaliana(a.validoFino) : ''].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="allegati-list">${renderAllegatoItem(docFile(a), false, canManage, { k: 'documenti', r: d.id })}</div></div>`).join('')}
      </details>` : ''}
    </div>
  </div>`;
}

// Un file con nome o tipo mancanti non deve fermare tutta la pagina.
function docFile(a) { return { ...a, nome: String(a.nome || 'file'), mime: String(a.mime || 'application/octet-stream'), size: Number(a.size) || 0 }; }

function renderModalDocumento(d) {
  const isEdit = !!d?.id, nuova = !!d?.nuovaVersione;
  const ed = d?.edificioId || getUserEdificio(state.user);
  const fornitori = state.fornitori.filter(f => (!f.edificioId || String(f.edificioId) === String(ed)) && (!f.disabled || String(f.id) === String(d?.fornitoreId)))
    .sort((a, b) => String(a.nome || '').localeCompare(String(b.nome || '')));
  const riservato = docRiservato(d);
  const scelta = (v, titolo, testo, attiva) => `<label class="casella-email" for="doc-vede-${v}">
      <input type="radio" name="doc-vede" id="doc-vede-${v}" value="${v}" ${attiva ? 'checked' : ''}>
      <span><strong>${titolo}</strong><span class="hint" style="display:block;margin-top:2px">${testo}</span></span></label>`;
  return `
  <div class="modal-overlay" id="modal-overlay">
    <div class="modal" style="max-width:560px">
      <div class="modal-header">
        <h2>${nuova ? '🔄 Nuova versione' : isEdit ? '✏️ Modifica documento' : '📁 Nuovo documento'}</h2>
        <button class="modal-close" id="modal-close">✕</button>
      </div>
      <div class="modal-body">
        ${nuova ? '<p class="hint" style="margin:0 0 1rem">Il file di adesso, con le sue date, passa fra le versioni precedenti.</p>' : ''}
        ${isEdit && !nuova ? '' : `<div class="field">
          <label>File *</label>
          <div class="dropzone" id="dropzone">
            <div>Trascina il file qui oppure <strong>clicca per selezionare</strong></div>
            <div style="font-size:12px;margin-top:4px;color:var(--text2)">Un solo file: PDF, immagine o documento · max 10MB</div>
          </div>
          <input type="file" id="file-input" accept="application/pdf,image/*,.doc,.docx,.xls,.xlsx,.odt,.ods,.txt,.csv" style="display:none">
          <div id="allegati-pending"></div>
        </div>`}
        <div class="field">
          <label for="doc-titolo">Titolo *</label>
          <input type="text" id="doc-titolo" maxlength="200" value="${esc(d?.titolo || '')}" placeholder="Es. Polizza globale fabbricato">
        </div>
        <div class="form-row">
          <div class="field">
            <label for="doc-categoria">Categoria</label>
            <select id="doc-categoria">${Object.entries(DOC_CATEGORIE).map(([v, t]) => `<option value="${v}" ${v === (d ? docCategoria(d) : 'regolamento') ? 'selected' : ''}>${t}</option>`).join('')}</select>
          </div>
          <div class="field">
            <label for="doc-fornitore">Fornitore (opzionale)</label>
            <select id="doc-fornitore"><option value="">— Nessuno —</option>
              ${fornitori.map(f => `<option value="${esc(f.id)}" ${String(f.id) === String(d?.fornitoreId) ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select>
          </div>
        </div>
        <div class="form-row">
          <div class="field">
            <label for="doc-data">Data del documento *</label>
            <input type="date" id="doc-data" value="${esc(nuova ? '' : d?.data || '')}">
          </div>
          <div class="field">
            <label for="doc-fine">Valido fino al (opzionale)</label>
            <input type="date" id="doc-fine" value="${esc(nuova ? '' : d?.validoFino || '')}">
          </div>
        </div>
        <div class="field">
          <label for="doc-note">Note</label>
          <textarea id="doc-note" rows="2" maxlength="3000">${esc(d?.note || '')}</textarea>
        </div>
        <div role="radiogroup" aria-label="Chi lo vede">
          <div style="font-size:13px;font-weight:500;margin-bottom:6px">Chi lo vede</div>
          ${scelta('admin', '🔒 Solo amministratori', 'Gli altri non vedono né la scheda né il file.', riservato)}
          ${scelta('tutti', '👥 Tutto il condominio', 'Scheda, note, file e versioni precedenti.', !riservato)}
        </div>
        <div id="doc-err" class="alert alert-warning" role="alert" style="display:none"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="modal-cancel">Annulla</button>
        <button class="btn btn-primary" id="btn-save-documento">💾 ${nuova ? 'Salva nuova versione' : isEdit ? 'Salva modifiche' : 'Aggiungi documento'}</button>
      </div>
    </div>
  </div>`;
}

// Segna i file come condivisi o riservati (metadati letti dalle storage.rules).
async function segnaFileDocumento(files, condiviso) {
  const { storage, ref, updateMetadata } = window._fb;
  await Promise.all((files || []).filter(a => a?.storagePath).map(async a => {
    try { await updateMetadata(ref(storage, a.storagePath), { customMetadata: { condiviso: condiviso ? 'si' : 'no' } }); }
    catch (err) { if (condiviso || err.code !== 'storage/object-not-found') throw err; } // un file che non c'è è già chiuso
  }));
}

// Dopo il ripristino di un backup: ogni file torna aperto o chiuso come dice la sua scheda. Un file
// che non c'è più non conta. Restituisce false se qualcuno non è stato allineato.
async function allineaFileDocumenti(documenti) {
  let ok = true;
  for (const d of documenti || []) for (const a of d.allegati || []) {
    try { await segnaFileDocumento([a], !docRiservato(d)); }
    catch (err) { if (err.code !== 'storage/object-not-found') { ok = false; console.warn('File del documento non allineato:', err.code || err.message); } }
  }
  return ok;
}

// Dopo una chiusura non riuscita: i file si riaprono solo se sul server la scheda è ancora condivisa
// (nel frattempo un altro amministratore può averla resa riservata). Nel dubbio restano chiusi.
async function riapriSeCondiviso(doc) {
  try {
    const { getDoc } = window._fb;
    const snap = await getDoc(recordRef('cm_documenti', doc));
    const d = snap.exists() ? snap.data() : null;
    if (d && d.riservato === false && !d._deleted) await segnaFileDocumento(d.allegati, true);
  } catch (err) { console.warn('File del documento rimasti chiusi:', err.code || err.message); }
}

// Salva la scheda e allinea i file. `prima` è la scheda com'era (null se nuova). Restituisce true se è salvata.
async function salvaDocumento(prima, doc) {
  const chiudi = docRiservato(doc) && prima && !docRiservato(prima);
  if (chiudi) {
    try { await segnaFileDocumento(doc.allegati, false); }
    catch (err) {
      avvisa('⚠️ Non sono riuscito a chiudere i file: il documento è rimasto com\'era. Riprova. (' + (err.code || err.message || err) + ')');
      await riapriSeCondiviso(prima);
      return false;
    }
  }
  const documenti = prima ? state.documenti.map(x => x.id === prima.id ? doc : x) : [...state.documenti, doc];
  const esito = save('cm_documenti', documenti);
  setState({ documenti, modal: null, pendingFiles: [] });
  if (await esito === false) {
    // La scheda è tornata com'era (fbSaveKeyNow): anche i file, e il file nuovo non collegato si cancella.
    if (chiudi) await riapriSeCondiviso(prima);
    const noti = new Set((prima?.allegati || []).map(a => a.storagePath));
    await cancellaFileDocumento(doc.allegati.filter(a => !noti.has(a.storagePath)));
    return false;
  }
  // Condiviso: si segnano tutti i file a ogni salvataggio, così un file rimasto chiuso si riapre.
  if (!docRiservato(doc)) {
    try { await segnaFileDocumento(doc.allegati, true); }
    catch (err) {
      reportClientError('Documento condiviso ma file ancora chiuso: ' + (err.code || err.message || err), err.stack);
      avvisa('⚠️ Documento salvato, ma i condomini non riescono ancora ad aprire il file. Apri "✏️ Modifica" e salva di nuovo.');
    }
  }
  return true;
}

async function cancellaFileDocumento(files) {
  const { storage, ref, deleteObject } = window._fb;
  for (const a of files || []) {
    if (!a?.storagePath || allegatoRiferito(a.storagePath)) continue;
    try { await deleteObject(ref(storage, a.storagePath)); }
    catch (err) { console.warn('deleteObject (documento):', err.code || err.message); }
  }
}

// Dopo il salvataggio, con una fine validità nuova: propone la scadenza, che si salva solo dalla sua scheda.
async function proponiScadenzaDocumento(prima, doc) {
  if (!doc.validoFino || doc.validoFino === prima?.validoFino || giorniAllaScadenza(doc.validoFino) < 0) return;
  const stessa = scadenzeAperte().find(s => normalizzaRicerca(s.titolo).trim() === normalizzaRicerca(doc.titolo).trim());
  if (stessa?.data === doc.validoFino) return;
  const riservato = docRiservato(doc);
  const testo = (stessa ? `In Scadenze c'è già "${stessa.titolo}", del ${dataItaliana(stessa.data)}. Vuoi aprirla e portarla al ${dataItaliana(doc.validoFino)}?`
    : `Il documento vale fino al ${dataItaliana(doc.validoFino)}. Vuoi aggiungere una scadenza, con il promemoria agli amministratori?`)
    + (riservato ? '\n\nLe scadenze le vede tutto il condominio: prima di salvare controlla il titolo.' : '');
  if (!await chiedi(testo, { titolo: stessa ? 'Aggiornare la scadenza?' : 'Aggiungere una scadenza?', conferma: 'Apri la scadenza', annulla: 'No, grazie', pericolo: false })) return;
  const data = stessa ? { ...stessa, data: doc.validoFino }
    : { titolo: doc.titolo, data: doc.validoFino, tipo: DOC_TIPO_SCADENZA[docCategoria(doc)] || 'altro', fornitoreId: riservato ? null : doc.fornitoreId, edificioId: doc.edificioId };
  setState({ page: 'vita', vitaTab: 'scadenze', modal: { type: 'scadenza', data: { ...data, daRiservato: riservato } }, pendingFiles: [] });
}

// Pulsanti della pagina Documenti. Chiamata da bindPageActions() (azioni.js).
function bindAzioniDocumenti() {
  const trova = id => state.documenti.find(d => String(d.id) === String(id));
  const nuovo = document.getElementById('btn-nuovo-documento');
  if (nuovo) nuovo.onclick = () => setState({ modal: { type: 'documento', data: null }, pendingFiles: [] });
  const q = document.getElementById('doc-q');
  if (q) q.oninput = () => {
    const a = q.selectionStart;
    setState({ docQ: q.value });
    const n = document.getElementById('doc-q'); // la pagina è stata ridisegnata
    if (n) { n.focus(); n.setSelectionRange(a, a); }
  };
  const cat = document.getElementById('doc-cat'), anno = document.getElementById('doc-anno'), reset = document.getElementById('doc-reset');
  if (cat) cat.onchange = () => setState({ docCat: cat.value });
  if (anno) anno.onchange = () => setState({ docAnno: anno.value });
  if (reset) reset.onclick = () => setState({ docQ: '', docCat: 'all', docAnno: 'all' });
  document.querySelectorAll('[data-edit-documento]').forEach(btn => { btn.onclick = () => {
    const d = trova(btn.dataset.editDocumento);
    if (d) setState({ modal: { type: 'documento', data: { ...d } }, pendingFiles: [] });
  }; });
  document.querySelectorAll('[data-versione-documento]').forEach(btn => { btn.onclick = () => {
    const d = trova(btn.dataset.versioneDocumento);
    if (!d) return;
    if ((d.allegati || []).length >= DOC_MAX_FILE) { avvisa(`Si conservano al massimo ${DOC_MAX_FILE - 1} versioni precedenti: elimina la più vecchia con 🗑 e riprova.`); return; }
    setState({ modal: { type: 'documento', data: { ...d, nuovaVersione: true } }, pendingFiles: [] });
  }; });
  document.querySelectorAll('[data-del-documento]').forEach(btn => { btn.onclick = async () => {
    const d = trova(btn.dataset.delDocumento);
    if (!d) return;
    const n = (d.allegati || []).length - 1;
    if (!await chiedi(`Eliminare il documento "${d.titolo}"? Verranno eliminati anche il file${n > 0 ? ` e ${n === 1 ? 'la versione precedente' : `le ${n} versioni precedenti`}` : ''}.`)) return;
    const documenti = state.documenti.filter(x => x.id !== d.id);
    const esito = save('cm_documenti', documenti);
    setState({ documenti });
    if (await esito === false) return; // la scheda è tornata: i suoi file restano
    await cancellaFileDocumento(d.allegati);
  }; });
}

// Scheda "documento". Chiamata da bindModal() (schede.js).
function bindSchedaDocumenti() {
  const salva = document.getElementById('btn-save-documento');
  if (!salva) return;
  const val = id => (document.getElementById(id)?.value || '').trim();
  const errore = msg => { const e = document.getElementById('doc-err'); e.textContent = msg; e.style.display = 'block'; };
  salva.onclick = () => unClicAllaVolta(salva, async () => {
    const md = state.modal?.data;
    const prima = md?.id ? state.documenti.find(d => d.id === md.id) : null;
    if (md?.id && !prima) return errore('Questo documento non c\'è più: chiudi e ricarica la pagina.');
    const conFile = !prima || !!md.nuovaVersione;
    const titolo = val('doc-titolo'), data = val('doc-data'), validoFino = val('doc-fine');
    if (conFile && !state.pendingFiles.length) return errore('Scegli il file e aspetta che compaia qui sopra.');
    if (!titolo) return errore('Il titolo è obbligatorio');
    if (!dataScadenzaValida(data)) return errore('La data del documento è obbligatoria');
    if (validoFino && (!dataScadenzaValida(validoFino) || validoFino < data)) return errore('La fine validità non può essere prima della data del documento');
    const riservato = !document.getElementById('doc-vede-tutti')?.checked;
    let allegati = prima?.allegati || [];
    if (conFile) {
      const nuovoFile = { ...state.pendingFiles[0], caricatoIl: ymdLocale(new Date()), autore: state.user?.nome || '' };
      const [attuale, ...vecchie] = allegati;
      allegati = [nuovoFile, ...(attuale ? [{ ...attuale, data: prima.data || '', validoFino: prima.validoFino || '' }] : []), ...vecchie];
    }
    const campi = { titolo, categoria: val('doc-categoria') || 'altro', data, validoFino, fornitoreId: val('doc-fornitore') ? Number(val('doc-fornitore')) : null, note: val('doc-note'), riservato, allegati };
    const doc = prima ? { ...prima, ...campi }
      : { id: newId(), ...campi, edificioId: getUserEdificio(state.user), createdAt: new Date().toISOString(), createdBy: state.user?.nome || '' };
    if (!riservato && (!prima || docRiservato(prima)) && !await chiedi(`Mostrare "${titolo}" a tutto il condominio?\n\nChiunque abbia accesso potrà leggere la scheda e aprire il file${allegati.length > 1 ? ', comprese le versioni precedenti' : ''}.`,
      { titolo: 'Mostrare a tutti?', conferma: 'Mostra a tutti', pericolo: false })) return;
    if (await salvaDocumento(prima, doc)) await proponiScadenzaDocumento(prima, doc);
  });
}
