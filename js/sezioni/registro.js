// Registro modifiche dell'amministratore: chi ha creato, cambiato o cancellato cosa nel proprio condominio.
// Le voci le scrive solo il server (auditEvents, trigger auditTrail in functions/index.js); qui si leggono
// soltanto. Le rules lasciano leggere all'amministratore le sole voci del suo condominio (decisione 2026-12-26).
// Script classico: condivide le variabili globali con gli altri file di js/ (ordine in index.html).

const REG_PAGINA = 50;     // voci mostrate alla volta
const REG_BLOCCO = 200;    // voci lette dal server a ogni richiesta
const REG_MAX_BLOCCHI = 5; // al massimo 1000 voci lette per ogni tocco, poi "Cerca più indietro"

function regVuoto(chiave) {
  return { chiave, voci: [], cursore: null, finito: false, carico: false, errore: '', mostrate: REG_PAGINA, tipo: '', chi: '', dal: '', al: '', giro: 0 };
}
let _reg = regVuoto('');

// Le voci in memoria valgono per una persona e un condominio: se cambiano si riparte da zero.
function regChiave() { return (state.user?.uid || '') + '|' + state.edificioAttivo; }

const REG_COSA = { expenses: 'la spesa', payments: 'il versamento', suppliers: 'il fornitore', members: 'il condomino', contatti: 'i contatti di', riservati: 'la nota riservata di',
  notices: "l'avviso", minutes: 'il verbale', works: 'il lavoro', resolutions: 'la delibera', deadlines: 'la scadenza', documents: 'il documento', impostazioni: 'le impostazioni', buildings: 'la scheda del condominio' };
// Configurazione di tutto il servizio: la vede solo il Super Admin, in "Stato del servizio".
const REG_CONFIG = { cm_categorie: 'Categorie di spesa', cm_config: 'Accesso del Super Admin', cm_branding: 'Nome del servizio', cm_privacy: 'Bozza dell\'informativa' };
const REG_AZIONE = { 'record.created': 'ha aggiunto', 'record.updated': 'ha modificato', 'record.deleted': 'ha cancellato',
  'record.restored': 'ha ripristinato', 'record.purged': 'ha eliminato definitivamente' };
const REG_TIPI = [['expenses', 'Spese'], ['payments', 'Versamenti'], ['suppliers', 'Fornitori'], ['members', 'Condomini e contatti'],
  ['ruoli', 'Ruoli e permessi'], ['notices', 'Avvisi'], ['minutes', 'Verbali'], ['works', 'Lavori'], ['resolutions', 'Delibere'], ['deadlines', 'Scadenze'], ['documents', 'Documenti'], ['impostazioni', 'Impostazioni'], ['buildings', 'Scheda del condominio']];
const REG_IMPOSTAZIONI = { email: 'Email ai condomini', whatsapp: 'WhatsApp', millesimi: 'Tabelle millesimali', affitti: 'Appartamenti in affitto', cassa: 'Fondo cassa minimo' };

