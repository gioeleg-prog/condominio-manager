// Allegati: caricamento su Storage, visualizzatore, graffette, eliminazione.
// Script classico: condivide le variabili globali con gli altri file di js/ (ordine in index.html).

// Graffetta accanto al titolo della spesa: la colonna "Allegati" è l'ultima
// della tabella e su finestre strette (o con zoom) finisce fuori schermo.
// Una graffetta per allegato (massimo 3, il resto resta nella colonna), con lo
// stesso data-view-allegato dei pulsanti della colonna: stesso visualizzatore.
function renderAllegatiClip(spesa) {
  const allegati = spesa.allegati || [];
  if (allegati.length === 0) return '';
  const extra = allegati.length > 3 ? `<span class="attach-clip-more">+${allegati.length - 3}</span>` : '';
  return ' ' + allegati.slice(0, 3).map(a => {
    return `<button class="attach-clip" data-view-allegato='${attrJson({id:a.id,k:'spese',r:spesa.id})}' title="Apri allegato: ${esc(a.nome)}" aria-label="Apri allegato ${esc(a.nome)}">📎</button>`;
  }).join('') + extra;
}

function renderAllegatiChip(spesa) {
  const allegati = spesa.allegati || [];
  if (allegati.length === 0) return '<span style="color:var(--text2);font-size:12px">—</span>';
  return `<div style="display:flex;flex-wrap:wrap;gap:4px">
    ${allegati.map(a => {
      return `<button class="attach-chip" data-view-allegato='${attrJson({id:a.id,k:'spese',r:spesa.id})}' title="${esc(a.nome)}">${fileEmoji(a.mime)} <span>${esc(a.nome.length>14?a.nome.slice(0,12)+'…':a.nome)}</span></button>`;
    }).join('')}
  </div>`;
}

// ===========================
// FILE VIEWER
// ===========================
// Recupera i byte di un allegato SEC-04 (storagePath) con l'SDK autenticato —
// ogni chiamata passa dalle storage.rules — e li espone come blob URL locale,
// mai persistito né condiviso. v.data64 (allegati legacy pre-SEC-04) è già
// utilizzabile direttamente.
// Elenco chiuso dei tipi di allegato (lo stesso di firestore.rules e
// storage.rules; audit 2026-10-24): un tipo fuori elenco, SVG e HTML compresi,
// si tratta come file generico, da scaricare.
const MIME_ALLEGATI = /^(image\/(png|jpe?g|gif|webp|heic|heif|bmp|tiff)|application\/(pdf|octet-stream|msword|rtf|zip)|application\/vnd\.(ms-excel|ms-powerpoint|openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|oasis\.opendocument\.(text|spreadsheet|presentation|graphics))|text\/(plain|csv))$/;
// Immagini che il visualizzatore mostra in <img>: solo formati raster.
const MIME_ANTEPRIMA_IMG = /^image\/(png|jpe?g|gif|webp|bmp)$/;

async function fetchAllegatoBlobUrl(v) {
  const { storage, ref, getBytes } = window._fb;
  const bytes = await getBytes(ref(storage, v.storagePath));
  const blob = new Blob([bytes], { type: MIME_ALLEGATI.test(v.mime || '') ? v.mime : 'application/octet-stream' });
  return URL.createObjectURL(blob);
}

// Vecchi allegati incorporati (data64): si usano solo se sono davvero un
// indirizzo data: in base64. Audit 2026-10-19: un data64 "javascript:…" in un
// <iframe> o in un link da scaricare eseguiva codice nella pagina.
function data64Sicuro(v) {
  const s = typeof v?.data64 === 'string' ? v.data64 : '';
  return /^data:[A-Za-z0-9.+\/-]{1,100}(;[A-Za-z0-9=._-]{1,40})*;base64,/.test(s) ? s : '';
}

