// Stato del servizio (superAdmin): segnalazione errori, esito backup, registro modifiche.
// Script classico: condivide le variabili globali con gli altri file di js/ (ordine in index.html).

// ═══════════════════════════════════════════════════════════════
// STATO DEL SERVIZIO (fase 3 QA)
// ═══════════════════════════════════════════════════════════════
// Segnalazione errori: gli errori JavaScript non gestiti e i salvataggi
// rifiutati vengono registrati in clientErrors (le rules permettono solo di
// aggiungere segnalazioni a proprio nome, con campi limitati; le legge il
// superAdmin in Impostazioni). Al massimo 5 per caricamento della pagina e
// mai due volte lo stesso messaggio. Non deve MAI generare a sua volta errori.
const _errReport = { n: 0, seen: new Set() };

function reportClientError(message, stack) {
  try {
    const fb = window._fb;
    const uid = fb?.auth?.currentUser?.uid;
    if (!fb || !uid || !state.user) return;
    const msg = String(message || 'Errore sconosciuto').slice(0, 500);
    if (_errReport.n >= 5 || _errReport.seen.has(msg)) return;
    _errReport.n++; _errReport.seen.add(msg);
    const ruolo = getRuolo(state.user);
    const payload = {
      message: msg, stack: String(stack || '').slice(0, 2000), page: String(state.page || '').slice(0, 40),
      uid, role: ruolo, buildingId: isSuperAdmin(state.user) ? null : String(state.user.edificioId ?? ''),
      ua: String(navigator.userAgent || '').slice(0, 200), at: fb.serverTimestamp(),
    };
    // Posto del giorno, da 0 a 29 (al massimo 30 segnalazioni al giorno per account): se è già preso la regola
    // rifiuta e la segnalazione si perde, che va bene.
    fb.setDoc(fb.doc(fb.db, 'clientErrors', uid + '_' + Math.floor(Date.now() / 86400000) + '_' + Math.floor(Math.random() * 30)), payload).catch(() => {});
  } catch (e) { /* la segnalazione non deve mai rompere l'app */ }
}

window.addEventListener('error', (e) => reportClientError(e.message, e.error?.stack));

window.addEventListener('unhandledrejection', (e) => reportClientError('Promise: ' + (e.reason?.message || e.reason), e.reason?.stack));

// Dati del pannello, caricati solo su richiesta del superAdmin.
const ops = { backup: undefined, file: undefined, avvisi: undefined, audit: null, errors: null, orfani: null, loading: '', auditFilter: 'all' };

async function opsLoad(what) {
  const fb = window._fb;
  if (!fb || !isSuperAdmin(state.user)) return;
  ops.loading = what; setState({});
  try {
    if (what === 'backup') {
      const s = await fb.getDoc(fb.doc(fb.db, 'appSettings', 'backupStatus'));
      ops.backup = s.exists() ? s.data() : null;
      const f = await fb.getDoc(fb.doc(fb.db, 'appSettings', 'fileBackupStatus'));
      ops.file = f.exists() ? f.data() : null;
    } else if (what === 'avvisi') {
      const s = await fb.getDoc(fb.doc(fb.db, 'appSettings', 'controlloServizio'));
      ops.avvisi = s.exists() ? s.data() : null;
    } else if (what === 'audit') {
      const q = fb.query(fb.collection(fb.db, 'auditEvents'), fb.orderBy('at', 'desc'), fb.limit(200));
      ops.audit = (await fb.getDocs(q)).docs.map(d => d.data());
    } else if (what === 'errors') {
      const q = fb.query(fb.collection(fb.db, 'clientErrors'), fb.orderBy('at', 'desc'), fb.limit(100));
      ops.errors = (await fb.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() }));
    } else if (what === 'orfani') {
      ops.orfani = await cercaFileOrfani(state.edificioAttivo); // pulizia.js
    }
  } catch (e) {
    avvisa('Caricamento non riuscito: ' + (e.message || e));
  }
  ops.loading = ''; setState({});
}

