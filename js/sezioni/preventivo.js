// Preparazione guidata del preventivo di un anno (pulsante "🔮 Prepara preventivo" nel Bilancio).
//  • Spese ORDINARIE: proposte da sole partendo dal consuntivo di un anno a scelta (di solito il
//    precedente, ma anche più indietro se l'ultimo è stato particolare). Una spesa di quell'anno non
//    ancora consuntivata conta con il suo preventivo, e la riga lo dice. Una riga per categoria
//    ("Enel" e "Luce scale" sono la stessa voce), tranne "Altro"; una categoria si può dividere per titolo.
//  • Spese STRAORDINARIE: mai riprese dagli anni passati, si inseriscono solo a mano.
// La bozza sta in buildings/{b}/impostazioni/preventivoAAAA, che leggono e scrivono solo gli
// amministratori: i condomini vedono le spese soltanto dopo "Conferma". Nella bozza si salvano le sole
// scelte fatte a mano (importi, aumenti, motivi, voci aggiunte): le righe non toccate seguono il
// consuntivo dell'anno di partenza, se nel frattempo cambia.
// Script classico: condivide le variabili globali con gli altri file di js/ (ordine in index.html).

const PREV_CADENZE = [['come', 'Come nell\'anno di partenza'], ['m1', 'Ogni mese'], ['m2', 'Ogni 2 mesi'], ['m3', 'Ogni 3 mesi'], ['m6', 'Ogni 6 mesi']];
const PREV_MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
// Parole che cambiano da una bolletta all'altra della stessa voce ("Luce gennaio", "Luce 2° bimestre").
const PREV_PAROLE = new Set([...PREV_MESI, 'gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'sett', 'ott', 'nov', 'dic',
  'bimestre', 'trimestre', 'quadrimestre', 'semestre', 'mese', 'anno', 'rata', 'acconto', 'saldo', 'bolletta', 'fattura', 'n', 'nr', 'num',
  'i', 'ii', 'iii', 'iv', 'v', 'vi', 'primo', 'secondo', 'terzo', 'quarto', 'prima', 'seconda', 'terza', 'quarta', 'di', 'del', 'della', 'dal', 'al', 'e']);
const PREV_MAX_SPESE = 390;   // un salvataggio è un solo blocco di al massimo 400 scritture

const cent2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const straordinaria = (s) => s.tipoSpesa === 'straordinaria';

function bozzaPrevVuota(anno) {
  return { annoBase: anno - 1, aumento: 0, voci: [], manuali: [], nota: '', pdfTotale: 0, pdfIl: '', confermatoIl: '' };
}

// ─── Calcolo (funzioni pure sullo stato: le usano anche i test) ────
function paroleVoce(titolo) {
  return String(titolo || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[^a-z0-9]+/).filter(p => p && !/\d/.test(p) && !PREV_PAROLE.has(p));
}
function chiaveVoce(s) {
  return (straordinaria(s) ? 's|' : 'o|') + (s.categoria || 'altro') + '|' + paroleVoce(s.titolo).join(' ');
}
// Categorie che l'amministratore ha scelto di tenere divise per titolo (nella bozza: { k: 'o|categoria|*', separa: true }).
const voceCategoria = (categoria) => 'o|' + (categoria || 'altro') + '|*';
function categorieDivise(b) {
  return new Set(['o|altro|*', ...(b?.voci || []).filter(v => v.separa).map(v => v.k)]);
}
// Riga a cui appartiene una chiave: quella della sua categoria, se non è divisa. Le voci a mano e le straordinarie restano come sono.
function rigaDellaChiave(k, divise) {
  if (!String(k).startsWith('o|')) return k;
  const cat = k.slice(0, k.lastIndexOf('|') + 1) + '*';
  return divise.has(cat) ? k : cat;
}
// Titolo senza mesi, numeri e anni: "Luce scale gennaio 2026" → "Luce scale".
function titoloVoce(s) {
  const buone = new Set(paroleVoce(s.titolo));
  const t = String(s.titolo || '').split(/\s+/).filter(p => paroleVoce(p).some(x => buone.has(x))).join(' ').replace(/^[^\p{L}]+|[^\p{L})]+$/gu, '');
  return t || (getCategorie().find(c => c.id === s.categoria) || { label: s.titolo || 'Spesa' }).label;
}
function spesePrevEdificio(anno) {
  return state.spese.filter(s => (!s.edificioId || s.edificioId === state.edificioAttivo) && annoDi(s.data) === anno);
}
const valoreSpesa = (s) => importoNum(s.consuntivo) > 0 ? importoNum(s.consuntivo) : importoNum(s.preventivo);

// Voci ordinarie di un anno, raggruppate: chiave → { titolo, totale, volte, aperte, cal, orig, parti… }.
function vociOrdinarie(anno, divise = categorieDivise()) {
  const voci = new Map();
  spesePrevEdificio(anno).filter(s => !straordinaria(s) && valoreSpesa(s) > 0)
    .sort((a, b) => String(a.data).localeCompare(String(b.data)))
    .forEach(s => {
      const titolo = chiaveVoce(s), k = rigaDellaChiave(titolo, divise);
      const v = voci.get(k) || { k, totale: 0, volte: 0, aperte: 0, cal: [], parti: new Map(), quote: new Set() };
      v.totale = cent2(v.totale + valoreSpesa(s));
      v.volte++;
      if (!(importoNum(s.consuntivo) > 0)) v.aperte = cent2(v.aperte + importoNum(s.preventivo));
      v.cal.push([String(s.data).slice(5, 10), valoreSpesa(s)]);
      v.parti.set(titolo, titoloVoce(s));
      v.quote.add(s.split?.length && ripartizioneAMano(s) ? JSON.stringify(s.split.filter(x => Number(x.perc) > 0).map(x => [String(x.id), Number(x.perc)]).sort()) : '');
      v.orig = s; v.titolo = titoloVoce(s); v.categoria = s.categoria || 'altro'; v.fornitoreId = s.fornitoreId || null; // l'ultima è la più aggiornata
      voci.set(k, v);
    });
  // Al massimo una spesa al mese (es. pulizie settimanali, o due titoli uniti): si sommano gli importi dello stesso mese.
  voci.forEach(v => {
    if (v.parti.size > 1) v.titolo = getCategorie().find(c => c.id === v.categoria)?.label || v.titolo;
    if (v.cal.length <= 12 && v.parti.size < 2) return;
    const mesi = new Map();
    v.cal.forEach(([md, imp]) => { const m = md.slice(0, 2); const x = mesi.get(m); if (x) x[1] += imp; else mesi.set(m, [md, imp]); });
    v.cal = [...mesi.values()];
  });
  return voci;
}

// Date e pesi di una voce nell'anno: come nell'anno di partenza, a cadenza fissa o una volta sola.
function calendarioVoce(anno, cadenza, cal) {
  const due = (n) => String(n).padStart(2, '0');
  if (cadenza === 'come' && cal?.length) {
    return cal.map(([md, peso]) => {
      const [m, g] = md.split('-').map(Number);
      return { data: `${anno}-${due(m)}-${due(Math.min(g, new Date(anno, m, 0).getDate()))}`, peso };
    });
  }
  const una = /^u(0[1-9]|1[0-2])$/.exec(cadenza || '');
  if (una) return [{ data: `${anno}-${una[1]}-15`, peso: 1 }];
  const passo = { m1: 1, m2: 2, m3: 3, m6: 6 }[cadenza] || 12;
  const date = [];
  for (let m = passo; m <= 12; m += passo) date.push({ data: `${anno}-${due(m)}-15`, peso: 1 });
  return date;
}