function renderViewer() {
  const v = state.viewer;
  if (v.loading) {
    return `<div class="viewer-overlay" id="viewer-overlay">
      <div class="viewer-content"><div style="color:white">Caricamento allegato…</div></div>
    </div>`;
  }
  // Anteprima solo se il contenuto è del tipo dichiarato (un PDF nell'iframe,
  // un'immagine nell'img); altrimenti resta il pulsante per scaricarlo.
  const d64 = data64Sicuro(v);
  const src = v.blobUrl || d64;
  const isImg = MIME_ANTEPRIMA_IMG.test(v.mime) && (!!v.blobUrl || /^data:image\/(png|jpe?g|gif|webp|bmp)[;,]/.test(d64));
  const isPdf = v.mime === 'application/pdf' && (!!v.blobUrl || d64.startsWith('data:application/pdf;'));
  return `
  <div class="viewer-overlay" id="viewer-overlay">
    <div class="viewer-bar">
      <div class="title">📎 ${esc(v.nome)}</div>
      <div class="actions">
        <button class="viewer-btn" id="viewer-download">⬇ Scarica</button>
        <button class="viewer-btn" id="viewer-close">✕ Chiudi</button>
      </div>
    </div>
    <div class="viewer-content">
      ${isImg ? `<img src="${esc(src)}" alt="${esc(v.nome)}">` :
        isPdf ? `<iframe src="${esc(src)}" title="${esc(v.nome)}"></iframe>` :
        `<div style="background:white;padding:2rem;border-radius:8px;text-align:center;color:var(--text)">
          <div style="font-size:48px;margin-bottom:1rem">${fileEmoji(v.mime)}</div>
          <div style="font-weight:600;margin-bottom:.5rem">${esc(v.nome)}</div>
          <div style="font-size:13px;color:var(--text2);margin-bottom:1.5rem">Anteprima non disponibile per questo tipo di file.</div>
          <button class="viewer-btn" id="viewer-download2" style="background:var(--accent-fill);border:none;padding:10px 24px;border-radius:6px;cursor:pointer;color:white;font-size:14px">⬇ Scarica file</button>
        </div>`}
    </div>
  </div>`;
}

function closeViewer() {
  if (state.viewer?.blobUrl) URL.revokeObjectURL(state.viewer.blobUrl);
  setState({viewer:null});
}

function bindViewer() {
  const vc = document.getElementById('viewer-close');
  if (vc) vc.onclick = closeViewer;
  const vov = document.getElementById('viewer-overlay');
  if (vov) vov.onclick = e => { if(e.target===vov) closeViewer(); };
  const vd = document.getElementById('viewer-download');
  if (vd) vd.onclick = () => downloadAllegato(state.viewer);
  const vd2 = document.getElementById('viewer-download2');
  if (vd2) vd2.onclick = () => downloadAllegato(state.viewer);
}

async function downloadAllegato(v) {
  let href = v.blobUrl || data64Sicuro(v);
  let isTemp = false;
  if (!href && v.storagePath) {
    try { href = await fetchAllegatoBlobUrl(v); isTemp = true; }
    catch (err) { avvisa('Impossibile scaricare l\'allegato: ' + (err.message || err)); return; }
  }
  if (!href) { avvisa('Impossibile scaricare l\'allegato: file non disponibile.'); return; }
  const a = document.createElement('a');
  a.href = href;
  a.download = v.nome;
  a.click();
  if (isTemp) setTimeout(() => URL.revokeObjectURL(href), 30000);
}

function fileEmoji(mime) {
  if (mime.startsWith('image/')) return '🖼️';
  if (mime === 'application/pdf') return '📄';
  if (mime.includes('word') || mime.includes('document')) return '📝';
  if (mime.includes('excel') || mime.includes('sheet')) return '📊';
  if (mime.includes('zip') || mime.includes('rar')) return '🗜️';
  return '📎';
}

function fileIconClass(mime) {
  if (mime.startsWith('image/')) return 'img';
  if (mime === 'application/pdf') return 'pdf';
  if (mime.includes('word') || mime.includes('document')) return 'doc';
  if (mime.includes('excel') || mime.includes('sheet')) return 'xls';
  return 'other';
}

function fmtSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024*1024) return Math.round(bytes/1024) + ' KB';
  return (bytes/1024/1024).toFixed(1) + ' MB';
}

// Massimo di allegati per record: lo stesso limite delle firestore.rules
// (validAllegati), che oltre rifiuterebbero il salvataggio.
const MAX_ALLEGATI = 10;

// SEC-04: gli allegati vanno su Firebase Storage (buildings/{edificioId}/allegati/...)
// invece di essere incorporati come Base64 nel blob Firestore appdata/cm_spese —
// quel blob è un unico documento condiviso da tutti gli edifici (limite 1MB) e ogni
// save() lo riscriveva per intero, allegati compresi.
// Mentre un file sale la scheda non si salva (punto 147): nascerebbe senza il file, che poi finiva nella scheda
// aperta dopo. Se intanto la scheda viene chiusa, i file arrivati si cancellano.
async function handleFilesDrop(files) {
  if (_caricamentiInCorso) { avvisa('Aspetta la fine del caricamento in corso, poi aggiungi altri file.'); return; }
  const scheda = state.modal;
  _caricamentiInCorso++;
  mostraCaricamento(true);
  try {
    const added = await segnalaSeLenta(caricaFile(files, scheda, state.edificioAttivo));
    if (state.modal === scheda) { state.pendingFiles = [...state.pendingFiles, ...added]; renderPendingFiles(); }
    else cancellaFileCaricati(added);
  } finally {
    _caricamentiInCorso--;
    mostraCaricamento(false);
    aggiornaStriscia();
  }
}
const PULSANTI_SALVA = '#modal-overlay .modal-footer .btn-primary';
function mostraCaricamento(si) {
  document.querySelectorAll(PULSANTI_SALVA).forEach(b => {
    if (si && !b.disabled) { b.disabled = true; b.dataset.testo = b.innerHTML; b.textContent = '⏳ Caricamento del file…'; }
    else if (!si && b.dataset.testo) { b.innerHTML = b.dataset.testo; delete b.dataset.testo; b.disabled = false; }
  });
}
// Scheda e condominio sono quelli del momento della scelta, anche se nel frattempo si cambia pagina.
async function caricaFile(files, scheda, edificio) {
  // Pagina Documenti: spazio separato (documenti/), un file solo, che nasce chiuso ai condomini.
  const perDocumento = scheda?.type === 'documento';
  const MAX = perDocumento ? DOC_MAX_BYTE : 5 * 1024 * 1024; // per file (rispecchia il limite di storage.rules)
  if (perDocumento && (state.pendingFiles.length || files.length > 1)) {
    avvisa(state.pendingFiles.length ? 'C\'è già un file: toglilo con 🗑 per sceglierne un altro.' : 'Scegli un solo file per documento.');
    return [];
  }
  const added = [];
  const giaPresenti = (scheda?.data?.allegati || []).length + state.pendingFiles.length;
  for (const file of Array.from(files)) {
    if (giaPresenti + added.length >= MAX_ALLEGATI) {
      avvisa(`Si possono allegare al massimo ${MAX_ALLEGATI} file per scheda: "${file.name}" e gli eventuali successivi non sono stati aggiunti.`);
      break;
    }
    if (file.size > MAX) { avvisa(`Il file "${file.name}" supera il limite di ${MAX / 1024 / 1024}MB.`); continue; }
    const id = newId();
    try {
      const { storage, ref, uploadBytes } = window._fb;
      const storagePath = `buildings/${edificio}/${perDocumento ? 'documenti' : 'allegati'}/${id}_${file.name}`;
      const fileRef = ref(storage, storagePath);
      await uploadBytes(fileRef, file, { contentType: file.type || 'application/octet-stream', ...(perDocumento ? { customMetadata: { condiviso: 'no' } }
        : scheda?.type === 'spesa' ? { customMetadata: { contabile: 'si' } } : {}) }); // il segno serve alle storage.rules: chi ha "Modifica" cancella solo questi
      // Non salviamo un URL pubblico: getDownloadURL() incorpora un token che
      // funziona per chiunque lo possieda, bypassando le storage.rules. I byte si
      // recuperano on-demand con l'SDK autenticato (getBytes), che le rispetta.
      added.push({ id, nome: file.name, mime: file.type||'application/octet-stream', size: file.size, storagePath });
    } catch (err) {
      // Le storage.rules rifiutano i tipi non ammessi (es. SVG) e i file oltre 5 MB
      // con lo stesso codice dei permessi: messaggio comprensibile al posto di
      // quello tecnico in inglese.
      const motivo = err.code === 'storage/unauthorized'
        ? 'tipo di file non ammesso (si accettano PDF, immagini, documenti Office/OpenDocument, testo e CSV) oppure permessi insufficienti.'
        : (err.message || err);
      avvisa(`Impossibile allegare "${file.name}": ` + motivo);
    }
  }
  return added;
}

