// Controllo settimanale di librerie, patch di sicurezza e versioni, con resoconto per email al Super Admin.
//
// Ogni domenica alle 16:00 (ora italiana) confronta ciò che è pubblicato con le fonti pubbliche:
//   - osv.dev: vulnerabilità note delle librerie (funzioni e pagina pubblicate);
//   - registry.npmjs.org: ultima versione delle librerie usate direttamente;
//   - endoflife.date: fine del supporto di Node, su cui girano le funzioni;
//   - il sito pubblicato: versioni delle librerie della pagina.
// Non legge il repository, che può diventare privato: gli strumenti di prova li segue già Dependabot su GitHub.
// Alle fonti si chiede solo di nomi e versioni di librerie pubbliche: nessun dato del condominio.
// Non aggiorna e non pubblica nulla. L'email parte SEMPRE, anche se è tutto a posto: così una domenica senza
// email vuol dire che il controllo non è partito. Una fonte che non risponde finisce fra le cose "non
// verificate", mai fra quelle a posto. I dettagli stanno solo nell'email: il repository è pubblico, e in
// appSettings/controlloTecnologia e nei log vanno solo i numeri.
const fs = require('fs');
const path = require('path');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { posta } = require('./notifiche');
const { interni, NON_CONCLUSO } = require('./controllo');

const { GMAIL_APP_PASSWORD, EMULATORE, spedisci, pagina, escHtml, unaRiga, dataTraGiorni } = posta;
const SITO = 'https://neridarimini20.it/';
const GIORNO = 86400000;
const PREAVVISO_GIORNI = 180; // fine del supporto: avvisa da sei mesi prima
const MAX_DETTAGLI = 40;
const LIMITE_MS = 180000; // tempo per tutte le fonti insieme: la funzione ne ha 300 s, il resto serve all'email
const GRAVITA = { CRITICAL: ['critica', 4], HIGH: ['alta', 3], MODERATE: ['media', 2], LOW: ['bassa', 1] };