// Controllo subito ed email di prova al Super Admin (functions/controllo.js).
async function opsProvaAvvisi() {
  const fb = window._fb;
  if (!fb || !isSuperAdmin(state.user)) return;
  ops.loading = 'prova'; setState({});
  try {
    const r = (await fb.httpsCallable(fb.functionsInstance, 'provaAvvisi')({})).data || {};
    const esito = r.email === 'inviata' || r.email === 'simulata'
      ? `✅ Email di prova inviata a ${r.destinatari} ${r.destinatari === 1 ? 'indirizzo' : 'indirizzi'}.`
      : r.email === 'nessun destinatario' ? '⚠️ Nessun indirizzo a cui scrivere: manca l\'email del Super Admin.'
      : r.email === 'errore' && r.errore ? '⚠️ Email di prova non partita: ' + r.errore
      : '⚠️ Email di prova non partita. Controlla la casella notifichecondominio@ e la password per le app.';
    avvisa(esito + (r.problemi?.length ? ' Problemi trovati: ' + r.problemi.join('; ') + '.' : ' Nessun problema trovato.') + (r.simulata ? ' (Ambiente di prova: nessuna email reale.)' : ''));
    await opsLoad('avvisi');
  } catch (e) {
    avvisa('Prova non riuscita: ' + (e.message || e));
  }
  ops.loading = ''; setState({});
}

async function opsClearErrors() {
  const fb = window._fb;
  if (!ops.errors?.length || !await chiedi('Cancellare le ' + ops.errors.length + ' segnalazioni mostrate?')) return;
  try {
    for (let i = 0; i < ops.errors.length; i += 400) {
      const batch = fb.writeBatch(fb.db);
      ops.errors.slice(i, i + 400).forEach(e => batch.delete(fb.doc(fb.db, 'clientErrors', e.id)));
      await batch.commit();
    }
    ops.errors = [];
  } catch (e) { avvisa('Cancellazione non riuscita: ' + (e.message || e)); }
  setState({});
}