function renderPendingFiles() {
  const container = document.getElementById('allegati-pending');
  if (!container) return;
  const files = state.pendingFiles;
  if (files.length === 0) { container.innerHTML = ''; return; }
  container.innerHTML = `<div class="allegati-list">${files.map(f => renderAllegatoItem(f, true)).join('')}</div>`;
  container.querySelectorAll('[data-remove-pending]').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.removePending);
      const f = state.pendingFiles.find(x => x.id === id);
      if (f?.storagePath) {
        try {
          const { storage, ref, deleteObject } = window._fb;
          await deleteObject(ref(storage, f.storagePath));
        } catch (err) { console.warn('deleteObject (pending):', err.message); }
      }
      state.pendingFiles = state.pendingFiles.filter(f => f.id !== id);
      renderPendingFiles();
    };
  });
}

// puoEliminare: false dove chi guarda non può modificare il record (es. verbali
// per chi non amministra): niente cestino, che prima cancellava il file anche
// quando poi il salvataggio del record veniva rifiutato.
// origine = { k: raccolta in state, r: id della scheda }: due file di schede diverse possono avere lo stesso
// numero, quindi i pulsanti dicono sempre di quale scheda è il file (audit 2026-12-26).
function renderAllegatoItem(f, isPending=false, puoEliminare=true, origine={}) {
  const rif = attrJson({ id: f.id, k: origine.k, r: origine.r });
  const cls = fileIconClass(f.mime);
  return `<div class="allegato-item">
    <div class="allegato-icon ${cls}">${fileEmoji(f.mime)}</div>
    <div class="allegato-info">
      <div class="nome">${esc(f.nome)}</div>
      <div class="meta">${esc(fmtSize(f.size))} · ${esc(f.mime.split('/')[1]?.toUpperCase()||'FILE')}</div>
    </div>
    <div class="allegato-actions">
      ${isPending
        ? `<button class="allegato-btn danger" data-remove-pending="${esc(f.id)}" title="Rimuovi">🗑</button>`
        : `<button class="allegato-btn" data-view-allegato='${rif}' title="Visualizza">👁</button>
           <button class="allegato-btn" data-dl-allegato='${rif}' title="Scarica">⬇</button>
           ${puoEliminare ? `<button class="allegato-btn danger" data-del-allegato='${rif}' title="Elimina">🗑</button>` : ''}`}
    </div>
  </div>`;
}