async function scarica(url, opz = {}) {
  const r = await fetch(url, { ...opz, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${new URL(url).host} ha risposto ${r.status}`);
  return r.text();
}

const parti = (v) => String(v).split('-')[0].split('.').map((x) => parseInt(x, 10) || 0);
function confronta(a, b) {
  const x = parti(a), y = parti(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

// Librerie installate secondo un package-lock (formato 2 o 3): [{ nome, versione }], senza doppioni.
function daLock(testo) {
  const pacchetti = JSON.parse(testo).packages;
  if (!pacchetti || typeof pacchetti !== 'object') throw new Error('package-lock non riconosciuto');
  const viste = new Map();
  for (const [dove, p] of Object.entries(pacchetti)) {
    if (!dove || !p.version || p.link) continue;
    const nome = p.name || dove.slice(dove.lastIndexOf('node_modules/') + 13);
    viste.set(nome + '@' + p.version, { nome, versione: p.version });
  }
  return [...viste.values()];
}
// Librerie dichiarate direttamente, con la versione installata.
function dirette(testo) {
  const pacchetti = JSON.parse(testo).packages;
  return Object.keys(pacchetti[''].dependencies || {}).map((nome) => ({ nome, versione: pacchetti['node_modules/' + nome]?.version })).filter((l) => l.versione);
}
// Librerie della pagina: SDK di Firebase (js/firebase.js) e file di js/vendor/ (js/sezioni/rendiconto.js).
function dallaPagina(firebaseJs, rendicontoJs) {
  const sdk = /firebasejs\/(\d+\.\d+\.\d+)\//.exec(firebaseJs);
  const vendor = [...rendicontoJs.matchAll(/js\/vendor\/([a-z-]+?)-(\d+\.\d+\.\d+)(?:\.umd)?(?:\.min)?\.js/g)].map((m) => ({ nome: m[1], versione: m[2] }));
  if (!sdk || !vendor.length) throw new Error('versioni della pagina non riconosciute');
  const viste = new Map([{ nome: 'firebase', versione: sdk[1] }, ...vendor].map((l) => [l.nome, l]));
  return [...viste.values()];
}

// ─── Fonti ─────────────────────────────────────────────────────────
async function vulnerabilita(librerie, prendi) {
  const trovate = [];
  for (let i = 0; i < librerie.length; i += 500) {
    const blocco = librerie.slice(i, i + 500);
    const r = JSON.parse(await prendi('https://api.osv.dev/v1/querybatch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queries: blocco.map((l) => ({ package: { name: l.nome, ecosystem: 'npm' }, version: l.versione })) }) }));
    if (!Array.isArray(r.results) || r.results.length !== blocco.length) throw new Error('osv.dev: risposta non riconosciuta');
    r.results.forEach((x, k) => (x.vulns || []).forEach((v) => trovate.push({ ...blocco[k], id: v.id })));
  }
  const dettagli = new Map();
  for (const id of [...new Set(trovate.map((t) => t.id))].slice(0, MAX_DETTAGLI)) {
    // Dettaglio non disponibile: la vulnerabilità resta segnalata, con gravità da verificare.
    try { dettagli.set(id, JSON.parse(await prendi('https://api.osv.dev/v1/vulns/' + encodeURIComponent(id)))); } catch (e) { console.warn('controlloTecnologia dettaglio', e.message); }
  }
  return trovate.filter((t) => !dettagli.get(t.id)?.withdrawn).map((t) => {
    const d = dettagli.get(t.id) || {};
    const corrette = (d.affected || []).filter((a) => a.package?.name === t.nome).flatMap((a) => a.ranges || []).flatMap((x) => x.events || [])
      .map((e) => e.fixed).filter((f) => f && confronta(f, t.versione) > 0).sort(confronta);
    const [gravita, peso] = GRAVITA[d.database_specific?.severity] || ['da verificare', 2.5];
    return { ...t, gravita, peso, sintesi: unaRiga(d.summary || 'dettagli non disponibili', 160), corretta: corrette[0] || null };
  }).sort((a, b) => b.peso - a.peso);
}

async function versioniNuove(librerie, prendi) {
  const esiti = await Promise.all(librerie.map(async (l) => {
    const ultima = JSON.parse(await prendi(`https://registry.npmjs.org/${l.nome.replace('/', '%2F')}/latest`)).version;
    if (!ultima) throw new Error('npm: risposta non riconosciuta');
    return { ...l, ultima };
  }));
  return esiti.filter((l) => confronta(l.ultima, l.versione) > 0).map((l) => ({ ...l, grande: parti(l.ultima)[0] > parti(l.versione)[0] }));
}

async function supportoNode(node, ora, prendi) {
  const ciclo = String(parti(node.replace(/^v/, ''))[0]);
  const c = JSON.parse(await prendi('https://endoflife.date/api/nodejs.json')).find((x) => String(x.cycle) === ciclo);
  if (!c) throw new Error('endoflife.date: versione di Node non trovata');
  if (c.eol === false) return null;
  const giorni = c.eol === true ? 0 : Math.ceil((Date.parse(c.eol) - ora) / GIORNO);
  if (Number.isNaN(giorni)) throw new Error('endoflife.date: data non riconosciuta');
  return giorni > PREAVVISO_GIORNI ? null : { ciclo, giorni, fine: typeof c.eol === 'string' ? c.eol.split('-').reverse().join('/') : '' };
}

// ─── Esame ─────────────────────────────────────────────────────────
// Ritorna { daFare, daPianificare, minori, nonVerificati }: elenchi di frasi pronte per l'email.
// Fonti lente: passato limiteMs le richieste che restano falliscono subito e finiscono fra i "non verificati".
// Prima ognuna aveva il suo tempo ma non c'era un totale, e la funzione poteva chiudersi senza spedire l'email.
function entroIlTempo(prendi, limiteMs) {
  const fine = Date.now() + limiteMs;
  return async (...a) => {
    const resta = fine - Date.now();
    if (resta <= 0) throw new Error('tempo esaurito');
    let t;
    const scaduto = new Promise((_, ko) => { t = setTimeout(() => ko(new Error('tempo esaurito')), resta); });
    try { return await Promise.race([prendi(...a), scaduto]); } finally { clearTimeout(t); }
  };
}