const REG_CAMPI = { titolo: 'Titolo', descrizione: 'Descrizione', descrizioneSintetica: 'Descrizione', categoria: 'Categoria', tipoSpesa: 'Tipo di spesa', tipo: 'Tipo',
  preventivo: 'Preventivo', consuntivo: 'Consuntivo', importo: 'Importo', data: 'Data', previsionale: 'Previsionale', condominoId: 'Condomino', fornitoreId: 'Fornitore',
  split: 'Quote', allegati: 'Allegati', ricorrente: 'Ricorrente', frequenza: 'Frequenza', ricorrenzaFine: 'Fine della ricorrenza', tabellaMillesimi: 'Tabella millesimale',
  delibereRifId: 'Delibera di riferimento', nome: 'Nome', cognome: 'Cognome', nickname: 'Nickname', appartamento: 'Appartamento', email: 'Email', telefono: 'Telefono', username: 'Nome utente',
  dataIngresso: 'Data di ingresso', dataUscita: 'Data di uscita', isAdmin: 'Amministratore', canEdit: 'Può modificare', disabled: 'Disabilitato', disabledNote: 'Nota di uscita', notaRiservata: 'Nota riservata', notificaEmail: 'Email per gli avvisi',
  testo: 'Testo', priorita: 'Priorità', scadenza: 'Scadenza', argomenti: 'Argomenti', decisioni: 'Decisioni', stato: 'Stato', percentuale: 'Avanzamento (%)',
  responsabile: 'Responsabile', note: 'Note', dataApprovazione: 'Data di approvazione', budgetPrevisto: 'Budget previsto', budgetEffettivo: 'Budget effettivo',
  indirizzo: 'Indirizzo', riferimento: 'Referente', riferimentoTel: 'Telefono del referente',
  ripetiMesi: 'Si ripete ogni (mesi)', promemoria: 'Avvisa per email', chiusa: 'Conclusa', storicoAggiornamenti: 'Ultima nota',
  validoFino: 'Valido fino al', riservato: 'Solo amministratori',
  emoji: 'Icona', minimo: 'Importo minimo', colore: 'Colore', tabelle: 'Tabelle', categorie: 'Categorie', attivo: 'Attivo', dal: 'In vigore dal', appartamenti: 'Appartamenti', voci: 'Voci', manuali: 'Voci aggiunte a mano', nota: 'Nota',
  promemoriaAuto: 'Promemoria automatici', giorniPreavviso: 'Giorni di preavviso', modelli: 'Testi', firma: 'Firma', eventiSpenti: 'Messaggi spenti', annoBase: 'Anno di partenza', aumento: 'Aumento (%)',
  label: 'Nome', valore: 'Contenuto', superAdminEmail: 'Email del Super Admin', superAdminSoloGoogle: 'Solo accesso Google', richiediEmailVerificata: 'Email da confermare' };
const REG_EURO = ['preventivo', 'consuntivo', 'importo', 'budgetPrevisto', 'budgetEffettivo'];
// Campi tecnici, senza significato per chi legge.
const REG_NASCOSTI = ['id', 'edificioId', 'color', 'emailLower', 'uid', 'superAdmin', 'ricGruppoId', 'pianoRataN', 'aggiornatoDa', 'aggiornatoIl'];

// Chi ha fatto la modifica. Le voci delle impostazioni precedenti al 27/12/2026 non hanno l'autore a parte:
// quando c'è, è tra i valori cambiati.
function regAutoreUid(e) {
  const da = e.collection === 'impostazioni' ? e.changes?.aggiornatoDa?.to : null;
  return e.actorUid || (typeof da === 'string' ? da : null);
}

function regPersona(id) {
  const c = state.condomini.find(x => String(x.id) === String(id));
  return c ? c.nome : 'persona non più in elenco';
}

// Firme che non sono persone: automatismi e migrazioni del servizio.
const REG_SISTEMA = ['sistema', 'whoami-auto', 'backfill', 'migrazione-contatti', 'migrazione-note', 'permessiUsciti'];

// Autore. Mai un nome a caso: chi non è in elenco e non è il Super Admin resta indicato come sconosciuto.
function regChi(uid) {
  if (!uid) return 'Autore non registrato';
  if (REG_SISTEMA.includes(uid)) return 'Sistema (automatico)';
  if (SUPER_ADMIN_UID && uid === SUPER_ADMIN_UID) return 'Gestore del servizio';
  const c = state.condomini.find(x => x.uid === uid);
  if (c) return c.nome;
  if (uid === state.user?.uid) return state.user.nome || 'Tu';
  return 'Utente non più in elenco (' + String(uid).slice(0, 6) + '…)';
}

// Chi ha fatto questa voce. gestore: lo segna il server quando l'autore è il Super Admin, che non è fra i condomini.
function regAutore(e) {
  if (e.gestore) return 'Gestore del servizio';
  const uid = regAutoreUid(e);
  return !uid && e.type === 'record.purged' ? 'Fuori dall\'app (intervento tecnico)' : regChi(uid);
}

function regRuolo(r) { return OPS_RUOLO[r] || r || 'nessun accesso'; }