// Generica per qualunque entità con campo "allegati" (array). Prende UNA
// lista di sorgenti {records, stateKey, appdataKey} e si lega UNA sola
// volta ai selettori — chiamarla più volte (una per entità) romperebbe le
// cose, perché i tre selettori data-view/dl/del-allegato non sono scoped
// per entità: una seconda chiamata con onclick= (non addEventListener)
// sovrascriverebbe silenziosamente i binding della prima anche sui bottoni
// di un'altra entità già presenti nella stessa pagina/modal.
// Un file di Storage è ancora collegato a qualche record? (QA-CONS-027) Si cerca in
// tutte le raccolte per edificio in memoria: il file si cancella solo se la
// risposta è no. `sostituzioni` = { chiaveDiState: elenco aggiornato } per le
// raccolte già modificate ma non ancora scritte in state.
function allegatoRiferito(storagePath, sostituzioni = {}) {
  if (!storagePath) return false;
  return RECORD_KEYS.some(k => {
    const prop = APPDATA_CONFIG[k].stateProp;
    const elenco = prop in sostituzioni ? sostituzioni[prop] : state[prop];
    return Array.isArray(elenco) && elenco.some(r => (r?.allegati || []).some(a => a && a.storagePath === storagePath));
  });
}

// Cancella da Storage un file caricato ma non più collegato a nessun record
// (scheda chiusa senza salvare). Se qualcuno lo riferisce, non lo tocca.
function scartaFilePendenti() {
  const daScartare = (state.pendingFiles || []).filter(f => f.storagePath && !allegatoRiferito(f.storagePath));
  state.pendingFiles = [];
  cancellaFileCaricati(daScartare);
}
function cancellaFileCaricati(files) {
  if (!files.length || !window._fb?.deleteObject) return;
  const { storage, ref, deleteObject } = window._fb;
  files.forEach(f => { deleteObject(ref(storage, f.storagePath)).catch(err => console.warn('deleteObject (scheda chiusa):', err.code || err.message)); });
}

