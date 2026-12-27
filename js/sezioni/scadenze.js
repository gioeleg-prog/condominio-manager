// Scadenze del condominio (polizze, manutenzioni, contratti…): scheda di Vita condominiale.
// Script classico: condivide le variabili globali con gli altri file di js/ (ordine in index.html).
//
// Un record in buildings/{b}/deadlines (chiave cm_scadenze): titolo, data (prossima scadenza), tipo,
// ripetiMesi (0 = una volta sola), fornitoreId, note, allegati, promemoria (email agli amministratori),
// chiusa (solo per chi non si ripete) e storicoAggiornamenti (chi l'ha segnata come fatta e quando).
// Le vede tutto il condominio, le scrivono solo gli amministratori (firestore.rules). I promemoria
// partono da functions/notifiche.js (inviaPromemoriaScadenze). Non creano mai spese.

const SCADENZE_TIPI = { assicurazione: '🛡️ Assicurazione', manutenzione: '🔧 Manutenzione', contratto: '📄 Contratto', verifica: '✅ Verifica o certificazione', fisco: '🏛️ Adempimento fiscale', altro: '📅 Altro' };
const SCADENZE_RIPETI = [[0, 'Non si ripete'], [1, 'Ogni mese'], [3, 'Ogni 3 mesi'], [6, 'Ogni 6 mesi'], [12, 'Ogni anno'], [24, 'Ogni 2 anni'], [36, 'Ogni 3 anni'], [60, 'Ogni 5 anni'], [120, 'Ogni 10 anni']];
const SCADENZE_VICINA = 30; // giorni entro cui una scadenza è "vicina" (come il primo promemoria)

function scadenzaMesi(s) { const n = parseInt(s?.ripetiMesi, 10); return n > 0 && n <= 120 ? n : 0; }

// Giorno esistente nel formato AAAA-MM-GG.
function dataScadenzaValida(t) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t || '')) return false;
  const d = new Date(t + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t;
}

// Giorni interi da oggi alla scadenza (negativi = passata), senza effetti dell'ora legale; null senza data valida.
function giorniAllaScadenza(data, oggi = ymdLocale(new Date())) {
  if (!dataScadenzaValida(data)) return null;
  return Math.round((Date.parse(data + 'T00:00:00Z') - Date.parse(oggi + 'T00:00:00Z')) / 86400000);
}

// Prima ricorrenza dopo `dopo`, contando sempre dalla data di partenza: il 31 gennaio ogni mese
// dà il 28 febbraio e poi di nuovo il 31 marzo.
function prossimaScadenza(data, mesi, dopo = ymdLocale(new Date())) {
  if (!dataScadenzaValida(data) || !(mesi > 0)) return '';
  const [a, m, g] = data.split('-').map(Number);
  for (let k = 1; k <= 1200; k++) {
    const tot = a * 12 + (m - 1) + mesi * k;
    const anno = Math.floor(tot / 12), mese = tot % 12;
    const ultimo = new Date(Date.UTC(anno, mese + 1, 0)).getUTCDate();
    const t = `${anno}-${String(mese + 1).padStart(2, '0')}-${String(Math.min(g, ultimo)).padStart(2, '0')}`;
    if (t > dopo) return t;
  }
  return '';
}

function scadenzeAperte() {
  return getScadenzeVisibili().filter(s => !s.chiusa).sort((a, b) => String(a.data || '9999').localeCompare(String(b.data || '9999')));
}

function badgeScadenza(s) {
  if (s.chiusa) return '<span class="badge badge-green">Fatta</span>';
  const g = giorniAllaScadenza(s.data);
  if (g === null) return '<span class="badge badge-gray">Senza data</span>';
  if (g < 0) return `<span class="badge badge-red">Scaduta da ${-g} ${g === -1 ? 'giorno' : 'giorni'}</span>`;
  if (g === 0) return '<span class="badge badge-amber">Scade oggi</span>';
  if (g <= SCADENZE_VICINA) return `<span class="badge badge-amber">Fra ${g} ${g === 1 ? 'giorno' : 'giorni'}</span>`;
  return '<span class="badge badge-blue">In programma</span>';
}