// Di chi o di cosa parla la voce, dopo l'azione: «Pulizia scale», "di Anna", …
function regCosa(e) {
  if (e.collection === 'contatti' || e.collection === 'riservati') return REG_COSA[e.collection] + ' ' + regPersona(e.recordId);
  if (e.collection === 'impostazioni') return 'le impostazioni «' + (REG_IMPOSTAZIONI[e.recordId] || String(e.recordId).replace(/^preventivo(\d{4})$/, 'Bozza del preventivo $1')) + '»';
  if (e.collection === 'appdata') return 'la configurazione «' + (REG_CONFIG[e.recordId] || e.recordId) + '»';
  const base = REG_COSA[e.collection] || 'un dato';
  const titolo = e.titolo ? ' «' + regTesto(e.titolo) + '»' : '';
  if (e.collection !== 'payments') return base + titolo;
  // Le voci più vecchie non hanno il riepilogo: la persona si prende dal versamento, se c'è ancora.
  const cid = e.riepilogo?.condominoId ?? (state.entrate.find(x => String(x.id) === String(e.recordId)) || {}).condominoId;
  return base + titolo + (cid != null && cid !== '' ? ' di ' + regPersona(cid) : '');
}

function regFrase(e) {
  if (e.type === 'role.assigned') return `ha assegnato a ${regChi(e.targetUid)} il ruolo: ${regRuolo(e.role)}`;
  if (e.type === 'role.nominated') return `ha nominato ${regTesto(e.titolo) || regPersona(e.recordId)}: ${regRuolo(e.role)} (prima: ${regRuolo(e.previousRole)})`;
  if (e.type === 'role.reduced') return `ha ridotto i permessi di ${regChi(e.targetUid)}: da ${regRuolo(e.previousRole)} a ${regRuolo(e.role)}`;
  if (e.type === 'role.revoked') return `ha tolto l'accesso a ${regChi(e.targetUid)} (prima: ${regRuolo(e.previousRole)})`;
  return (REG_AZIONE[e.type] || 'ha cambiato') + ' ' + regCosa(e);
}

function regTesto(v) {
  const s = v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 160 ? s.slice(0, 157) + '…' : s;
}

function regValore(campo, v) {
  if (v === null || v === undefined || v === '') return '(vuoto)';
  if (typeof v === 'boolean') return v ? 'sì' : 'no';
  if (REG_EURO.includes(campo) && Number.isFinite(Number(v))) return fmt(v);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return dataItaliana(v);
  if (campo === 'condominoId') return regPersona(v);
  if (campo === 'fornitoreId') return (state.fornitori.find(f => String(f.id) === String(v)) || {}).nome || 'fornitore non più in elenco';
  if (campo === 'delibereRifId') return (state.delibere.find(d => String(d.id) === String(v)) || {}).descrizioneSintetica || 'delibera non più in elenco';
  if (campo === 'categoria') return (getCategorie().find(c => c.id === v) || {}).label || (Object.hasOwn(DOC_CATEGORIE, v) ? DOC_CATEGORIE[v] : regTesto(v));
  if (campo === 'allegati' && Array.isArray(v)) return v.length ? v.map(a => (a && a.nome) || 'file').join(', ') : 'nessuno';
  if (campo === 'storicoAggiornamenti' && Array.isArray(v)) return v.length ? regTesto(v[v.length - 1]?.nota) : '(vuoto)';
  if (Array.isArray(v) && v.every(x => typeof x !== 'object')) return v.length ? regTesto(v.join('; ')) : '(vuoto)';
  return regTesto(v);
}

// Quote persona per persona. Le voci registrate prima del 2026-12-26 con molti condomini hanno
// l'elenco tagliato (un testo, non più una lista): il dettaglio non si può ricostruire.
function regQuote(v) {
  const leggi = (x) => Array.isArray(x) ? x : x == null ? [] : null;
  const da = leggi(v.from), a = leggi(v.to);
  if (!da || !a) return [{ campo: 'Quote', testo: 'cambiate (il dettaglio di questa voce non è stato conservato per intero)' }];
  const mappa = (l) => new Map(l.filter(x => x && typeof x === 'object').map(x => [String(x.id), parseFloat(x.perc) || 0]));
  const prima = mappa(da), dopo = mappa(a);
  const pct = (m, id) => m.has(id) ? String(m.get(id)).replace('.', ',') + '%' : 'non presente';
  const righe = [...new Set([...prima.keys(), ...dopo.keys()])].filter(id => prima.get(id) !== dopo.get(id))
    .map(id => ({ campo: 'Quota di ' + regPersona(id), da: pct(prima, id), a: pct(dopo, id) }));
  return righe.length ? righe : [{ campo: 'Quote', testo: 'nessuna percentuale cambiata' }];
}

