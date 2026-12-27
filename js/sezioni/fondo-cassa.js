// Fondo cassa minimo: i soldi che un condominio vuole tenere sempre in cassa per le emergenze.
// Un importo fisso per condominio, che gli amministratori cambiano quando serve (Impostazioni →
// "🛟 Fondo cassa minimo"). A 0, o mai impostato, tutto funziona come prima.
//
//   - Piano rate (entrate.js): le rate chiedono anche quanto manca al fondo e la cassa prevista
//     non deve scendere sotto quella cifra, invece che sotto zero;
//   - Dashboard e Bilancio: avviso quando la cassa è, o sarà, sotto il minimo.
//
// Configurazione in buildings/{b}/impostazioni/cassa: { minimo: 300 }. La legge tutto il condominio
// (l'avviso è per tutti), la scrivono solo gli amministratori.
// Script classico: condivide le variabili globali con gli altri file di js/ (ordine in index.html).

const _fondo = {};         // edificioId → { minimo } (null = mai impostato)
const _fondoInCarico = {};
const _fondoVer = {};      // edificioId → versione letta dal server
const _fondoErrore = {};   // edificioId → true se la lettura non è riuscita

async function caricaFondoCassa(edId = state.edificioAttivo) {
  if (!window._fb?.getDoc || !edId) return;
  try {
    const r = await leggiImpostazione(edId, 'cassa');
    _fondo[edId] = r.dati;
    _fondoVer[edId] = r.firma;
    _fondoErrore[edId] = false;
  } catch (e) {
    if (!(edId in _fondo)) { _fondo[edId] = null; delete _fondoVer[edId]; _fondoErrore[edId] = true; }
    console.warn('Fondo cassa non caricato', e.code || e.message);
  }
}
function assicuraFondoCassa() {
  const ed = state.edificioAttivo;
  if (!state.user || !window._fb?.getDoc || ed in _fondo || _fondoInCarico[ed]) return;
  _fondoInCarico[ed] = true;
  caricaFondoCassa(ed).finally(() => { _fondoInCarico[ed] = false; if (typeof renderPresto === 'function') renderPresto(); });
}