function renderScadenzeTab() {
  const canManage = canUserAdmin(state.user);
  const aperte = scadenzeAperte();
  const fatte = getScadenzeVisibili().filter(s => s.chiusa).sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')));
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.5rem;margin-bottom:1rem">
      <div class="page-sub" style="margin:0">${aperte.length} ${aperte.length === 1 ? 'scadenza' : 'scadenze'} in programma</div>
      ${canManage ? '<button class="btn btn-primary" id="btn-nuova-scadenza">+ Nuova scadenza</button>' : ''}
    </div>
    ${aperte.length === 0 ? `
    <div class="empty">${svgEmpty()}<p>Nessuna scadenza in programma</p></div>` : `
    <div style="display:flex;flex-direction:column;gap:.75rem">${aperte.map(s => renderScadenzaCard(s, canManage)).join('')}</div>`}
    ${fatte.length ? `<details style="margin-top:1.25rem" id="scadenze-fatte">
      <summary style="cursor:pointer;font-size:13px;color:var(--accent);padding:4px 0">Scadenze concluse (${fatte.length})</summary>
      <div style="display:flex;flex-direction:column;gap:.75rem;margin-top:.75rem">${fatte.map(s => renderScadenzaCard(s, canManage)).join('')}</div>
    </details>` : ''}`;
}

function renderScadenzaCard(s, canManage) {
  const fornitore = s.fornitoreId ? state.fornitori.find(f => String(f.id) === String(s.fornitoreId)) : null;
  const mesi = scadenzaMesi(s);
  const ripeti = mesi ? (SCADENZE_RIPETI.find(r => r[0] === mesi)?.[1] || `Ogni ${mesi} mesi`) : '';
  const storico = (s.storicoAggiornamenti || []).slice().reverse();
  const riga = h => `${esc(h.nota)} — ${esc(h.autore || '')}, ${esc(dataItaliana(h.data) || h.data)}`;
  const allegati = s.allegati || [];
  return `
  <div class="card" style="margin-bottom:0" data-scadenza="${esc(s.id)}">
    <div style="padding:1rem 1.25rem">
      <div style="display:flex;justify-content:space-between;gap:.75rem;align-items:flex-start;flex-wrap:wrap">
        <div style="flex:1;min-width:220px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
            ${badgeScadenza(s)}
            <span style="font-size:13px;font-weight:600">${esc(dataItaliana(s.data))}</span>
            <span style="font-size:12px;color:var(--text2)">${SCADENZE_TIPI[s.tipo] || SCADENZE_TIPI.altro}${ripeti ? ' · 🔁 ' + ripeti : ''}</span>
          </div>
          <div style="font-weight:600;font-size:15px">${esc(s.titolo)}</div>
          ${fornitore ? `<div style="font-size:13px;color:var(--text2);margin-top:4px">🏢 ${esc(fornitore.nome)}</div>` : ''}
          ${s.note ? `<div style="font-size:13.5px;color:var(--text2);white-space:pre-wrap;margin-top:4px">${esc(s.note)}</div>` : ''}
        </div>
        ${canManage ? `
        <div style="display:flex;gap:6px;flex-shrink:0">
          ${s.chiusa ? `<button class="btn btn-secondary btn-sm" data-riapri-scadenza="${esc(s.id)}">↩ Riapri</button>`
            : `<button class="btn btn-primary btn-sm" data-fatta-scadenza="${esc(s.id)}">✓ Fatta</button>`}
          <button class="btn btn-secondary btn-sm" data-edit-scadenza="${esc(s.id)}" title="Modifica" aria-label="Modifica la scadenza">✏️</button>
          <button class="btn btn-danger btn-sm" data-del-scadenza="${esc(s.id)}" title="Elimina" aria-label="Elimina la scadenza">🗑</button>
        </div>` : ''}
      </div>
      ${storico.length ? `<div style="margin-top:10px;font-size:12.5px;color:var(--text2)">${riga(storico[0])}
        ${storico.length > 1 ? `<details><summary style="cursor:pointer;color:var(--accent);padding:4px 0">Volte precedenti (${storico.length - 1})</summary>${storico.slice(1).map(h => `<div style="padding:2px 0">${riga(h)}</div>`).join('')}</details>` : ''}
      </div>` : ''}
      ${allegati.length ? `<div style="margin-top:10px" class="allegati-list">${allegati.map(a => renderAllegatoItem(a, false, canManage, { k: 'scadenze', r: s.id })).join('')}</div>` : ''}
    </div>
  </div>`;
}

// Chi riceverebbe i promemoria: gli stessi criteri di functions/notifiche.js (amministratori del
// condominio, attivi, con un'email e la spunta "Riceve le email").
function destinatariScadenze(edificioId) {
  const oggi = ymdLocale(new Date());
  return state.condomini.filter(c => c.isAdmin && !c.disabled && String(c.edificioId) === String(edificioId) && c.email && c.emailNotifiche !== false
    && !(c.dataUscita && c.dataUscita <= oggi) && !(c.dataIngresso && c.dataIngresso > oggi));
}

function renderModalScadenza(d) {
  const isEdit = !!d?.id;
  const mesi = scadenzaMesi(d);
  const ripetizioni = SCADENZE_RIPETI.some(r => r[0] === mesi) ? SCADENZE_RIPETI : [...SCADENZE_RIPETI, [mesi, `Ogni ${mesi} mesi`]];
  const ed = d?.edificioId || getUserEdificio(state.user);
  const fornitori = state.fornitori.filter(f => (!f.edificioId || String(f.edificioId) === String(ed)) && (!f.disabled || String(f.id) === String(d?.fornitoreId)))
    .sort((a, b) => String(a.nome || '').localeCompare(String(b.nome || '')));
  const chi = destinatariScadenze(ed);
  return `
  <div class="modal-overlay" id="modal-overlay">
    <div class="modal" style="max-width:560px">
      <div class="modal-header">
        <h2>${isEdit ? '✏️ Modifica scadenza' : '📅 Nuova scadenza'}</h2>
        <button class="modal-close" id="modal-close">✕</button>
      </div>
      <div class="modal-body">
        <div class="field">
          <label for="sc-titolo">Titolo *</label>
          <input type="text" id="sc-titolo" maxlength="200" value="${esc(d?.titolo || '')}" placeholder="Es. Rinnovo polizza globale fabbricato">
        </div>
        <div class="form-row">
          <div class="field">
            <label for="sc-data">Data *</label>
            <input type="date" id="sc-data" value="${esc(d?.data || '')}">
          </div>
          <div class="field">
            <label for="sc-ripeti">Si ripete</label>
            <select id="sc-ripeti">${ripetizioni.map(([v, t]) => `<option value="${v}" ${v === mesi ? 'selected' : ''}>${t}</option>`).join('')}</select>
          </div>
        </div>
        <div class="form-row">
          <div class="field">
            <label for="sc-tipo">Tipo</label>
            <select id="sc-tipo">${Object.entries(SCADENZE_TIPI).map(([v, t]) => `<option value="${v}" ${v === (SCADENZE_TIPI[d?.tipo] ? d.tipo : 'altro') ? 'selected' : ''}>${t}</option>`).join('')}</select>
          </div>
          <div class="field">
            <label for="sc-fornitore">Fornitore (opzionale)</label>
            <select id="sc-fornitore"><option value="">— Nessuno —</option>
              ${fornitori.map(f => `<option value="${esc(f.id)}" ${String(f.id) === String(d?.fornitoreId) ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select>
          </div>
        </div>
        <div class="field">
          <label for="sc-note">Note</label>
          <textarea id="sc-note" rows="2" maxlength="3000" placeholder="Es. disdetta entro 60 giorni…">${esc(d?.note || '')}</textarea>
          <p class="hint">La scadenza, con note e allegati, la vede tutto il condominio.</p>
          ${d?.daRiservato ? '<div class="alert alert-warning" id="sc-riservato">Il documento è riservato agli amministratori, ma questa scadenza la vedono tutti: controlla che titolo, fornitore e note non dicano troppo.</div>' : ''}
        </div>
        <div class="field">
          <label>Allegati</label>
          <div class="dropzone" id="dropzone">
            <div>Trascina i file qui oppure <strong>clicca per selezionare</strong></div>
            <div style="font-size:12px;margin-top:4px;color:var(--text2)">PDF, immagini, documenti · max 5MB</div>
          </div>
          <input type="file" id="file-input" multiple accept="application/pdf,image/*,.doc,.docx,.xls,.xlsx,.odt,.ods,.txt,.csv" style="display:none">
          <div id="allegati-pending"></div>
          ${d?.allegati?.length ? `<div class="allegati-list" style="margin-top:8px">${d.allegati.map(f => renderAllegatoItem(f, false, true, { k: 'scadenze', r: d.id })).join('')}</div>` : ''}
        </div>
        <label class="casella-email" for="sc-promemoria">
          <input type="checkbox" id="sc-promemoria" ${d?.promemoria === false ? '' : 'checked'}>
          <span><strong>Avvisa gli amministratori per email</strong>
          <span class="hint" style="display:block;margin-top:2px">30 e 7 giorni prima, poi una volta alla settimana finché resta scaduta. ${chi.length
            ? 'La riceve: ' + esc(chi.map(c => c.nome).join(', ')) + '.'
            : '<b>⚠️ Ora non la riceverebbe nessuno</b>: serve un amministratore di questo condominio con l\'email e "Riceve le email".'}</span></span>
        </label>
        <div id="sc-err" class="alert alert-warning" role="alert" style="display:none"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="modal-cancel">Annulla</button>
        <button class="btn btn-primary" id="btn-save-scadenza" data-id="${esc(d?.id || '')}">💾 ${isEdit ? 'Salva modifiche' : 'Aggiungi scadenza'}</button>
      </div>
    </div>
  </div>`;
}

function renderModalScadenzaFatta(d) {
  const mesi = scadenzaMesi(d);
  const oggi = ymdLocale(new Date());
  // Fatta in anticipo: la prossima è comunque quella dopo la data che si sta chiudendo.
  const prossima = prossimaScadenza(d.data, mesi, oggi);
  return `
  <div class="modal-overlay" id="modal-overlay">
    <div class="modal" style="max-width:460px">
      <div class="modal-header"><h2>✓ Scadenza fatta</h2><button class="modal-close" id="modal-close">✕</button></div>
      <div class="modal-body">
        <p style="margin:0 0 1rem"><strong>${esc(d.titolo)}</strong> · scadenza del ${esc(dataItaliana(d.data))}</p>
        <div class="field">
          <label for="sf-data">Fatta il *</label>
          <input type="date" id="sf-data" max="${oggi}" value="${oggi}">
        </div>
        ${mesi ? `<div class="field">
          <label for="sf-prossima">Prossima scadenza *</label>
          <input type="date" id="sf-prossima" value="${prossima}">
          <p class="hint">Calcolata dalla data di prima: correggila se il fornitore ne ha indicata un'altra.</p>
        </div>` : '<p class="hint">Non si ripete: passerà fra le scadenze concluse.</p>'}
        <div class="field">
          <label for="sf-nota">Nota (opzionale)</label>
          <input type="text" id="sf-nota" maxlength="300" placeholder="Es. rinnovata con la stessa compagnia">
        </div>
        <div id="sf-err" class="alert alert-warning" role="alert" style="display:none"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="modal-cancel">Annulla</button>
        <button class="btn btn-primary" id="btn-conferma-fatta" data-id="${esc(d.id)}">✓ Segna come fatta</button>
      </div>
    </div>
  </div>`;
}

// Elimina una scadenza e i suoi file. La conferma la chiede chi chiama.
async function eliminaScadenza(s) {
  const scadenze = state.scadenze.filter(x => x.id !== s.id);
  const esito = save('cm_scadenze', scadenze);
  setState({ scadenze });
  // Prima il record, poi i file: con un salvataggio rifiutato la scadenza torna, e i suoi file ci sono ancora.
  if (await esito === false) return;
  for (const a of (s.allegati || [])) {
    if (!a.storagePath || allegatoRiferito(a.storagePath)) continue;
    try { const { storage, ref, deleteObject } = window._fb; await deleteObject(ref(storage, a.storagePath)); }
    catch (err) { console.warn('deleteObject (scadenza):', err.message); }
  }
}

// Pulsanti della scheda Scadenze. Chiamata da bindPageActions() (azioni.js).
function bindAzioniScadenze() {
  const trova = id => state.scadenze.find(s => String(s.id) === String(id));
  const nuova = document.getElementById('btn-nuova-scadenza');
  if (nuova) nuova.onclick = () => setState({ modal: { type: 'scadenza', data: null }, pendingFiles: [] });
  document.querySelectorAll('[data-edit-scadenza]').forEach(btn => { btn.onclick = () => {
    const s = trova(btn.dataset.editScadenza);
    if (s) setState({ modal: { type: 'scadenza', data: { ...s } }, pendingFiles: [] });
  }; });
  document.querySelectorAll('[data-fatta-scadenza]').forEach(btn => { btn.onclick = () => {
    const s = trova(btn.dataset.fattaScadenza);
    if (s) setState({ modal: { type: 'scadenza-fatta', data: { ...s } } });
  }; });
  document.querySelectorAll('[data-riapri-scadenza]').forEach(btn => { btn.onclick = () => {
    const s = trova(btn.dataset.riapriScadenza);
    if (!s) return;
    const scadenze = state.scadenze.map(x => x.id === s.id ? { ...x, chiusa: false } : x);
    save('cm_scadenze', scadenze);
    setState({ scadenze });
  }; });
  document.querySelectorAll('[data-del-scadenza]').forEach(btn => { btn.onclick = async () => {
    const s = trova(btn.dataset.delScadenza);
    if (!s) return;
    if (!await chiedi(`Eliminare la scadenza "${s.titolo}"? Verranno eliminati anche lo storico e gli eventuali allegati.`)) return;
    await eliminaScadenza(s);
  }; });
}

// Schede "scadenza" e "scadenza fatta". Chiamata da bindModal() (schede.js).
function bindSchedaScadenze() {
  const val = id => (document.getElementById(id)?.value || '').trim();
  const errore = (id, msg) => { const e = document.getElementById(id); e.textContent = msg; e.style.display = 'block'; };

  const salva = document.getElementById('btn-save-scadenza');
  if (salva) salva.onclick = () => {
    const titolo = val('sc-titolo'), data = val('sc-data');
    if (!titolo) return errore('sc-err', 'Il titolo è obbligatorio');
    if (!dataScadenzaValida(data)) return errore('sc-err', 'La data è obbligatoria');
    const origId = salva.dataset.id;
    const existing = origId ? state.scadenze.find(s => String(s.id) === origId) : null;
    if (origId && !existing) return errore('sc-err', 'Questa scadenza non c\'è più: chiudi e ricarica la pagina.');
    const campi = {
      titolo, data, tipo: val('sc-tipo') || 'altro', ripetiMesi: parseInt(val('sc-ripeti'), 10) || 0,
      fornitoreId: val('sc-fornitore') ? Number(val('sc-fornitore')) : null, note: val('sc-note'),
      promemoria: !!document.getElementById('sc-promemoria')?.checked,
      allegati: [...(existing?.allegati || []), ...state.pendingFiles],
    };
    const scadenze = existing
      ? state.scadenze.map(s => s.id === existing.id ? { ...s, ...campi } : s)
      : [...state.scadenze, { id: newId(), ...campi, chiusa: false, storicoAggiornamenti: [], edificioId: getUserEdificio(state.user),
        createdAt: new Date().toISOString(), createdBy: state.user?.nome || '' }];
    save('cm_scadenze', scadenze);
    setState({ scadenze, modal: null, pendingFiles: [] });
  };

  const fatta = document.getElementById('btn-conferma-fatta');
  if (fatta) fatta.onclick = () => {
    const s = state.scadenze.find(x => String(x.id) === fatta.dataset.id);
    if (!s) return errore('sf-err', 'Questa scadenza non c\'è più: chiudi e ricarica la pagina.');
    const il = val('sf-data'), nota = val('sf-nota'), siRipete = scadenzaMesi(s) > 0;
    if (!dataScadenzaValida(il) || il > ymdLocale(new Date())) return errore('sf-err', 'Indica il giorno in cui è stata fatta, non nel futuro');
    const prossima = siRipete ? val('sf-prossima') : s.data;
    if (siRipete && (!dataScadenzaValida(prossima) || prossima <= s.data)) return errore('sf-err', 'La prossima scadenza dev\'essere dopo quella del ' + dataItaliana(s.data));
    const voce = { data: il, autore: state.user?.nome || '', nota: `Fatta (scadenza del ${dataItaliana(s.data)})${nota ? ': ' + nota : ''}` };
    const scadenze = state.scadenze.map(x => x.id === s.id
      ? { ...x, data: prossima, chiusa: !siRipete, storicoAggiornamenti: [...(x.storicoAggiornamenti || []), voce] } : x);
    save('cm_scadenze', scadenze);
    setState({ scadenze, modal: null });
  };
}