// Due testi lunghi che cominciano uguali: si mostrano da poco prima del punto in cui cambiano,
// altrimenti tagliati a 160 caratteri risultavano identici.
function regTestiLunghi(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || Math.max(a.length, b.length) <= 160) return [a, b];
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const da = i > 100 ? i - 40 : 0;
  return da ? ['…' + a.slice(da), '…' + b.slice(da)] : [a, b];
}

// Valori composti (tabelle millesimali, categorie, testi dei messaggi): una riga per ogni punto che cambia.
const REG_ELENCHI = ['split', 'allegati', 'storicoAggiornamenti'];
const regOggetto = v => !!v && typeof v === 'object' && !Array.isArray(v);
const regConId = v => Array.isArray(v) && v.every(x => regOggetto(x) && x.id != null);
function regParti(nome, campo, da, a) {
  const vuoto = v => v === null || v === undefined;
  const mappa = v => vuoto(v) ? {} : Array.isArray(v) ? Object.fromEntries(v.map(x => [x.id, x])) : v;
  const composto = (test) => (test(da) || test(a)) && (vuoto(da) || test(da)) && (vuoto(a) || test(a));
  const elenco = composto(v => regConId(v) && v.length > 0) || (regConId(da) && regConId(a));
  if (!REG_ELENCHI.includes(campo) && (elenco || composto(regOggetto))) {
    const x = mappa(da), y = mappa(a);
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(k => k !== 'id' && stableStringify(x[k]) !== stableStringify(y[k])).flatMap(k => {
      const voce = y[k] || x[k];
      const titolo = elenco ? String(voce.nome || voce.label || voce.titolo || k) : k === 'valori' ? '' : (REG_CAMPI[k] || k);
      const via = [nome, titolo].filter(Boolean).join(' › ');
      if (elenco && !(k in x)) return [{ campo: via, testo: 'aggiunta' }];
      if (elenco && !(k in y)) return [{ campo: via, testo: 'tolta' }];
      return regParti(via, k, x[k], y[k]);
    });
  }
  const [p, q] = regTestiLunghi(da, a);
  return [{ campo: nome, da: regValore(campo, p), a: regValore(campo, q) }];
}

// Righe di dettaglio: { campo, da, a } oppure { campo, testo }.
function regDettagli(e) {
  const righe = [];
  for (const [k, v] of Object.entries(e.changes || {})) {
    if (REG_NASCOSTI.includes(k) || !v || typeof v !== 'object') continue;
    if (k === 'split') { righe.push(...regQuote(v)); continue; }
    // parziale: il server ha conservato solo la parte cambiata di un valore lungo.
    righe.push(...regParti((REG_CAMPI[k] || k) + (v.parziale && Array.isArray(v.to) && REG_ELENCHI.includes(k) ? ' (solo ciò che cambia)' : ''), k, v.from, v.to));
  }
  if (e.type === 'record.updated' && !righe.length) righe.push({ campo: 'Dettagli tecnici', testo: 'nessun dato visibile cambiato' });
  // Aggiunte e cancellazioni non hanno un "prima e dopo": si mostrano importi e data.
  if (['record.created', 'record.deleted', 'record.purged'].includes(e.type)) {
    for (const k of ['data', 'importo', 'preventivo', 'consuntivo']) {
      if (e.riepilogo && e.riepilogo[k] != null) righe.push({ campo: REG_CAMPI[k], testo: regValore(k, e.riepilogo[k]) });
    }
  }
  return righe;
}