function bindAllegatiInTable(sources) {
  // Il file si cerca solo nella scheda indicata dal pulsante, mai in altre che abbiano lo stesso numero.
  const findIn = ({ id, k, r }) => {
    const src = sources.find(s => s.stateKey === k);
    const rec = src?.records.find(x => String(x.id) === String(r));
    const found = rec?.allegati?.find(a => a.id === id);
    return found ? { found, src, rec } : { found: null, src: null, rec: null };
  };

  document.querySelectorAll('[data-view-allegato]').forEach(btn => {
    btn.onclick = async () => {
      const { found } = findIn(JSON.parse(btn.dataset.viewAllegato));
      if (!found) return;
      if (found.storagePath) {
        setState({viewer:{nome:found.nome,mime:found.mime,size:found.size,loading:true}});
        try {
          const blobUrl = await fetchAllegatoBlobUrl(found);
          setState({viewer:{nome:found.nome,mime:found.mime,size:found.size,blobUrl}});
        } catch (err) {
          setState({viewer:null});
          avvisa('Impossibile aprire l\'allegato: ' + (err.message || err));
        }
      } else {
        setState({viewer:{nome:found.nome,mime:found.mime,data64:found.data64,size:found.size}});
      }
    };
  });
  document.querySelectorAll('[data-dl-allegato]').forEach(btn => {
    btn.onclick = () => {
      const { found } = findIn(JSON.parse(btn.dataset.dlAllegato));
      if (found) downloadAllegato(found);
    };
  });
  document.querySelectorAll('[data-del-allegato]').forEach(btn => {
    btn.onclick = async () => {
      if (!await chiedi('Eliminare questo allegato?')) return;
      const rif = JSON.parse(btn.dataset.delAllegato), { id } = rif;
      const { found: toDelete, src, rec } = findIn(rif);
      if (!toDelete || !src) return;
      // Si toglie solo dalla scheda del pulsante, non dalle altre che hanno lo stesso
      // allegato, come le occorrenze di una spesa ricorrente (QA-CONS-027).
      const idRecord = rec.id;
      // Cambia solo quel record: prima ogni record senza il campo allegati ne
      // riceveva uno vuoto, e il salvataggio li riscriveva tutti.
      const nuoviRecords = state[src.stateKey].map(r => (r.id === idRecord && (r.allegati||[]).some(a=>a.id===id)) ? ({
        ...r,
        allegati: r.allegati.filter(a=>a.id!==id)
      }) : r);
      // Prima il record, poi il file: se il server rifiuta la modifica (permessi,
      // conflitto) il file resta e il collegamento pure. Prima si cancellava il
      // file per primo e, con il record rifiutato, restava un allegato senza file.
      const mdPrima = state.modal?.data;
      save(src.appdataKey, nuoviRecords).then(async (ok) => {
        // Salvataggio rifiutato: anche la scheda aperta torna a mostrare l'allegato
        // (il record e il file ci sono ancora).
        if (!ok && mdPrima && state.modal && state.modal.data?.id === mdPrima.id) { state.modal = { ...state.modal, data: mdPrima }; render(); }
        if (!ok || !toDelete.storagePath) return;
        // Il file si cancella solo se nessun altro record lo riferisce (QA-CONS-027):
        // occorrenze ricorrenti già salvate con lo stesso allegato lo condividono.
        if (allegatoRiferito(toDelete.storagePath, { [src.stateKey]: nuoviRecords })) return;
        try {
          const { storage, ref, deleteObject } = window._fb;
          await deleteObject(ref(storage, toDelete.storagePath));
        } catch (err) {
          // File già assente: va bene. Altro errore: il file resta nello spazio
          // dell'app ma non è più collegato a nulla; si avvisa senza rimettere il collegamento.
          // Chi ha "Modifica" cancella solo gli allegati delle spese con il segno (storage.rules): è previsto, non un guasto.
          if (err.code === 'storage/unauthorized' && !canUserAdmin(state.user)) {
            avvisa('Allegato tolto dalla spesa. Il file resta conservato nello spazio dell\'app: con il ruolo "Modifica" si cancellano solo gli allegati caricati nelle spese dal 27/12/2026.');
          } else if (err.code !== 'storage/object-not-found') {
            reportClientError('Allegato tolto ma file non cancellato: ' + (err.code || err.message || err), err.stack);
            avvisa('Allegato tolto, ma il file non è stato cancellato dallo spazio dell\'app: ' + (err.code === 'storage/unauthorized'
              ? 'permessi insufficienti.' : (err.message || err)));
          }
        }
      });
      // Se l'allegato è stato eliminato dalla scheda di modifica aperta, anche la
      // copia del record usata dalla scheda va aggiornata: prima restava, l'allegato
      // sembrava non eliminato e un successivo "Salva" lo rimetteva (con il file
      // ormai cancellato da Storage).
      const md = state.modal?.data;
      if (md && String(md.id) === String(rec.id) && Array.isArray(md.allegati) && md.allegati.some(a => a.id === id)) {
        // Scheda aperta: si aggiorna lo stato senza ridisegnarla (le modifiche
        // non ancora salvate nei campi restano) e si toglie solo la riga.
        state[src.stateKey] = nuoviRecords;
        state.modal.data = { ...md, allegati: md.allegati.filter(a => a.id !== id) }; // stessa scheda: un caricamento in corso la riconosce
        // Tutte le righe di questo allegato (es. nei verbali compare sia nella
        // scheda sia nella lista dietro).
        document.querySelectorAll('[data-del-allegato]').forEach(b => {
          try { const x = JSON.parse(b.dataset.delAllegato); if (x.id === id && x.k === rif.k && String(x.r) === String(rif.r)) b.closest('.allegato-item')?.remove(); } catch (e) { /* ignora */ }
        });
        btn.closest('.allegato-item')?.remove();
        return;
      }
      setState({[src.stateKey]: nuoviRecords});
    };
  });
}

function bindDropzone() {
  const dz = document.getElementById('dropzone');
  const fi = document.getElementById('file-input');
  if (!dz || !fi) return;
  dz.onclick = () => fi.click();
  fi.onchange = e => handleFilesDrop(e.target.files).then(()=>{ fi.value=''; });
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('drag-over'); };
  dz.ondragleave = () => dz.classList.remove('drag-over');
  dz.ondrop = e => {
    e.preventDefault();
    dz.classList.remove('drag-over');
    handleFilesDrop(e.dataTransfer.files);
  };
  // render any already-pending files (edit mode)
  renderPendingFiles();
}