// Divide un importo secondo i pesi, al centesimo: la somma torna sempre esatta.
function dividiImporto(totale, pesi) {
  const cent = Math.round(totale * 100), W = pesi.reduce((a, p) => a + p, 0);
  if (!W) return pesi.map(() => 0);
  const esatti = pesi.map(p => cent * p / W), base = esatti.map(Math.floor);
  const ordine = esatti.map((e, i) => [e - base[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let resto = cent - base.reduce((a, b) => a + b, 0), k = 0; resto > 0; resto--, k++) base[ordine[k % ordine.length][1]]++;
  return base.map(c => c / 100);
}

// Chi paga: la ripartizione fatta a mano nell'ultima spesa della voce, adattata a chi c'è a quella data;
// altrimenti i millesimi, se accesi; altrimenti parti uguali tra chi fa parte del condominio quel giorno.
function ripartizioneVoce(orig, categoria, data) {
  const ed = state.edificioAttivo;
  if (orig?.split?.length && ripartizioneAMano(orig)) return { split: splitPerOccorrenza(orig.split, data, orig.data, ed) };
  if (millesimiAttiviAlla(data, ed)) {
    const tab = tabelleMillesimi(ed).some(t => t.id === orig?.tabellaMillesimi) ? orig.tabellaMillesimi : tabellaPerCategoria(categoria, ed);
    const p = propostaMillesimi(tab, data, ed);
    if (p) return { split: p.split, tabellaMillesimi: tab };
  }
  const presenti = condominiAllaData(data, ed), pu = partiUguali(presenti.length);
  return { split: presenti.map((c, i) => ({ id: c.id, perc: pu[i], locked: false })) };
}

// Tutto quello che serve alla pagina, al PDF e alla conferma.
function componiPreventivo(anno, b) {
  const base = b.annoBase, altro = base === anno - 1 ? anno - 2 : anno - 1; // l'altro anno affiancato per confronto
  const divise = categorieDivise(b), vBase = vociOrdinarie(base, divise), vAltro = vociOrdinarie(altro, divise);
  const scelte = new Map((b.voci || []).map(v => [v.k, v]));
  // Spese dell'anno già inserite nella pagina Spese: non si creano una seconda volta.
  const gia = new Map();
  spesePrevEdificio(anno).forEach(s => {
    const k = rigaDellaChiave(s.preventivoVoce || chiaveVoce(s), divise);
    const g = gia.get(k) || { k, totale: 0, volte: 0, ultima: '', confermata: false, s, titoli: new Set(), spese: [] };
    g.titoli.add(chiaveVoce(s)); g.spese.push(s);
    g.totale = cent2(g.totale + (importoNum(s.preventivo) || importoNum(s.consuntivo))); g.volte++;
    if (s.data > g.ultima) g.ultima = s.data;
    if (s.preventivoVoce) g.confermata = true;
    gia.set(k, g);
  });
  const righe = [];
  const aggiungi = (r) => {
    const g = gia.get(r.k) || (r.manuale ? [...gia.values()].find(x => x.titoli.has(chiaveVoce({ tipoSpesa: r.tipo, categoria: r.categoria, titolo: r.titolo }))) : null);
    if (g) gia.delete(g.k);
    const voluto = r.inclusa ? r.importo : 0;
    r.gia = g ? g.totale : 0;
    r.mesiPresi = new Set((g?.spese || []).map(s => String(s.data).slice(0, 7)));
    // Completa: creata da una conferma, oppure inserita per tutte le volte dell'anno di partenza e per un importo
    // paragonabile. Due spesucce (lampadine, serratura) non bastano a chiudere una categoria da 1.400 €.
    const poco = !!g && !g.confermata && !r.manuale && g.volte >= r.volte && g.totale < r.base / 2;
    r.completa = !!g && (g.confermata || r.manuale || g.volte >= r.volte) && !poco;
    if (poco && r.importo > g.totale) r.avvisi.push(`Per il ${anno} ci sono già ${g.volte} ${g.volte === 1 ? 'spesa' : 'spese'}, ma per soli ${fmt(g.totale)} contro ${fmt(r.base)} del ${base}: controlla l'importo. Se bastano quelle, scrivi ${fmtN(g.totale)}`);
    if (r.completa || (r.gia && !r.inclusa)) r.importo = r.gia; // voce esclusa ma in parte già in Spese: resta solo quella parte
    else if (r.gia) {
      if (r.aMano && voluto < r.gia) r.avvisi.push(`Hai scritto ${fmt(voluto)}, ma in Spese ci sono già ${fmt(r.gia)}: vale quella cifra. Per ridurla, correggi le spese`);
      r.importo = Math.max(r.importo, r.gia);
    }
    if (r.gia) r.inclusa = true;
    r.daCreare = r.inclusa && !r.completa ? cent2(r.importo - r.gia) : 0;
    // Spese di una conferma precedente che non ci sono più (decisione del 2026-12-27): si mostrano, e tornano solo a richiesta.
    r.mancano = g?.confermata && r.completa ? speseMancanti(anno, r, voluto, g.spese) : [];
    if (r.ricrea && r.mancano.length) { r.daCreare = cent2(r.mancano.reduce((a, x) => a + x.importo, 0)); r.importo = cent2(r.gia + r.daCreare); }
    if (r.inclusa && !r.manuale && !(r.importo > 0)) r.avvisi.push('Importo a zero: non crea nessuna spesa');
    r.ultima = g ? g.ultima : '';
    righe.push(r);
  };
  vBase.forEach(v => {
    const s = scelte.get(v.k) || {};
    const a = vAltro.get(v.k)?.totale || 0;
    const perc = s.perc ?? (b.aumento || 0);
    const r = { ...v, tipo: 'ordinaria', manuale: false, base: v.totale, altro: a, inclusa: s.inclusa !== false, motivo: s.motivo || '', cadenza: s.cadenza || 'come', singoli: s.singoli, ricrea: !!s.ricrea,
      aMano: s.importo != null, importo: s.importo != null ? cent2(s.importo) : cent2(v.totale * (1 + perc / 100)), avvisi: [] };
    const nAltro = vAltro.get(v.k)?.volte || 0;
    if (v.aperte) r.avvisi.push(`${fmt(v.aperte)} non ancora a consuntivo nel ${base}: conta il preventivo`);
    if (v.quote.size > 1) r.avvisi.push('Le spese unite qui non sono divise tutte allo stesso modo tra i condomini: vale la ripartizione dell\'ultima. Se non va bene, dividi la riga');
    if (vAltro.size && !a) r.avvisi.push(`Solo nel ${base}, non nel ${altro}: si ripeterà?`);
    else if (a && Math.abs(v.totale - a) / a > 0.25) r.avvisi.push(`Nel ${base} ${v.totale > a ? 'molto più alta' : 'molto più bassa'} del ${altro}`);
    if (base < anno && nAltro > v.volte && v.volte < 12) r.avvisi.push(`${v.volte} ${v.volte === 1 ? 'spesa' : 'spese'} nel ${base}, ${nAltro} nel ${altro}: ne manca qualcuna?`);
    aggiungi(r);
  });
  (b.manuali || []).forEach(m => aggiungi({ k: m.id, titolo: m.titolo || '', categoria: m.categoria, tipo: m.tipo, manuale: true, base: 0, altro: 0, volte: 0, inclusa: true,
    importo: cent2(m.importo), motivo: m.motivo || '', cadenza: m.cadenza || 'u06', singoli: m.singoli, ricrea: !!m.ricrea, orig: null, fornitoreId: null, avvisi: [] }));
  // Quello che c'è già in Spese e non corrisponde a nessuna riga: conta nel totale, in sola lettura.
  const inserite = [...gia.values()].map(g => ({ k: g.k, titolo: titoloVoce(g.s), categoria: g.s.categoria, tipo: straordinaria(g.s) ? 'straordinaria' : 'ordinaria',
    base: 0, altro: vAltro.get(g.k)?.totale || 0, importo: g.totale, motivo: '', inclusa: true, completa: true, soloLettura: true, daCreare: 0, avvisi: [] }));
  // Stessa categoria ma titolo diverso ("Ascensore" e "Manutenzione ascensore"): potrebbe essere la stessa spesa contata due volte.
  righe.forEach(r => {
    if (r.completa) { r.avvisi = []; return; }
    const simile = inserite.find(x => r.inclusa && x.tipo === r.tipo && x.categoria === r.categoria);
    if (simile) r.avvisi.push(`Per il ${anno} c'è già «${simile.titolo}» nella stessa categoria: se è la stessa spesa, togli la spunta`);
  });
  const tutte = [...righe, ...inserite];
  const somma = (f, campo = 'importo') => cent2(tutte.filter(f).reduce((a, r) => a + r[campo], 0));
  const ord = (r) => r.tipo === 'ordinaria', dentro = (r) => r.inclusa;
  const spese = righe.filter(r => r.daCreare > 0).flatMap(r => speseDellaVoce(anno, r));
  return { anno, base, altro, divise, righe: tutte, spese,
    totOrd: somma(r => ord(r) && dentro(r)), totStr: somma(r => !ord(r) && dentro(r)), totale: somma(dentro),
    totBase: somma(ord, 'base'), totAltro: cent2([...vAltro.values()].reduce((a, v) => a + v.totale, 0)),
    // Ordinarie dell'altro anno che nell'anno di partenza non ci sono: solo un promemoria.
    mancanti: [...vAltro.values()].filter(v => !vBase.has(v.k)).map(v => ({ titolo: v.titolo, totale: v.totale })) };
}

// Date e importi delle singole spese di una riga: li mostra la pagina e li crea la conferma, quindi coincidono sempre.
// Gli importi ritoccati a mano (r.singoli) fanno da pesi: se poi cambia il totale, le proporzioni restano.
// Valgono solo per le date su cui sono stati scritti: con un'altra cadenza si torna alla divisione automatica.
function singoliAMano(date, singoli) {
  return Array.isArray(singoli) && singoli.length === date.length && singoli.every((x, i) => x?.data === date[i].data && Number(x.importo) >= 0)
    && singoli.some(x => Number(x.importo) > 0);
}
function singoleSpese(anno, r) {
  if (r.ricrea && r.mancano?.length) return r.mancano;
  let date = calendarioVoce(anno, r.cadenza, r.cal);
  if (singoliAMano(date, r.singoli)) date = date.map((d, i) => ({ data: d.data, peso: Number(r.singoli[i].importo) }));
  // Una parte è già inserita: il resto va sui mesi ancora vuoti (audit 2026-12-26: con solo dicembre già in Spese finiva
  // tutto a dicembre). Un mese passato e vuoto prima dell'ultima spesa non si riempie: di solito è stato pagato in un altro mese.
  if (r.gia > 0) {
    const oggi = ymdLocale(new Date());
    const vuote = date.filter(d => (d.data > r.ultima || d.data >= oggi) && !r.mesiPresi?.has(d.data.slice(0, 7)));
    date = vuote.length ? vuote : [{ data: r.ultima, peso: 1 }];
  }
  if (!date.some(d => d.peso > 0)) date = date.map(d => ({ ...d, peso: 1 })); // mai perdere un importo perché le date rimaste sono a zero
  const importi = dividiImporto(r.daCreare, date.map(d => d.peso));
  return date.map((d, i) => ({ data: d.data, importo: importi[i] }));
}

// Date previste di una voce già confermata per cui oggi non c'è una spesa: né in quel mese, né con il numero dato alla
// conferma (una spesa spostata di data non manca).
function speseMancanti(anno, r, importo, presenti) {
  if (!(importo > 0)) return [];
  const mesi = new Set(presenti.map(s => String(s.data).slice(0, 7))), numeri = new Set(presenti.map(s => String(s.id)));
  const cera = (data) => [0, 1, 2, 3].some(n => numeri.has(String(numeroSpesaPreventivo([state.edificioAttivo, anno, r.k, data].join('|') + '|' + n))));
  return singoleSpese(anno, { ...r, gia: 0, ricrea: false, daCreare: importo }).filter(x => x.importo > 0 && !mesi.has(x.data.slice(0, 7)) && !cera(x.data));
}

// Le spese (solo preventivo) che la conferma creerà per una riga.
function speseDellaVoce(anno, r) {
  const righe = singoleSpese(anno, r).filter(x => x.importo > 0);
  const gruppo = righe.length > 1 ? newId() : null;
  return righe.map(x => ({ id: newId(), titolo: r.titolo, descrizione: r.motivo || '', categoria: r.categoria, tipoSpesa: r.tipo, preventivo: String(x.importo), consuntivo: '',
    data: x.data, allegati: [], fornitoreId: r.fornitoreId || null, edificioId: state.edificioAttivo, ricorrente: false, frequenza: null, ricorrenzaFine: '', ricGruppoId: gruppo,
    preventivoVoce: r.k, ...ripartizioneVoce(r.orig, r.categoria, x.data) }));
}

// Cosa manca prima di un PDF o della conferma (testo, o '' se è tutto a posto).
function problemiPreventivo(c) {
  const m = c.righe.find(r => r.manuale && !r.completa && (!r.titolo.trim() || !(r.importo > 0)));
  if (m) return 'Completa titolo e importo della voce ' + (m.titolo.trim() ? '«' + m.titolo.trim() + '»' : 'aggiunta a mano') + ', oppure toglila.';
  if (!(c.totale > 0)) return 'Il preventivo è vuoto: scegli un altro anno di partenza o aggiungi una voce.';
  return '';
}

// Rate indicative: lo stesso calcolo della pagina Entrate, come se le spese della bozza ci fossero già.
function rateIndicative(anno, spese) {
  const prima = state.spese;
  try { state.spese = [...prima, ...spese]; return calcolaPianoRate(anno); } finally { state.spese = prima; }
}

// ─── Bozza: lettura e salvataggio ──────────────────────────────────
let _prev = null;   // { di, anno, b, firma, sporca, caricata, errore }
const chiPrev = (anno) => (window._fb?.auth?.currentUser?.uid || state.user?.id) + '/' + state.edificioAttivo + '/' + anno;
const nomeBozza = (anno) => 'preventivo' + anno;

// Da luglio si prepara l'anno prossimo; prima si completa quello appena iniziato.
function annoDaPreparare(oggi = new Date()) {
  const y = oggi.getFullYear();
  return state.filterAnno > y || oggi.getMonth() >= 6 ? y + 1 : y;
}
function annoPreventivo() {
  const y = new Date().getFullYear();
  return [y, y + 1].includes(state.preventivoAnno) ? state.preventivoAnno : annoDaPreparare();
}
function leggiBozzaPrev(anno, dati) {
  const v = bozzaPrevVuota(anno), d = dati || {};
  const lista = (x) => Array.isArray(x) ? x.filter(r => r && typeof r === 'object') : [];
  const testo = (x) => typeof x === 'string' ? x : '';
  return { annoBase: Number.isInteger(d.annoBase) && d.annoBase < anno ? d.annoBase : v.annoBase, aumento: importoNum(d.aumento), voci: lista(d.voci), manuali: lista(d.manuali),
    nota: testo(d.nota), pdfTotale: importoNum(d.pdfTotale), pdfIl: testo(d.pdfIl), confermatoIl: testo(d.confermatoIl) };
}
async function caricaBozzaPrev() {
  const anno = annoPreventivo(), di = chiPrev(anno);
  if (_prev?.di === di) return;
  _prev = { di, anno, b: bozzaPrevVuota(anno), sporca: false, caricata: false };
  const mia = _prev;
  try {
    const r = await leggiImpostazione(state.edificioAttivo, nomeBozza(anno));
    mia.b = leggiBozzaPrev(anno, r.dati); mia.firma = r.firma; mia.caricata = true;
  } catch (e) { mia.errore = e.message || String(e); }
  if (_prev === mia && state.page === 'preventivo') render();
}
// Cambio di anno o di condominio con la bozza modificata: si chiede prima di perderla.
async function lasciareBozzaPrev() {
  return !_prev?.sporca || chiedi('Ci sono modifiche non salvate alla bozza del preventivo. Continuando si perdono.', { titolo: 'Lasciare la bozza?', conferma: 'Continua' });
}
// true = salvata (o già salvata). false = non salvata, con il motivo mostrato a schermo.
async function salvaBozzaPrev(campi) {
  const p = _prev, ed = state.edificioAttivo;
  if (!p?.caricata || p.di !== chiPrev(p.anno)) return false;
  if (!p.sporca && !campi) return true;
  const { serverTimestamp, auth } = window._fb;
  try {
    if (await impostazioneCambiataAltrove(ed, nomeBozza(p.anno), p.firma, 'Bozza del preventivo ' + p.anno,
      (dati, firma) => { p.b = leggiBozzaPrev(p.anno, dati); p.firma = firma; p.sporca = false; render(); })) return false;
    const b = { ...p.b, ...campi };
    const inviata = JSON.stringify(p.b);
    await scriviImpostazione(ed, nomeBozza(p.anno), { ...b, aggiornatoDa: auth.currentUser?.uid, aggiornatoIl: serverTimestamp() }, p.firma);
    p.sporca = JSON.stringify(p.b) !== inviata; // scritto altro mentre salvava
    p.b = { ...p.b, ...campi };
    try { p.firma = (await leggiImpostazione(ed, nomeBozza(p.anno))).firma; } catch (e) { p.firma = undefined; }
    return true;
  } catch (e) { avvisa('⚠️ Bozza non salvata: ' + (e.message || e)); return false; }
}
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('beforeunload', (e) => { if (_prev?.sporca) { e.preventDefault(); e.returnValue = ''; } });
}

// Cambia una scelta su una riga proposta (undefined = torna alla proposta).
function scegliVoce(b, k, campi) {
  const v = { ...(b.voci.find(x => x.k === k) || { k }), ...campi };
  Object.keys(v).forEach(c => { if (v[c] === undefined || (c === 'motivo' && !v[c])) delete v[c]; });
  b.voci = [...b.voci.filter(x => x.k !== k), ...(Object.keys(v).length > 1 ? [v] : [])];
}

// ─── Pagina ────────────────────────────────────────────────────────
function differenzaPrev(ora, prima) {
  if (!prima) return '—';
  const d = cent2(ora - prima), p = d / prima * 100;
  return Math.abs(d) < 0.005 ? '=' : `${d > 0 ? '+' : '-'}${fmtN(Math.abs(d))} (${d > 0 ? '+' : '-'}${Math.abs(p).toLocaleString('it-IT', { maximumFractionDigits: 1 })}%)`;
}
function percRiga(r) { return r.base ? Math.round((r.importo / r.base - 1) * 1000) / 10 : ''; }

function mancanoVoce(r) {
  if (!r.mancano?.length) return '';
  const elenco = r.mancano.map(x => esc(dataItaliana(x.data)) + ' (' + fmt(x.importo) + ')').join(', '), una = r.mancano.length === 1;
  return r.ricrea ? `<div class="pv-avviso pv-ok">Alla conferma ${una ? 'torna' : 'tornano'}: ${elenco} <button type="button" class="btn btn-secondary btn-sm" data-pv-ricrea="no">Non ${una ? 'ricrearla' : 'ricrearle'}</button></div>`
    : `<div class="pv-avviso">${una ? 'Manca una spesa prevista' : 'Mancano ' + r.mancano.length + ' spese previste'}: ${elenco}. Se ${una ? 'l\'hai tolta' : 'le hai tolte'} apposta va bene così <button type="button" class="btn btn-secondary btn-sm" data-pv-ricrea="si" aria-label="Ricrea le spese mancanti di ${esc(r.titolo)}">${una ? 'Ricreala' : 'Ricreale'}</button></div>`;
}

// Riga che unisce più titoli: li elenca e permette di dividerli; riga di una categoria divisa: permette di riunirla.
// Con spese dell'anno già inserite non si tocca più, per non crearle due volte.
function uniteODivise(r, c) {
  if (r.manuale || r.soloLettura || r.tipo !== 'ordinaria') return '';
  const nomi = [...r.parti.values()], cat = voceCategoria(r.categoria), sorelle = c.righe.filter(x => x.tipo === r.tipo && !x.manuale && x.categoria === r.categoria);
  const fermo = sorelle.some(x => x.gia || x.completa);
  if (nomi.length > 1) return `<div class="pv-unite">Unisce: ${nomi.map(n => esc(n)).join(', ')}${fermo ? '' : ` <button type="button" class="btn btn-secondary btn-sm" data-pv-dividi="${esc(cat)}" aria-label="Dividi ${esc(r.titolo)}">Dividi</button>`}</div>`;
  if (c.divise.has(cat) && r.categoria !== 'altro' && !fermo && sorelle.length > 1 && sorelle[0] === r) return `<div class="pv-unite"><button type="button" class="btn btn-secondary btn-sm" data-pv-unisci="${esc(cat)}">Unisci le ${sorelle.length} righe di questa categoria</button></div>`;
  return '';
}

const avvisiVoce = (r) => r.avvisi.map(a => `<div class="pv-avviso">⚠ ${esc(a)}</div>`).join('');

function rigaPreventivo(r, c) {
  const k = esc(r.k), nome = esc(r.titolo || 'voce nuova'), cat = getCategorie().find(x => x.id === r.categoria);
  const fermo = r.completa;
  const cadenze = [...(r.manuale ? PREV_CADENZE.slice(1) : PREV_CADENZE), ...PREV_MESI.map((m, i) => ['u' + String(i + 1).padStart(2, '0'), 'Una volta, a ' + m])];
  const tipoCat = getCategorie().filter(x => x.tipo === r.tipo || x.id === r.categoria);
  return `<tr data-prev-riga="${k}" class="${r.inclusa ? '' : 'pv-esclusa'}">
    <td class="pv-voce">
      ${r.manuale && !fermo ? `
        <div class="pv-nuova"><input type="text" data-pv="titolo" data-focus-key="pv-t-${k}" maxlength="200" value="${esc(r.titolo)}" placeholder="${r.tipo === 'straordinaria' ? 'Es. Rifacimento terrazzo' : 'Es. Pulizia grondaie'}" aria-label="Titolo della voce">
        <select data-pv="categoria" aria-label="Categoria di ${nome}">${tipoCat.map(x => `<option value="${esc(x.id)}" ${x.id === r.categoria ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>
        <button type="button" class="btn btn-danger btn-sm" data-pv="togli" title="Togli" aria-label="Togli ${nome}">🗑</button></div>`
      : `<label class="pv-titolo"><input type="checkbox" data-pv="inclusa" ${r.inclusa ? 'checked' : ''} ${fermo || r.gia ? 'disabled' : ''} aria-label="Includi ${nome}">
        <span><strong>${nome}</strong> <small>${esc(cat?.label || r.categoria || '')}</small></span></label>`}
      ${fermo ? '<div class="pv-avviso pv-ok">✓ Già inserita: si cambia dalla pagina Spese</div>'
        : r.gia ? `<div class="pv-avviso pv-ok">Già inseriti ${fmt(r.gia)}: la conferma aggiunge solo il resto</div>` : ''}
      ${uniteODivise(r, c)}
      ${mancanoVoce(r)}
      <div class="pv-avvisi" aria-live="polite">${avvisiVoce(r)}</div>
      ${fermo ? '' : `<input type="text" class="pv-motivo" data-pv="motivo" maxlength="300" value="${esc(r.motivo)}" placeholder="Motivo o nota (compare nel PDF)" aria-label="Motivo per ${nome}">`}
    </td>
    ${r.tipo === 'ordinaria' ? `<td class="pv-num" data-etichetta="${c.altro}">${r.altro ? fmtN(r.altro) : '—'}</td>
    <td class="pv-num" data-etichetta="${c.base}">${r.base ? fmtN(r.base) : '—'}</td>` : ''}
    <td class="pv-num" data-etichetta="${c.anno}">${fermo ? fmtN(r.importo) : `<input type="number" inputmode="decimal" min="0" step="0.01" data-pv="importo" value="${r.importo || ''}" aria-label="Importo ${c.anno} di ${nome}">`}</td>
    ${r.tipo === 'ordinaria' ? `<td class="pv-num" data-etichetta="Variazione %">${r.manuale || !r.base ? '—' : fermo ? percRiga(r) + '%' : `<input type="number" step="0.1" min="-100" max="1000" data-pv="perc" value="${percRiga(r)}" aria-label="Variazione percentuale di ${nome}">`}</td>` : ''}
    <td data-etichetta="Quando">${fermo ? '—' : `<select data-pv="cadenza" aria-label="Quando si paga ${nome}">${cadenze.map(([v, t]) => `<option value="${v}" ${v === r.cadenza ? 'selected' : ''}>${v === 'come' ? `Come nel ${c.base} · ${r.cal.length}×` : t}</option>`).join('')}</select>${quandoVoce(r, c)}`}</td>
  </tr>`;
}

// Sotto il menu "Quando": quante spese nasceranno e di quanto. Con importi uguali si cambia la cifra di ognuna,
// altrimenti (o nell'elenco per data) una per una. Con una parte già in Spese si mostra soltanto.
function volteVoce(r, c) {
  if (r.completa || !r.inclusa || !(r.daCreare > 0)) return '';
  const tutte = singoleSpese(c.anno, r), spese = tutte.filter(x => x.importo > 0), n = spese.length;
  if (n < 2 && tutte.length < 2) return '';
  const imp = spese.map(x => x.importo), min = Math.min(...imp), max = Math.max(...imp), uguali = max - min < 0.015;
  if (uguali && n === tutte.length && !r.gia) {
    return `<label>${n} spese da <input type="number" inputmode="decimal" min="0" step="0.01" data-pv-ognuna="${n}" value="${min}" aria-label="Importo di ogni spesa di ${esc(r.titolo || 'voce nuova')}"> €</label>`;
  }
  return `${n} ${n === 1 ? 'spesa' : 'spese'}${r.gia ? ' da aggiungere' : ''}, ${uguali ? (n === 1 ? 'di ' : 'ognuna di ') + fmt(min) : `da ${fmt(min)} a ${fmt(max)}`}`;
}
function dateVoce(r, c) {
  if (r.completa || !r.inclusa || !(r.daCreare > 0)) return '';
  const spese = singoleSpese(c.anno, r);
  if (spese.length < 2) return '';
  const aMano = !r.gia && singoliAMano(calendarioVoce(c.anno, r.cadenza, r.cal), r.singoli);
  return spese.map((x, i) => `<label><span>${esc(dataItaliana(x.data))}</span>${r.gia ? `<strong>${fmtN(x.importo)}</strong>`
    : `<input type="number" inputmode="decimal" min="0" step="0.01" data-pv-singola="${i}" value="${x.importo}" aria-label="Importo del ${esc(dataItaliana(x.data))} di ${esc(r.titolo || 'voce nuova')}">`}</label>`).join('')
    + (aMano ? '<button type="button" class="btn btn-secondary btn-sm" data-pv-ridividi>↺ Dividi di nuovo da sola</button>' : '');
}
function quandoVoce(r, c) {
  if (r.completa) return '';
  const date = dateVoce(r, c);
  return `<div class="pv-volte">${volteVoce(r, c)}</div><details class="pv-date" ${date ? '' : 'hidden'}><summary>Importi per data</summary><div class="pv-elenco">${date}</div></details>`;
}

function tabellaPreventivo(tipo, c) {
  const righe = c.righe.filter(r => r.tipo === tipo), ord = tipo === 'ordinaria';
  const vuota = ord ? `Nessuna spesa ordinaria nel ${c.base}: scegli un altro anno di partenza o aggiungi le voci a mano.`
    : 'Nessuna spesa straordinaria. Non vengono riprese dagli anni passati: aggiungi qui quelle che prevedi.';
  return `<div class="card pv-card">
    <div class="card-header"><h3>${ord ? 'Spese ordinarie' : 'Spese straordinarie'}</h3>
      <button type="button" class="btn btn-secondary btn-sm" data-pv-aggiungi="${tipo}">+ Aggiungi ${ord ? 'ordinaria' : 'straordinaria'}</button></div>
    ${righe.length ? `<div class="pv-scorre"><table class="pv-tabella">
      <thead><tr><th>Voce</th>${ord ? `<th class="pv-num">${c.altro}</th><th class="pv-num">${c.base}</th>` : ''}<th class="pv-num">${c.anno}</th>${ord ? '<th class="pv-num">Var. %</th>' : ''}<th>Quando</th></tr></thead>
      <tbody>${righe.map(r => rigaPreventivo(r, c)).join('')}</tbody></table></div>` : `<p class="hint" style="padding:0 1.25rem 1rem;margin:0">${vuota}</p>`}
    ${ord && c.mancanti.length ? `<p class="hint" style="padding:0 1.25rem 1rem;margin:0">Nel ${c.altro} ma non nel ${c.base}: ${c.mancanti.map(m => esc(m.titolo) + ' (' + fmt(m.totale) + ')').join(', ')}. Se servono, aggiungile a mano.</p>` : ''}
  </div>`;
}

// Totali, quote e rate: si ridisegna a ogni cifra scritta, senza toccare i campi.
function riepilogoPreventivo(c, b) {
  const d = datiRendiconto(c.anno, { bozza: c.spese });
  const piano = rateIndicative(c.anno, c.spese);
  const rate = piano.coperto || !piano.rate.length ? 'Il saldo stimato basta: nessuna rata necessaria.'
    : piano.rate.map(r => `${esc(dataItaliana(r.data))}: <strong>${fmt(r.importoTotale)}</strong>`).join(' · ');
  const quote = d.riparto.filter(r => r.dovuto > 0.005);
  const blocco = (t, v, s) => `<div class="stat-card"><div class="pv-et">${t}</div><div class="pv-val">${v}</div><div class="hint">${s}</div></div>`;
  return `<div class="pv-numeri">
      ${blocco('Totale ' + c.anno, fmt(c.totale), 'ordinarie e straordinarie')}
      ${blocco('Ordinarie', fmt(c.totOrd), `${c.base}: ${fmt(c.totBase)} · ${differenzaPrev(c.totOrd, c.totBase)}`)}
      ${blocco('Straordinarie', fmt(c.totStr), 'solo quelle inserite da te')}
      ${blocco('Cassa stimata a inizio anno', fmt(d.riporto), 'da coprire con le rate: ' + fmt(d.daCoprire))}
    </div>
    ${b.pdfIl && Math.abs(b.pdfTotale - c.totale) > 0.005 ? `<div class="alert alert-warning" style="font-size:13px">Il totale è cambiato rispetto all'ultimo PDF (${esc(dataItaliana(b.pdfIl))}: ${fmt(b.pdfTotale)}). Se l'avevi già mandato, preparane uno nuovo.</div>` : ''}
    <details class="card pv-quote"><summary>Quota indicativa di ciascuno e rate</summary>
      <ul>${quote.map(r => `<li><span>${esc(r.nome)}${r.appartamento ? ` <small>${esc(r.appartamento)}</small>` : ''}</span><strong>${fmt(r.dovuto)}</strong></li>`).join('') || '<li>Nessuna quota.</li>'}</ul>
      <p class="hint">Rate indicative dell'intero condominio: ${rate}${rate.endsWith('.') ? '' : '.'}${piano.fondo ? ` Comprendono il fondo cassa minimo di ${fmt(piano.fondo)}, da lasciare sempre in cassa.` : ''} Le rate vere si creano poi in Entrate / Quote.</p>
    </details>`;
}

function renderPreventivo() {
  const anno = annoPreventivo(), y = new Date().getFullYear();
  const pronta = _prev?.di === chiPrev(anno) && _prev.caricata;
  const testa = `<div class="page-header">
    <div><div class="page-title">Prepara preventivo ${btnGuida()}</div><div class="page-sub">${esc(nomeEdificioAttivo())} · la bozza la vedono solo gli amministratori</div></div>
    <div style="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap">
      <button class="btn btn-secondary btn-sm" data-page="bilancio">← Bilancio</button>
      <select id="pv-anno" aria-label="Anno del preventivo" style="padding:8px 12px;border:1px solid var(--border);border-radius:var(--radius-sm);font-size:14px;background:var(--surface);color:var(--text)">${[y + 1, y].map(a => `<option value="${a}" ${a === anno ? 'selected' : ''}>Preventivo ${a}</option>`).join('')}</select>
    </div></div>`;
  if (!pronta) {
    const err = _prev?.di === chiPrev(anno) && _prev.errore;
    return `<div>${testa}${err ? `<div class="alert alert-warning">La bozza non si è caricata: ${esc(err)} <button class="btn btn-secondary btn-sm" id="pv-riprova">Riprova</button></div>` : '<p class="hint">Caricamento della bozza…</p>'}</div>`;
  }
  const b = _prev.b, c = componiPreventivo(anno, b);
  const anni = [...new Set([...getAnni().filter(a => a < anno && spesePrevEdificio(a).length), b.annoBase])].sort((p, q) => q - p);
  return `<div>${testa}
    ${b.confermatoIl ? `<div class="alert alert-success" style="font-size:13px">✅ Confermato il ${esc(dataItaliana(b.confermatoIl))}: le spese previste sono nella pagina Spese e si correggono da lì. Qui puoi ancora aggiungere voci nuove.</div>` : ''}
    <div class="card pv-scelte">
      <div class="field"><label for="pv-base">Parti dal consuntivo dell'anno</label>
        <select id="pv-base">${anni.map(a => `<option value="${a}" ${a === b.annoBase ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
      <div class="field"><label for="pv-aumento">Aumento generale delle ordinarie (%)</label>
        <input type="number" id="pv-aumento" step="0.1" min="-100" max="1000" value="${b.aumento || 0}"></div>
      <p class="hint">Vale per le voci che non hai cambiato a mano.${b.voci.some(v => v.importo != null || v.perc != null || v.singoli) ? ' <button type="button" class="btn btn-secondary btn-sm" id="pv-azzera">↺ Torna agli importi proposti</button>' : ''}</p>
    </div>
    <div id="pv-riepilogo">${riepilogoPreventivo(c, b)}</div>
    ${tabellaPreventivo('ordinaria', c)}
    ${tabellaPreventivo('straordinaria', c)}
    <div class="card" style="padding:1rem 1.25rem"><div class="field" style="margin:0"><label for="pv-nota">Nota per i condomini (compare nel PDF)</label>
      <textarea id="pv-nota" rows="3" maxlength="2000" placeholder="Es. cosa è cambiato, cosa vorresti discutere, entro quando rispondere…">${esc(b.nota)}</textarea></div></div>
    <div class="pv-azioni">
      <span id="pv-stato" class="hint" aria-live="polite">${_prev.sporca ? 'Modifiche non salvate' : ''}</span>
      <button class="btn btn-secondary" id="pv-salva">💾 Salva bozza</button>
      <button class="btn btn-secondary" id="pv-pdf">📄 Scarica PDF</button>
      <button class="btn btn-secondary" id="pv-email" title="Apre la lista dei condomini: scegli a chi inviare, niente parte subito">📧 Scegli a chi inviare</button>
      <button class="btn btn-primary" id="pv-conferma">✓ Conferma e crea le spese</button>
    </div>
  </div>`;
}

function bindAzioniPreventivo() {
  const vai = document.getElementById('btn-prepara-preventivo');
  if (vai) vai.onclick = () => setState({ page: 'preventivo', preventivoAnno: annoDaPreparare() });
  if (state.page !== 'preventivo' || !canUserAdmin(state.user)) return;
  const el = (id) => document.getElementById(id);
  caricaBozzaPrev();
  if (el('pv-riprova')) el('pv-riprova').onclick = () => { _prev = null; render(); };
  if (el('pv-anno')) el('pv-anno').onchange = async (e) => {
    const a = Number(e.target.value);
    if (!await lasciareBozzaPrev()) { render(); return; }
    _prev = null; setState({ preventivoAnno: a });
  };
  if (!el('pv-base')) return;
  const p = _prev, anno = p.anno;
  // Dopo una cifra: totali e righe si aggiornano senza ridisegnare i campi, così non si perde il punto in cui si scrive.
  const cambiata = (ridisegna) => {
    p.sporca = true;
    if (ridisegna) { render(); return; }
    const c = componiPreventivo(anno, p.b), aperto = document.querySelector('.pv-quote')?.open;
    el('pv-riepilogo').innerHTML = conMemoRender(() => riepilogoPreventivo(c, p.b)); // stessa memoria del disegno: senza, a ogni cifra si rifacevano da capo i conti di tutti
    if (aperto) document.querySelector('.pv-quote').open = true;
    el('pv-stato').textContent = 'Modifiche non salvate';
    document.querySelectorAll('[data-prev-riga]').forEach(tr => {
      const r = c.righe.find(x => String(x.k) === tr.dataset.prevRiga);
      if (!r) return;
      tr.classList.toggle('pv-esclusa', !r.inclusa);
      const metti = (campo, v) => { const i = tr.querySelector(`[data-pv="${campo}"]`); if (i && i !== document.activeElement) i.value = v; };
      metti('importo', r.importo || ''); metti('perc', percRiga(r));
      const avvisi = tr.querySelector('.pv-avvisi'), testo = r.avvisi.map(a => '⚠ ' + a).join('');
      if (avvisi && avvisi.textContent !== testo) avvisi.innerHTML = avvisiVoce(r);
      // Il riquadro in cui si sta scrivendo non si ridisegna: si aggiornano solo le altre cifre.
      const volte = tr.querySelector('.pv-volte'), elenco = tr.querySelector('.pv-elenco');
      if (!volte || !elenco) return;
      const date = dateVoce(r, c), qui = document.activeElement;
      if (!volte.contains(qui)) volte.innerHTML = volteVoce(r, c);
      if (!elenco.contains(qui)) elenco.innerHTML = date;
      elenco.parentElement.hidden = !date && !elenco.contains(qui);
    });
  };
  el('pv-base').onchange = (e) => { p.b.annoBase = Number(e.target.value); cambiata(true); };
  el('pv-aumento').oninput = (e) => { p.b.aumento = Math.min(1000, Math.max(-100, importoNum(e.target.value))); cambiata(); };
  if (el('pv-azzera')) el('pv-azzera').onclick = () => { p.b.voci.forEach(v => scegliVoce(p.b, v.k, { importo: undefined, perc: undefined, singoli: undefined })); cambiata(true); };
  el('pv-nota').oninput = (e) => { p.b.nota = e.target.value; p.sporca = true; el('pv-stato').textContent = 'Modifiche non salvate'; };
  document.querySelectorAll('[data-pv-aggiungi]').forEach(btn => { btn.onclick = () => {
    const tipo = btn.dataset.pvAggiungi, id = 'm' + newId();
    const cat = getCategorie().find(c => c.tipo === tipo)?.id || 'altro';
    p.b.manuali = [...p.b.manuali, { id, tipo, titolo: '', categoria: tipo === 'ordinaria' ? 'altro' : cat, importo: 0, cadenza: 'u06', motivo: '' }];
    cambiata(true);
    document.querySelector(`[data-focus-key="pv-t-${id}"]`)?.focus();
  }; });
  document.querySelectorAll('[data-pv-dividi],[data-pv-unisci]').forEach(btn => { btn.onclick = () => {
    scegliVoce(p.b, btn.dataset.pvDividi || btn.dataset.pvUnisci, { separa: btn.dataset.pvDividi ? true : undefined }); cambiata(true);
  }; });
  document.querySelectorAll('[data-prev-riga]').forEach(tr => {
    const k = tr.dataset.prevRiga, man = p.b.manuali.find(m => m.id === k);
    const scrivi = (campi) => {
      if (!man) { scegliVoce(p.b, k, campi); return; }
      Object.assign(man, campi);
      Object.keys(man).forEach(x => { if (man[x] === undefined) delete man[x]; }); // Firestore non accetta undefined
    };
    tr.querySelectorAll('[data-pv-ricrea]').forEach(x => { x.onclick = () => { scrivi({ ricrea: x.dataset.pvRicrea === 'si' ? true : undefined }); cambiata(true); }; });
    // Importi delle singole spese: il totale della voce diventa la loro somma.
    const quando = tr.querySelector('.pv-date')?.parentElement;
    if (quando) {
      quando.addEventListener('input', (e) => {
        const d = e.target.dataset, v = cent2(Math.max(0, importoNum(e.target.value)));
        if (d.pvOgnuna) scrivi({ importo: cent2(v * Number(d.pvOgnuna)), perc: undefined, singoli: undefined });
        else if (d.pvSingola) {
          const r = componiPreventivo(anno, p.b).righe.find(x => String(x.k) === k);
          const singoli = [...quando.querySelectorAll('[data-pv-singola]')].map((i, n) => ({ data: calendarioVoce(anno, r.cadenza, r.cal)[n].data, importo: cent2(Math.max(0, importoNum(i.value))) }));
          scrivi({ singoli, importo: cent2(singoli.reduce((a, x) => a + x.importo, 0)), perc: undefined });
        } else return;
        cambiata();
      });
      quando.addEventListener('click', (e) => { if (e.target.closest('[data-pv-ridividi]')) { scrivi({ singoli: undefined }); e.target.blur(); cambiata(); } });
    }
    tr.querySelectorAll('[data-pv]').forEach(i => {
      const campo = i.dataset.pv;
      if (campo === 'togli') i.onclick = () => { p.b.manuali = p.b.manuali.filter(m => m.id !== k); cambiata(true); };
      else if (campo === 'inclusa') i.onchange = () => { scrivi({ inclusa: i.checked ? undefined : false }); cambiata(); };
      else if (campo === 'importo') i.oninput = () => { scrivi({ importo: i.value === '' && !man ? undefined : cent2(Math.max(0, importoNum(i.value))), ...(man ? {} : { perc: undefined }) }); cambiata(); };
      else if (campo === 'perc') i.oninput = () => { scrivi({ perc: i.value === '' ? undefined : Math.min(1000, Math.max(-100, importoNum(i.value))), importo: undefined }); cambiata(); };
      else if (i.tagName === 'SELECT') i.onchange = () => { scrivi({ [campo]: i.value, ...(campo === 'cadenza' ? { singoli: undefined } : {}) }); cambiata(); };
      else i.oninput = () => { scrivi({ [campo]: i.value }); cambiata(); };
    });
  });
  // Controlla e salva prima di ogni uso: quello che parte è sempre quello che resta scritto nella bozza.
  const pronto = async (conPdf) => {
    const c = componiPreventivo(anno, p.b), male = problemiPreventivo(c);
    if (male) { avvisa('⚠️ ' + male); return null; }
    return await salvaBozzaPrev(conPdf ? { pdfTotale: c.totale, pdfIl: ymdLocale(new Date()) } : {}) ? c : null;
  };
  const opzioni = () => ({ anno, tipo: 'sintetico', riparto: true, note: p.b.nota.trim(), bozza: true });
  const conBlocco = (id, fn) => { el(id).onclick = async () => { const b = el(id); b.disabled = true; try { await fn(); } finally { if (b.isConnected) b.disabled = false; } }; };
  conBlocco('pv-salva', async () => { if (await salvaBozzaPrev()) { avvisa('✅ Bozza salvata: la vedono solo gli amministratori.'); render(); } });
  conBlocco('pv-pdf', async () => {
    if (!await pronto(true)) return;
    try { await caricaLibrerieRendiconto(); generaRendicontoPDF(opzioni()); render(); }
    catch (e) { reportClientError('Bozza preventivo PDF: ' + (e.message || e), e.stack); avvisa('⚠️ Il PDF non è stato creato: ' + (e.message || e)); }
  });
  conBlocco('pv-email', async () => { if (await pronto(true)) setState({ modal: { type: 'emailRendiconto', data: opzioni() } }); });
  conBlocco('pv-conferma', () => confermaPreventivo(pronto));
}

// Spese dell'anno presenti sul server ma non in questa pagina, aperta prima che un'altra persona (o un
// altro dispositivo) le inserisse: confermare senza conoscerle le creerebbe due volte. La lettura è forzata
// dal server: senza linea fallisce, invece di rispondere con la copia in memoria.
// `usati`: tutti i numeri già presi, comprese le spese cancellate (il documento resta).
async function speseSulServer(anno) {
  const { db, collection, getDocsFromServer, query, where } = window._fb;
  const snap = await getDocsFromServer(query(collection(db, 'buildings', String(state.edificioAttivo), 'expenses'), where('data', '>=', anno + '-01-01'), where('data', '<=', anno + '-12-31')));
  const note = new Set(state.spese.map(s => String(s.id)));
  return { nuove: snap.docs.filter(d => d.data()._deleted !== true && !note.has(String(d.id))).length,
    usati: new Set([...note, ...snap.docs.map(d => String(d.id))]) };
}

// Numero di una spesa del preventivo, ricavato da condominio, anno, voce e data: due conferme partite nello
// stesso istante chiedono gli stessi numeri e il server ne accetta una sola. Se il numero è già preso (spesa
// cancellata e poi riproposta) si passa al successivo. Resta un intero, come newId().
function numeroSpesaPreventivo(testo) {
  let a = 0x811c9dc5, b = 0x1b873593;
  for (let i = 0; i < testo.length; i++) { const c = testo.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); b ^= b >>> 13; }
  return (a >>> 0) * 131072 + ((b >>> 0) >>> 15) + 1;
}
function numeraSpesePreventivo(anno, spese, usati) {
  const presi = new Set(usati), volte = new Map();
  return spese.map(s => {
    const base = [s.edificioId, anno, s.preventivoVoce, s.data].join('|');
    let n = volte.get(base) || 0, id;
    do { id = numeroSpesaPreventivo(base + '|' + n++); } while (presi.has(String(id)));
    volte.set(base, n); presi.add(String(id));
    return { ...s, id };
  });
}

// Le spese previste nascono qui, tutte insieme o nessuna.
async function confermaPreventivo(pronto) {
  const c = await pronto(false);
  if (!c) return;
  // Restituisce i numeri già presi, oppure null (motivo a schermo) se non si può procedere.
  const controlla = async () => {
    try {
      const { nuove: n, usati } = await speseSulServer(c.anno);
      if (!n) return usati;
      avvisa(`⚠️ Nel frattempo ${n === 1 ? 'è stata inserita un\'altra spesa' : 'sono state inserite altre ' + n + ' spese'} del ${c.anno} da un altro dispositivo o da un'altra persona. La bozza è salvata: ricarica la pagina, ricontrolla e poi conferma.`);
    } catch (e) { avvisa('⚠️ Non riesco a controllare le spese già presenti, quindi non creo nulla. Controlla la connessione e riprova: ' + (e.message || e)); }
    return null;
  };
  if (!await controlla()) return;
  if (!c.spese.length) { avvisa('Non c\'è niente da creare: le voci di questo preventivo sono già nella pagina Spese.'); return; }
  if (c.spese.length > PREV_MAX_SPESE) { avvisa(`⚠️ Sono ${c.spese.length} spese, più di quante se ne possano creare insieme (${PREV_MAX_SPESE}). Scegli per qualche voce una cadenza più larga, ad esempio "Ogni 3 mesi".`); return; }
  const tot = cent2(c.spese.reduce((a, s) => a + importoNum(s.preventivo), 0));
  const senza = c.spese.filter(s => straordinaria(s)).length;
  const altri = c.spese.filter(s => !straordinaria(s) && avvisiCompetenzaSpesa(s).length).length;
  const passate = c.spese.filter(s => s.data < ymdLocale(new Date()));
  if (!await chiedi(`Verranno create ${c.spese.length} spese previste per il ${c.anno}, in totale ${fmt(tot)}.\n\nDa quel momento le vedono tutti i condomini ed entrano nel bilancio e nel piano rate. Nessuna email parte da sola.`
    + (senza ? '\n\nPer le straordinarie già deliberate, collega poi la delibera dalla scheda della spesa.' : '')
    + (altri ? `\n\n${altri} spese hanno una ripartizione da ricontrollare per un cambio di condomino.` : '')
    + (passate.length ? `\n\n⚠️ ${passate.length === 1 ? 'Una spesa ha' : passate.length + ' spese hanno'} una data già passata (${[...new Set(passate.map(s => dataPdf(s.data)))].sort((a, b) => a.split('/').reverse().join() < b.split('/').reverse().join() ? -1 : 1).slice(0, 6).join(', ')}${new Set(passate.map(s => s.data)).size > 6 ? '…' : ''}), in totale ${fmt(cent2(passate.reduce((a, s) => a + importoNum(s.preventivo), 0)))}: le paga chi faceva parte del condominio in quel giorno. Se non le vuoi, annulla e cambia "Quando" o metti a zero quelle date.` : ''),
  { titolo: `Confermi il preventivo ${c.anno}?`, conferma: 'Crea le spese', pericolo: false })) return;
  // Mentre la finestra era aperta qualcun altro può aver confermato: si ricontrolla prima di creare.
  const usati = await controlla();
  if (!usati) return;
  const spese = [...state.spese, ...numeraSpesePreventivo(c.anno, c.spese, usati)];
  const esito = save('cm_spese', spese);
  setState({ spese });
  if (!await esito) return; // il motivo del rifiuto è già a schermo e lo stato è tornato com'era
  if (_prev?.b) [..._prev.b.voci, ..._prev.b.manuali].forEach(v => { delete v.ricrea; }); // ricreate: la richiesta è esaurita
  await salvaBozzaPrev({ confermatoIl: ymdLocale(new Date()) });
  render();
  avvisa(`✅ Preventivo ${c.anno} confermato: create ${c.spese.length} spese previste.`);
}