function registroDettagliHtml(e) {
  const righe = regDettagli(e);
  const riga = r => `<div class="reg-riga"><strong>${esc(r.campo)}</strong>: ${r.testo != null ? esc(r.testo) : esc(r.da) + ' → ' + esc(r.a)}</div>`;
  const MAX = 8;
  return righe.slice(0, MAX).map(riga).join('')
    + (righe.length > MAX ? `<details><summary>Altre ${righe.length - MAX} modifiche</summary>${righe.slice(MAX).map(riga).join('')}</details>` : '');
}

function regCorrisponde(e, tipo, chi) {
  if (chi && regAutoreUid(e) !== chi) return false;
  if (!tipo) return true;
  const diRuolo = String(e.type || '').startsWith('role.');
  if (tipo === 'ruoli') return diRuolo;
  if (diRuolo) return false;
  return e.collection === tipo || (tipo === 'members' && ['contatti', 'riservati'].includes(e.collection));
}
function regFiltrate() { return _reg.voci.filter(e => regCorrisponde(e, _reg.tipo, _reg.chi)); }

// Legge dal server finché ci sono abbastanza voci da mostrare con i filtri scelti. Tipo e persona si
// filtrano qui (basta un solo indice), il periodo sul server.
async function regCarica() {
  const fb = window._fb;
  const r = _reg;
  if (!fb || r.carico || r.finito || !canUserAdmin(state.user)) return;
  r.carico = true; r.errore = '';
  const giro = r.giro;
  const attuale = () => _reg === r && r.giro === giro; // filtri, persona o condominio cambiati nel frattempo
  try {
    for (let i = 0; i < REG_MAX_BLOCCHI && !r.finito && (i === 0 || regFiltrate().length < r.mostrate); i++) {
      const vincoli = [fb.where('buildingId', '==', String(state.edificioAttivo))];
      if (r.dal) vincoli.push(fb.where('at', '>=', new Date(r.dal + 'T00:00:00')));
      if (r.al) { const g = new Date(r.al + 'T00:00:00'); g.setDate(g.getDate() + 1); vincoli.push(fb.where('at', '<', g)); }
      vincoli.push(fb.orderBy('at', 'desc'));
      if (r.cursore) vincoli.push(fb.startAfter(r.cursore));
      vincoli.push(fb.limit(REG_BLOCCO));
      const docs = (await fb.getDocs(fb.query(fb.collection(fb.db, 'auditEvents'), ...vincoli))).docs;
      if (!attuale()) return;
      r.voci.push(...docs.map(d => d.data()));
      if (docs.length) r.cursore = docs[docs.length - 1];
      if (docs.length < REG_BLOCCO) r.finito = true;
    }
  } catch (e) {
    if (!attuale()) return;
    r.errore = e.code === 'permission-denied' ? 'Non hai il permesso di leggere il registro. Se sei appena diventato amministratore, esci e rientra.'
      : 'Il registro non si è caricato. Controlla la connessione e riprova.';
  }
  r.carico = false;
  if (state.page === 'registro') setState({});
}

// Il periodo cambia ciò che si chiede al server: si riparte da capo, tenendo gli altri filtri.
function regRicomincia() {
  Object.assign(_reg, { voci: [], cursore: null, finito: false, carico: false, errore: '', mostrate: REG_PAGINA, giro: _reg.giro + 1 });
  setState({});
}