async function esamina({ prendi: fonte = scarica, ora = Date.now(), node = process.version, lockPubblicato, limiteMs = LIMITE_MS } = {}) {
  const prendi = entroIlTempo(fonte, limiteMs);
  const daFare = [], daPianificare = [], minori = [], nonVerificati = [];
  const prova = async (nome, f) => {
    try { return await f(); } catch (e) {
      console.warn('controlloTecnologia', nome, unaRiga(e.message || String(e), 200));
      nonVerificati.push(`${nome}: ${unaRiga(e.message || String(e), 160)}`);
      return null;
    }
  };
  const lockQui = await prova('Librerie delle funzioni pubblicate', () => lockPubblicato || fs.readFileSync(path.join(__dirname, 'package-lock.json'), 'utf8'));
  const paginaLib = await prova('Librerie della pagina', async () => dallaPagina(...await Promise.all([prendi(SITO + 'js/firebase.js'), prendi(SITO + 'js/sezioni/rendiconto.js')])));

  const gruppi = [
    ['nelle funzioni', lockQui && (() => daLock(lockQui))],
    ['nella pagina', paginaLib && (() => paginaLib)],
  ];
  for (const [dove, elenco] of gruppi) {
    if (!elenco) continue;
    const v = await prova(`Vulnerabilità ${dove}`, () => vulnerabilita(elenco(), prendi));
    for (const x of v || []) {
      daFare.push(`${x.nome} ${x.versione} ${dove}: vulnerabilità ${x.gravita} (${x.id}). ${x.sintesi}. ${x.corretta ? `Corretta dalla ${x.corretta}.` : 'Correzione non indicata.'}`);
    }
  }

  const n = await prova('Fine del supporto di Node', () => supportoNode(node, ora, prendi));
  if (n) (n.giorni <= 60 ? daFare : daPianificare).push(n.giorni > 0
    ? `Node ${n.ciclo}, su cui girano le funzioni, non riceverà più correzioni dal ${n.fine} (fra ${n.giorni} giorni): va preparato il passaggio alla versione successiva.`
    : `Node ${n.ciclo}, su cui girano le funzioni, non riceve più correzioni${n.fine ? ' dal ' + n.fine : ''}: va aggiornato.`);

  const usate = await prova('Elenco delle librerie dirette', () => [
    ...(lockQui ? dirette(lockQui).map((l) => ({ ...l, dove: 'funzioni' })) : []),
    ...(paginaLib || []).map((l) => ({ ...l, dove: 'pagina' }))]);
  const nuove = usate && await prova('Ultime versioni delle librerie', () => versioniNuove(usate, prendi));
  for (const l of nuove || []) (l.grande ? daPianificare : minori).push(`${l.nome} (${l.dove}): ${l.versione} → ${l.ultima}${l.grande ? '. Versione nuova: può richiedere modifiche e prove' : ''}.`);
  return { daFare, daPianificare, minori, nonVerificati };
}

// ─── Email ─────────────────────────────────────────────────────────
const PIEDE = 'Controllo automatico della domenica di Condominio Manager per il Super Admin. Non aggiorna nulla da solo: per procedere apri una sessione con Claude e inoltra questo resoconto.';