function fondoCassaMinimo(edId = state.edificioAttivo) {
  const n = Number(_fondo[edId]?.minimo);
  return n > 0 && Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

// Quota di ciascuno sul fondo: come una spesa ordinaria di quel giorno. Tabella millesimale principale
// se il condominio usa i millesimi, altrimenti parti uguali. Restituisce Map id → importo.
function quoteFondoCassa(importo, data, attivi) {
  const quote = new Map();
  if (!(importo > 0) || !attivi.length) return quote;
  const presenti = idsDi(condominiAllaData(data));
  const chi = attivi.some(c => presenti.has(c.id)) ? attivi.filter(c => presenti.has(c.id)) : attivi;
  const proposta = millesimiAttiviAlla(data) ? propostaMillesimi(tabelleMillesimi()[0]?.id, data) : null;
  const peso = (c) => proposta ? proposta.split.find(x => x.id === c.id)?.perc || 0 : 1;
  const tot = chi.reduce((a, c) => a + peso(c), 0);
  chi.forEach(c => quote.set(c.id, tot > 0 ? importo * peso(c) / tot : importo / chi.length));
  return quote;
}

// Avviso per Dashboard e Bilancio. `cassa`: quanto c'è oggi (o il saldo stimato a inizio anno);
// `minimoPrevisto` e `quando`: il punto più basso delle previsioni e il primo mese sotto il fondo.
function avvisoFondoCassa({ cassa, minimoPrevisto, quando, stimata }) {
  const f = fondoCassaMinimo();
  if (!f) return '';
  const sotto = Math.round((f - cassa) * 100) / 100;
  let testo = '';
  if (sotto >= 0.01) {
    testo = `<strong>Fondo cassa sotto il minimo.</strong> ${stimata ? 'Saldo stimato a inizio anno' : 'In cassa'} ${fmt(cassa)}, minimo da tenere ${fmt(f)}: mancano ${fmt(sotto)}.`;
  } else if (quando && Math.round((f - minimoPrevisto) * 100) / 100 >= 0.01) {
    testo = `<strong>Il fondo cassa scenderà sotto il minimo ${esc(quando)}.</strong> Minimo da tenere ${fmt(f)}, punto più basso previsto ${fmt(minimoPrevisto)}.`;
  }
  if (!testo) return '';
  const rate = canUserEdit(state.user) ? ' Il piano rate, in Entrate, calcola quanto chiedere per tornare sopra.' : '';
  return `<div class="cf-zero-warn warn avviso-fondo" role="status" style="margin-bottom:1rem"><span>🛟 ${testo}${rate}</span></div>`;
}

// ─── Impostazioni ─────────────────────────────────────────────────
function renderSezioneFondoCassa() {
  return `<div class="section-divider"><h3>🛟 Fondo cassa minimo</h3></div>
    <div class="card" style="padding:1rem 1.25rem;margin-bottom:1.5rem"><div id="fondo-box"><p class="hint">Caricamento…</p></div></div>`;
}

function disegnaFondoCassa() {
  const box = document.getElementById('fondo-box');
  if (!box) return;
  const ed = state.edificioAttivo;
  box.innerHTML = `
    <p class="hint" style="margin:0 0 .75rem;font-size:13px">I soldi da tenere sempre in cassa per le emergenze. Se la cassa scende sotto questa cifra, o sta per farlo, compare un avviso in Dashboard e in Bilancio; il piano rate chiede anche quanto serve per tornarci. Puoi cambiarla quando vuoi: 0 vuol dire nessun minimo.</p>
    <div class="field" style="max-width:240px"><label for="fondo-minimo">Importo da tenere in cassa (€)</label>
      <input type="number" id="fondo-minimo" min="0" step="0.01" inputmode="decimal" value="${esc(fondoCassaMinimo(ed) || 0)}"></div>
    <div id="fondo-err" class="alert alert-warning" role="alert" style="display:none;font-size:13px;margin-top:.75rem"></div>
    <button type="button" class="btn btn-primary" id="fondo-salva" style="width:auto;margin-top:.75rem">Salva</button>`;
  const btn = document.getElementById('fondo-salva');
  btn.onclick = async () => {
    const err = document.getElementById('fondo-err');
    const mostra = (t) => { err.textContent = t; err.style.display = 'block'; };
    err.style.display = 'none';
    const scritto = String(document.getElementById('fondo-minimo').value).trim();
    const minimo = scritto === '' ? 0 : Number(scritto);
    if (!(minimo === 0 || importoValido(scritto)) || minimo > 1000000) { mostra('Scrivi un importo da 0 a 1.000.000, con al massimo due decimali.'); return; }
    const { serverTimestamp, auth } = window._fb;
    btn.disabled = true;
    try {
      if (await impostazioneCambiataAltrove(ed, 'cassa', _fondoVer[ed], 'Fondo cassa minimo',
        (dati, firma) => { _fondo[ed] = dati; _fondoVer[ed] = firma; render(); })) return;
      await scriviImpostazione(ed, 'cassa', { minimo, aggiornatoDa: auth.currentUser?.uid, aggiornatoIl: serverTimestamp() }, _fondoVer[ed]);
      _fondo[ed] = { minimo };
      _fondoErrore[ed] = false;
      avvisa(minimo ? `✅ Salvato: in cassa devono restare almeno ${fmt(minimo)}. Se hai già creato delle rate, in Entrate premi "🔁 Aggiorna proposta".` : '✅ Salvato: nessun fondo cassa minimo.');
      render();
    } catch (e) { mostra('Non salvato: ' + (e.message || e)); } finally { btn.disabled = false; }
  };
}

async function bindSezioneFondoCassa() {
  if (!document.getElementById('fondo-box')) return;
  await caricaFondoCassa(); // sempre dal server all'apertura, come le altre impostazioni
  disegnaFondoCassa();
}