function renderRegistro() {
  if (_reg.chiave !== regChiave()) _reg = regVuoto(regChiave());
  const r = _reg;
  const trovate = regFiltrate();
  const inVista = trovate.slice(0, r.mostrate);
  const autori = new Map();
  getCondominiEdificio().forEach(c => { if (c.uid) autori.set(c.uid, regChi(c.uid)); });
  r.voci.forEach(e => { const u = regAutoreUid(e); if (u) autori.set(u, regAutore(e)); });
  if (r.chi && !autori.has(r.chi)) autori.set(r.chi, regChi(r.chi));
  const opz = (v, t, sel) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(t)}</option>`;
  const conFiltri = r.tipo || r.chi || r.dal || r.al;
  const altre = trovate.length > r.mostrate;
  const iniziale = !r.voci.length && !r.finito && !r.errore;
  return `
  <div>
    <div class="page-header">
      <div><div class="page-title">Registro modifiche ${btnGuida()}</div><div class="page-sub">Chi ha aggiunto, modificato o cancellato cosa in ${esc(getEdificio().nome)}</div></div>
      <button class="btn btn-secondary" id="reg-aggiorna" ${r.carico ? 'disabled' : ''}>↻ Aggiorna</button>
    </div>
    <div class="card reg-filtri">
      <div class="field"><label>Che cosa</label><select id="reg-tipo">${opz('', 'Tutto', r.tipo)}${REG_TIPI.map(([v, t]) => opz(v, t, r.tipo)).join('')}</select></div>
      <div class="field"><label>Chi</label><select id="reg-chi">${opz('', 'Tutti', r.chi)}${[...autori].sort((a, b) => a[1].localeCompare(b[1], 'it')).map(([v, t]) => opz(v, t, r.chi)).join('')}</select></div>
      <div class="field"><label>Dal</label><input type="date" id="reg-dal" value="${esc(r.dal)}"></div>
      <div class="field"><label>Al</label><input type="date" id="reg-al" value="${esc(r.al)}"></div>
      ${conFiltri ? '<button class="btn btn-secondary btn-sm" id="reg-reset">✕ Reset</button>' : ''}
    </div>
    ${r.errore ? `<div class="alert alert-danger" role="alert">${esc(r.errore)}</div>` : ''}
    ${iniziale ? '<div class="empty" role="status"><p>Caricamento…</p></div>' : ''}
    ${inVista.length ? `<ul class="card reg-lista" aria-label="Modifiche, dalla più recente">${inVista.map(e => `
      <li><div class="reg-quando">${esc(opsWhen(e.at))}</div>
        <div class="reg-testo"><div><strong>${esc(regAutore(e))}</strong> ${esc(regFrase(e))}</div>${registroDettagliHtml(e)}</div></li>`).join('')}</ul>` : ''}
    ${!inVista.length && !iniziale && !r.errore && r.finito ? `<div class="empty"><p>${conFiltri ? 'Nessuna modifica con questi filtri.' : 'Nessuna modifica registrata.'}</p></div>` : ''}
    ${!iniziale && !r.errore && !altre && !r.finito && !r.carico ? `<p class="hint">Cercato fino al ${esc(opsWhen(r.voci[r.voci.length - 1]?.at))}: ci sono voci più vecchie.</p>` : ''}
    ${altre || (!r.finito && !iniziale) || r.errore ? `<button class="btn btn-secondary" id="reg-altre" ${r.carico ? 'disabled' : ''}>${r.carico ? 'Caricamento…' : r.errore ? 'Riprova' : altre ? 'Mostra altre' : 'Cerca più indietro'}</button>` : ''}
  </div>`;
}

function bindAzioniRegistro() {
  if (state.page !== 'registro' || !canUserAdmin(state.user)) return;
  const su = (id, evento, fn) => { const el = document.getElementById(id); if (el) el[evento] = () => fn(el); };
  // Se i filtri lasciano pochi risultati si leggono altre voci; l'errore si riprova solo a mano.
  const completa = () => { if (!_reg.finito && !_reg.carico && regFiltrate().length < _reg.mostrate) regCarica(); };
  const cambia = (campo) => (el) => { _reg[campo] = el.value; _reg.mostrate = REG_PAGINA; completa(); setState({}); };
  su('reg-tipo', 'onchange', cambia('tipo'));
  su('reg-chi', 'onchange', cambia('chi'));
  su('reg-dal', 'onchange', (el) => { _reg.dal = el.value; regRicomincia(); });
  su('reg-al', 'onchange', (el) => { _reg.al = el.value; regRicomincia(); });
  su('reg-reset', 'onclick', () => { Object.assign(_reg, { tipo: '', chi: '', dal: '', al: '' }); regRicomincia(); });
  su('reg-aggiorna', 'onclick', () => regRicomincia());
  su('reg-altre', 'onclick', () => {
    if (!_reg.errore && regFiltrate().length >= _reg.mostrate) _reg.mostrate += REG_PAGINA;
    if (!_reg.finito && regFiltrate().length < _reg.mostrate) regCarica();
    setState({});
  });
  if (!_reg.voci.length && !_reg.finito && !_reg.carico && !_reg.errore) regCarica(); // prima apertura
}