function componi(e) {
  const quanti = e.daFare.length;
  const titolo = quanti ? `${quanti} ${quanti === 1 ? 'intervento da fare' : 'interventi da fare'}`
    : e.nonVerificati.length ? 'controllo incompleto'
      : e.daPianificare.length ? 'niente di urgente, qualcosa da pianificare' : 'tutto a posto';
  const sezioni = [['Da fare', e.daFare], ['Da pianificare', e.daPianificare], ['Aggiornamenti minori (di solito li propone già GitHub)', e.minori], ['Non verificato questa volta', e.nonVerificati]].filter(([, r]) => r.length);
  const intro = quanti || sezioni.length ? '' : 'Nessuna vulnerabilità nota, librerie aggiornate e versione di Node supportata.';
  const blocchi = sezioni.map(([t, r]) => `<p style="font-size:15px;font-weight:600;margin:14px 0 6px">${escHtml(t)}</p>`
    + `<ul style="font-size:14px;line-height:1.5;margin:0;padding-left:20px">${r.map((x) => `<li>${escHtml(x)}</li>`).join('')}</ul>`).join('');
  return {
    oggetto: `Condominio Manager, controllo tecnologia: ${titolo}`,
    html: pagina('Condominio Manager', `Controllo tecnologia: ${titolo}`, (intro ? `<p style="font-size:15px;line-height:1.55;margin:0 0 10px">${escHtml(intro)}</p>` : '') + blocchi, PIEDE),
    testo: [intro, ...sezioni.map(([t, r]) => `${t}\n${r.map((x) => '- ' + x).join('\n')}`), PIEDE].filter(Boolean).join('\n\n'),
  };
}

async function eseguiControlloTecnologia({ ora = Date.now(), ...opz } = {}) {
  const db = getFirestore();
  // "Non concluso" prima di cominciare: se la funzione si interrompe lo segnala il controllo delle 7:30.
  await db.doc('appSettings/controlloTecnologia').set({ at: FieldValue.serverTimestamp(), email: NON_CONCLUSO, errore: null });
  const e = await esamina({ ora, ...opz });
  const { oggetto, html, testo } = componi(e);
  const numeri = { daFare: e.daFare.length, daPianificare: e.daPianificare.length, minori: e.minori.length, nonVerificati: e.nonVerificati.length };
  let email, errore = null;
  try {
    const a = await interni.destinatari();
    // Una sola email per giorno, anche se l'esecuzione viene ripetuta (vedi prenota in controllo.js).
    const ref = db.doc(`serviceAlerts/tecnologia_${dataTraGiorni(0)}`);
    const trovato = await interni.prenota(ref, { oggetto, numeri, destinatari: a, stato: 'in invio', simulata: EMULATORE, inInvioDal: FieldValue.serverTimestamp() }, ora);
    if (trovato) email = 'già inviata oggi';
    else if (!a.length) { email = 'nessun destinatario'; await ref.update({ stato: email }); }
    else {
      try {
        await spedisci({ a, oggetto, html, testo });
        email = EMULATORE ? 'simulata' : 'inviata';
        await ref.update({ stato: email, inviataIl: FieldValue.serverTimestamp() });
      } catch (err) { await ref.update({ stato: 'errore', errore: unaRiga(err.message, 300) }); throw err; }
    }
  } catch (err) {
    console.error('controlloTecnologia email', err);
    email = 'errore'; errore = unaRiga(err.message || String(err), 300);
  }
  await db.doc('appSettings/controlloTecnologia').set({ at: FieldValue.serverTimestamp(), ...numeri, email, errore });
  console.log('controlloTecnologia', JSON.stringify({ ...numeri, email }));
  return { ...numeri, email, errore };
}

exports.controlloTecnologia = onSchedule({ schedule: '0 16 * * 0', timeZone: 'Europe/Rome', region: 'europe-west1', timeoutSeconds: 300, maxInstances: 1, secrets: [GMAIL_APP_PASSWORD] }, async () => {
  const r = await eseguiControlloTecnologia();
  if (r.email === 'errore') throw new Error(`Resoconto del controllo tecnologia non inviato: ${r.errore}`);
});

exports._test = { esamina, componi, daLock, dirette, dallaPagina, confronta, eseguiControlloTecnologia };