function opsWhen(ts) {
  const d = ts?.toDate ? ts.toDate() : (ts ? new Date(ts) : null);
  if (!d || isNaN(d)) return '—';
  return d.toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function opsWho(uid) {
  if (!uid) return '—';
  if (uid === state.user?.uid && isSuperAdmin(state.user)) return 'Super Admin';
  const c = state.condomini.find(x => x.uid === uid);
  return c ? c.nome : (uid === 'whoami-auto' ? 'Sistema (primo accesso)' : 'Utente ' + String(uid).slice(0, 6) + '…');
}

const OPS_COLL = { expenses: 'Spesa', payments: 'Versamento', suppliers: 'Fornitore', members: 'Condomino', contatti: 'Contatti del condomino', riservati: 'Nota riservata del condomino',
  notices: 'Avviso', minutes: 'Verbale', works: 'Lavoro', resolutions: 'Delibera', deadlines: 'Scadenza', documents: 'Documento', impostazioni: 'Impostazioni', buildings: 'Scheda del condominio', appdata: 'Configurazione' };

const OPS_TYPE = { 'record.created': 'Creato', 'record.updated': 'Modificato', 'record.deleted': 'Cancellato',
  'record.restored': 'Ripristinato', 'record.purged': 'Eliminato definitivamente', 'role.assigned': 'Ruolo assegnato',
  'role.nominated': 'Nomina', 'role.reduced': 'Permessi ridotti', 'role.revoked': 'Permessi tolti',
  'backup.restored': 'Ripristino da backup' };

// Ruoli in parole, per le nomine e i permessi tolti.
const OPS_RUOLO = { adminEdificio: 'amministratore del condominio', editor: 'con permesso di modifica', member: 'in sola lettura', superAdmin: 'Super Admin' };

function opsVal(v) {
  const s = v == null ? '—' : (typeof v === 'string' ? v : JSON.stringify(v));
  return s.length > 60 ? s.slice(0, 57) + '…' : (s === '' ? '(vuoto)' : s);
}

// Copia esterna del backup su Google Drive (functions/drive.js).
function opsDriveHtml(d) {
  if (!d) return `<p class="hint" style="margin-top:.5rem">Copia su Google Drive: nessun esito ancora (compare dopo il prossimo backup notturno).</p>`;
  if (d.ok) return `<div class="alert alert-success" style="font-size:13px;margin-top:.5rem">✅ Copia su Google Drive: <code>${esc(d.file)}</code>, ${esc(d.sizeKB)} KB, nella cartella "Backup Condominio" di notifichecondominio@. Restano gli ultimi 14 giorni, uno al mese per un anno e uno all'anno.</div>`
    + (d.nonRimossi > 0 ? `<div class="alert alert-warning" style="font-size:13px;margin-top:.5rem">⚠️ ${esc(d.nonRimossi)} ${d.nonRimossi === 1 ? 'copia vecchia non cancellata' : 'copie vecchie non cancellate'} dal Drive: il motivo è nei log di Cloud Functions.</div>` : '');
  if (d.configurata === false) return `<div class="alert alert-warning" style="font-size:13px;margin-top:.5rem">⚠️ Copia su Google Drive non attiva: manca l'autorizzazione del Drive.</div>`;
  return `<div class="alert alert-danger" style="font-size:13px;margin-top:.5rem">⚠️ Copia su Google Drive NON riuscita: ${esc(d.error)}</div>`;
}

// Copia dei file caricati, sullo stesso Drive (functions/drive-file.js).
function opsFileHtml(f) {
  const riga = (tipo, testo) => `<div class="alert alert-${tipo}" style="font-size:13px;margin-top:.5rem">${testo}</div>`;
  if (!f) return `<p class="hint" style="margin-top:.5rem">Copia dei file allegati: nessun esito ancora (parte ogni notte alle 3:20).</p>`;
  if (f.configurata === false) return riga('warning', '⚠️ Copia dei file allegati non attiva: manca l\'autorizzazione del Drive.');
  const q = (n, uno, molti) => `${esc(n)} ${n === 1 ? uno : molti}`;
  if (!f.ok) return riga('danger', `⚠️ Copia dei file allegati NON riuscita (${esc(opsWhen(f.at))}): ${f.errori ? q(f.errori, 'operazione non riuscita', 'operazioni non riuscite') + ', ' + q(f.copiati, 'file copiato', 'file copiati') + '. ' : ''}${esc(f.error)}`);
  return riga('success', `✅ Copia dei file allegati: <strong>${esc(opsWhen(f.at))}</strong> — ${q(f.totale, 'file nell\'app', 'file nell\'app')} (${esc(f.totaleMB)} MB), ${q(f.copiati, 'nuovo copiato', 'nuovi copiati')}, nella cartella "File Condominio" di notifichecondominio@.`
      + (f.inAttesa ? ` Di ${q(f.inAttesa, 'file cancellato', 'file cancellati')} dall'app la copia resta 90 giorni.` : '') + (f.liberoMB != null ? ` Spazio libero sul Drive: ${esc((f.liberoMB / 1024).toLocaleString('it-IT', { maximumFractionDigits: 1 }))} GB.` : ''))
    + (f.rimasti ? riga('warning', `⏳ ${q(f.rimasti, 'file ancora da copiare', 'file ancora da copiare')}: continua la prossima notte${f.nottiIncomplete > 1 ? ` (non finisce da ${esc(f.nottiIncomplete)} notti)` : ''}.`) : '');
}

function renderOpsSection() {
  if (!isSuperAdmin(state.user)) return '';
  const btn = (what, label) => `<button class="btn btn-secondary btn-sm" data-ops-load="${what}" ${ops.loading ? 'disabled' : ''}>${ops.loading === what ? 'Caricamento…' : label}</button>`;
  const edNome = (id) => esc((state.edifici.find(e => String(e.id) === String(id)) || {}).nome || (id ? 'Edificio ' + id : '—'));

  // Backup
  const b = ops.backup;
  const backupHtml = b === undefined ? `<p class="hint">Mostra l'esito dell'ultimo backup automatico notturno.</p>`
    : b === null ? `<div class="alert alert-warning" style="font-size:13px">Nessun backup automatico eseguito finora (il primo parte alle 3 di notte).</div>`
    : b.ok ? `<div class="alert alert-success" style="font-size:13px">✅ Ultimo backup: <strong>${esc(opsWhen(b.at))}</strong> — ${esc(b.docs)} documenti, ${esc(b.sizeKB)} KB${b.secondi ? `, fatto in ${esc(Number(b.secondi).toLocaleString('it-IT'))} secondi` : ''} (<code>${esc(b.file)}</code>). Si conservano 30 giorni di copie.</div>${opsDriveHtml(b.drive)}`
    : `<div class="alert alert-danger" style="font-size:13px">⚠️ Ultimo backup NON riuscito (${esc(opsWhen(b.at))}): ${esc(b.error)}</div>`;
  const fileHtml = b === undefined ? '' : opsFileHtml(ops.file);

  // Avvisi automatici
  const a = ops.avvisi;
  const EMAIL_AVVISI = { 'inviata': 'email inviata', 'simulata': 'email simulata (ambiente di prova)', 'già inviata oggi': 'email già inviata oggi', 'già in invio': 'email in invio da un altro controllo',
    'nessun destinatario': 'nessun indirizzo a cui scrivere', 'errore': 'email NON partita' };
  const avvisiHtml = `<p class="hint">Ogni mattina alle 7:30 un controllo verifica il backup notturno, la copia dei file, gli errori dell'app e le email ai condomini non partite. Se trova un problema ti scrive, al massimo una volta al giorno. Ricevi un'email anche quando qualcuno diventa amministratore di un condominio o smette di esserlo. Ogni domenica alle 16:00 ricevi anche il controllo di librerie e patch di sicurezza.</p>`
    + (a === undefined ? '' : a === null ? `<div class="alert alert-warning" style="font-size:13px">Nessun controllo eseguito finora (il primo parte domattina alle 7:30).</div>`
    : a.ok ? `<div class="alert alert-success" style="font-size:13px">✅ Ultimo controllo${a.prova ? ' (prova)' : ''}: <strong>${esc(opsWhen(a.at))}</strong> — nessun problema${EMAIL_AVVISI[a.email] ? ', ' + esc(EMAIL_AVVISI[a.email]) : ''}.</div>`
    : `<div class="alert alert-${a.email === 'errore' ? 'danger' : 'warning'}" style="font-size:13px">⚠️ Ultimo controllo${a.prova ? ' (prova)' : ''}: <strong>${esc(opsWhen(a.at))}</strong> — ${esc((a.problemi || []).join('; '))}${EMAIL_AVVISI[a.email] ? ' · ' + esc(EMAIL_AVVISI[a.email]) : ''}.</div>`);
  const provaBtn = `<button class="btn btn-secondary btn-sm" id="ops-prova-avvisi" ${ops.loading ? 'disabled' : ''}>${ops.loading === 'prova' ? 'Invio…' : '📧 Invia email di prova'}</button>`;

  // Registro modifiche
  let auditHtml = `<p class="hint">Chi ha creato, modificato o cancellato cosa, con i valori prima e dopo. Ultime 200 operazioni.</p>`;
  if (ops.audit) {
    const rows = ops.audit.filter(e => ops.auditFilter === 'all' || String(e.buildingId) === ops.auditFilter);
    auditHtml = `
      <div style="display:flex;gap:.5rem;align-items:center;margin-bottom:.5rem;flex-wrap:wrap">
        <select id="ops-audit-filter" aria-label="Filtra per condominio">
          <option value="all">Tutti i condomini</option>
          ${state.edifici.map(e => `<option value="${esc(e.id)}" ${String(e.id) === ops.auditFilter ? 'selected' : ''}>${esc(e.nome)}</option>`).join('')}
        </select>
        <span class="hint">${rows.length} operazioni</span>
      </div>
      <div class="ops-table-wrap" tabindex="0" role="region" aria-label="Registro modifiche"><table>
        <thead><tr><th>Quando</th><th>Condominio</th><th>Azione</th><th>Cosa</th><th>Chi</th><th>Dettagli</th></tr></thead>
        <tbody>${rows.length ? rows.map(e => {
          const changes = registroDettagliHtml(e); // stesse parole della pagina dell'amministratore (registro.js)
          const cosa = e.type === 'role.assigned' ? `${esc(e.role)} a ${esc(opsWho(e.targetUid))}`
            : e.type === 'role.nominated' ? `«${esc(opsVal(e.titolo))}» nominato ${esc(OPS_RUOLO[e.role] || e.role)} da ${esc(opsWho(e.actorUid))}`
            : e.type === 'role.reduced' || e.type === 'role.revoked' ? `${esc(opsWho(e.targetUid))}: da ${esc(OPS_RUOLO[e.previousRole] || e.previousRole)} a ${e.role ? esc(OPS_RUOLO[e.role] || e.role) : 'nessun accesso'}`
            : e.type === 'backup.restored' ? `${esc(e.docs)} documenti da ${esc(e.file)}`
            : e.collection === 'appdata' ? `Configurazione «${esc(REG_CONFIG[e.recordId] || e.recordId)}»`
            : `${esc(OPS_COLL[e.collection] || e.collection || '')} ${e.titolo ? '«' + esc(opsVal(e.titolo)) + '»' : ''}`;
          return `<tr><td style="white-space:nowrap">${esc(opsWhen(e.at))}</td><td>${edNome(e.buildingId)}</td>
            <td>${esc(OPS_TYPE[e.type] || e.type)}</td><td>${cosa}</td><td>${esc(e.gestore ? 'Super Admin' : opsWho(e.actorUid))}</td>
            <td style="font-size:12px">${changes || '—'}</td></tr>`;
        }).join('') : '<tr><td colspan="6" style="text-align:center;color:var(--text2)">Nessuna operazione.</td></tr>'}</tbody>
      </table></div>`;
  }

  // Errori segnalati
  let errHtml = `<p class="hint">Errori incontrati dagli utenti nell'app (ultimi 30 giorni). Utili per scoprire problemi prima che vengano segnalati.</p>`;
  if (ops.errors) {
    errHtml = ops.errors.length === 0 ? `<div class="alert alert-success" style="font-size:13px">✅ Nessun errore segnalato.</div>` : `
      <div class="ops-table-wrap" tabindex="0" role="region" aria-label="Errori segnalati"><table>
        <thead><tr><th>Quando</th><th>Chi</th><th>Pagina</th><th>Errore</th></tr></thead>
        <tbody>${ops.errors.map(e => `<tr><td style="white-space:nowrap">${esc(opsWhen(e.at))}</td><td>${esc(opsWho(e.uid))}</td>
          <td>${esc(e.page)}</td><td style="font-size:12px"><div>${esc(e.message)}</div>${e.stack ? `<details><summary style="cursor:pointer;color:var(--accent)">Dettagli tecnici</summary><pre style="white-space:pre-wrap;font-size:11px">${esc(e.stack)}</pre><div style="color:var(--text2)">${esc(e.ua)}</div></details>` : ''}</td></tr>`).join('')}</tbody>
      </table></div>
      <button class="btn btn-secondary btn-sm" id="ops-clear-errors" style="margin-top:.5rem">🧹 Cancella le segnalazioni mostrate</button>`;
  }

  return `
    <div class="section-divider"><h3>🩺 Stato del servizio</h3></div>
    <div class="card" style="margin-bottom:1rem"><div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap;margin-bottom:.5rem"><h4 style="margin:0">💾 Backup automatico</h4>${btn('backup', ops.backup === undefined ? 'Mostra esito' : 'Aggiorna')}</div>${backupHtml}${fileHtml}</div>
    <div class="card" style="margin-bottom:1rem"><div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap;margin-bottom:.5rem"><h4 style="margin:0">🔔 Avvisi automatici</h4><div style="display:flex;gap:.5rem;flex-wrap:wrap">${provaBtn}${btn('avvisi', ops.avvisi === undefined ? 'Mostra esito' : 'Aggiorna')}</div></div>${avvisiHtml}</div>
    <div class="card" style="margin-bottom:1rem"><div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap;margin-bottom:.5rem"><h4 style="margin:0">📜 Registro modifiche</h4>${btn('audit', ops.audit ? 'Aggiorna' : 'Mostra registro')}</div>${auditHtml}</div>
    <div class="card" style="margin-bottom:1.5rem"><div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap;margin-bottom:.5rem"><h4 style="margin:0">🧹 File senza scheda</h4>${btn('orfani', ops.orfani ? 'Cerca di nuovo' : 'Cerca')}</div>${renderFileOrfani(ops.orfani)}</div>
    <div class="card" style="margin-bottom:1.5rem"><div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap;margin-bottom:.5rem"><h4 style="margin:0">🐞 Errori segnalati</h4>${btn('errors', ops.errors ? 'Aggiorna' : 'Mostra errori')}</div>${errHtml}</div>`;
}

function bindOpsSection() {
  document.querySelectorAll('[data-ops-load]').forEach(b => { b.onclick = () => opsLoad(b.dataset.opsLoad); });
  const f = document.getElementById('ops-audit-filter');
  if (f) f.onchange = () => { ops.auditFilter = f.value; setState({}); };
  const c = document.getElementById('ops-clear-errors');
  if (c) c.onclick = opsClearErrors;
  const p = document.getElementById('ops-prova-avvisi');
  if (p) p.onclick = opsProvaAvvisi;
  bindFileOrfani();
}
