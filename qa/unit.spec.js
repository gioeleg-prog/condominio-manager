// Test unitari della logica di business di index.html (nessun browser).
// Eseguire con: npx mocha qa/unit.spec.js   (TZ=Europe/Rome impostato sotto)
process.env.TZ = 'Europe/Rome';
const assert = require('assert');
const { loadApp } = require('./load-app');

describe('UNIT — utilità di formato e sicurezza', () => {
  const app = loadApp();
  it('esc() neutralizza i caratteri HTML e conserva lo zero', () => {
    assert.strictEqual(app.esc('<img src=x onerror="a">&'), '&lt;img src=x onerror=&quot;a&quot;&gt;&amp;');
    assert.strictEqual(app.esc(0), '0');
    assert.strictEqual(app.esc(null), '');
    assert.strictEqual(app.esc(false), '');
  });
  it('coloreSicuro() e avatarStyle() non lasciano passare CSS iniettato (audit 2026-10-21)', () => {
    assert.strictEqual(app.coloreSicuro('#3B82F6'), '#3B82F6');
    assert.strictEqual(app.coloreSicuro('#fff'), '#fff');
    assert.strictEqual(app.coloreSicuro('var(--accent)'), 'var(--accent)');
    for (const male of ['red;position:fixed;inset:0', '#fff;background:url(https://x.test/p)', 'url(x)', 'red', '', null, undefined, '#12', 'var(--a);x:y']) {
      assert.strictEqual(app.coloreSicuro(male), '#888888', String(male));
    }
    assert.strictEqual(app.coloreSicuro('x;y', 'var(--accent)'), 'var(--accent)');
    const stile = app.avatarStyle('red;position:fixed;inset:0;z-index:9999');
    assert.ok(!/position|inset|z-index/.test(stile), stile);
    assert.ok(app.avatarStyle('#3B82F6').includes('#3B82F622'));
  });
  it("esc() neutralizza anche l'apice singolo (audit 2026-10-15)", () => {
    assert.strictEqual(app.esc("a'b"), 'a&#39;b');
  });
  it('allegati: un id con apici non esce dagli attributi data-* (audit 2026-10-15)', () => {
    const id = "1' onmouseover='window.__xss=1' x='";
    const a = { id, nome: "f'.pdf", mime: "application/x'<b>", size: 10 };
    for (const html of [app.renderAllegatoItem(a), app.renderAllegatiClip({ allegati: [a] }), app.renderAllegatiChip({ allegati: [a] })]) {
      assert.ok(!html.includes("'1'") && !/onmouseover='/.test(html) && !html.includes('<b>'), html);
      // dataset decodifica le entità: il JSON torna quello originale
      const attr = html.match(/data-view-allegato='([^']*)'/)[1];
      const decoded = attr.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      assert.strictEqual(JSON.parse(decoded).id, id);
    }
  });
  // Audit 2026-10-19
  it('fromDocs(): record con id avvelenato scartato, riferimenti non validi svuotati', () => {
    const bad = '1"><img src=x onerror=alert(1)>';
    const snap = (id, data) => ({ id: String(id), ref: { path: 'buildings/1/expenses/' + id }, data: () => data });
    const out = app.fromDocs([
      snap(10, { id: 10, edificioId: 1, fornitoreId: 3, condominoId: bad, ricGruppoId: '', tabellaMillesimi: 'generale', split: [{ id: 5, perc: 50 }, { id: bad, perc: 1 }] }),
      snap(bad, { id: bad, edificioId: 1 }),
      snap(11, { id: bad, edificioId: 1 }),
      snap('a-1_b.2', { id: 'a-1_b.2', edificioId: 1, _updatedBy: 'u' }),
    ]);
    assert.deepStrictEqual(out.map((r) => r.id), [10, 'a-1_b.2']);
    assert.strictEqual(out[0].fornitoreId, 3);
    assert.strictEqual(out[0].condominoId, null);
    assert.strictEqual(out[0].ricGruppoId, '');
    assert.strictEqual(out[0].tabellaMillesimi, 'generale');
    assert.deepStrictEqual(out[0].split.map((s) => s.id), [5]);
    assert.ok(!('_updatedBy' in out[1]));
  });
  it('visualizzatore: un vecchio allegato con data64 javascript: non finisce in iframe, img o link', () => {
    const js = 'javascript:window.__xss=1';
    assert.strictEqual(app.data64Sicuro({ data64: js }), '');
    assert.strictEqual(app.data64Sicuro({ data64: ' data:application/pdf;base64,AA' }), '');
    assert.strictEqual(app.data64Sicuro({ data64: 'data:image/jpeg;base64,/9j/' }), 'data:image/jpeg;base64,/9j/');
    for (const mime of ['application/pdf', 'image/jpeg']) {
      app.__set('state', { ...app.__get('state'), viewer: { nome: 'f', mime, size: 1, data64: js } });
      const html = app.renderViewer();
      assert.ok(!html.includes('javascript:') && !html.includes('<iframe') && !html.includes('<img'), html);
    }
    // PDF dichiarato ma contenuto di altro tipo: niente anteprima nell'iframe.
    app.__set('state', { ...app.__get('state'), viewer: { nome: 'f', mime: 'application/pdf', size: 1, data64: 'data:text/html;base64,PHA+' } });
    assert.ok(!app.renderViewer().includes('<iframe'));
    app.__set('state', { ...app.__get('state'), viewer: { nome: 'f', mime: 'application/pdf', size: 1, data64: 'data:application/pdf;base64,JVBERi0=' } });
    assert.ok(app.renderViewer().includes('<iframe src="data:application/pdf;base64,JVBERi0="'));
  });
  it('fmt() formatta in euro con due decimali e gestisce valori non numerici', () => {
    assert.match(app.fmt(1234.5), /^€ 1\.?234,50$/);
    assert.strictEqual(app.fmt(undefined), '€ 0,00');
    assert.strictEqual(app.fmt('abc'), '€ NaN');
  });
  it('validatePassword() richiede 8 caratteri, una maiuscola e un numero', () => {
    assert.strictEqual(app.validatePassword('Abcdefg1').length, 0);
    assert.strictEqual(app.validatePassword('abc').length, 3);
  });
});

describe('UNIT — generazione identificativi (newId)', () => {
  const app = loadApp();
  it('100 id generati nello stesso istante sono tutti distinti', () => {
    const ids = Array.from({ length: 100 }, () => app.newId());
    assert.strictEqual(new Set(ids).size, ids.length, `collisioni: ${ids.length - new Set(ids).size}`);
  });
});

describe('UNIT — spese ricorrenti (generaOccorrenze)', () => {
  const app = loadApp();
  const base = (data, frequenza) => ({ id: 1, titolo: 'Pulizie', data, frequenza, preventivo: '100', consuntivo: '100', edificioId: 1 });

  it('mensile dal 15/01 al 31/12: 11 occorrenze, sempre il giorno 15', () => {
    const occ = app.generaOccorrenze(base('2027-01-15', 'mensile'), '2027-12-31');
    assert.strictEqual(occ.length, 11);
    const giorni = occ.map((o) => o.data.slice(8));
    assert.deepStrictEqual([...new Set(giorni)], ['15'], `date: ${occ.map((o) => o.data).join(', ')}`);
  });
  it('mensile dal 31/01: nessuna data salta il mese (fine mese)', () => {
    const occ = app.generaOccorrenze(base('2027-01-31', 'mensile'), '2027-06-30');
    const mesi = occ.map((o) => o.data.slice(0, 7));
    assert.strictEqual(mesi.join(','), '2027-02,2027-03,2027-04,2027-05,2027-06', `date: ${occ.map((o) => o.data).join(', ')}`);
  });
  it('le occorrenze future hanno consuntivo vuoto (solo preventivo)', () => {
    const occ = app.generaOccorrenze(base('2027-01-15', 'trimestrale'), '2027-12-31');
    assert.ok(occ.every((o) => o.consuntivo === '' && o.preventivo === '100'));
  });
  it('settimanale per un anno: id tutti distinti', () => {
    const occ = app.generaOccorrenze(base('2027-01-04', 'settimanale'), '2027-12-31');
    const ids = occ.map((o) => o.id);
    assert.strictEqual(new Set(ids).size, ids.length, `${ids.length - new Set(ids).size} id duplicati su ${ids.length}`);
  });
  it('mensile su 5 anni: non viene troncata in silenzio', () => {
    const occ = app.generaOccorrenze(base('2027-01-15', 'mensile'), '2031-12-31');
    assert.strictEqual(occ.length, 59);
  });
  it('senza data di fine non genera nulla', () => {
    assert.strictEqual(app.generaOccorrenze(base('2027-01-15', 'mensile'), '').length, 0);
  });
});

describe('UNIT — export CSV spese', () => {
  function exportCsv(spese, condomini) {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, condomini, fornitori: [], spese });
    app.esportaSpeseCSV(spese, 't.csv');
    return app.__downloads.find((d) => d.blob).blob.text;
  }
  const cond = [
    { id: 11, nome: 'Rossi', edificioId: 1 }, { id: 12, nome: 'Bianchi', edificioId: 1 },
    { id: 21, nome: 'Verdi', edificioId: 2 },
  ];
  it('quote a parti uguali tra i soli condomini dell\'edificio della spesa', () => {
    const csv = exportCsv([{ id: 1, data: '2027-02-01', titolo: 'Luce', categoria: 'luce_comuni', consuntivo: '100', edificioId: 1 }], cond);
    const riga = csv.split('\r\n')[1].split(';');
    assert.deepStrictEqual(riga.slice(-2), ['50,00', '50,00']);
    assert.ok(!csv.includes('Verdi'), 'un condomino di un altro edificio compare nel CSV');
  });
  it('campi con ; e virgolette sono quotati correttamente', () => {
    const csv = exportCsv([{ id: 1, data: '2027-02-01', titolo: 'A;B "C"', categoria: 'altro', consuntivo: '10', edificioId: 1 }], cond);
    assert.ok(csv.includes('"A;B ""C"""'));
  });
  it('CSV/formula injection: un titolo che inizia con = viene neutralizzato', () => {
    const csv = exportCsv([{ id: 1, data: '2027-02-01', titolo: '=HYPERLINK("http://x","clic")', categoria: 'altro', consuntivo: '10', edificioId: 1 }], cond);
    const titolo = csv.split('\r\n')[1].split(';')[1];
    assert.ok(!/^"?=/.test(titolo), `il campo esportato inizia con "=": ${titolo}`);
  });
});

describe('UNIT — normalizzazione dei record salvati (normalizeRecords)', () => {
  const app = loadApp();
  it('riporta alla forma attesa campi elenco e testo di tipo sbagliato', () => {
    const [v] = app.normalizeRecords([{ id: 1, titolo: 42, argomenti: 'bilancio, facciata', decisioni: [1, 'ok', { x: 1 }], allegati: 'x' }]);
    assert.strictEqual(v.titolo, '42');
    assert.strictEqual(v.argomenti.join('|'), 'bilancio|facciata');
    assert.strictEqual(v.decisioni.join('|'), '1|ok');
    assert.strictEqual(v.allegati.length, 0);
  });
  it('scarta elementi che non sono record e lascia invariati quelli corretti', () => {
    const ok = { id: 2, titolo: 'A', argomenti: ['x'] };
    const out = app.normalizeRecords([null, 'x', ok]);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0], ok);
  });
});

describe('UNIT — saldo e riporto (getSaldoRiporto)', () => {
  it('somma solo i movimenti consuntivati degli anni precedenti dell\'edificio attivo', () => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, condomini: [],
      spese: [
        { data: '2025-03-01', consuntivo: '300', edificioId: 1 },
        { data: '2025-04-01', preventivo: '999', consuntivo: '', edificioId: 1 },
        { data: '2025-04-01', consuntivo: '500', edificioId: 2 },
        { data: '2026-01-10', consuntivo: '50', edificioId: 1 },
      ],
      entrate: [
        { data: '2025-01-10', importo: '1000', edificioId: 1 },
        { data: '2025-06-10', importo: '400', edificioId: 1, previsionale: true },
      ] });
    assert.strictEqual(app.getSaldoRiporto(2026), 700);
  });
});

// Privacy (decisione del 2026-10-15): al salvataggio email e telefono vanno in
// buildings/{b}/contatti/{id}, mai nel record del condomino (js/core/dati.js).
// Le simulazioni descrivono letture (getDoc) e scritture (writeBatch, setDoc): qui diventano la transazione usata dall'app.
const conTransazione = (fb) => ({ getDocFromServer: (ref) => fb.getDoc(ref),
  runTransaction: async (_db, fn) => {
    if (!fb.writeBatch) return fn({ get: (ref) => fb.getDoc(ref), set: (ref, dati, opts) => fb.setDoc(ref, dati, opts) });
    let b = null;
    const batch = () => (b = b || fb.writeBatch());
    const esito = await fn({ get: (ref) => fb.getDoc(ref), set: (ref, dati, opts) => batch().set(ref, dati, opts) });
    if (b) await b.commit();
    return esito;
  }, ...Object.fromEntries(Object.entries(fb).filter(([, v]) => v !== undefined)) });
describe('UNIT — contatti dei condomini separati al salvataggio', () => {
  function conFirebase() {
    const app = loadApp();
    const scritte = [];
    const doc = (_db, ...p) => ({ path: p.join('/'), id: p[p.length - 1] });
    app._fb = conTransazione({ auth: { currentUser: { uid: 'u' } }, db: {}, doc, serverTimestamp: () => 'ORA', deleteField: () => 'TOGLI',
      writeBatch: () => ({ set: (ref, data, opts) => scritte.push({ path: ref.path, data, merge: !!opts }), commit: async () => {} }),
      getDoc: async () => ({ exists: () => false }) });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1 });
    return { app, scritte };
  }
  const anna = { id: 7, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, email: 'Anna@Esempio.it' };

  it('nuovo condomino: due documenti, il condomino senza email, i contatti con emailLower', async () => {
    const { app, scritte } = conFirebase();
    app.setServerSnap('cm_condomini', []);
    await app.saveRecords('cm_condomini', [anna]);
    const m = scritte.find((s) => s.path === 'buildings/1/members/7');
    const c = scritte.find((s) => s.path === 'buildings/1/contatti/7');
    assert.ok(m && c, JSON.stringify(scritte.map((s) => s.path)));
    assert.ok(!('email' in m.data) && !('emailLower' in m.data));
    assert.deepStrictEqual([c.data.email, c.data.emailLower, c.data.nome, c.merge], ['Anna@Esempio.it', 'anna@esempio.it', undefined, false]);
  });
  it('cambio di nome: si scrive solo il condomino (e si tolgono i vecchi campi); cambio di email: solo i contatti', async () => {
    const { app, scritte } = conFirebase();
    app.setServerSnap('cm_condomini', [anna]);
    app.__get('_contattiNoti').add('buildings/1/contatti/7');
    await app.saveRecords('cm_condomini', [{ ...anna, nome: 'Anna R.' }]);
    assert.deepStrictEqual(scritte.map((s) => s.path), ['buildings/1/members/7']);
    assert.deepStrictEqual([scritte[0].data.email, scritte[0].data.emailLower, scritte[0].merge], ['TOGLI', 'TOGLI', true]);
    scritte.length = 0;
    app.setServerSnap('cm_condomini', [anna]);
    await app.saveRecords('cm_condomini', [{ ...anna, email: '' }]);
    assert.deepStrictEqual(scritte.map((s) => s.path), ['buildings/1/contatti/7']);
    assert.deepStrictEqual([scritte[0].data.email, scritte[0].data.emailLower], ['TOGLI', null]);
  });
  it('record non ancora migrato: salvandolo l\'email passa nei contatti; cancellandolo non si perde', async () => {
    const { app, scritte } = conFirebase();
    app.setServerSnap('cm_condomini', [anna]);
    await app.saveRecords('cm_condomini', [{ ...anna, nome: 'Anna R.' }]);
    assert.deepStrictEqual(scritte.map((s) => s.path).sort(), ['buildings/1/contatti/7', 'buildings/1/members/7']);
    assert.strictEqual(scritte.find((s) => s.path.includes('contatti')).data.email, 'Anna@Esempio.it');
    scritte.length = 0;
    const { app: app2, scritte: s2 } = conFirebase();
    app2.setServerSnap('cm_condomini', [anna]);
    await app2.saveRecords('cm_condomini', []);
    const c = s2.find((s) => s.path === 'buildings/1/contatti/7');
    assert.deepStrictEqual([c.data._deleted, c.data.email, s2.find((s) => s.path === 'buildings/1/members/7').data.email], [true, 'Anna@Esempio.it', 'TOGLI']);
  });
});

// Audit 2026-12-27: nota riservata agli amministratori, campi ammessi nelle regole, migrazione.
describe('UNIT — note riservate e campi ammessi', () => {
  function conFirebase() {
    const app = loadApp();
    const scritte = [];
    const doc = (_db, ...p) => ({ path: p.join('/'), id: p[p.length - 1] });
    app._fb = conTransazione({ auth: { currentUser: { uid: 'u' } }, db: {}, doc, serverTimestamp: () => 'ORA', deleteField: () => 'TOGLI',
      writeBatch: () => ({ set: (ref, data, opts) => scritte.push({ path: ref.path, data, merge: !!opts }), commit: async () => {} }),
      getDoc: async () => ({ exists: () => false }) });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1 });
    return { app, scritte };
  }
  const leo = { id: 8, nome: 'Leo', appartamento: 'Int. 2', edificioId: 1 };
  it('la nota va in riservati/, mai nella scheda; tolta la nota si aggiorna solo quel documento; eliminando va via anche lei', async () => {
    const { app, scritte } = conFirebase();
    app.setServerSnap('cm_condomini', [leo]);
    await app.saveRecords('cm_condomini', [{ ...leo, disabled: true, disabledNote: null, notaRiservata: 'Motivo' }]);
    assert.deepStrictEqual(scritte.map((s) => s.path).sort(), ['buildings/1/members/8', 'buildings/1/riservati/8']);
    assert.ok(!('notaRiservata' in scritte.find((s) => s.path.includes('members')).data));
    const r = scritte.find((s) => s.path.includes('riservati')).data;
    assert.deepStrictEqual([r.notaRiservata, r.nome, r.emailLower], ['Motivo', undefined, undefined]);
    scritte.length = 0;
    app.setServerSnap('cm_condomini', [{ ...leo, notaRiservata: 'Motivo' }]);
    await app.saveRecords('cm_condomini', [{ ...leo, notaRiservata: '' }]);
    assert.deepStrictEqual(scritte.map((s) => [s.path, s.data.notaRiservata]), [['buildings/1/riservati/8', 'TOGLI']]);
    scritte.length = 0;
    app.setServerSnap('cm_condomini', [{ ...leo, notaRiservata: 'Motivo' }]);
    await app.saveRecords('cm_condomini', []);
    assert.ok(scritte.find((s) => s.path === 'buildings/1/riservati/8').data._deleted);
  });
  it('nessuna nota: nessun documento in più', async () => {
    const { app, scritte } = conFirebase();
    app.setServerSnap('cm_condomini', [leo]);
    await app.saveRecords('cm_condomini', [{ ...leo, disabled: true, notaRiservata: '' }]);
    assert.deepStrictEqual(scritte.map((s) => s.path), ['buildings/1/members/8']);
  });
  it('dividiNota: la parte del subentro resta, il testo scritto a mano si sposta', () => {
    const { dividiNota } = require('../scripts/lib/note-migration');
    assert.deepStrictEqual(dividiNota('Subentro: Carlo · Verdi dal 01/06/2027 · Trasloco'), { resta: 'Subentro: Carlo · Verdi dal 01/06/2027', riservata: 'Trasloco' });
    assert.deepStrictEqual(dividiNota('Subentro: Carlo dal 01-06-2027'), { resta: 'Subentro: Carlo dal 01-06-2027', riservata: '' });
    assert.deepStrictEqual(dividiNota('Trasferito'), { resta: '', riservata: 'Trasferito' });
    assert.deepStrictEqual(dividiNota(null), { resta: '', riservata: '' });
  });
  it('ogni campo che la pagina scrive nei record è ammesso dalle regole (campiNoti)', () => {
    const fs = require('fs'), path = require('path');
    const regole = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
    const noti = new Set(/'<\|\(\(([\w|]+)\)<\)\*'/.exec(regole)[1].split('|'));
    const app = loadApp();
    const schema = app.__get('RECORD_SCHEMA');
    const attesi = [...Object.keys(schema.arrays), ...schema.text, ...app.__get('CAMPI_A_PARTE'), ...app.__get('CAMPI_ANNO_SPESA'), ...app.__get('CAMPI_ANNO_ENTRATA')];
    // oggetti scritti per intero dalle schede: { id: …newId()…, …, edificioId … }
    const dir = path.join(__dirname, '..', 'js', 'sezioni');
    for (const f of ['condomini', 'documenti', 'entrate', 'fornitori', 'preventivo', 'scadenze', 'spese', 'vita']) {
      const testo = fs.readFileSync(path.join(dir, f + '.js'), 'utf8').replace(/\/\/.*$/gm, '');
      let n = 0;
      for (const m of testo.matchAll(/\bid: ?[^,\n]*newId\(\)[^,]*,/g)) {
        let livello = 1, i = m.index, chiave = '', corpo = '';
        for (; i < testo.length && livello > 0; i++) {
          const ch = testo[i];
          if ('{[('.includes(ch)) livello++;
          if ('}])'.includes(ch)) livello--;
          if (livello === 1) corpo += ch;
        }
        for (const k of corpo.matchAll(/(?:^|,)\s*([A-Za-z_]\w*)\s*(?=[:,}]|$)/g)) { chiave = k[1]; attesi.push(chiave); }
        n++;
      }
      assert.ok(n, f + ': nessun record trovato, il test va aggiornato');
    }
    const mancano = [...new Set(attesi)].filter((k) => !noti.has(k));
    assert.deepStrictEqual(mancano, [], 'campi da aggiungere a campiNoti in firestore.rules');
  });
});

// Correzioni dell'audit dei percorsi di clic (2026-10-16).
describe('UNIT — percorsi di clic', () => {
  it('doppio clic: unClicAllaVolta esegue una volta sola finché non ha finito, poi riattiva il pulsante', async () => {
    const app = loadApp();
    const btn = { dataset: {}, disabled: false };
    let n = 0, fine;
    const lavoro = () => new Promise((r) => { n++; fine = r; });
    const primo = app.unClicAllaVolta(btn, lavoro);
    await app.unClicAllaVolta(btn, lavoro);
    assert.strictEqual(n, 1);
    assert.strictEqual(btn.disabled, true);
    fine(); await primo;
    assert.strictEqual(btn.disabled, false);
    await app.unClicAllaVolta(btn, async () => { n++; });
    assert.strictEqual(n, 2);
  });
  it('"🗑 Elimina" dei condomini ha un gestore', () => {
    const app = loadApp();
    const btn = { dataset: { delCond: '7' } };
    app.document.querySelectorAll = (sel) => (sel === '[data-del-cond]' ? [btn] : []);
    app.document.getElementById = () => null;
    app.bindAzioniCondomini();
    assert.strictEqual(typeof btn.onclick, 'function');
  });
  it('allegati: senza permesso niente cestino; con permesso sì', () => {
    const app = loadApp();
    const f = { id: 1, nome: 'v.pdf', mime: 'application/pdf', size: 10 };
    assert.ok(!app.renderAllegatoItem(f, false, false).includes('data-del-allegato'));
    assert.ok(app.renderAllegatoItem(f, false, true).includes('data-del-allegato'));
    assert.ok(app.renderAllegatoItem(f, false).includes('data-del-allegato'));
  });
  it('allegati: il file si cancella solo dopo che il record è stato salvato', async () => {
    const app = loadApp();
    const cancellati = [];
    app._fb = { storage: {}, ref: (_s, p) => p, deleteObject: async (p) => { cancellati.push(p); } };
    const verbale = { id: 5, allegati: [{ id: 9, nome: 'a.pdf', mime: 'application/pdf', storagePath: 'x/a.pdf' }] };
    app.__set('state', { ...app.__get('state'), verbali: [verbale], modal: null });
    const btn = { dataset: { delAllegato: '{"id":9,"k":"verbali","r":5}' } };
    app.document.querySelectorAll = (sel) => (sel === '[data-del-allegato]' ? [btn] : []);
    for (const esito of [false, true]) {
      app.save = () => Promise.resolve(esito);
      app.setState = () => {};
      app.bindAllegatiInTable([{ records: [verbale], stateKey: 'verbali', appdataKey: 'cm_verbali' }]);
      await btn.onclick();
      await new Promise((r) => setTimeout(r, 0));
      assert.deepStrictEqual(cancellati, esito ? ['x/a.pdf'] : [], 'salvataggio ' + (esito ? 'riuscito' : 'rifiutato'));
    }
  });
  it('spese: la selezione tiene solo le righe visibili con i filtri attuali', () => {
    const app = loadApp();
    const Y = new Date().getFullYear();
    app.__set('state', { ...app.__get('state'), page: 'spese', user: { id: 1, nome: 'A', isAdmin: true, canEdit: true, edificioId: 1 }, edificioAttivo: 1,
      spese: [{ id: 1, titolo: 'Luce', categoria: 'luce', data: Y + '-02-01', edificioId: 1, preventivo: '10' },
        { id: 2, titolo: 'Acqua', categoria: 'acqua', data: Y + '-03-01', edificioId: 1, preventivo: '10' }],
      speseSelezionate: new Set([1, 2]), searchQ: 'luce' });
    app.renderSpese();
    assert.deepStrictEqual([...app.__get('state').speseSelezionate], [1]);
  });
});

describe('UNIT — segnalazione errori (reportClientError)', () => {
  it('non lancia mai eccezioni, anche senza Firebase o senza utente', () => {
    const app = loadApp();
    assert.doesNotThrow(() => app.reportClientError('x'));
    app.__set('state', { ...app.__get('state'), user: { id: 1, nome: 'A' } });
    app._fb = { auth: { currentUser: { uid: 'u' } }, setDoc: () => { throw new Error('rete'); } };
    assert.doesNotThrow(() => app.reportClientError('y'));
  });
  it('invia al massimo 5 segnalazioni e mai due volte la stessa', () => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), user: { id: 1, nome: 'A', edificioId: 1 } });
    const inviate = [];
    app._fb = { auth: { currentUser: { uid: 'u' } }, db: {}, serverTimestamp: () => 'TS', collection: () => ({}), doc: () => ({}),
      setDoc: (_ref, p) => { inviate.push(p.message); return Promise.resolve(); } };
    ['a', 'a', 'b', 'c', 'd', 'e', 'f', 'g'].forEach((m) => app.reportClientError(m));
    assert.strictEqual(inviate.join(','), 'a,b,c,d,e');
  });
});

describe('UNIT — graffetta allegati accanto al titolo (renderAllegatiClip)', () => {
  const app = loadApp();
  const all = (n, nome = 'f.pdf') => Array.from({ length: n }, (_, i) => ({ id: i + 1, nome, mime: 'application/pdf' }));
  it('niente graffetta se la spesa non ha allegati', () => {
    assert.strictEqual(app.renderAllegatiClip({ allegati: [] }), '');
    assert.strictEqual(app.renderAllegatiClip({}), '');
  });
  it('una graffetta per allegato, al massimo 3, poi "+N"', () => {
    assert.strictEqual((app.renderAllegatiClip({ allegati: all(2) }).match(/class="attach-clip"/g) || []).length, 2);
    const h = app.renderAllegatiClip({ allegati: all(5) });
    assert.strictEqual((h.match(/class="attach-clip"/g) || []).length, 3);
    assert.ok(h.includes('+2'));
  });
  it('usa lo stesso data-view-allegato della colonna e fa l\'escape del nome del file', () => {
    const h = app.renderAllegatiClip({ allegati: [{ id: 7, nome: '"><img src=x onerror=alert(1)>\'.pdf' }] });
    assert.ok(h.includes(`data-view-allegato='{&quot;id&quot;:7,&quot;k&quot;:&quot;spese&quot;`));
    assert.ok(!h.includes('<img'), 'nome del file non escapato');
  });
});

describe('UNIT — guida rapida delle pagine', () => {
  const app = loadApp();
  const GUIDA = app.__get('GUIDA');
  const user = (r) => ({ lettura: { nome: 'L' }, mod: { nome: 'M', canEdit: true }, admin: { nome: 'A', isAdmin: true }, super: { nome: 'S', superAdmin: true } }[r]);
  const guida = (page, ruolo) => { app.__set('state', { ...app.__get('state'), page, user: user(ruolo) }); return app.renderGuida(); };

  it('ogni pagina del menu ha la sua guida', () => {
    for (const p of ['dashboard', 'spese', 'entrate', 'bilancio', 'preventivo', 'confronto', 'ricerca', 'fornitori', 'vita', 'documenti', 'condomini', 'registro', 'impostazioni']) {
      assert.ok(GUIDA[p] && GUIDA[p].titolo && GUIDA[p].breve, 'manca la guida di ' + p);
    }
  });
  it('ogni voce ha un livello riconosciuto e un testo', () => {
    const livelli = ['lettura', 'noadmin', 'mod', 'admin', 'super'];
    for (const [p, g] of Object.entries(GUIDA)) {
      for (const v of [...g.trovi, ...g.sapere]) {
        if (Array.isArray(v)) assert.ok(v.length === 2 && livelli.includes(v[0]), `${p}: voce con livello errato ${JSON.stringify(v)}`);
      }
      for (const v of g.fare) {
        assert.ok(Array.isArray(v) && (v.length === 2 || (v.length === 3 && livelli.includes(v[0]))), `${p}: passo errato ${JSON.stringify(v)}`);
      }
    }
  });
  it('chi è in sola lettura non vede le istruzioni per modificare, e viceversa', () => {
    const l = guida('spese', 'lettura'), m = guida('spese', 'mod');
    assert.ok(!l.includes('Aggiungere una spesa') && l.includes('Chiedere una modifica'));
    assert.ok(m.includes('Aggiungere una spesa') && !m.includes('Chiedere una modifica'));
  });
  it('le voci da super admin restano nascoste agli altri ruoli', () => {
    assert.ok(!guida('impostazioni', 'admin').includes('Zona pericolosa'));
    assert.ok(guida('impostazioni', 'super').includes('Zona pericolosa'));
    assert.ok(guida('vita', 'mod').includes('rivolgiti') && !guida('vita', 'admin').includes('Proporre un avviso'));
  });
});

describe('UNIT — più anni (anno passato, corrente, prossimo)', () => {
  const Y = new Date().getFullYear();
  const base = (extra) => {
    const app = loadApp({ now: `${Y}-10-15T12:00:00` }); // data fissa: l'esito non cambia con il mese
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], filterAnno: Y,
      user: { id: 101, nome: 'A', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'A', edificioId: 1 }, { id: 102, nome: 'B', edificioId: 1 }], spese: [], entrate: [], ...extra });
    return app;
  };

  it('annoDi legge l\'anno dal testo della data (niente fuso orario) e scarta le date non valide', () => {
    const app = loadApp();
    assert.strictEqual(app.annoDi('2027-01-01'), 2027);
    assert.strictEqual(app.annoDi('2026-12-31'), 2026);
    assert.ok(Number.isNaN(app.annoDi('')));
    assert.ok(Number.isNaN(app.annoDi(undefined)));
    assert.ok(Number.isNaN(app.annoDi('abc')));
  });
  it('getAnni offre sempre l\'anno prossimo e l\'anno scelto, senza buchi né "NaN"', () => {
    const app = base({ spese: [{ data: `${Y - 2}-05-01`, edificioId: 1 }, { data: 'non-valida', edificioId: 1 }], filterAnno: Y + 3 });
    const anni = app.getAnni();
    assert.ok(!anni.some(Number.isNaN), 'opzione NaN');
    for (let a = Y - 2; a <= Y + 3; a++) assert.ok(anni.includes(a), 'manca ' + a);
    assert.strictEqual(JSON.stringify(anni), JSON.stringify([...anni].sort((a, b) => b - a)));
  });
  it('saldo stimato a inizio anno prossimo: cassa di oggi − spese aperte + versamenti previsti dell\'anno corrente', () => {
    const app = base({
      spese: [
        { data: `${Y}-02-01`, consuntivo: '1000', edificioId: 1 },
        { data: `${Y}-12-01`, preventivo: '400', consuntivo: '', edificioId: 1 },   // ancora da pagare
        { data: `${Y - 1}-06-01`, preventivo: '999', consuntivo: '', edificioId: 1 }, // anno chiuso: non più atteso
        { data: `${Y + 1}-03-01`, preventivo: '700', consuntivo: '', edificioId: 1 }, // dell'anno stimato: escluso
      ],
      entrate: [
        { data: `${Y}-01-10`, importo: '5000', edificioId: 1 },
        { data: `${Y}-12-10`, importo: '300', edificioId: 1, previsionale: true },
      ] });
    const s = app.getSaldoStimatoInizioAnno(Y + 1);
    assert.strictEqual(s.reale, 4000);
    assert.strictEqual(s.speseAperte, 400);
    assert.strictEqual(s.entratePreviste, 300);
    assert.strictEqual(s.stimato, 3900);
    // anno corrente o passato: coincide con il riporto reale
    assert.strictEqual(app.getSaldoStimatoInizioAnno(Y).stimato, app.getSaldoRiporto(Y));
  });
  it('ricorrenza con solo consuntivo: le occorrenze successive hanno quell\'importo come preventivo', () => {
    const app = loadApp();
    const occ = app.generaOccorrenze({ data: `${Y}-11-30`, preventivo: '', consuntivo: '100', frequenza: 'mensile' }, `${Y + 1}-03-01`);
    assert.ok(occ.length >= 3);
    for (const o of occ) { assert.strictEqual(o.preventivo, '100'); assert.strictEqual(o.consuntivo, ''); }
    assert.ok(occ.some((o) => o.data.startsWith(String(Y + 1))), 'deve attraversare il capodanno');
  });
  it('Bilancio con "Tutti gli anni" mostra l\'anno corrente, non una pagina a zero con "· 0"', () => {
    const app = base({ filterAnno: 0, page: 'bilancio', spese: [{ id: 1, data: `${Y}-02-01`, consuntivo: '250', preventivo: '250', edificioId: 1, split: [] }] });
    const h = app.renderBilancio();
    assert.ok(!h.includes('· 0<'), 'etichetta anno 0');
    assert.ok(h.includes(`· ${Y}`));
    assert.ok(h.includes('250,00'));
  });
  it('anno prossimo: nessun mese "passato" e nessun falso allarme "già questo mese"', () => {
    const app = base({ filterAnno: Y + 1, page: 'bilancio', bilancioTab: 'forecast',
      spese: Array.from({ length: 12 }, (_, m) => ({ id: m + 1, data: `${Y + 1}-${String(m + 1).padStart(2, '0')}-15`, preventivo: '1000', consuntivo: '', edificioId: 1, split: [] })),
      entrate: [{ data: `${Y}-01-10`, importo: '5000', edificioId: 1 }] });
    const h = app.renderBilancio();
    assert.ok(!h.includes('già questo mese'));
    assert.ok(!/runway-dot (positive|warning|negative)/.test(h), 'mesi dell\'anno prossimo trattati come passati');
    const d = app.renderDashboard();
    assert.ok(!d.includes('già questo mese'));
    assert.ok(d.includes(`mesi del ${Y + 1}`) && d.includes('stimato a inizio'), 'la Dashboard deve parlare del saldo stimato a inizio anno');
  });
  it('Dashboard con "Tutti gli anni": riporto e saldo dell\'anno corrente (prima riporto azzerato)', () => {
    const app = base({ filterAnno: 0, page: 'dashboard',
      spese: [{ id: 1, data: `${Y - 1}-03-01`, consuntivo: '1000', edificioId: 1 }, { id: 2, data: `${Y}-03-01`, consuntivo: '200', edificioId: 1 }],
      entrate: [{ data: `${Y - 1}-01-10`, importo: '3000', edificioId: 1 }] });
    const d = app.renderDashboard();
    assert.ok(d.includes('2000,00'), 'riporto dell\'anno precedente mancante'); // 3000 − 1000
    assert.ok(d.includes('1800,00'), 'saldo di cassa errato');               // 2000 − 200
  });
  it('"La tua situazione" non conta come versate le rate solo previste', () => {
    const app = base({ page: 'dashboard', user: { id: 103, nome: 'M', edificioId: 1 }, condomini: [{ id: 103, nome: 'M', edificioId: 1 }],
      entrate: [{ data: `${Y}-12-10`, importo: '400', edificioId: 1, condominoId: 103, previsionale: true }] });
    const d = app.renderDashboard();
    const i = d.indexOf('La tua situazione');
    assert.ok(i > 0);
    assert.ok(new RegExp('Versato ' + Y + '</div><div class="sit-valore">€ 0,00').test(d), 'rata prevista contata come versata');
    assert.ok(/Prossima rata<\/div><div class="sit-valore">€ 400,00/.test(d),'la rata prevista compare come prossima rata');
  });
});

describe('UNIT — filtro anni multiplo e Confronto anni', () => {
  const Y = new Date().getFullYear();
  const base = (extra) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }],
      user: { id: 101, nome: 'A', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'A', edificioId: 1 }, { id: 102, nome: 'B', edificioId: 1 }], spese: [], entrate: [], ...extra });
    return app;
  };
  it('normalizza, filtra ed etichetta gli anni scelti', () => {
    const app = base({ filterAnni: ['2026', 2025, 2026, 'x'] });
    assert.strictEqual(JSON.stringify(app.anniSelezionati()), '[2025,2026]');
    assert.ok(app.inAnniSelezionati('2025-12-31') && app.inAnniSelezionati('2026-01-01'));
    assert.ok(!app.inAnniSelezionati('2027-01-01'));
    assert.strictEqual(app.etichettaAnni(), '2025 + 2026');
    assert.strictEqual(app.etichettaAnni([]), 'tutti gli anni');
    app.__set('state', { ...app.__get('state'), filterAnni: [] });
    assert.ok(app.inAnniSelezionati('1999-05-05'), '"Tutti" deve includere ogni anno');
  });
  it('Spese con due anni accesi: lista e totali sommano entrambi gli anni', () => {
    const app = base({ page: 'spese', filterAnni: [Y - 1, Y], spese: [
      { id: 1, titolo: 'Vecchia', data: `${Y - 1}-05-01`, consuntivo: '100', preventivo: '100', categoria: 'pulizie', edificioId: 1, split: [] },
      { id: 2, titolo: 'Nuova', data: `${Y}-05-01`, consuntivo: '50', preventivo: '50', categoria: 'pulizie', edificioId: 1, split: [] },
      { id: 3, titolo: 'Futura', data: `${Y + 1}-05-01`, preventivo: '999', categoria: 'pulizie', edificioId: 1, split: [] } ] });
    const h = app.renderSpese();
    assert.ok(h.includes('Vecchia') && h.includes('Nuova') && !h.includes('Futura'));
    assert.ok(h.includes('150,00'), 'totale consuntivo dei due anni');
  });
  it('anno intero e "da inizio anno a oggi": entrate, uscite, risultato, cassa, scostamento', () => {
    const oggi = new Date();
    const mmgg = String(oggi.getMonth() + 1).padStart(2, '0') + '-' + String(oggi.getDate()).padStart(2, '0');
    const dopo = mmgg === '12-31' ? null : '12-31'; // una data sicuramente dopo oggi nell'anno
    const app = base({
      spese: [
        { data: `${Y - 1}-01-01`, consuntivo: '300', preventivo: '250', tipoSpesa: 'ordinaria', categoria: 'pulizie', edificioId: 1 },
        { data: `${Y - 1}-12-31`, consuntivo: '200', preventivo: '', tipoSpesa: 'straordinaria', categoria: 'tetto', edificioId: 1 },
        { data: `${Y - 1}-06-01`, consuntivo: '', preventivo: '80', tipoSpesa: 'ordinaria', categoria: 'pulizie', edificioId: 1 },
      ],
      entrate: [
        { data: `${Y - 1}-01-02`, importo: '1000', edificioId: 1 },
        { data: `${Y - 1}-11-30`, importo: '40', edificioId: 1, previsionale: true },
      ] });
    const d = app.datiAnnoConfronto(Y - 1, 'anno');
    assert.strictEqual(d.entrateReali, 1000);
    assert.strictEqual(d.usciteCons, 500);
    assert.strictEqual(d.usciteConsOrd, 300);
    assert.strictEqual(d.usciteConsStr, 200);
    assert.strictEqual(d.risultato, 500);
    assert.strictEqual(d.cassaFine, 500);
    assert.strictEqual(d.preventivo, 330);
    assert.strictEqual(d.daConsuntivare, 80);
    assert.strictEqual(d.scostamento, 50); // solo la spesa chiusa con preventivo: 300 − 250
    assert.strictEqual(d.entratePreviste, 40);
    if (dopo) {
      const ytd = app.datiAnnoConfronto(Y - 1, 'ytd');
      assert.strictEqual(ytd.usciteConsStr, 0, 'la spesa del 31/12 non è "da inizio anno a oggi"');
      assert.ok(ytd.usciteCons <= d.usciteCons);
    }
  });
  it('quota per condomino: percentuale salvata, zero se escluso dalla ripartizione, parti uguali senza ripartizione', () => {
    const app = loadApp();
    assert.strictEqual(app.quotaSuSpesa({ split: [{ id: 1, perc: 40 }, { id: 2, perc: 60 }] }, 1, 100, 2), 40);
    assert.strictEqual(app.quotaSuSpesa({ split: [{ id: 1, perc: 100 }] }, 3, 100, 3), 0);
    assert.strictEqual(app.quotaSuSpesa({ split: [] }, 3, 90, 3), 30);
  });
  it('la pagina mostra "—" per i dati reali dell\'anno prossimo e le categorie con l\'importo scelto', () => {
    const app = base({ page: 'confronto', confrontoAnni: [Y, Y + 1], confrontoBase: 'preventivo', spese: [
      { id: 1, data: `${Y + 1}-03-01`, preventivo: '700', consuntivo: '', categoria: 'pulizie', tipoSpesa: 'ordinaria', edificioId: 1, split: [] },
      { id: 2, data: `${Y}-03-01`, preventivo: '500', consuntivo: '450', categoria: 'pulizie', tipoSpesa: 'ordinaria', edificioId: 1, split: [] } ] });
    const h = app.renderConfronto();
    assert.ok(h.includes('cf-vuoto'), 'manca il "—" per l\'anno non iniziato');
    assert.ok(h.includes('700,00') && h.includes('500,00'));
    assert.ok(h.includes('preventivo</span>'), 'badge "preventivo" sull\'anno prossimo');
  });
  it('Entrate con anni non consecutivi: il riporto include gli anni saltati, così il saldo resta la cassa vera', () => {
    const app = base({ page: 'entrate', filterAnni: [Y - 2, Y], condomini: [{ id: 101, nome: 'A', edificioId: 1 }],
      spese: [], entrate: [
        { id: 1, condominoId: 101, importo: '100', data: `${Y - 2}-03-01`, edificioId: 1 },
        { id: 2, condominoId: 101, importo: '200', data: `${Y - 1}-03-01`, edificioId: 1 },
        { id: 3, condominoId: 101, importo: '300', data: `${Y}-03-01`, edificioId: 1 } ] });
    const h = app.renderEntrate();
    assert.ok(h.includes('400,00'), 'versato degli anni scelti (100 + 300)');
    assert.ok(h.includes('200,00'), 'riporto dell\'anno saltato');
    assert.ok(h.includes('600,00'), 'saldo = cassa vera (100 + 200 + 300)');
  });
});

describe('UNIT — export del Confronto anni', () => {
  it('una colonna per anno, importi con la virgola, nomi di categoria protetti dalle formule di Excel', () => {
    const Y = new Date().getFullYear();
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], confrontoAnni: [Y - 1, Y], confrontoPeriodo: 'anno', confrontoBase: 'reale',
      condomini: [], entrate: [{ data: `${Y - 1}-02-01`, importo: '1000', edificioId: 1 }],
      spese: [{ data: `${Y}-02-01`, consuntivo: '250.5', categoria: '=HYPERLINK("x")', edificioId: 1 }] });
    app.esportaConfrontoCSV();
    const blob = app.__downloads.find((d) => d.blob).blob;
    const righe = blob.text.replace(/^﻿/, '').split('\r\n');
    assert.ok(righe.includes(`Sintesi;${Y - 1};${Y}`));
    assert.ok(righe.includes('Entrate reali;1000,00;0,00'));
    assert.ok(righe.some((r) => r.startsWith('"\'=HYPERLINK(""x"")";')), 'categoria non protetta: ' + righe.slice(-1));
    assert.ok(righe.some((r) => r.endsWith(';0,00;250,50')));
  });
});

describe('UNIT — difetti aperti chiusi dopo il riassessment', () => {
  const Y = new Date().getFullYear();
  const base = (extra) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], filterAnno: Y, filterAnni: [Y],
      user: { id: 101, nome: 'A', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'Anna', edificioId: 1 }, { id: 102, nome: 'Bruno', edificioId: 1 }], spese: [], entrate: [], ...extra });
    return app;
  };
  it('meseDi legge il mese dal testo e scarta le date non valide', () => {
    const app = loadApp();
    assert.strictEqual(app.meseDi('2027-01-01'), 0);
    assert.strictEqual(app.meseDi('2026-12-31'), 11);
    assert.ok(Number.isNaN(app.meseDi('')));
  });
  it('riporto per condomino: versamenti reali meno la sua quota delle spese consuntivate degli anni prima', () => {
    const app = base({
      spese: [{ data: `${Y - 1}-05-01`, consuntivo: '1000', split: [{ id: 101, perc: 60 }, { id: 102, perc: 40 }], edificioId: 1 },
        { data: `${Y - 1}-06-01`, preventivo: '500', consuntivo: '', split: [], edificioId: 1 }],
      entrate: [{ data: `${Y - 1}-02-01`, importo: '200', condominoId: 101, edificioId: 1 },
        { data: `${Y - 1}-12-01`, importo: '999', condominoId: 101, edificioId: 1, previsionale: true }] });
    assert.strictEqual(app.riportoCondomino(101, (d) => app.annoDi(d) < Y, 2), -400); // 200 − 600
    assert.strictEqual(app.riportoCondomino(102, (d) => app.annoDi(d) < Y, 2), -400); //   0 − 400
  });
  it('Bilancio per condomino: chi ha un debito dagli anni prima non risulta "in regola"', () => {
    const app = base({ page: 'bilancio', bilancioTab: 'condomini',
      spese: [{ id: 1, data: `${Y - 1}-05-01`, consuntivo: '1000', split: [{ id: 101, perc: 50 }, { id: 102, perc: 50 }], edificioId: 1 },
        { id: 2, data: `${Y}-03-01`, consuntivo: '200', split: [{ id: 101, perc: 50 }, { id: 102, perc: 50 }], edificioId: 1 }],
      entrate: [{ id: 3, data: `${Y}-03-10`, importo: '100', condominoId: 101, edificioId: 1 },
        { id: 4, data: `${Y - 1}-06-10`, importo: '500', condominoId: 102, edificioId: 1 },
        { id: 5, data: `${Y}-03-10`, importo: '100', condominoId: 102, edificioId: 1 }] });
    const h = app.renderBilancio();
    assert.ok(h.includes('Riporto anni prec.'), 'riga del riporto mancante');
    assert.ok(h.includes('-500,00'), 'debito di Anna dagli anni prima (0 − 500)');
    assert.ok(/In regola<\/div><div class="kpi-value"[^>]*>1\/2</.test(h), 'solo Bruno è in pari');
  });
  it('chi non è nella ripartizione di una spesa non paga una parte uguale (totale quote = spesa)', () => {
    const app = base({ page: 'bilancio', bilancioTab: 'condomini',
      condomini: [{ id: 101, nome: 'Anna', edificioId: 1 }, { id: 102, nome: 'Bruno', edificioId: 1 }, { id: 103, nome: 'Carla', edificioId: 1 }],
      spese: [{ id: 1, data: `${Y}-03-01`, consuntivo: '900', split: [{ id: 101, perc: 50 }, { id: 102, perc: 50 }], edificioId: 1 }] });
    const h = app.renderBilancio();
    const i = h.indexOf('Carla');
    assert.ok(i > 0);
    assert.ok(h.slice(i, i + 2500).includes('−€ 0,00'), 'Carla, entrata dopo, non deve avere quota');
  });
  it('"La tua situazione" mostra il debito degli anni precedenti', () => {
    const app = base({ page: 'dashboard', user: { id: 103, nome: 'M', edificioId: 1 }, condomini: [{ id: 103, nome: 'M', edificioId: 1 }],
      spese: [{ data: `${Y - 1}-05-01`, consuntivo: '300', split: [], edificioId: 1 }] });
    const d = app.renderDashboard();
    const i = d.indexOf('La tua situazione');
    assert.ok(d.slice(i, i + 2000).includes('Dagli anni precedenti') && d.slice(i, i + 2000).includes('-300,00'));
  });
  it('Entrate: il totale in verde conta solo i versamenti reali, le rate previste sono a parte', () => {
    const app = base({ page: 'entrate', entrate: [
      { id: 1, data: `${Y}-02-01`, importo: '100', condominoId: 101, edificioId: 1 },
      { id: 2, data: `${Y}-11-01`, importo: '400', condominoId: 101, edificioId: 1, previsionale: true }] });
    const h = app.renderEntrate();
    assert.ok(/Tutti i versamenti<\/h3><div[^>]*><strong[^>]*>€ 100,00/.test(h), 'totale reale');
    assert.ok(h.includes('400,00 previsti'));
  });
  it('Bilancio di un anno chiuso segnala preventivi e rate rimasti aperti', () => {
    const app = base({ page: 'bilancio', bilancioTab: 'overview', filterAnno: Y - 1,
      spese: [{ id: 1, data: `${Y - 1}-05-01`, preventivo: '300', consuntivo: '', edificioId: 1, split: [] }],
      entrate: [{ id: 2, data: `${Y - 1}-06-01`, importo: '50', edificioId: 1, previsionale: true }] });
    const h = app.renderBilancio();
    assert.ok(h.includes('sono rimasti aperti') && h.includes('1 spesa con solo preventivo') && h.includes('1 versamento previsto'));
  });
});

describe('UNIT — ripartizione esatta al 100%', () => {
  it('parti uguali in centesimi: la somma è sempre 100,00%', () => {
    const app = loadApp();
    for (const n of [1, 3, 6, 7, 9, 12]) {
      const p = app.partiUguali(n);
      assert.strictEqual(p.length, n);
      assert.strictEqual(Math.round(p.reduce((a, x) => a + x, 0) * 100), 10000, 'n=' + n);
    }
  });
  it('una ripartizione salvata a 100,02% (6 × 16,67%) chiede esattamente la spesa, non 6 € in più', () => {
    const app = loadApp();
    const split = [1, 2, 3, 4, 5, 6].map((id) => ({ id, perc: 16.67 }));
    const quote = split.map((x) => app.quotaSuSpesa({ split }, x.id, 30000, 6));
    assert.strictEqual(Math.round(quote.reduce((a, q) => a + q, 0) * 100) / 100, 30000);
    // una ripartizione volutamente diversa da 100% (es. 80%) non viene toccata
    assert.strictEqual(app.percEffettiva([{ perc: 50 }, { perc: 30 }], 50), 50);
  });
});

describe('UNIT — spese ricorrenti come serie', () => {
  const Y = new Date().getFullYear();
  const serie = [1, 2, 3, 4].map((m) => ({ id: 70 + m, ricGruppoId: 9, data: `${Y + 1}-0${m}-01`, preventivo: '100', consuntivo: m === 3 ? '100' : '', edificioId: 1, split: [] }));
  const app = loadApp();
  app.__set('state', { ...app.__get('state'), spese: [...serie, { id: 99, data: `${Y + 1}-05-01`, preventivo: '5', edificioId: 1 }] });
  it('successive = stessa serie, dopo questa, non consuntivate', () => {
    const ids = app.occorrenzeSuccessive(serie[0]).map((s) => s.id).sort();
    assert.strictEqual(JSON.stringify(ids), '[72,74]'); // la 73 è consuntivata, la 99 è di un'altra serie
    assert.strictEqual(app.occorrenzeSuccessive(serie[3]).length, 0);
    assert.strictEqual(app.occorrenzeSuccessive({ id: 1, data: '2026-01-01' }).length, 0);
  });
  it('la scheda mostra il riquadro della serie solo se ci sono successive', () => {
    assert.ok(app.renderBoxSerie(serie[0]).includes('2 occorrenze successive'));
    assert.strictEqual(app.renderBoxSerie(serie[3]), '');
  });
});

describe('UNIT — rendiconto annuale', () => {
  const Y = new Date().getFullYear();
  const base = (extra) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [{ id: 5, nome: 'Pulito Srl' }],
      user: { id: 101, nome: 'Anna', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }],
      spese: [
        { id: 1, data: `${Y - 2}-05-01`, consuntivo: '400', split: [], edificioId: 1 },
        { id: 2, data: `${Y - 1}-03-01`, titolo: 'Pulizie', categoria: 'pulizie', tipoSpesa: 'ordinaria', preventivo: '1000', consuntivo: '1100', fornitoreId: 5, split: [{ id: 101, perc: 60 }, { id: 102, perc: 40 }], allegati: [{ id: 1 }], edificioId: 1 },
        { id: 3, data: `${Y - 1}-09-01`, titolo: 'Tetto', categoria: 'tetto', tipoSpesa: 'straordinaria', preventivo: '2000', consuntivo: '', split: [], edificioId: 1 },
        { id: 4, data: `${Y + 1}-02-01`, titolo: 'Assicurazione', categoria: 'assicurazione', tipoSpesa: 'ordinaria', preventivo: '800', consuntivo: '', split: [], edificioId: 1 },
      ],
      entrate: [
        { id: 10, data: `${Y - 2}-01-10`, importo: '1000', condominoId: 101, edificioId: 1 },
        { id: 11, data: `${Y - 1}-02-10`, importo: '500', condominoId: 101, edificioId: 1 },
        { id: 12, data: `${Y - 1}-12-10`, importo: '300', condominoId: 102, edificioId: 1, previsionale: true },
      ], ...extra });
    return app;
  };
  it('anno chiuso: cassa iniziale + versamenti - spese consuntivate = cassa finale', () => {
    const d = base().datiRendiconto(Y - 1);
    assert.strictEqual(d.preventivo, false);
    assert.strictEqual(d.riporto, 600);          // 1000 - 400
    assert.strictEqual(d.entrate, 500);
    assert.strictEqual(d.uscite, 1100);
    assert.strictEqual(d.cassaFine, 0);          // 600 + 500 - 1100
    assert.strictEqual(d.usciteOrd, 1100);
    assert.strictEqual(d.daConsuntivare, 2000);
    assert.strictEqual(d.chiuseCons - d.chiusePrev, 100);
    assert.strictEqual(d.entratePreviste, 300);
    assert.strictEqual(JSON.stringify(d.categorie.map((c) => c.tipo + ':' + c.categoria)), JSON.stringify(['ordinaria:Pulizie', 'straordinaria:Rifacimento tetto']));
  });
  it('riparto: quote dalla ripartizione, riporto per condomino e saldo', () => {
    const d = base().datiRendiconto(Y - 1);
    const a = d.riparto.find((r) => r.nome === 'Anna'), b = d.riparto.find((r) => r.nome === 'Bruno');
    assert.strictEqual(a.dovuto, 660); assert.strictEqual(b.dovuto, 440);
    assert.strictEqual(a.riporto, 800);          // 1000 versati - 200 (metà dei 400 senza ripartizione)
    assert.strictEqual(a.saldo, 800 + 500 - 660);
    assert.strictEqual(b.saldo, -200 - 440);     // la rata prevista non conta
  });
  it('registri del dettagliato: spese con fornitore e allegati, versamenti reali separati dai previsti', () => {
    const d = base().datiRendiconto(Y - 1);
    assert.strictEqual(d.registroSpese.length, 2);
    assert.strictEqual(d.registroSpese[0].fornitore, 'Pulito Srl');
    assert.strictEqual(d.registroSpese[0].allegati, 1);
    assert.strictEqual(d.registroVersamenti.length, 1);
    assert.strictEqual(d.registroPrevisti.length, 1);
  });
  it('anno prossimo: diventa bilancio preventivo con gli importi a preventivo', () => {
    const d = base().datiRendiconto(Y + 1);
    assert.strictEqual(d.preventivo, true);
    assert.strictEqual(d.uscite, 800);
    assert.strictEqual(d.riparto.find((r) => r.nome === 'Anna').dovuto, 400);
  });
  it('la scheda si chiama "Bilancio preventivo" per l\'anno prossimo, senza consuntivo nel dettagliato', () => {
    const app = loadApp();
    assert.strictEqual(app.nomeDocRendiconto(Y + 1), 'Bilancio preventivo');
    assert.strictEqual(app.nomeDocRendiconto(Y), 'Rendiconto');
    assert.ok(!app.descDettaglioRendiconto(Y + 1).includes('consuntivo'));
    assert.ok(app.descDettaglioRendiconto(Y - 1).includes('consuntivo'));
  });
  it('importi nel PDF sempre con il punto delle migliaia e la virgola dei decimali', () => {
    const app = loadApp();
    assert.strictEqual(app.euroPdf(1234.5), '€ 1.234,50');
    assert.strictEqual(app.euroPdf(-32950), '-€ 32.950,00');
    assert.strictEqual(app.euroPdf(0), '€ 0,00');
    assert.strictEqual(app.dataPdf('2026-03-31'), '31/03/2026');
  });
});

describe('UNIT — estratto conto del condomino', () => {
  const Y = new Date().getFullYear();
  const app = loadApp();
  app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [],
    user: { id: 101, nome: 'Anna', isAdmin: true, canEdit: true, edificioId: 1 },
    condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }],
    spese: [
      { id: 1, data: `${Y - 2}-05-01`, consuntivo: '400', split: [], edificioId: 1 },
      { id: 2, data: `${Y - 1}-03-01`, titolo: 'Pulizie', categoria: 'pulizie', tipoSpesa: 'ordinaria', preventivo: '1000', consuntivo: '1100', split: [{ id: 101, perc: 60 }, { id: 102, perc: 40 }], edificioId: 1 },
      { id: 3, data: `${Y - 1}-09-01`, titolo: 'Tetto', categoria: 'tetto', tipoSpesa: 'straordinaria', preventivo: '2000', consuntivo: '1500', split: [], edificioId: 1 },
      { id: 4, data: `${Y - 1}-11-01`, titolo: 'Ascensore', categoria: 'ascensore', tipoSpesa: 'ordinaria', preventivo: '600', consuntivo: '', split: [], edificioId: 1 },
    ],
    entrate: [
      { id: 10, data: `${Y - 2}-01-10`, importo: '1000', condominoId: 101, edificioId: 1 },
      { id: 11, data: `${Y - 1}-03-01`, importo: '500', condominoId: 101, descrizione: 'Rata 1', edificioId: 1 },
      { id: 12, data: `${Y - 1}-12-10`, importo: '300', condominoId: 101, edificioId: 1, previsionale: true },
    ] });
  const d = app.datiEstratto(101, Y - 1);
  it('riepilogo: saldo iniziale, quote ordinarie e straordinarie, versamenti, saldo finale', () => {
    assert.strictEqual(d.riporto, 800);            // 1000 - 200
    assert.strictEqual(d.quoteOrd, 660);           // 60% di 1100
    assert.strictEqual(d.quoteStr, 750);           // metà di 1500
    assert.strictEqual(d.versato, 500);
    assert.strictEqual(d.saldo, 800 - 660 - 750 + 500);
  });
  it('movimenti in ordine di data con saldo progressivo (nello stesso giorno prima il versamento)', () => {
    assert.strictEqual(JSON.stringify(d.movimenti.map((m) => m.tipo)), JSON.stringify(['versamento', 'quota', 'quota']));
    assert.strictEqual(d.movimenti[0].saldo, 1300);
    assert.strictEqual(d.movimenti.at(-1).saldo, d.saldo);
    assert.ok(d.movimenti[1].dettaglio.includes('60%'));
  });
  it('prossime scadenze: quota sulle spese da consuntivare e rate previste, fuori dal saldo', () => {
    assert.strictEqual(d.quotaPrevista, 300);      // metà di 600
    assert.strictEqual(d.ratePreviste, 300);
  });
  it('il saldo coincide con quello del riparto nel rendiconto dello stesso anno', () => {
    const r = app.datiRendiconto(Y - 1).riparto.find((x) => x.nome === 'Anna');
    assert.ok(Math.abs(r.saldo - d.saldo) < 0.001);
  });
});

describe('UNIT — ricerca nel sito e tema', () => {
  const Y = new Date().getFullYear();
  const base = (user) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], user,
      condomini: [{ id: 101, nome: 'Anna Rossi', appartamento: 'Int. 1', email: 'anna@x.it', edificioId: 1 }, { id: 201, nome: 'Altro Edificio', edificioId: 2 }],
      fornitori: [{ id: 5, nome: 'Ascensore Rapido Srl', categoria: 'altro', note: 'chiamare la mattina', edificioId: 1 }],
      spese: [
        { id: 1, data: `${Y}-03-01`, titolo: 'Manutenzione ascensore', descrizione: 'Revisione semestrale', consuntivo: '1200', fornitoreId: 5, categoria: 'ascensore', edificioId: 1, allegati: [{ id: 9, nome: 'fattura-ascensore.pdf' }] },
        { id: 2, data: `${Y}-04-01`, titolo: 'Pulizie', consuntivo: '300', categoria: 'pulizie', edificioId: 1 },
        { id: 3, data: `${Y}-04-01`, titolo: 'Ascensore altro edificio', consuntivo: '50', edificioId: 2 },
      ],
      entrate: [{ id: 10, data: `${Y}-02-01`, importo: '450', condominoId: 101, descrizione: 'Rata perché in ritardo', edificioId: 1 }],
      bacheca: [{ id: 20, titolo: 'Fermo ascensore', testo: 'Lunedì mattina', data: `${Y}-05-01`, edificioId: 1 }],
      verbali: [{ id: 30, titolo: 'Assemblea', argomenti: ['ascensore', 'facciata'], decisioni: ['approvato'], data: `${Y}-03-20`, edificioId: 1 }],
      lavori: [], delibere: [] });
    return app;
  };
  const admin = { id: 101, nome: 'Anna', isAdmin: true, canEdit: true, edificioId: 1 };
  const membro = { id: 102, nome: 'Bruno', edificioId: 1 };
  it('trova in più sezioni, senza maiuscole e accenti, solo nel condominio attivo', () => {
    const r = base(admin).cercaNelSito('ASCENSORE');
    const k = Object.fromEntries(r.gruppi.map((g) => [g.chiave, g.voci.length]));
    assert.strictEqual(k.spese, 1, 'la spesa dell\'altro edificio non deve comparire');
    assert.strictEqual(k.fornitori, 1);
    assert.strictEqual(k.avvisi, 1);
    assert.strictEqual(k.verbali, 1);
    assert.strictEqual(base(admin).cercaNelSito('perche').gruppi[0].chiave, 'entrate');
  });
  it('più parole = tutte presenti; importi, date e nomi degli allegati', () => {
    const app = base(admin);
    assert.strictEqual(app.cercaNelSito('ascensore revisione').gruppi.length, 1);
    assert.strictEqual(app.cercaNelSito('1.200,00').gruppi[0].voci[0].id, 1);
    assert.strictEqual(app.cercaNelSito('fattura-ascensore').gruppi[0].voci[0].id, 1);
    assert.strictEqual(app.cercaNelSito('01/02/' + Y).gruppi[0].chiave, 'entrate');
    assert.strictEqual(app.cercaNelSito('a').gruppi.length, 0, 'una lettera sola non cerca');
  });
  it('i condomini compaiono solo a chi amministra', () => {
    assert.ok(base(admin).cercaNelSito('anna').gruppi.some((g) => g.chiave === 'condomini'));
    assert.ok(!base(membro).cercaNelSito('anna').gruppi.some((g) => g.chiave === 'condomini'));
    assert.ok(!base(admin).cercaNelSito('altro edificio').gruppi.some((g) => g.chiave === 'condomini'));
  });
  it('l\'evidenziazione è sicura: il testo passa dall\'escape', () => {
    const app = loadApp();
    assert.strictEqual(app.evidenzia('<b>Ascensore</b>', ['ascensore']), '&lt;b&gt;<mark>Ascensore</mark>&lt;/b&gt;');
    assert.strictEqual(app.evidenzia('Perché', ['perche']), '<mark>Perché</mark>');
  });
  it('tema: scelta non valida o assente = automatico; senza scuro del dispositivo resta chiaro', () => {
    const app = loadApp();
    assert.strictEqual(app.temaScelto(), 'auto');
    assert.strictEqual(typeof app.interruttoreTema, 'function');
    assert.ok(app.renderInterruttoreTema().includes('role="switch"') && app.renderInterruttoreTema().includes('aria-checked="false"'));
  });
});

describe('UNIT — subentri (date di ingresso e uscita)', () => {
  const Y = new Date().getFullYear();
  const P = Y - 1; // anno del subentro
  const base = () => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [],
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [
        { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, disabled: true, dataUscita: `${P}-07-01` },
        { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
        { id: 103, nome: 'Carlo', appartamento: 'Int. 1', edificioId: 1, dataIngresso: `${P}-07-01` },
      ],
      spese: [
        { id: 1, data: `${P}-03-01`, titolo: 'Pulizie', categoria: 'pulizie', tipoSpesa: 'ordinaria', consuntivo: '600', split: [], edificioId: 1 },
        { id: 2, data: `${P}-07-01`, titolo: 'Luce', categoria: 'luce', tipoSpesa: 'ordinaria', consuntivo: '400', split: [], edificioId: 1 },
        { id: 3, data: `${Y}-02-01`, titolo: 'Tetto', categoria: 'tetto', tipoSpesa: 'straordinaria', preventivo: '1000', consuntivo: '', split: [], edificioId: 1 },
      ],
      entrate: [{ id: 10, data: `${P}-02-01`, importo: '300', condominoId: 101, edificioId: 1 }] });
    return app;
  };
  it('attivo alla data: il giorno di uscita appartiene già a chi entra', () => {
    const app = base();
    const [anna, , carlo] = app.__get('state').condomini;
    assert.ok(app.attivoAllaData(anna, `${P}-06-30`) && !app.attivoAllaData(anna, `${P}-07-01`));
    assert.ok(!app.attivoAllaData(carlo, `${P}-06-30`) && app.attivoAllaData(carlo, `${P}-07-01`));
    assert.ok(app.attivoNellAnno(anna, P) && !app.attivoNellAnno(anna, Y));
    assert.ok(app.attivoNellAnno(carlo, P) && !app.attivoNellAnno(carlo, P - 1));
  });
  it('archiviato senza data di uscita: escluso da oggi in poi, presente nel passato', () => {
    const app = base();
    const c = { id: 9, disabled: true, disabledOn: `${Y}-01-15T10:00:00.000Z` };
    assert.ok(app.attivoAllaData(c, `${Y}-01-14`) && !app.attivoAllaData(c, `${Y}-01-15`));
  });
  it('spese senza ripartizione divise tra chi abitava alla data della spesa', () => {
    const app = base();
    const [s1, s2] = app.__get('state').spese;
    assert.strictEqual(app.quotaSuSpesa(s1, 101, 600, 2), 300);
    assert.strictEqual(app.quotaSuSpesa(s1, 103, 600, 2), 0);
    assert.strictEqual(app.quotaSuSpesa(s2, 101, 400, 2), 0);
    assert.strictEqual(app.quotaSuSpesa(s2, 103, 400, 2), 200);
  });
  it('rendiconto dell\'anno del subentro: riparto con chi esce e chi entra, quote corrette', () => {
    const d = base().datiRendiconto(P);
    const q = Object.fromEntries(d.riparto.map((r) => [r.nome, r.dovuto]));
    assert.deepStrictEqual(q, { Anna: 300, Bruno: 500, Carlo: 200 });
    const dn = base().datiRendiconto(Y);
    assert.deepStrictEqual(dn.riparto.map((r) => r.nome).sort(), ['Bruno', 'Carlo']);
  });
  it('estratto conto di chi è uscito e di chi è entrato coerente con il riparto', () => {
    const app = base();
    for (const [id, nome] of [[101, 'Anna'], [103, 'Carlo']]) {
      const e = app.datiEstratto(id, P);
      const r = app.datiRendiconto(P).riparto.find((x) => x.nome === nome);
      assert.ok(Math.abs(e.saldo - r.saldo) < 0.001, `${nome}: ${e.saldo} vs ${r.saldo}`);
    }
  });
  it('subentro in ritardo: passano le quote dalla data in poi, anche già pagate, dopo averne mostrato elenco e totale (103)', async () => {
    const app = base();
    const st = app.__get('state');
    app.__set('state', { ...st,
      condomini: [{ id: 201, nome: 'Dario', appartamento: 'Int. 3', edificioId: 1, color: '#000' }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }],
      spese: [
        { id: 1, data: `${Y}-01-10`, consuntivo: '100', split: [{ id: 201, perc: 50 }, { id: 102, perc: 50 }], edificioId: 1 },
        { id: 2, data: `${Y}-03-10`, consuntivo: '', preventivo: '200', split: [{ id: 201, perc: 50 }, { id: 102, perc: 50 }], edificioId: 1 },
        { id: 3, data: `${Y - 1}-12-10`, consuntivo: '', preventivo: '200', split: [{ id: 201, perc: 50 }, { id: 102, perc: 50 }], edificioId: 1 },
      ] });
    const salvati = {};
    app.save = (k, v) => { salvati[k] = v; };
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    app.__set('state', { ...app.__get('state'), modal: { type: 'subentro', data: { id: 201 } } });
    const campi = { 'btn-sub-conferma': { dataset: { cond: '201' } }, 'sub-data': { value: `${Y}-01-01` }, 'sub-nome': { value: 'Elena' },
      'sub-email': { value: 'elena@esempio.it' }, 'sub-ruolo': { value: 'lettura' }, 'sub-passa': { checked: true }, 'sub-err': { style: {} } };
    app.document.getElementById = (id) => campi[id] || null;
    app.bindSchedaSubentro();
    const domande = [], prima = app.__get('state');
    app.chiedi = async (t) => { domande.push(t); return false; };
    await campi['btn-sub-conferma'].onclick();
    assert.strictEqual(app.__get('state'), prima, 'senza conferma non cambia nulla');
    app.chiedi = async () => true;
    await campi['btn-sub-conferma'].onclick();
    const s = app.__get('state');
    const dario = s.condomini.find((c) => c.id === 201), elena = s.condomini.find((c) => c.nome === 'Elena');
    assert.ok(dario.disabled && dario.dataUscita === `${Y}-01-01` && /Subentro: Elena/.test(dario.disabledNote));
    assert.strictEqual(elena.appartamento, 'Int. 3'); assert.strictEqual(elena.dataIngresso, `${Y}-01-01`);
    assert.strictEqual(elena.canEdit, false); assert.strictEqual(elena.edificioId, 1);
    const split = (id) => s.spese.find((x) => x.id === id).split;
    assert.strictEqual(split(1).find((x) => x.id === 201).perc, 0);    // già pagata, ma dopo la vendita: è di chi entra
    assert.strictEqual(split(1).find((x) => x.id === elena.id).perc, 50);
    assert.ok(/spesa pagata[\s\S]*Totale: [^\n]*50,00/.test(domande.join()), domande.join());
    assert.strictEqual(split(3).find((x) => x.id === 201).perc, 50);   // precedente al subentro
    assert.strictEqual(split(2).find((x) => x.id === 201).perc, 0);
    assert.strictEqual(split(2).find((x) => x.id === elena.id).perc, 50);
    assert.ok(salvati.cm_condomini && salvati.cm_spese);
    assert.strictEqual(s.modal, null);
  });
});

describe('UNIT — subentro solo per amministratori', () => {
  const casi = [
    ['lettura', { id: 102, canEdit: false, isAdmin: false }, false],
    ['modifica', { id: 102, canEdit: true, isAdmin: false }, false],
    ['amm. edificio', { id: 102, canEdit: true, isAdmin: true }, true],
    ['super admin', { id: 900, superAdmin: true }, true],
  ];
  for (const [nome, user, puo] of casi) {
    it(`${nome}: ${puo ? 'può' : 'non può'} registrare un subentro`, () => {
      const app = loadApp();
      app.__set('state', { ...app.__get('state'), edificioAttivo: 1, user: { ...user, edificioId: 1 },
        condomini: [{ id: 201, nome: 'Dario', appartamento: 'Int. 3', edificioId: 1 }], spese: [], entrate: [],
        modal: { type: 'subentro', data: { id: 201, nome: 'Dario', edificioId: 1 } } });
      const salvati = {};
      app.save = (k, v) => { salvati[k] = v; };
      app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
      const campi = { 'btn-sub-conferma': { dataset: { cond: '201' } }, 'sub-data': { value: '2027-01-01' }, 'sub-nome': { value: 'Elena' },
        'sub-email': { value: '' }, 'sub-ruolo': { value: 'lettura' }, 'sub-passa': { checked: true }, 'sub-err': { style: {} } };
      app.document.getElementById = (id) => campi[id] || null;
      assert.strictEqual(app.renderModalSubentro({ id: 201, nome: 'Dario', edificioId: 1 }).includes('btn-sub-conferma'), puo);
      app.bindSchedaSubentro();
      if (campi['btn-sub-conferma'].onclick) campi['btn-sub-conferma'].onclick();
      assert.strictEqual(!!salvati.cm_condomini, puo);
      assert.strictEqual(app.__get('state').condomini.some((c) => c.nome === 'Elena'), puo);
    });
  }
});

describe('UNIT — grafici a colonne', () => {
  const app = loadApp();
  it('asse con valori puliti, sempre con lo zero', () => {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(app.grafScala(0, 3600))), { min: 0, max: 4000, tacche: [0, 1000, 2000, 3000, 4000] });
    const neg = app.grafScala(-1100, 600);
    assert.ok(neg.min <= -1100 && neg.max >= 600 && neg.tacche.includes(0), JSON.stringify(neg));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(app.grafScala(0, 0).tacche)), [0, 0.25, 0.5, 0.75, 1]);
    assert.strictEqual(app.grafEuroAsse(25000), '€ 25k');
    assert.strictEqual(app.grafEuroAsse(-500), '−€ 500');
  });
  it('cassa mensile: legenda, dettaglio per mese, tabella dei valori; previsioni in tinta chiara', () => {
    const mesi = ['Gen', 'Feb'].map((mese, m) => ({ mese, incassi: 500 * (m + 1), incPrevis: 200, cons: 300, prevForecast: 0, isCurrent: m === 1 }));
    const html = app.graficoCassaMensile(mesi, { titolo: 'Andamento <prova>' });
    assert.match(html, /Andamento &lt;prova&gt;/);
    assert.strictEqual((html.match(/class="graf-gruppo/g) || []).length, 2);
    assert.match(html, /graf-gruppo oggi/);
    for (const v of ['Entrate reali', 'Entrate previste', 'Uscite reali', 'Uscite da consuntivare']) assert.ok(html.includes(`</i>${v}</li>`), v);
    assert.match(html, /aria-label="Feb \(mese in corso\): Entrate reali € 1000,00; Entrate previste € 200,00/);
    assert.match(html, /graf-pezzo tenue/);
    assert.match(html, /<summary>Valori in tabella<\/summary>/);
    assert.ok(!/style="[^"]*height:0\.00%/.test(html), 'un valore zero non disegna pezzi');
  });
  it('valori negativi scendono sotto lo zero; una sola serie senza legenda', () => {
    const html = app.graficoBarre({ aria: 'x', legenda: [{ colore: 'red', nome: 'Cassa' }],
      gruppi: [{ etichetta: 'Gen', colonne: [[{ valore: -300, colore: 'red' }]], tip: { titolo: 'Gen', righe: [] } }] });
    assert.match(html, /graf-pezzo neg/);
    assert.ok(!html.includes('graf-legenda'));
  });
});

describe('UNIT — icone dei pulsanti e finestre dell\'app', () => {
  const app = loadApp();
  it('emoji dei pulsanti → icona: matita per modificare, cestino per eliminare', () => {
    assert.strictEqual(JSON.stringify(app.iconaPerEmoji('✏', '✏️')), JSON.stringify(['matita', 'Modifica']));
    assert.strictEqual(JSON.stringify(app.iconaPerEmoji('🗑', '🗑')), JSON.stringify(['cestino', 'Elimina', 'ico-elimina']));
    assert.strictEqual(app.iconaPerEmoji('🔁', '🔁 Subentro')[0], 'scambio');
    assert.strictEqual(app.iconaPerEmoji('📊', '📊 Esporta Excel')[0], 'foglio');
    assert.strictEqual(app.iconaPerEmoji('⏸', '⏸ Archivia')[0], 'archivio');
    assert.strictEqual(app.iconaPerEmoji('⏸', '⏸')[0], 'disabilita');
    assert.strictEqual(app.iconaPerEmoji('▶', '▶ Riabilita')[0], 'riabilita');
    assert.strictEqual(app.iconaPerEmoji('▶', '▶ Riattiva')[0], 'riattiva');
    assert.strictEqual(app.iconaPerEmoji('🏠', '🏠'), null);
  });
  it('icona SVG nascosta ai lettori di schermo', () => {
    assert.match(app.ico('cestino', 'ico-elimina'), /^<svg class="ico ico-elimina"[^>]*aria-hidden="true"/);
  });
  it('tipo di avviso dal messaggio e emoji iniziale tolta', () => {
    assert.strictEqual(app._tipoMessaggio('✅ Subentro registrato'), 'ok');
    assert.strictEqual(app._tipoMessaggio('⚠️ Salvataggio non riuscito: rete'), 'errore');
    assert.strictEqual(app._tipoMessaggio('⚠️ Attenzione al saldo'), 'attenzione');
    assert.strictEqual(app._tipoMessaggio('Nessuna spesa da esportare.'), 'info');
    assert.strictEqual(app.__get('_togliEmoji')('⚠️ Testo'), 'Testo');
  });
  it('nessuna finestrella del browser rimasta nel codice dell\'app', () => {
    const fs = require('fs'), path = require('path');
    const { appScripts } = require('./load-app');
    const usi = appScripts().filter((f) => !/dialoghi\.js$/.test(f))
      .filter((f) => /(^|[^a-zA-Z_.$-])(alert|confirm|prompt)\(/m.test(fs.readFileSync(path.join(__dirname, '..', f), 'utf8')));
    assert.deepStrictEqual(usi, []);
  });
});

describe('UNIT — tabelle millesimali', () => {
  const Y = new Date().getFullYear();
  const base = (cfg) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [],
      user: { id: 101, nome: 'Anna', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [
        { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 },
        { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
        { id: 103, nome: 'Carlo', appartamento: 'Piano terra', edificioId: 1 },
      ],
      spese: [
        { id: 1, data: `${Y - 1}-05-01`, categoria: 'pulizie', preventivo: '300', consuntivo: '', split: [{ id: 101, perc: 33.34 }, { id: 102, perc: 33.33 }, { id: 103, perc: 33.33 }], edificioId: 1 },
        { id: 2, data: `${Y}-02-01`, categoria: 'pulizie', preventivo: '300', consuntivo: '300', split: [{ id: 101, perc: 33.34 }, { id: 102, perc: 33.33 }, { id: 103, perc: 33.33 }], edificioId: 1 },
        { id: 3, data: `${Y}-11-01`, categoria: 'ascensore', preventivo: '1000', consuntivo: '', split: [{ id: 101, perc: 33.34 }, { id: 102, perc: 33.33 }, { id: 103, perc: 33.33 }], edificioId: 1 },
      ],
      entrate: [] });
    if (cfg) app.__get('_millesimi')[1] = cfg;
    return app;
  };
  const CFG = { attivo: true, dal: `${Y}-01-01`, categorie: { ascensore: 'asc' }, tabelle: [
    { id: 'generale', nome: 'Generale', valori: { 'int. 1': 400, 'int. 2': 350, 'piano terra': 250 } },
    { id: 'asc', nome: 'Ascensore', valori: { 'int. 1': 600, 'int. 2': 400, 'piano terra': 0 } },
  ] };

  it('percentuali da pesi: proporzionali e sempre 100,00 esatto', () => {
    const app = base();
    const p = app.percDaPesi([1, 1, 1]);
    assert.strictEqual(Math.round(p.reduce((a, b) => a + b, 0) * 100), 10000);
    assert.strictEqual(JSON.stringify(app.percDaPesi([400, 350, 250])), JSON.stringify([40, 35, 25]));
    assert.strictEqual(JSON.stringify(app.percDaPesi([0, 0])), JSON.stringify([0, 0]));
  });

  it('condominio senza millesimi: nessuna proposta e nessun calcolo diverso', () => {
    const app = base(null);
    assert.strictEqual(app.millesimiAttiviAlla(`${Y}-06-01`), false);
    assert.strictEqual(app.millesimiDi({ appartamento: 'Int. 1', edificioId: 1 }).length, 0);
    const s = { data: `${Y}-06-01`, split: [], edificioId: 1 };
    assert.strictEqual(app.quotaSuSpesa(s, 101, 300, 3), 100);
  });

  it('proposta per la tabella della categoria; chi ha 0 non paga; nome dell\'appartamento senza maiuscole', () => {
    const app = base(CFG);
    assert.strictEqual(app.tabellaPerCategoria('ascensore'), 'asc');
    assert.strictEqual(app.tabellaPerCategoria('pulizie'), 'generale');
    const g = app.propostaMillesimi('generale', `${Y}-06-01`);
    assert.strictEqual(JSON.stringify(g.split.map((x) => x.perc)), JSON.stringify([40, 35, 25]));
    const a = app.propostaMillesimi('asc', `${Y}-06-01`);
    assert.strictEqual(JSON.stringify(a.split.map((x) => x.perc)), JSON.stringify([60, 40, 0]));
    assert.strictEqual(JSON.stringify(a.senza), JSON.stringify(['Carlo']));
  });

  it('valgono solo dalla data di attivazione', () => {
    const app = base(CFG);
    assert.strictEqual(app.millesimiAttiviAlla(`${Y - 1}-12-31`), false);
    assert.strictEqual(app.millesimiAttiviAlla(`${Y}-01-01`), true);
    assert.strictEqual(app.millesimiAttiviAlla(`${Y}-06-01`, 2), false, 'altro condominio');
  });

  it('subentro: il nuovo proprietario eredita i millesimi dell\'appartamento', () => {
    const app = base(CFG);
    const st = app.__get('state');
    app.__set('state', { ...st, condomini: [
      { ...st.condomini[0], disabled: true, dataUscita: `${Y}-07-01` },
      st.condomini[1], st.condomini[2],
      { id: 104, nome: 'Dora', appartamento: 'Int. 1', edificioId: 1, dataIngresso: `${Y}-07-01` },
    ] });
    const p = app.propostaMillesimi('generale', `${Y}-08-01`);
    assert.strictEqual(p.split.find((x) => x.id === 104).perc, 40);
    assert.ok(!p.split.some((x) => x.id === 101));
  });

  it('applica all\'anno in corso: solo spese non consuntivate del ' + Y + ', mai anni passati', () => {
    const app = base(CFG);
    const { nuove, righe } = app.calcolaApplicazioneMillesimi();
    assert.strictEqual(JSON.stringify(nuove.map((s) => s.id)), JSON.stringify([3]));
    assert.strictEqual(nuove[0].tabellaMillesimi, 'asc');
    const anna = righe.find((r) => r.nome === 'Anna');
    assert.ok(Math.abs(anna.prima - 333.4) < 0.01 && Math.abs(anna.dopo - 600) < 0.01);
  });

  it('applica (QA-CONS-021): salta le spese prima di "dal" e quelle a mano, usa la tabella della spesa, e l\'anteprima le elenca', () => {
    const app = base({ ...CFG, dal: `${Y}-06-01` });
    const st = app.__get('state');
    const eq = [{ id: 101, perc: 33.34 }, { id: 102, perc: 33.33 }, { id: 103, perc: 33.33 }];
    const sp = (id, data, extra) => ({ id, data, titolo: 'Sp' + id, categoria: 'pulizie', preventivo: '300', consuntivo: '', split: eq, edificioId: 1, ...extra });
    app.__set('state', { ...st, spese: [
      sp(10, `${Y}-03-01`),                                                            // prima di "dal"
      sp(11, `${Y}-07-01`, { categoria: 'pulizie', tabellaMillesimi: 'asc' }),         // tabella scelta nella spesa (la categoria darebbe "generale")
      sp(12, `${Y}-07-02`, { split: [{ id: 101, perc: 70 }, { id: 102, perc: 20 }, { id: 103, perc: 10 }] }), // a mano
      sp(13, `${Y}-07-03`, { split: [{ id: 101, perc: 33.34, locked: true }, { id: 102, perc: 33.33 }, { id: 103, perc: 33.33 }] }), // quota bloccata
      sp(14, `${Y}-07-04`, { split: [] }),                                             // senza ripartizione: parti uguali implicite, si applica
      sp(15, `${Y}-07-05`, { consuntivo: '300' }),                                     // consuntivata: mai
    ] });
    const r = app.calcolaApplicazioneMillesimi();
    assert.strictEqual(JSON.stringify(r.nuove.map((s) => s.id)), JSON.stringify([11, 14]));
    assert.strictEqual(r.nuove.find((s) => s.id === 11).tabellaMillesimi, 'asc');
    assert.strictEqual(r.nuove.find((s) => s.id === 11).split.find((x) => x.id === 101).perc, 60);
    assert.strictEqual(r.nuove.find((s) => s.id === 14).tabellaMillesimi, 'generale');
    const motivi = Object.fromEntries(r.saltate.map((x) => [x.spesa.id, x.motivo]));
    assert.strictEqual(JSON.stringify(motivi), JSON.stringify({ 10: 'prima-data', 12: 'a-mano', 13: 'a-mano' }));
    assert.strictEqual(r.modificate.length, 2);
    assert.ok(/Anna 33,34%/.test(r.modificate[0].prima) && /Anna 60%/.test(r.modificate[0].dopo));
    // Le spese saltate restano identiche (stesso oggetto, nessuna copia modificata).
    assert.ok(!r.nuove.some((s) => [10, 12, 13, 15].includes(s.id)));
    // L'anteprima elenca cosa cambia e cosa viene saltato, con il motivo.
    const html = app.renderModalMillesimiApplica();
    assert.ok(html.includes('mill-elenco-cambiano') && html.includes('Sp11') && html.includes('Sp14'));
    assert.ok(html.includes('mill-elenco-saltate') && html.includes('Sp10') && html.includes('Sp12') && html.includes('Sp13'));
    assert.ok(html.includes('data precedente') && html.includes('ripartizione fatta a mano'));
    assert.ok(!html.includes('Sp15'), 'le consuntivate non compaiono');
  });

  it('applica (QA-CONS-021): una ripartizione che coincide con la proposta di una tabella non è "a mano"', () => {
    const app = base(CFG);
    const st = app.__get('state');
    const gen = app.propostaMillesimi('generale', `${Y}-07-01`).split.map(({ id, perc }) => ({ id, perc }));
    app.__set('state', { ...st, spese: [{ id: 20, data: `${Y}-07-01`, titolo: 'Sp20', categoria: 'ascensore', preventivo: '100', consuntivo: '', split: gen, edificioId: 1 }] });
    const r = app.calcolaApplicazioneMillesimi();
    assert.strictEqual(r.saltate.length, 0);
    assert.strictEqual(r.nuove[0].tabellaMillesimi, 'asc');
  });

  it('rendiconto: colonna millesimi solo se in uso nell\'anno', () => {
    assert.strictEqual(base(null).datiRendiconto(Y).millesimi, null);
    const d = base(CFG).datiRendiconto(Y);
    assert.strictEqual(d.millesimi.tabella, 'Generale');
    assert.strictEqual(d.riparto.find((r) => r.nome === 'Anna').millesimi, 400);
    assert.strictEqual(base(CFG).datiRendiconto(Y - 1).millesimi, null, 'anno prima dell\'attivazione');
  });
});

describe('UNIT — appartamenti in affitto', () => {
  const Y = new Date().getFullYear();
  const base = (affitti) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [],
      user: { id: 101, nome: 'Anna', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }],
      spese: [
        { id: 1, data: `${Y}-03-01`, titolo: 'Pulizie', categoria: 'pulizie', tipoSpesa: 'ordinaria', consuntivo: '600', split: [{ id: 101, perc: 50 }, { id: 102, perc: 50 }], edificioId: 1 },
        { id: 2, data: `${Y}-04-01`, titolo: 'Tetto', categoria: 'tetto', tipoSpesa: 'straordinaria', consuntivo: '2000', split: [{ id: 101, perc: 50 }, { id: 102, perc: 50 }], edificioId: 1 },
        { id: 3, data: `${Y}-12-01`, titolo: 'Luce', categoria: 'luce_comuni', tipoSpesa: 'ordinaria', preventivo: '200', consuntivo: '', split: [{ id: 101, perc: 50 }, { id: 102, perc: 50 }], edificioId: 1 },
      ],
      entrate: [{ id: 10, data: `${Y}-02-01`, importo: '500', condominoId: 101, edificioId: 1 }] });
    if (affitti !== undefined) app.__get('_affitti')[1] = affitti;
    return app;
  };
  it('di base nessun appartamento è in affitto: nessun riquadro nell\'estratto', () => {
    const app = base(null);
    assert.strictEqual(app.appartamentoInAffitto('Int. 1'), false);
    assert.strictEqual(app.datiEstratto(101, Y).affitto, null);
  });
  it('in affitto: da recuperare = sole quote ordinarie; straordinarie e saldo del proprietario invariati', () => {
    const senza = base(null).datiEstratto(101, Y);
    const d = base({ appartamenti: { 'int. 1': true } }).datiEstratto(101, Y);
    assert.strictEqual(d.affitto.recuperabile, 300);
    assert.strictEqual(JSON.stringify(d.affitto.voci.map((v) => v.descrizione)), JSON.stringify(['Pulizie']));
    assert.strictEqual(d.affitto.previste, 100);
    assert.strictEqual(d.saldo, senza.saldo, 'verso il condominio paga sempre il proprietario');
    assert.strictEqual(d.quoteStr, 1000);
  });
  it('la spunta vale per l\'appartamento (anche dopo un subentro) e non per gli altri', () => {
    const app = base({ appartamenti: { 'int. 1': true } });
    assert.strictEqual(app.appartamentoInAffitto(' int. 1 '), true);
    assert.strictEqual(app.datiEstratto(102, Y).affitto, null);
  });
});

describe('UNIT — WhatsApp ai condomini (link "Apri in WhatsApp")', () => {
  const Y = new Date().getFullYear();
  const base = (user = { id: 1, nome: 'Admin', isAdmin: true, canEdit: true, edificioId: 1 }) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'Via Neri 20' }], fornitori: [], user,
      condomini: [
        { id: 101, nome: 'Anna Rossi', appartamento: 'Int. 1', edificioId: 1, telefono: '333 123 4567' },
        { id: 102, nome: '<b>Bruno</b>', appartamento: 'Int. 2', edificioId: 1, telefono: '0541 123456' },
        { id: 103, nome: 'Carla', appartamento: 'Int. 3', edificioId: 1, telefono: '+41 79 123 45 67', whatsappNotifiche: false },
        { id: 104, nome: 'Dario', appartamento: 'Int. 4', edificioId: 1 },
      ],
      spese: [], entrate: [{ id: 9, data: `${Y + 1}-01-15`, importo: '120', condominoId: 101, previsionale: true, edificioId: 1 }] });
    return app;
  };
  it('numero per wa.me: prefisso 39 ai cellulari italiani, fissi e testo rifiutati', () => {
    const app = base();
    assert.strictEqual(app.numeroWa('333 123 4567'), '393331234567');
    assert.strictEqual(app.numeroWa('+39 333-1234567'), '393331234567');
    assert.strictEqual(app.numeroWa('0039 3331234567'), '393331234567');
    assert.strictEqual(app.numeroWa('393331234567'), '393331234567');
    assert.strictEqual(app.numeroWa('+41 79 123 45 67'), '41791234567');
    assert.strictEqual(app.numeroWa('0541 123456'), null);
    assert.strictEqual(app.numeroWa('chiamare in ufficio'), null);
    assert.strictEqual(app.numeroWa(''), null);
  });
  it('chi non può riceverlo e perché: fisso, "Riceve WhatsApp" tolto, senza cellulare, archiviato', () => {
    const app = base();
    const st = app.__get('state');
    assert.deepStrictEqual(st.condomini.map((c) => app.motivoNoWa(c)), [null, 'numero fisso o non valido', 'non vuole WhatsApp', 'senza cellulare']);
    assert.strictEqual(app.motivoNoWa({ ...st.condomini[0], dataUscita: '2000-01-01' }), 'archiviato');
  });
  it('modello: variabili riempite, quelle sconosciute lasciate in vista, niente righe vuote in eccesso', () => {
    const app = base();
    assert.strictEqual(app.componiWa('Ciao {nome},\n\n\n\n{saldo}\n{firma} {nomee}', { nome: 'Anna', saldo: '', firma: 'L\'amm.' }), 'Ciao Anna,\n\nL\'amm. {nomee}');
    assert.strictEqual(app.linkWa('393331234567', 'Rata & saldo?'), 'https://wa.me/393331234567?text=Rata%20%26%20saldo%3F');
  });
  it('valori: primo nome, "a tutti" per il gruppo, rata e saldo nel promemoria', () => {
    const app = base();
    const anna = app.__get('state').condomini[0];
    assert.strictEqual(app.valoriWa('avviso', { titolo: 'Acqua' }, anna).nome, 'Anna');
    assert.strictEqual(app.valoriWa('avviso', {}, null).nome, 'a tutti');
    assert.strictEqual(app.valoriWa('rendiconto', app.contestoWaRendiconto(Y + 1), anna).documento, 'bilancio preventivo');
    const v = app.valoriWa('promemoria', {}, anna);
    assert.match(v.rata, /^la rata di € 120,00 prevista per il 15\/01\//);
    const testo = app.componiWa(app.__get('EVENTI_WA').promemoria.modello, v);
    assert.match(testo, /^Ciao Anna, ti ricordiamo la rata di € 120,00/);
    assert.ok(!testo.includes('{'), testo);
  });
  it('scheda: solo agli amministratori, nomi protetti, un pulsante solo per chi ha il cellulare', () => {
    const app = base();
    const html = app.renderModalWhatsApp({ evento: 'avviso', contesto: {}, titolo: 'Acqua <i>', scelti: null });
    assert.ok(html.includes('&lt;b&gt;Bruno') && !html.includes('<b>Bruno') && !html.includes('Acqua <i>'));
    assert.deepStrictEqual([...html.matchAll(/data-wa-apri="(\d+)"/g)].map((m) => m[1]), ['101']);
    assert.ok(html.includes('btn-wa-gruppo'));
    assert.ok(!app.renderModalWhatsApp({ evento: 'promemoria', contesto: {}, titolo: 'P' }).includes('btn-wa-gruppo'), 'promemoria: personale, niente gruppo');
    const membro = base({ id: 101, nome: 'Anna', edificioId: 1 });
    assert.strictEqual(membro.renderModalWhatsApp({ evento: 'avviso', contesto: {}, titolo: 'A' }), '');
    assert.strictEqual(membro.waAttivo('avviso'), false);
    assert.strictEqual(app.waAttivo('avviso'), true);
  });
  it('il cellulare finisce nei contatti, mai nel record del condomino', async () => {
    const app = base();
    const scritte = [];
    app._fb = conTransazione({ auth: { currentUser: { uid: 'u' } }, db: {}, doc: (_db, ...p) => ({ path: p.join('/'), id: p[p.length - 1] }),
      serverTimestamp: () => 'ORA', deleteField: () => 'TOGLI', getDoc: async () => ({ exists: () => false }),
      writeBatch: () => ({ set: (ref, data, opts) => scritte.push({ path: ref.path, data, merge: !!opts }), commit: async () => {} }) });
    app.setServerSnap('cm_condomini', []);
    await app.saveRecords('cm_condomini', [{ id: 7, nome: 'Eva', appartamento: 'Int. 5', edificioId: 1, telefono: '333 000 1111', whatsappNotifiche: false }]);
    const m = scritte.find((s) => s.path === 'buildings/1/members/7');
    const c = scritte.find((s) => s.path === 'buildings/1/contatti/7');
    assert.ok(!('telefono' in m.data) && m.data.whatsappNotifiche === false);
    assert.strictEqual(c.data.telefono, '333 000 1111');
  });
});

// Prestazioni 2026-10-21: la memoria del render (js/core/utils.js) cambia solo
// quante volte si calcola, non il risultato. Stessi numeri, bit per bit.
describe('UNIT — memoria del render: stessi risultati al centesimo', () => {
  const app = loadApp();
  let seme = 7;
  const caso = () => { seme = (seme * 1103515245 + 12345) % 2147483648; return seme / 2147483648; };
  const data = (a) => `${a}-${String(1 + Math.floor(caso() * 12)).padStart(2, '0')}-${String(1 + Math.floor(caso() * 28)).padStart(2, '0')}`;
  const condomini = Array.from({ length: 23 }, (_, i) => ({
    id: 100 + i, nome: 'C' + i, edificioId: 1, appartamento: 'Int. ' + i,
    ...(i % 7 === 3 ? { dataIngresso: data(2023) } : {}), ...(i % 9 === 5 ? { dataUscita: data(2024) } : {}),
    ...(i === 11 ? { disabled: true, disabledOn: data(2025) + 'T10:00:00' } : {}),
  }));
  const spese = Array.from({ length: 400 }, (_, i) => {
    const conSplit = i % 5 === 0;
    const quote = conSplit ? condomini.slice(0, 1 + (i % 9)) : [];
    return { id: 1000 + i, titolo: 'S' + i, edificioId: 1, data: i % 37 === 0 ? 'non-una-data' : data(2022 + (i % 4)),
      consuntivo: i % 3 ? String((caso() * 900).toFixed(2)) : '', preventivo: String((caso() * 1000).toFixed(2)),
      tipoSpesa: i % 4 ? 'ordinaria' : 'straordinaria',
      split: quote.map((c, k) => ({ id: c.id, perc: k === 0 ? 33.33 : (66.67 / Math.max(1, quote.length - 1)).toFixed(2) })) };
  });
  const entrate = Array.from({ length: 300 }, (_, i) => ({ id: 5000 + i, edificioId: 1, condominoId: 100 + (i % 23),
    data: data(2022 + (i % 4)), importo: String((caso() * 300).toFixed(2)), previsionale: i % 6 === 0 }));

  it('quote, riporti e partecipanti identici con e senza memoria', () => {
    app.__set('state', { ...app.__get('state'), condomini, spese, entrate, edificioAttivo: 1 });
    const calcola = () => condomini.map((c) => ({
      quote: spese.map((s) => app.quotaSuSpesa(s, c.id, parseFloat(s.consuntivo || s.preventivo || 0), 20)),
      riporto: app.riportoCondomino(c.id, (d) => app.annoDi(d) < 2025, 20),
      perc: spese.filter((s) => s.split.length).map((s) => app.percEffettiva(s.split, s.split[0].perc)),
    })).concat([spese.map((s) => app.condominiAllaData(s.data, 1).map((c) => c.id))]);
    const senza = calcola();
    const con = app.conMemoRender(calcola);
    assert.deepStrictEqual(con, senza);
    assert.strictEqual(app.__get('_memoRender'), null, 'la memoria si svuota alla fine del render');
  });
  it('trovaPerId restituisce il primo elemento con quell\'id, come find', () => {
    const lista = [{ id: 1, n: 'a' }, { id: 2, n: 'b' }, { id: 1, n: 'c' }];
    assert.strictEqual(app.conMemoRender(() => app.trovaPerId(lista, 1)).n, 'a');
    assert.strictEqual(app.trovaPerId(lista, 3), undefined);
  });
});

// Lotto L1 del consolidato 2026-10-24 (QA-CONS-006, 008, 019, 024). Nessun dato reale: nomi e importi di prova.
describe('UNIT — conti: totale al 100%, usciti con debito, ricerca e CSV (consolidato L1)', () => {
  const Y = new Date().getFullYear();
  const mk = (extra = {}) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: Y,
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [
        { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, disabled: true, dataUscita: `${Y - 1}-07-01` },
        { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
        { id: 103, nome: 'Carlo', appartamento: 'Int. 1', edificioId: 1, dataIngresso: `${Y - 1}-07-01` },
      ], spese: [], entrate: [], ...extra });
    return app;
  };

  // QA-CONS-006
  it('scheda spesa: una ripartizione che non fa 100% non si salva (60/60/0 e 30/0/30)', () => {
    for (const perc of [[60, 60, 0], [30, 0, 30], [0, 0, 0]]) {
      const app = mk();
      const campi = { 'm-titolo': { value: 'Tetto' }, 'm-cat': { value: 'tetto' }, 'm-tipo': { value: 'ordinaria' }, 'm-prev': { value: '' },
        'm-cons': { value: '1000' }, 'm-data': { value: `${Y}-03-01` }, 'm-err': { style: {}, textContent: '' } };
      app.document.getElementById = (id) => campi[id] || null;
      app.document.querySelectorAll = (sel) => sel === '.split-perc-inp' ? perc.map((v, i) => ({ dataset: { cid: String(101 + i) }, value: String(v) })) : [];
      app.__set('state', { ...app.__get('state'), pendingFiles: [] });
      let salvato = false;
      app.save = () => { salvato = true; };
      app.salvaSchedaSpesa({ data: null });
      assert.strictEqual(salvato, false, 'salvata una ripartizione al ' + perc.join('/'));
      assert.match(campi['m-err'].textContent, /100%/);
    }
  });
  it('scheda spesa: una ripartizione al 100% (anche 6 x 16,67) si salva', async () => {
    const app = mk();
    const campi = { 'm-titolo': { value: 'Tetto' }, 'm-cat': { value: 'tetto' }, 'm-tipo': { value: 'ordinaria' }, 'm-prev': { value: '' },
      'm-cons': { value: '1000' }, 'm-data': { value: `${Y}-03-01` }, 'm-err': { style: {}, textContent: '' } };
    app.document.getElementById = (id) => campi[id] || null;
    app.document.querySelectorAll = (sel) => sel === '.split-perc-inp' ? [33.34, 33.33, 33.33].map((v, i) => ({ dataset: { cid: String(101 + i) }, value: String(v) })) : [];
    app.__set('state', { ...app.__get('state'), pendingFiles: [] });
    let salvato = false;
    app.save = () => { salvato = true; };
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    await app.salvaSchedaSpesa({ data: null });
    assert.strictEqual(salvato, true);
  });

  // QA-CONS-008
  it('chi è uscito negli anni prima con un debito resta in Rendiconto e Bilancio; la somma dei saldi è la cassa', () => {
    const app = mk({ page: 'bilancio', bilancioTab: 'condomini',
      spese: [{ id: 1, data: `${Y - 1}-03-01`, consuntivo: '600', split: [], edificioId: 1 }],
      entrate: [{ id: 10, data: `${Y - 1}-04-01`, importo: '600', condominoId: 102, edificioId: 1 }] });
    const d = app.datiRendiconto(Y);
    const anna = d.riparto.find((r) => r.nome === 'Anna');
    assert.ok(anna, 'Anna (uscita prima, con debito) manca dal riparto');
    assert.ok(Math.abs(anna.saldo + 300) < 0.005, 'saldo di Anna ' + anna.saldo);
    const somma = d.riparto.reduce((a, r) => a + r.saldo, 0);
    assert.ok(Math.abs(somma - d.cassaFine) < 0.005, `somma saldi ${somma} vs cassa ${d.cassaFine}`);
    const h = app.renderBilancio();
    assert.ok(h.includes('Anna'), 'Anna manca dal Bilancio "Per condomino"');
  });
  it('chi è uscito prima e non deve nulla non compare nel riparto dell\'anno dopo', () => {
    const app = mk({ spese: [{ id: 1, data: `${Y - 1}-03-01`, consuntivo: '600', split: [], edificioId: 1 }],
      entrate: [{ id: 10, data: `${Y - 1}-04-01`, importo: '300', condominoId: 101, edificioId: 1 }, { id: 11, data: `${Y - 1}-04-02`, importo: '300', condominoId: 102, edificioId: 1 }] });
    assert.ok(!app.datiRendiconto(Y).riparto.some((r) => r.nome === 'Anna'));
  });

  // QA-CONS-019
  it('Entrate: i saldi per condomino non cambiano con la ricerca impostata', () => {
    const dati = { condomini: [{ id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }],
      spese: [{ id: 1, data: `${Y}-02-01`, consuntivo: '1000', split: [{ id: 102, perc: 100 }], edificioId: 1 }],
      entrate: [{ id: 1, data: `${Y}-03-01`, importo: '800', descrizione: 'contanti', condominoId: 102, edificioId: 1 },
        { id: 2, data: `${Y}-04-01`, importo: '400', descrizione: 'bonifico', condominoId: 102, edificioId: 1 }] };
    const senza = mk({ ...dati, searchQ: '' }).renderEntrate();
    assert.ok(senza.includes('200,00'), 'versato 1.200 - quota 1.000');
    for (const q of ['bonifico', 'luce', 'zzz']) {
      const h = mk({ ...dati, searchQ: q }).renderEntrate();
      assert.ok(h.includes('1.200,00') || h.includes('1200,00'), 'versato alterato con ricerca "' + q + '"');
      assert.ok(h.includes('200,00'), 'saldo alterato con ricerca "' + q + '"');
    }
  });

  // QA-CONS-024
  it('CSV spese: chi è uscito ma ha una quota ha la sua colonna e la somma delle quote è l\'importo', () => {
    const app = mk();
    const s = { id: 1, data: `${Y}-02-01`, titolo: 'Luce', categoria: 'luce', consuntivo: '300', edificioId: 1,
      split: [{ id: 101, perc: 40 }, { id: 102, perc: 30 }, { id: 103, perc: 30 }] };
    app.esportaSpeseCSV([s], 't.csv');
    const righe = app.__downloads.find((d) => d.blob).blob.text.replace(/^﻿/, '').split('\r\n');
    const intest = righe[0].split(';'), riga = righe[1].split(';');
    assert.ok(intest.includes('Anna'), 'manca la colonna di chi è uscito');
    const somma = riga.slice(9).reduce((a, v) => a + (parseFloat(v.replace(',', '.')) || 0), 0);
    assert.ok(Math.abs(somma - 300) < 0.005, 'somma colonne ' + somma);
  });
  it('CSV spese: un archiviato senza quote non ha colonna', () => {
    const app = mk();
    app.esportaSpeseCSV([{ id: 1, data: `${Y}-02-01`, titolo: 'Luce', categoria: 'luce', consuntivo: '300', edificioId: 1, split: [{ id: 102, perc: 50 }, { id: 103, perc: 50 }] }], 't.csv');
    assert.ok(!app.__downloads.find((d) => d.blob).blob.text.split('\r\n')[0].includes('Anna'));
  });
});

// D4 deciso: la spesa segue la data (QA-CONS-005 e colonna Quota di QA-CONS-024). Nomi e importi di prova.
describe('UNIT — spesa che segue la data: righe della scheda, aggiunta a mano, colonna Quota (consolidato L1, D4)', () => {
  const Y = new Date().getFullYear();
  const P = Y - 1;
  const mk = (user) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [],
      user: user || { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [
        { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, disabled: true, dataUscita: `${P}-07-01` },
        { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
        { id: 103, nome: 'Carlo', appartamento: 'Int. 1', edificioId: 1, dataIngresso: `${P}-07-01` },
        { id: 104, nome: 'Dora', appartamento: 'Int. 3', edificioId: 1 },
      ], spese: [], entrate: [] });
    return app;
  };
  const righe = (h) => [...h.matchAll(/<tr data-base="(\d)">[\s\S]*?class="split-perc-inp" data-cid="(\d+)" value="([\d.]+)"/g)].map((m) => ({ id: +m[2], base: m[1] === '1', perc: +m[3] }));

  it('spesa nuova con data anteriore al subentro: righe Anna, Bruno, Dora (non Carlo), totale 100%', () => {
    const r = righe(mk().renderModalSpesa({ data: `${P}-03-01` }));
    assert.deepStrictEqual(r.map((x) => x.id).sort(), [101, 102, 104]);
    assert.ok(r.every((x) => x.base));
    assert.ok(Math.abs(r.reduce((a, x) => a + x.perc, 0) - 100) < 0.005);
  });
  it('spesa nuova con data di oggi: chi abita oggi (Bruno, Carlo, Dora)', () => {
    const r = righe(mk().renderModalSpesa(null));
    assert.deepStrictEqual(r.map((x) => x.id).sort(), [102, 103, 104]);
  });
  it('chi non ha riga si può aggiungere a mano (select); le righe segnano la data per il ricalcolo', () => {
    const h = mk().renderModalSpesa({ data: `${P}-03-01` });
    assert.match(h, /id="split-aggiungi"[^>]*>\s*<option value="103">/);
    assert.ok(h.includes('id="split-aggiungi-btn"') && h.includes('data-segue-data="1"'));
  });
  it('spesa già salvata: righe e quote salvate non cambiano (chi è uscito con quota resta, Carlo parte da zero)', () => {
    const h = mk().renderModalSpesa({ id: 7, data: `${Y}-02-01`, consuntivo: '300', split: [{ id: 101, perc: 40 }, { id: 102, perc: 30 }, { id: 104, perc: 30 }] });
    const r = righe(h);
    assert.strictEqual(r.find((x) => x.id === 101).perc, 40);
    assert.strictEqual(r.find((x) => x.id === 101).base, false);
    assert.strictEqual(r.find((x) => x.id === 103).perc, 0);
    assert.ok(h.includes('data-segue-data="0"'));
  });

  it('cambio data: le righe seguono la data e le quote bloccate a mano non si perdono', () => {
    const app = mk();
    // Prima: oggi (Bruno, Carlo, Dora) con Carlo bloccato al 50%; poi data anteriore al subentro.
    const prima = [{ id: 102, base: true, perc: 25, locked: false }, { id: 103, base: true, perc: 50, locked: true }, { id: 104, base: true, perc: 25, locked: false }];
    const dopo = app.righeSplitPerData(prima, [101, 102, 104]);
    const carlo = dopo.find((x) => x.id === 103);
    assert.ok(carlo && !carlo.base && carlo.perc === 50, 'la quota scritta a mano di Carlo è sparita');
    assert.ok(dopo.find((x) => x.id === 101 && x.base), 'Anna non è entrata');
    assert.ok(Math.abs(dopo.reduce((a, x) => a + x.perc, 0) - 100) < 0.005);
    // Senza quote bloccate: parti uguali tra chi abitava alla data, Carlo esce.
    const libere = app.righeSplitPerData(prima.map((x) => ({ ...x, locked: false })), [101, 102, 104]);
    assert.deepStrictEqual(Array.from(libere.map((x) => x.id).sort()), [101, 102, 104]);
    assert.ok(Math.abs(libere.reduce((a, x) => a + x.perc, 0) - 100) < 0.005 && libere.every((x) => x.perc > 33 && x.perc < 34));
  });
  it('riga aggiunta a mano (uscito): resta con la sua quota al cambio data e le altre si ridividono il residuo', () => {
    const app = mk();
    const prima = [{ id: 102, base: true, perc: 40, locked: false }, { id: 104, base: true, perc: 40, locked: false }, { id: 101, base: false, perc: 20, locked: true }];
    const dopo = app.righeSplitPerData(prima, [102, 103, 104]);
    assert.strictEqual(dopo.find((x) => x.id === 101).perc, 20);
    assert.ok(Math.abs(dopo.reduce((a, x) => a + x.perc, 0) - 100) < 0.005);
    assert.ok(dopo.filter((x) => x.base).every((x) => Math.abs(x.perc - 80 / 3) < 0.02));
  });

  it('colonna Quota: la spesa consuntivata dopo l\'uscita con la quota di Anna la mostra, come Bilancio e CSV', () => {
    const spesa = { id: 1, data: `${Y}-02-01`, consuntivo: '300', edificioId: 1, split: [{ id: 101, perc: 40 }, { id: 102, perc: 30 }, { id: 104, perc: 30 }] };
    const anna = mk({ id: 101, nome: 'Anna', isAdmin: false, canEdit: false, edificioId: 1 });
    assert.ok(anna.renderQuotaCell(spesa).includes('120,00'), anna.renderQuotaCell(spesa));
    assert.ok(anna.renderQuotaCellText(spesa).includes('120,00'));
    assert.strictEqual(anna.quotaSuSpesa(spesa, 101, 300, 3), 120);
    const admin = mk();
    assert.ok(admin.renderQuotaCell(spesa).includes('3 cond.') || admin.renderQuotaCell(spesa).includes('Split personalizzato'));
    // Carlo non ha quota nella ripartizione: "—", come quotaSuSpesa (0).
    const carlo = mk({ id: 103, nome: 'Carlo', isAdmin: false, canEdit: false, edificioId: 1 });
    assert.ok(carlo.renderQuotaCell(spesa).includes('—') && carlo.quotaSuSpesa(spesa, 103, 300, 3) === 0);
  });
});

// Retest avversario-regole 2026-10-24 (ADV-FUNC-001 ricorrenze e spese salvate, 027, 028, 029, 030). Nomi e importi di prova.
describe('UNIT — retest regole: ricorrenze, quote fuori scala, lucchetti, spese legacy, Entrate (ADV-FUNC-001/027/028/029/030)', () => {
  const Y = new Date().getFullYear();
  const mk = (user, extra = {}) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], pendingFiles: [],
      user: user || { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [
        { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, disabled: true, dataUscita: `${Y}-07-01` },
        { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
        { id: 103, nome: 'Carlo', appartamento: 'Int. 1', edificioId: 1, dataIngresso: `${Y}-07-01` },
        { id: 104, nome: 'Dora', appartamento: 'Int. 3', edificioId: 1 },
      ], spese: [], entrate: [], ...extra });
    return app;
  };
  const somma = (split) => split.reduce((a, x) => a + x.perc, 0);
  const perc = (split, id) => split.find((x) => x.id === id)?.perc || 0;
  const splitBase = [{ id: 101, perc: 33.34, locked: false }, { id: 102, perc: 33.33, locked: false }, { id: 104, perc: 33.33, locked: false }];

  // ADV-FUNC-001, residuo A: ricorrenze
  it('serie che attraversa un subentro: da luglio la quota di Anna è di Carlo, prima resta ad Anna; totale sempre 100%', () => {
    const app = mk();
    const occ = app.generaOccorrenze({ data: `${Y}-01-15`, frequenza: 'mensile', ricorrente: true, preventivo: '90', edificioId: 1, split: splitBase }, `${Y}-12-31`);
    assert.ok(occ.length >= 10);
    for (const o of occ) {
      assert.ok(Math.abs(somma(o.split) - 100) < 0.005, o.data + ' totale ' + somma(o.split));
      if (o.data < `${Y}-07-01`) { assert.strictEqual(perc(o.split, 101), 33.34, o.data); assert.strictEqual(perc(o.split, 103), 0, o.data); }
      else { assert.strictEqual(perc(o.split, 101), 0, o.data); assert.strictEqual(perc(o.split, 103), 33.34, o.data); }
    }
  });
  it('serie: chi esce senza un subentrante nello stesso appartamento non riceve quote; si ridistribuisce tra chi abita', () => {
    const app = mk(null, { condomini: [
      { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, disabled: true, dataUscita: `${Y}-07-01` },
      { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
      { id: 104, nome: 'Dora', appartamento: 'Int. 3', edificioId: 1 }] });
    const occ = app.generaOccorrenze({ data: `${Y}-01-15`, frequenza: 'mensile', ricorrente: true, preventivo: '90', edificioId: 1, split: splitBase }, `${Y}-12-31`);
    const dopo = occ.filter((o) => o.data >= `${Y}-07-01`);
    assert.ok(dopo.length >= 5);
    for (const o of dopo) {
      assert.strictEqual(perc(o.split, 101), 0);
      assert.ok(Math.abs(somma(o.split) - 100) < 0.005);
      assert.ok(Math.abs(perc(o.split, 102) - 50) < 0.02 && Math.abs(perc(o.split, 104) - 50) < 0.02, JSON.stringify(o.split));
    }
  });
  it('"Applica anche alle successive": le occorrenze dopo il subentro danno la quota a Carlo, non ad Anna', () => {
    const base = { titolo: 'Pulizie', categoria: 'pulizie', tipoSpesa: 'ordinaria', preventivo: '90', consuntivo: '', edificioId: 1, ricorrente: true, frequenza: 'mensile', ricorrenzaFine: `${Y}-12-31`, ricGruppoId: 'g1', allegati: [] };
    const spese = [{ ...base, id: 1, data: `${Y}-06-15`, split: splitBase },
      { ...base, id: 2, data: `${Y}-07-15`, split: splitBase }, { ...base, id: 3, data: `${Y}-08-15`, split: splitBase }, { ...base, id: 4, data: `${Y}-05-15`, split: splitBase }];
    const app = mk(null, { spese });
    const campi = { 'm-titolo': { value: 'Pulizie' }, 'm-cat': { value: 'pulizie' }, 'm-tipo': { value: 'ordinaria' }, 'm-prev': { value: '90' }, 'm-cons': { value: '' },
      'm-data': { value: `${Y}-06-15` }, 'm-err': { style: {}, textContent: '' }, 'm-ricorrente': { checked: true }, 'm-freq': { value: 'mensile' }, 'm-freq-fine': { value: `${Y}-12-31` },
      'm-serie-applica': { checked: true } };
    app.document.getElementById = (id) => campi[id] || null;
    app.document.querySelectorAll = (sel) => sel === '.split-perc-inp' ? [[101, 33.34], [102, 33.33], [104, 33.33]].map(([id, v]) => ({ dataset: { cid: String(id) }, value: String(v) })) : [];
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    let salvate = null;
    app.save = (k, v) => { salvate = v; };
    app.salvaSchedaSpesa({ data: spese[0] });
    assert.ok(salvate, 'non salvata');
    for (const id of [2, 3]) {
      const s = salvate.find((x) => x.id === id);
      assert.strictEqual(perc(s.split, 101), 0, 'Anna ha ancora una quota il ' + s.data);
      assert.strictEqual(perc(s.split, 103), 33.34, 'Carlo senza la quota il ' + s.data);
      assert.ok(Math.abs(somma(s.split) - 100) < 0.005);
    }
    assert.strictEqual(perc(salvate.find((x) => x.id === 1).split, 101), 33.34, 'la spesa modificata resta com\'è');
    assert.strictEqual(perc(salvate.find((x) => x.id === 4).split, 101), 33.34, 'le precedenti non si toccano');
  });

  // ADV-FUNC-031: serie che riparte da un'occorrenza già dopo il subentro (subentro registrato in ritardo)
  it('serie da un\'occorrenza dopo il subentro con la quota residua di Anna: resta a Carlo, non va a Bruno e Dora', () => {
    const app = mk();
    const splitDopo = [{ id: 101, perc: 33.34, locked: false }, { id: 102, perc: 33.33, locked: false }, { id: 103, perc: 0, locked: false }, { id: 104, perc: 33.33, locked: false }];
    const occ = app.generaOccorrenze({ data: `${Y}-07-15`, frequenza: 'mensile', ricorrente: true, preventivo: '90', edificioId: 1, split: splitDopo }, `${Y}-12-31`);
    assert.ok(occ.length >= 5);
    for (const o of occ) {
      assert.strictEqual(perc(o.split, 101), 0, o.data);
      assert.strictEqual(perc(o.split, 103), 33.34, 'Carlo ' + o.data);
      assert.strictEqual(perc(o.split, 102), 33.33, 'Bruno ' + o.data);
      assert.strictEqual(perc(o.split, 104), 33.33, 'Dora ' + o.data);
    }
    // Comproprietario che ha già la sua quota: non è un subentrante, la quota di chi esce si ridistribuisce come prima.
    const comp = mk(null, { condomini: [
      { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, disabled: true, dataUscita: `${Y}-07-01` },
      { id: 102, nome: 'Bruno', appartamento: 'Int. 1', edificioId: 1 },
      { id: 104, nome: 'Dora', appartamento: 'Int. 3', edificioId: 1 }] });
    const s = comp.splitPerOccorrenza([{ id: 101, perc: 50 }, { id: 102, perc: 25 }, { id: 104, perc: 25 }], `${Y}-08-15`, `${Y}-06-15`, 1);
    assert.ok(Math.abs(somma(s) - 100) < 0.005 && perc(s, 101) === 0 && Math.abs(perc(s, 102) - 50) < 0.02, JSON.stringify(s));
  });

  // ADV-FUNC-001, residuo B: spesa già salvata, gruppo di base = chi abitava alla data
  it('spesa salvata di giugno: Carlo (entrato a luglio) non ha riga ed è tra gli aggiungibili; Anna è di base', () => {
    const h = mk().renderModalSpesa({ id: 9, data: `${Y}-06-20`, consuntivo: '300', split: splitBase });
    const r = [...h.matchAll(/<tr data-base="(\d)">[\s\S]*?class="split-perc-inp" data-cid="(\d+)"/g)].map((m) => ({ id: +m[2], base: m[1] === '1' }));
    assert.deepStrictEqual(r.map((x) => x.id).sort(), [101, 102, 104]);
    assert.ok(r.every((x) => x.base), 'chi abitava alla data deve essere di base');
    assert.match(h, /id="split-aggiungi"[^>]*>\s*<option value="103">/);
    assert.ok(h.includes('data-segue-data="0"') && h.includes(`data-data-originale="${Y}-06-20"`) && h.includes('id="split-data-avviso"'));
  });
  it('spesa salvata con una quota a chi non abitava alla data: la riga c\'è ma è fuori base', () => {
    const h = mk().renderModalSpesa({ id: 9, data: `${Y}-06-20`, consuntivo: '300', split: [{ id: 102, perc: 50 }, { id: 103, perc: 50 }] });
    assert.match(h, /<tr data-base="0">[\s\S]*?data-cid="103"/);
  });

  // ADV-FUNC-027
  it('scheda spesa: una quota negativa o sopra il 100% non si salva anche se il totale fa 100%; 100/0/0 sì', async () => {
    const prova = async (percs) => {
      const app = mk();
      const campi = { 'm-titolo': { value: 'Tetto' }, 'm-cat': { value: 'tetto' }, 'm-tipo': { value: 'ordinaria' }, 'm-prev': { value: '' },
        'm-cons': { value: '1000' }, 'm-data': { value: `${Y}-03-01` }, 'm-err': { style: {}, textContent: '' } };
      app.document.getElementById = (id) => campi[id] || null;
      app.document.querySelectorAll = (sel) => sel === '.split-perc-inp' ? percs.map((v, i) => ({ dataset: { cid: String(101 + i) }, value: String(v) })) : [];
      app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
      let salvato = false;
      app.save = () => { salvato = true; };
      await app.salvaSchedaSpesa({ data: null });
      return { salvato, err: campi['m-err'].textContent };
    };
    for (const p of [[120, -20, 0], [150, -50, 0], [-10, 110, 0]]) {
      const r = await prova(p);
      assert.strictEqual(r.salvato, false, 'salvata ' + p.join('/'));
      assert.match(r.err, /tra 0% e 100%/);
    }
    assert.strictEqual((await prova([100, 0, 0])).salvato, true);
    assert.strictEqual((await prova([33.34, 33.33, 33.33])).salvato, true);
  });

  // ADV-FUNC-028 (parte pura; il percorso reale è nell'E2E "cambio data")
  it('le righe disegnate con una quota bloccata portano data-locked="1" (il lucchetto vale, non è solo disegnato)', () => {
    const app = mk();
    const c = { id: 102, nome: 'Bruno', appartamento: 'Int. 2', color: '#3B82F6' };
    const bloccata = app.htmlRigaSplit(c, { id: 102, perc: 25, locked: true }, true, 100);
    const libera = app.htmlRigaSplit(c, { id: 102, perc: 25, locked: false }, true, 100);
    assert.ok(bloccata.includes('data-locked="1"') && bloccata.includes('split-lock-btn locked'));
    assert.ok(libera.includes('data-locked="0"') && !libera.includes('split-lock-btn locked'));
  });

  // UXA-002: ogni campo quota e ogni lucchetto ha un nome che dice di chi è; il lucchetto espone lo stato
  it('UXA-002: campi quota e lucchetto portano il nome del condomino; il lucchetto ha aria-pressed', () => {
    const app = mk();
    const c = { id: 102, nome: 'Bruno "Il" <b>', appartamento: 'Int. 2', color: '#3B82F6' };
    const bloccata = app.htmlRigaSplit(c, { id: 102, perc: 25, locked: true }, true, 100);
    const libera = app.htmlRigaSplit(c, { id: 102, perc: 25, locked: false }, true, 100);
    assert.ok(bloccata.includes('aria-label="Quota di Bruno &quot;Il&quot; &lt;b&gt;, percentuale"'), 'nome del campo %');
    assert.ok(bloccata.includes('aria-label="Quota di Bruno &quot;Il&quot; &lt;b&gt;, euro"'), 'nome del campo euro');
    assert.ok(bloccata.includes('aria-label="Blocca la quota di Bruno &quot;Il&quot; &lt;b&gt;"'), 'nome del lucchetto');
    assert.ok(bloccata.includes('aria-pressed="true"') && libera.includes('aria-pressed="false"'));
    assert.ok(!/aria-label="0\.00"/.test(bloccata + libera), 'il segnaposto non fa da nome');
  });
  // UXA-001, UXA-005, UXA-004: riquadri nella scheda spesa
  it('UXA-001/005: la scheda spesa ha il riquadro errore (role=alert) e i riquadri degli avvisi annunciati', () => {
    const h = mk().renderModalSpesa({ data: `${Y}-03-01` });
    assert.match(h, /id="m-err"[^>]*role="alert"|role="alert"[^>]*id="m-err"/);
    assert.match(h, /id="split-data-avviso"[^>]*role="status"/);
    assert.match(h, /id="split-warn" role="status"/);
    assert.match(h, /id="split-annuncio"[^>]*aria-live="polite"/);
  });
  it('UXA-001: il blocco al 100% mostra il messaggio nel riquadro, con la virgola, e porta il focus lì', async () => {
    const Yn = new Date().getFullYear();
    const app = mk();
    let focus = 0;
    const err = { style: {}, textContent: '', focus: () => { focus++; }, scrollIntoView: () => {} };
    const campi = { 'm-titolo': { value: 'Tetto' }, 'm-cat': { value: 'tetto' }, 'm-tipo': { value: 'ordinaria' }, 'm-prev': { value: '' },
      'm-cons': { value: '1000' }, 'm-data': { value: `${Yn}-03-01` }, 'm-err': err };
    app.document.getElementById = (id) => campi[id] || null;
    app.document.querySelectorAll = (sel) => sel === '.split-perc-inp' ? [33.33, 33.33, 26.67].map((v, i) => ({ dataset: { cid: String(101 + i) }, value: String(v) })) : [];
    app.__set('state', { ...app.__get('state'), pendingFiles: [] });
    let salvato = false; app.save = () => { salvato = true; };
    let toast = 0; app.avvisa = () => { toast++; };
    await app.salvaSchedaSpesa({ data: null });
    assert.strictEqual(salvato, false);
    assert.strictEqual(toast, 0, 'niente avviso a scomparsa');
    assert.strictEqual(err.style.display, 'block');
    assert.match(err.textContent, /ora fa 93,33%/);
    assert.strictEqual(focus, 1);
  });

  // ADV-FUNC-029: spese senza ripartizione
  describe('spese senza ripartizione (legacy) prima del subentro', () => {
    const legacy = { id: 5, data: `${Y}-03-01`, titolo: 'Luce', categoria: 'luce', consuntivo: '300', edificioId: 1 };
    it('colonna Quota: chi non abitava alla data vede "—", chi abitava la sua parte (come quotaSuSpesa)', () => {
      const carlo = mk({ id: 103, nome: 'Carlo', isAdmin: false, canEdit: false, edificioId: 1 });
      assert.ok(carlo.renderQuotaCell(legacy).includes('—'));
      assert.strictEqual(carlo.renderQuotaCellText(legacy), '');
      assert.strictEqual(carlo.quotaSuSpesa(legacy, 103, 300, 3), 0);
      const anna = mk({ id: 101, nome: 'Anna', isAdmin: false, canEdit: false, edificioId: 1 });
      assert.ok(anna.renderQuotaCell(legacy).includes('100,00') && anna.renderQuotaCellText(legacy).includes('100,00'));
      assert.strictEqual(anna.quotaSuSpesa(legacy, 101, 300, 3), 100);
    });
    it('CSV: Anna (uscita) ha la colonna, Carlo ha la cella vuota e la riga somma l\'importo', () => {
      const app = mk();
      app.esportaSpeseCSV([legacy], 't.csv');
      const righe = app.__downloads.find((d) => d.blob).blob.text.replace(/^﻿/, '').split('\r\n');
      const intest = righe[0].split(';'), riga = righe[1].split(';');
      assert.ok(intest.includes('Anna'), 'manca la colonna di Anna');
      assert.strictEqual(riga[intest.indexOf('Carlo')], '');
      const tot = riga.slice(9).reduce((a, v) => a + (parseFloat(v.replace(',', '.')) || 0), 0);
      assert.ok(Math.abs(tot - 300) < 0.005, 'somma colonne ' + tot);
    });
  });

  // ADV-FUNC-030
  describe('Entrate: stato versamenti per condomino', () => {
    const dati = { filterAnni: [Y], page: 'entrate',
      condomini: [
        { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, disabled: true, dataUscita: `${Y - 1}-07-01` },
        { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
        { id: 103, nome: 'Carlo', appartamento: 'Int. 1', edificioId: 1, dataIngresso: `${Y - 1}-07-01` }],
      spese: [{ id: 1, data: `${Y - 1}-03-01`, consuntivo: '600', split: [], edificioId: 1 }],
      entrate: [{ id: 10, data: `${Y - 1}-04-01`, importo: '600', condominoId: 102, edificioId: 1 }] };
    it('chi è uscito negli anni prima con un debito compare, con il saldo del Bilancio (-300,00)', () => {
      const h = mk(null, dati).renderEntrate();
      assert.ok(h.includes('Anna'), 'Anna manca dallo stato versamenti');
      assert.ok(h.includes('300,00'));
    });
    it('chi è uscito prima senza debito non compare', () => {
      const h = mk(null, { ...dati, entrate: [...dati.entrate, { id: 11, data: `${Y - 1}-04-02`, importo: '300', condominoId: 101, edificioId: 1 }] }).renderEntrate();
      assert.ok(!h.includes('>Anna<'), 'Anna senza debito non deve comparire');
    });
    it('anno scelto: chi è uscito prima, senza riporto, ma ha una quota aggiunta a mano su una spesa dell\'anno compare (-50,00)', () => {
      const h = mk(null, { ...dati,
        entrate: [...dati.entrate, { id: 11, data: `${Y - 1}-04-02`, importo: '300', condominoId: 101, edificioId: 1 }],
        spese: [...dati.spese, { id: 2, data: `${Y}-01-15`, consuntivo: '500', edificioId: 1, split: [{ id: 101, perc: 10 }, { id: 102, perc: 90 }] }] }).renderEntrate();
      assert.ok(h.includes('Anna'), 'Anna manca');
      assert.ok(h.includes('50,00'));
    });
    it('"Tutti gli anni": compare anche chi è uscito e non ha mai versato ma ha una quota', () => {
      const h = mk(null, { ...dati, filterAnni: [] }).renderEntrate();
      assert.ok(h.includes('Anna'));
    });
  });
});

// Consolidato L2 (2026-10-24): salvataggi in coda dopo un rifiuto, subentro e svuotamento
// che annunciano il successo solo dopo la conferma (QA-CONS-004, QA-CONS-003).
describe('UNIT — salvataggi: coda dopo un rifiuto, subentro e reset a conferma avvenuta (consolidato L2)', () => {
  const offline = async () => { const e = new Error('guasto'); e.code = 'internal'; throw e; }; // la linea che cade ha i suoi test (salvataggi e linea)
  it('QA-CONS-004: un salvataggio fallito con altri in coda non riporta indietro lo schermo e il successivo non annulla né cancella', async () => {
    const app = loadApp();
    app.render = () => {}; // niente pagina in questa sandbox
    const scritte = [];
    let chiamate = 0;
    const snapVer = { exists: () => true, data: () => ({ _updatedAt: { toMillis: () => 1 } }) };
    app._fb = conTransazione({ auth: { currentUser: { uid: 'u' } }, db: {}, doc: (_db, ...p) => ({ path: p.join('/'), id: p[p.length - 1] }),
      serverTimestamp: () => 'ORA', deleteField: () => 'TOGLI',
      // il primo controllo di versione fallisce (rete), i successivi riescono
      getDoc: async () => { if (++chiamate === 1) return offline(); return snapVer; },
      writeBatch: () => ({ set: (ref, data, opts) => scritte.push({ path: ref.path, data, merge: !!opts }), commit: async () => {} }) });
    const X0 = { id: 1, titolo: 'Luce', preventivo: '100', edificioId: 1 };
    const Y0 = { id: 2, titolo: 'Acqua', preventivo: '50', edificioId: 1 };
    const X1 = { ...X0, preventivo: '120' };
    const N = { id: 3, titolo: 'Nuova', preventivo: '10', edificioId: 1 };
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, spese: [X0, Y0] });
    app.setServerSnap('cm_spese', [X0, Y0]);
    app.__get('_versioni').cm_spese = new Map([['buildings/1/expenses/1', 1], ['buildings/1/expenses/2', 1]]);
    // l'utente modifica X (salvataggio 1) e subito aggiunge N (salvataggio 2, che contiene anche X1)
    app.__set('state', { ...app.__get('state'), spese: [X1, Y0] });
    const p1 = app.fbSaveKey('cm_spese', [X1, Y0]);
    app.__set('state', { ...app.__get('state'), spese: [X1, Y0, N] });
    const p2 = app.fbSaveKey('cm_spese', [X1, Y0, N]);
    assert.deepStrictEqual([await p1, await p2], [false, true]);
    assert.deepStrictEqual(app.__get('state').spese.map((s) => s.id), [1, 2, 3], 'lo schermo è stato riportato indietro');
    assert.strictEqual(app.__get('state').spese[0].preventivo, '120');
    // terza operazione: modifica di Y, partendo da ciò che si vede
    scritte.length = 0;
    const attuali = app.__get('state').spese.map((s) => (s.id === 2 ? { ...s, preventivo: '60' } : s));
    assert.strictEqual(await app.fbSaveKey('cm_spese', attuali), true);
    assert.deepStrictEqual(scritte.map((s) => s.path), ['buildings/1/expenses/2'], 'il terzo salvataggio ha toccato altri record');
    assert.ok(!scritte.some((s) => s.data._deleted === true), 'record cancellato');
  });
  it('QA-CONS-004: se anche l\'ultimo salvataggio della coda fallisce, si torna all\'ultimo stato confermato', async () => {
    const app = loadApp();
    app.render = () => {};
    app._fb = conTransazione({ auth: { currentUser: { uid: 'u' } }, db: {}, doc: (_db, ...p) => ({ path: p.join('/'), id: p[p.length - 1] }),
      serverTimestamp: () => 'ORA', deleteField: () => 'TOGLI', getDoc: offline, writeBatch: () => ({ set() {}, commit: async () => {} }) });
    const X0 = { id: 1, titolo: 'Luce', preventivo: '100', edificioId: 1 };
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, spese: [{ ...X0, preventivo: '120' }] });
    app.setServerSnap('cm_spese', [X0]);
    app.__get('_versioni').cm_spese = new Map([['buildings/1/expenses/1', 1]]);
    const p1 = app.fbSaveKey('cm_spese', [{ ...X0, preventivo: '120' }]);
    const p2 = app.fbSaveKey('cm_spese', [{ ...X0, preventivo: '130' }]);
    assert.deepStrictEqual([await p1, await p2], [false, false]);
    assert.strictEqual(app.__get('state').spese[0].preventivo, '100');
  });

  const subentro = (esiti) => {
    const app = loadApp();
    const Y = new Date().getFullYear() + 1;
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, user: { id: 102, isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 201, nome: 'Dario', appartamento: 'Int. 3', edificioId: 1 }],
      spese: [{ id: 5, data: Y + '-03-01', titolo: 'Tetto', preventivo: '1000', consuntivo: '', edificioId: 1, split: [{ id: 201, perc: 100 }] }],
      entrate: [], modal: { type: 'subentro', data: { id: 201, nome: 'Dario', edificioId: 1 } } });
    const salvati = [];
    app.save = (k) => { salvati.push(k); return Promise.resolve(esiti[k]); };
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    const campi = { 'btn-sub-conferma': { dataset: { cond: '201' } }, 'sub-data': { value: Y + '-01-01' }, 'sub-nome': { value: 'Elena' },
      'sub-email': { value: '' }, 'sub-ruolo': { value: 'lettura' }, 'sub-passa': { checked: true }, 'sub-err': { style: {} } };
    app.document.getElementById = (id) => campi[id] || null;
    app.bindSchedaSubentro();
    return { app, salvati, clic: () => campi['btn-sub-conferma'].onclick() };
  };
  it('QA-CONS-003: se il salvataggio dei condomini è rifiutato, le quote delle spese non vengono salvate e non si annuncia il successo', async () => {
    const { app, salvati, clic } = subentro({ cm_condomini: false, cm_spese: true });
    await clic();
    assert.deepStrictEqual(salvati, ['cm_condomini']);
    assert.ok(!app.__alerts.some((m) => /Subentro registrato/.test(m)), app.__alerts.join('|'));
    assert.strictEqual(app.__get('state').spese[0].split.length, 1, 'quote passate a un condomino non salvato');
  });
  it('QA-CONS-003: subentro riuscito: prima i condomini, poi le spese, successo annunciato alla fine; spese rifiutate: avviso onesto', async () => {
    const ok = subentro({ cm_condomini: true, cm_spese: true });
    await ok.clic();
    assert.deepStrictEqual(ok.salvati, ['cm_condomini', 'cm_spese']);
    assert.ok(ok.app.__alerts.some((m) => /^✅ Subentro registrato/.test(m)));
    const ko = subentro({ cm_condomini: true, cm_spese: false });
    await ko.clic();
    assert.ok(!ko.app.__alerts.some((m) => /^✅ Subentro registrato/.test(m)));
    assert.ok(ko.app.__alerts.some((m) => /NON sono passate/.test(m)), ko.app.__alerts.join('|'));
  });
  it('QA-CONS-003: lo svuotamento dei dati dell\'edificio annuncia il successo solo se ogni sezione è confermata e sul server non resta nulla', async () => {
    for (const [rifiutata, atteso, dopo] of [[null, /^✅ Dati di/, {}], ['cm_entrate', /NON completo: .*entrate/, {}], ['nessuna', /NON completo: .*lavori/, { cm_lavori: [{ id: 9, edificioId: 1 }] }]]) {
      const app = loadApp();
      app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'Casa' }], user: { id: 900, superAdmin: true },
        spese: [{ id: 1, edificioId: 1 }], entrate: [{ id: 2, edificioId: 1 }], fornitori: [], bacheca: [], verbali: [], lavori: [], delibere: [], scadenze: [{ id: 3, edificioId: 1 }] });
      app.save = (k, v, o) => { assert.strictEqual(o.aBlocchi, true, 'anche oltre 400 voci'); return Promise.resolve(k !== rifiutata); };
      let riletto = 0;
      app.fbLoadBuildings = async (_p, o) => { riletto++; return o?.soloLettura ? { perKey: dopo } : undefined; };
      app.applyLoadedDataFromCache = () => {}; app.azzeraBozzePreventivo = async () => {};
      app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
      app.chiedi = async () => true;
      app.chiediTesto = async () => 'RESET';
      const bottoni = { 'btn-reset': {} };
      app.document.getElementById = (id) => bottoni[id] || null;
      app.document.querySelectorAll = () => [];
      app.bindAzioniImpostazioni();
      await bottoni['btn-reset'].onclick();
      assert.ok(app.__alerts.some((m) => atteso.test(m)), (rifiutata || 'tutte ok') + ': ' + app.__alerts.join('|'));
      assert.strictEqual(riletto, 2, 'si rilegge prima e dopo');
      if (rifiutata) assert.ok(!app.__alerts.some((m) => /^✅ Dati di/.test(m)));
    }
  });
});

describe('UNIT — riparazione D1: la quota di chi è uscito resta a lui (QA-CONS-007, QA-CONS-026)', () => {
  const Y = new Date().getFullYear();
  const split = [{ id: 101, perc: 40 }, { id: 102, perc: 30 }, { id: 104, perc: 30 }];
  const mk = (extra = {}) => {
    const app = loadApp({ now: `${Y}-10-15T12:00:00` }); // Anna è uscita a luglio: "oggi" dev'essere dopo
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: Y, filterAnni: [Y],
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [
        { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, disabled: true, dataUscita: `${Y}-07-01` },
        { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
        { id: 103, nome: 'Carlo', appartamento: 'Int. 1', edificioId: 1, dataIngresso: `${Y}-07-01` },
        { id: 104, nome: 'Dora', appartamento: 'Int. 3', edificioId: 1 },
      ],
      spese: [{ id: 1, data: `${Y}-12-01`, titolo: 'Tetto', categoria: 'tetto', preventivo: '1200', consuntivo: '', split, edificioId: 1 }],
      entrate: [], ...extra });
    return app;
  };
  const somma = (piano, id) => piano.rate.reduce((a, r) => a + r.perCondomino.filter((c) => c.id === id).reduce((b, c) => b + c.importo, 0), 0);

  it('QA-CONS-007: chi ha lo 0% non riceve rate e la quota di chi è uscito non finisce all\'ultimo dell\'elenco', () => {
    const piano = mk().calcolaPianoRate(Y);
    assert.strictEqual(piano.coperto, false);
    assert.strictEqual(somma(piano, 103), 0, 'Carlo (0%) ha rate');
    assert.strictEqual(somma(piano, 101), 0, 'Anna è uscita: nessuna rata nel piano');
    for (const r of piano.rate) {
      const pc = (id) => r.perCondomino.find((c) => c.id === id).importo;
      assert.ok(Math.abs(pc(102) - r.importoTotale * 0.3) <= 0.05, 'Bruno ' + pc(102));
      assert.ok(Math.abs(pc(104) - r.importoTotale * 0.3) <= 0.05, 'Dora ' + pc(104));
      const scarto = Math.abs(r.importoTotale - r.perCondomino.reduce((a, c) => a + c.importo, 0) - r.nonAttribuito);
      assert.ok(scarto <= 0.05, 'scarto ' + scarto);
      assert.ok(Math.abs(r.nonAttribuito - r.importoTotale * 0.4) <= 0.05, 'non attribuito ' + r.nonAttribuito);
    }
    assert.ok(Math.abs(piano.totNonAttribuito - 480) <= 0.05, String(piano.totNonAttribuito));
    assert.deepStrictEqual(Array.from(piano.nonAttribuitoDettaglio.map((x) => x.nome)), ['Anna']);
  });
  it('QA-CONS-007: il piano mostra la quota non attribuita con il nome di chi è uscito', () => {
    const h = mk().renderPianoRateBox(Y, true);
    assert.ok(h.includes('Quota non attribuita') && h.includes('Anna') && h.includes('480,00'), h.slice(0, 200));
  });
  it('QA-CONS-007: senza uscite nessuna quota non attribuita e il totale delle rate torna al centesimo', () => {
    const app = mk({ condomini: [{ id: 102, nome: 'Bruno', edificioId: 1 }, { id: 104, nome: 'Dora', edificioId: 1 }, { id: 105, nome: 'Elia', edificioId: 1 }],
      spese: [{ id: 1, data: `${Y}-12-01`, preventivo: '100', consuntivo: '', split: [{ id: 102, perc: 33.34 }, { id: 104, perc: 33.33 }, { id: 105, perc: 33.33 }], edificioId: 1 }] });
    const piano = app.calcolaPianoRate(Y);
    assert.strictEqual(piano.totNonAttribuito, 0);
    for (const r of piano.rate) assert.ok(Math.abs(r.perCondomino.reduce((a, c) => a + c.importo, 0) - r.importoTotale) < 0.005);
  });
  it('QA-CONS-026: ricalcolando il piano le rate previste di chi è uscito restano sue e sono segnalate; chi entra non ne riceve', async () => {
    const prop = (id, cond) => ({ id, condominoId: cond, importo: '160', data: `${Y}-12-01`, previsionale: true, pianoRataAuto: true, pianoAnno: Y, pianoRataN: 1, edificioId: 1 });
    const app = mk({ entrate: [prop(50, 101), prop(51, 103)] });
    const piano = app.calcolaPianoRate(Y);
    assert.strictEqual(piano.rateUscitiEsistenti.n, 1);
    assert.strictEqual(piano.rateUscitiEsistenti.importo, 160);
    assert.ok(app.renderPianoRateBox(Y, true).includes('già a carico di condomini usciti'));
    let salvate = null;
    app.save = (k, v) => { if (k === 'cm_entrate') salvate = v; return Promise.resolve(true); };
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    const bottoni = { 'btn-conferma-rate-piano': {} };
    app.document.getElementById = (id) => bottoni[id] || null;
    app.document.querySelectorAll = () => [];
    app.bindAzioniEntrate();
    await bottoni['btn-conferma-rate-piano'].onclick();
    assert.ok(salvate, 'il piano non è stato salvato');
    assert.ok(salvate.some((e) => e.id === 50 && e.condominoId === 101), 'la rata di Anna (uscita) è stata tolta');
    assert.ok(!salvate.some((e) => e.id === 51), 'la rata di Carlo (0%) doveva sparire');
    assert.ok(!salvate.some((e) => e.pianoAnno === Y && e.condominoId === 103), 'Carlo non deve ricevere rate per quote non sue');
  });
});

// Consolidato 2026-10-24, QA-CONS-020 (decisione RA-2): solo importi positivi. Nessun dato reale.
describe('UNIT — importi: solo maggiori di zero, lettura uniforme (QA-CONS-020)', () => {
  const Y = new Date().getFullYear();
  const mk = (extra = {}) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: Y,
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 }, pendingFiles: [],
      condomini: [{ id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }], spese: [], entrate: [], ...extra });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    return app;
  };
  const scheda = (app, campi) => {
    app.document.getElementById = (id) => campi[id] || null;
    app.document.querySelectorAll = (sel) => sel === '.split-perc-inp' ? [{ dataset: { cid: '102' }, value: '100' }] : [];
    const r = { salvato: null };
    app.save = (k, v) => { r.salvato = v; };
    return r;
  };

  it('importoValido: positivo con al massimo due decimali', () => {
    const app = loadApp();
    for (const v of ['1', '1200.5', '0.01', '0.50', '12.34', '007']) assert.strictEqual(app.importoValido(v), true, v);
    for (const v of ['0', '0.00', '-50', '10.123', '10,5', 'abc', '', null, undefined, '1e3']) assert.strictEqual(app.importoValido(v), false, String(v));
  });
  it('salvaSchedaEntrata: versamento a 0 o negativo non si salva e mostra il messaggio', () => {
    for (const importo of ['0', '-50', '0.00', '10.555', 'abc']) {
      const app = mk();
      const err = { style: {}, textContent: '' };
      const r = scheda(app, { 'm-previsionale': { value: '0' }, 'entrata-err': err, 'm-condo-s': { value: '102' }, 'm-importo-s': { value: importo }, 'm-data-s': { value: `${Y}-03-01` } });
      app.salvaSchedaEntrata({ data: null });
      assert.strictEqual(r.salvato, null, 'salvato ' + importo);
      assert.match(err.textContent, /maggiore di zero/);
      assert.match(err.textContent, /nota di credito/);
    }
  });
  it('salvaSchedaEntrata: un versamento positivo si salva', () => {
    const app = mk();
    const r = scheda(app, { 'm-previsionale': { value: '0' }, 'entrata-err': { style: {} }, 'm-condo-s': { value: '102' }, 'm-importo-s': { value: '150.50' }, 'm-data-s': { value: `${Y}-03-01` } });
    app.salvaSchedaEntrata({ data: null });
    assert.strictEqual(r.salvato.length, 1);
    assert.strictEqual(r.salvato[0].importo, '150.50');
  });
  it('salvaSchedaEntrata in modifica: importo non valido rifiutato, ma un valore vecchio lasciato com\'è non blocca altri campi', () => {
    const vecchio = { id: 5, condominoId: 102, importo: '-20', data: `${Y}-02-01`, edificioId: 1, previsionale: false };
    const campi = (importo) => ({ 'm-previsionale': { value: '0' }, 'entrata-err': { style: {}, textContent: '' }, 'm-condo-s': { value: '102' },
      'm-importo-s': { value: importo }, 'm-data-s': { value: `${Y}-02-01` }, 'm-desc-s': { value: 'nuova descrizione' } });
    let app = mk({ entrate: [vecchio] });
    let r = scheda(app, campi('-30'));
    app.salvaSchedaEntrata({ data: vecchio });
    assert.strictEqual(r.salvato, null);
    app = mk({ entrate: [vecchio] });
    r = scheda(app, campi('-20'));
    app.salvaSchedaEntrata({ data: vecchio });
    assert.ok(r.salvato, 'un importo vecchio invariato doveva restare modificabile');
  });
  it('salvaSchedaEntrata: rate previste con importo 0, negativo o con troppi decimali non si salvano', () => {
    for (const importoR of ['0', '-10', '5.999']) {
      const app = mk();
      const err = { style: {}, textContent: '' };
      const r = scheda(app, { 'm-previsionale': { value: '1' }, 'entrata-err': err, 'm-condo': { value: '102' },
        'rata-row-1': { style: {} }, 'rata-data-1': { value: `${Y}-05-01` }, 'rata-importo-1': { value: importoR } });
      app.salvaSchedaEntrata({ data: null });
      assert.strictEqual(r.salvato, null, 'salvata la rata ' + importoR);
      assert.match(err.textContent, /maggiore di zero/);
    }
  });
  it('salvaSchedaSpesa: preventivo o consuntivo a 0, negativi o con troppi decimali non si salvano', () => {
    for (const [prev, cons] of [['0', ''], ['', '-100'], ['100', '0'], ['-5', '50'], ['', '10.999'], ['abc', '']]) {
      const app = mk({ page: 'spese' });
      const err = { style: {}, textContent: '' };
      const r = scheda(app, { 'm-titolo': { value: 'Tetto' }, 'm-cat': { value: 'tetto' }, 'm-tipo': { value: 'ordinaria' }, 'm-prev': { value: prev },
        'm-cons': { value: cons }, 'm-data': { value: `${Y}-03-01` }, 'm-err': err });
      app.salvaSchedaSpesa({ data: null });
      assert.strictEqual(r.salvato, null, `salvata la spesa ${prev}/${cons}`);
      assert.match(err.textContent, /maggiore di zero/);
      assert.match(err.textContent, /nota di credito/);
    }
  });
  it('salvaSchedaSpesa: importi positivi si salvano; una spesa vecchia con preventivo 0 resta modificabile se non lo si tocca', () => {
    let app = mk({ page: 'spese' });
    const campi = (prev, cons) => ({ 'm-titolo': { value: 'Tetto' }, 'm-cat': { value: 'tetto' }, 'm-tipo': { value: 'ordinaria' }, 'm-prev': { value: prev },
      'm-cons': { value: cons }, 'm-data': { value: `${Y}-03-01` }, 'm-err': { style: {}, textContent: '' } });
    let r = scheda(app, campi('100', '120.5'));
    app.salvaSchedaSpesa({ data: null });
    assert.ok(r.salvato, 'importi positivi non salvati');
    const vecchia = { id: 9, titolo: 'Tetto', categoria: 'tetto', preventivo: '0', consuntivo: '500', data: `${Y}-03-01`, split: [], edificioId: 1 };
    app = mk({ page: 'spese', spese: [vecchia] });
    r = scheda(app, campi('0', '500'));
    app.salvaSchedaSpesa({ data: vecchia });
    assert.ok(r.salvato, 'preventivo vecchio invariato doveva restare modificabile');
  });
  it('un importo salvato non numerico non fa diventare NaN i totali del Bilancio', () => {
    const app = mk({ page: 'bilancio', bilancioTab: 'condomini',
      spese: [{ id: 1, data: `${Y}-02-01`, consuntivo: '500', preventivo: 'abc', split: [{ id: 102, perc: 100 }], edificioId: 1 },
        { id: 2, data: `${Y}-03-01`, consuntivo: 'xyz', preventivo: '', split: [{ id: 102, perc: 100 }], edificioId: 1 }],
      entrate: [{ id: 10, data: `${Y}-04-01`, importo: 'zz', condominoId: 102, edificioId: 1 }, { id: 11, data: `${Y}-04-02`, importo: '200', condominoId: 102, edificioId: 1 }] });
    for (const tab of ['condomini', 'riepilogo', 'categorie', 'mensile', 'analisi']) {
      app.__set('state', { ...app.__get('state'), bilancioTab: tab });
      assert.ok(!app.renderBilancio().includes('NaN'), 'NaN nel Bilancio, scheda ' + tab);
    }
    assert.strictEqual(app.importoNum('abc'), 0);
    assert.strictEqual(app.importoNum('12.5'), 12.5);
    assert.strictEqual(app.importoNum(undefined), 0);
  });
});

// Controllo del 2026-12-26, gruppo 2: delibera collegata, versamenti di chi è uscito, data vera dell'incasso, preventivo.
describe('UNIT — errori di fine anno: delibera, incassi e preventivo', () => {
  const Y = new Date().getFullYear(), N = Y + 1;
  const oggi = () => { const d = new Date(); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };
  const mk = (extra = {}) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: Y, pendingFiles: [], delibere: [], verbali: [], spese: [], entrate: [],
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, disabled: true, dataUscita: `${Y - 1}-06-01` }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }, { id: 201, nome: 'Zoe', appartamento: 'B1', edificioId: 2, disabled: true }], ...extra });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    const r = { salvato: null, date: [], conferme: 0 };
    app.save = (k, v) => { r.salvato = v; return Promise.resolve(true); };
    app.confermaAnnoPassato = async () => { r.conferme++; return true; };
    app.chiediData = async (t, o) => { r.date.push(o); return r.risposta === undefined ? o.valore : r.risposta; };
    return { app, r };
  };
  it('la delibera già collegata resta scelta in ogni stato; quelle non approvate e non collegate non si propongono', () => {
    for (const stato of ['approvata', 'in_corso', 'completata', 'sospesa']) {
      const { app } = mk({ delibere: [{ id: 7, descrizioneSintetica: 'Tetto', stato, dataApprovazione: `${N}-01-10`, edificioId: 1 }, { id: 8, descrizioneSintetica: 'Facciata', stato: 'sospesa', dataApprovazione: `${N}-01-11`, edificioId: 1 }] });
      const h = app.renderModalSpesa({ id: 1, data: `${N}-06-01`, titolo: 'Tetto', categoria: 'tetto', tipoSpesa: 'straordinaria', delibereRifId: 7, split: [] });
      assert.match(h, /<option value="7" selected>/, stato);
      assert.ok(!h.includes('Facciata'), stato);
    }
  });
  it('versamento: chi non è più attivo è in fondo all\'elenco, quello di un altro condominio no; l\'intestatario non si perde mai', () => {
    const { app } = mk();
    const nuovo = app.renderModalEntrata(null);
    assert.ok(nuovo.includes('Anna — Int. 1 (non più attivo)') && nuovo.indexOf('Bruno — Int. 2') < nuovo.indexOf('Non più attivi') && !nuovo.includes('Zoe'));
    assert.match(app.renderModalEntrata({ id: 5, condominoId: 101, importo: '400', data: `${Y}-01-10` }), /<option value="101" selected>/);
    assert.match(app.renderModalEntrata({ id: 5, condominoId: 999, importo: '400', data: `${Y}-01-10` }), /<option value="999" selected>Persona non più in elenco/);
  });
  const rata = { id: 5, condominoId: 102, importo: '400', data: `${Y - 1}-12-15`, descrizione: 'Rata', categoria: 'quote', previsionale: true, edificioId: 1 };
  const valida = async (extra, risposta) => {
    const { app, r } = mk({ entrate: [{ ...rata, ...extra }] });
    if (risposta !== undefined) r.risposta = risposta;
    const btn = { dataset: { validaEntrata: '5' } };
    app.document.querySelectorAll = (s) => (s === '[data-valida-entrata]' ? [btn] : []);
    app.bindAzioniEntrate();
    await btn.onclick();
    return r;
  };
  it('"Valida": una rata di dicembre incassata a gennaio entra con la data vera, non nell\'anno vecchio', async () => {
    const r = await valida();
    assert.strictEqual(r.salvato[0].data, oggi());
    assert.strictEqual(r.salvato[0].previsionale, false);
    assert.strictEqual(r.conferme, 0, 'l\'anno passato non cambia');
    assert.strictEqual(r.date[0].max, oggi(), 'nessuna data futura');
  });
  it('"Valida": data scelta nell\'anno passato chiede conferma; annullando non si salva; rata futura registrata oggi', async () => {
    const passato = await valida({}, `${Y - 1}-12-20`);
    assert.strictEqual(passato.salvato[0].data, `${Y - 1}-12-20`);
    assert.strictEqual(passato.conferme, 1);
    assert.strictEqual((await valida({}, null)).salvato, null);
    assert.strictEqual((await valida({ data: `${N}-03-01` })).salvato[0].data, oggi());
  });
  it('matita su una rata prevista: "Valida come effettivo" la valida davvero, "Salva, resta prevista" no', async () => {
    const prova = async (prev, data) => {
      const { app, r } = mk({ entrate: [rata] });
      const h = app.renderModalEntrata(rata);
      assert.ok(h.includes('modal-salva-prevista') && /id="m-previsionale" value="0"/.test(h));
      const err = { style: {} }, campi = { 'm-previsionale': { value: prev }, 'entrata-err': err, 'm-condo-s': { value: '102' }, 'm-importo-s': { value: '400' }, 'm-data-s': { value: data }, 'm-desc-s': { value: 'Rata' }, 'm-cat-s': { value: 'quote' } };
      app.document.getElementById = (id) => campi[id] || null;
      await app.salvaSchedaEntrata({ data: rata });
      return { r, err };
    };
    const a = await prova('0', rata.data);            // data non toccata: si chiede quella vera
    assert.strictEqual(a.r.date.length, 1);
    assert.deepStrictEqual([a.r.salvato[0].previsionale, a.r.salvato[0].data], [false, oggi()]);
    const c = await prova('0', `${Y}-01-01`);         // data già corretta nella scheda: vale quella
    assert.deepStrictEqual([c.r.date.length, c.r.salvato[0].previsionale, c.r.salvato[0].data], [0, false, `${Y}-01-01`]);
    const f = await prova('0', `${N}-05-01`);
    assert.strictEqual(f.r.salvato, null); assert.match(f.err.textContent, /data futura/);
    const d = await prova('1', `${N}-05-01`);
    assert.deepStrictEqual([d.r.salvato[0].previsionale, d.r.salvato[0].data], [true, `${N}-05-01`]);
  });
  it('matita su un versamento effettivo: resta effettivo, nessuna domanda sulla data', async () => {
    const eff = { ...rata, previsionale: false, data: `${Y}-01-01` }, { app, r } = mk({ entrate: [eff] });
    const campi = { 'm-previsionale': { value: '0' }, 'm-condo-s': { value: '101' }, 'm-importo-s': { value: '410' }, 'm-data-s': { value: eff.data } };
    app.document.getElementById = (id) => campi[id] || null;
    await app.salvaSchedaEntrata({ data: eff });
    assert.deepStrictEqual([r.date.length, r.salvato[0].previsionale, r.salvato[0].importo, r.salvato[0].condominoId], [0, false, '410', 101]);
  });

  const o = (id, data, titolo, cons, prev = '') => ({ id, data, titolo, categoria: 'pulizie', tipoSpesa: 'ordinaria', preventivo: prev, consuntivo: cons, split: [], edificioId: 1 });
  const STORICO = [o(1, `${Y}-03-10`, 'Pulizie', '600'), o(2, `${Y}-09-10`, 'Pulizie', '800')];
  it('preventivo: poche spese piccole non chiudono una categoria; con importi paragonabili sì', () => {
    const { app } = mk({ page: 'preventivo', spese: [...STORICO, o(3, `${N}-01-10`, 'Lampadine', '', '20'), o(4, `${N}-01-20`, 'Serratura', '', '30')] });
    const b = app.bozzaPrevVuota(N); let c = app.componiPreventivo(N, b), r = c.righe[0];
    assert.deepStrictEqual([r.completa, r.importo, r.daCreare, c.totale], [false, 1400, 1350, 1400]);
    assert.ok(r.avvisi.some((a) => a.includes('2 spese')) && app.tabellaPreventivo('ordinaria', c).includes('data-pv="importo"'));
    app.scegliVoce(b, r.k, { importo: 50 }); c = app.componiPreventivo(N, b);
    assert.deepStrictEqual([c.spese.length, c.totale], [0, 50], 'se bastano quelle, non si crea altro');
    const { app: app2 } = mk({ page: 'preventivo', spese: [...STORICO, o(3, `${N}-01-10`, 'Pulizie', '', '500'), o(4, `${N}-06-10`, 'Pulizie', '', '500')] });
    assert.strictEqual(app2.componiPreventivo(N, app2.bozzaPrevVuota(N)).righe[0].completa, true);
  });
  // Conferma con un server finto: `letture` sono gli elenchi restituiti, in ordine.
  const conferma = async (letture) => {
    const { app, r } = mk({ page: 'preventivo', spese: STORICO });
    const avvisi = []; let n = 0, domande = 0;
    app._fb = app.window._fb = { db: {}, collection: () => 0, where: () => 0, query: () => 0, getDocsFromServer: async () => { const l = letture[Math.min(n++, letture.length - 1)]; if (!l) throw new Error('offline'); return { docs: l.map((x) => ({ id: String(x.id), data: () => x })) }; } };
    app.avvisa = (t) => avvisi.push(t); app.chiedi = async () => { domande++; return true; }; app.salvaBozzaPrev = async () => true; app.render = () => {};
    const c = app.componiPreventivo(N, app.bozzaPrevVuota(N));
    await app.confermaPreventivo(async () => c);
    return { r, avvisi, domande, letture: n, nuove: (r.salvato || []).slice(STORICO.length) };
  };
  it('conferma: se un altro crea le spese mentre la finestra è aperta, o cade la linea, non si crea nulla', async () => {
    const altro = await conferma([[], [{ id: 77, data: `${N}-03-10` }]]);
    assert.strictEqual(altro.domande, 1); assert.strictEqual(altro.r.salvato, null); assert.match(altro.avvisi[0], /inserita un'altra spesa/);
    const linea = await conferma([[], null]);
    assert.strictEqual(linea.r.salvato, null); assert.match(linea.avvisi[0], /non creo nulla/);
    const subito = await conferma([null]);
    assert.strictEqual(subito.domande, 0); assert.strictEqual(subito.r.salvato, null);
  });
  it('conferma: numeri uguali da due dispositivi, interi e diversi fra loro; dopo una cancellazione si passa al successivo', async () => {
    const a = (await conferma([[]])).nuove.map((s) => s.id), b = (await conferma([[]])).nuove.map((s) => s.id);
    assert.strictEqual(a.length, 2); assert.strictEqual(a.join(), b.join()); assert.strictEqual(new Set(a).size, 2);
    assert.ok(a.every((x) => Number.isSafeInteger(x) && x > 0));
    const c = (await conferma([[{ id: a[0], _deleted: true }]])).nuove.map((s) => s.id);
    assert.ok(!c.includes(a[0]) && c[1] === a[1]);
    const { app } = mk(), molte = Array.from({ length: 390 }, (_, i) => ({ edificioId: 1, preventivoVoce: 'o|c' + (i % 30) + '|*', data: `${N}-${String(i % 12 + 1).padStart(2, '0')}-15` }));
    assert.strictEqual(new Set(app.numeraSpesePreventivo(N, molte, new Set()).map((s) => s.id)).size, 390, 'anche con voce e data uguali');
  });
});

// Controllo del 2026-12-26, gruppo 1: file, registro delle impostazioni, schede con la stessa email.
describe('UNIT — sicurezza: file, registro e schede doppie', () => {
  const file = (n, p) => ({ id: 9, nome: n, mime: 'application/pdf', size: 1, storagePath: 'buildings/1/' + p });
  const mkFile = () => {
    const app = loadApp(), r = { cancellati: [], salvati: [], avvisi: [] };
    const spesa = { id: 1, titolo: 'Luce', allegati: [file('fattura.pdf', 'allegati/9_fattura.pdf')] }, doc = { id: 2, titolo: 'Polizza', allegati: [file('nuova.pdf', 'documenti/8'), file('vecchia.pdf', 'documenti/9')].map((f, i) => ({ ...f, id: 8 + i })) };
    app._fb = { storage: {}, ref: (_s, p) => p, deleteObject: async (p) => { if (r.errore) throw r.errore; r.cancellati.push(p); } };
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, user: { id: 5, canEdit: true }, spese: [spesa], documenti: [doc], verbali: [], modal: null });
    app.chiedi = async () => true; app.avvisa = (t) => r.avvisi.push(t);
    app.save = (k, v) => { r.salvati.push([k, v]); return Promise.resolve(true); }; app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    r.premi = async (tipo, html, n = 0) => {
      const attr = 'data-' + tipo + '-allegato', val = [...html.matchAll(new RegExp(attr + "='([^']*)'", 'g'))][n][1].replace(/&quot;/g, '"');
      const btn = { dataset: { [tipo + 'Allegato']: val }, closest: () => null };
      app.document.querySelectorAll = (s) => (s === '[' + attr + ']' ? [btn] : []);
      app.bindAllegatiInTable([{ records: [spesa], stateKey: 'spese', appdataKey: 'cm_spese' }, { records: [doc], stateKey: 'documenti', appdataKey: 'cm_documenti' }]);
      await btn.onclick(); await new Promise((ok) => setTimeout(ok, 0));
    };
    return { app, r, spesa, doc };
  };
  it('due file con lo stesso numero: cestino e occhio agiscono sulla scheda del pulsante, non sulla spesa', async () => {
    const { app, r, spesa, doc } = mkFile();
    app.fetchAllegatoBlobUrl = async (f) => 'blob:' + f.storagePath;
    const html = app.renderDocumentoCard(doc, true);
    await r.premi('view', html, 1);
    assert.strictEqual(app.__get('state').viewer.blobUrl, 'blob:buildings/1/documenti/9');
    await r.premi('view', app.renderAllegatiClip(spesa));
    assert.strictEqual(app.__get('state').viewer.blobUrl, 'blob:buildings/1/allegati/9_fattura.pdf');
    await r.premi('del', html);
    assert.deepStrictEqual(r.cancellati, ['buildings/1/documenti/9']);
    assert.deepStrictEqual(r.salvati.map((x) => x[0]), ['cm_documenti']);
    assert.strictEqual(app.__get('state').spese[0].allegati.length, 1);
  });
  it('editor: se il file resta protetto l\'allegato si toglie lo stesso, con una spiegazione', async () => {
    const { app, r, spesa } = mkFile();
    r.errore = Object.assign(new Error('no'), { code: 'storage/unauthorized' });
    let segnalati = 0; app.reportClientError = () => { segnalati++; };
    await r.premi('del', app.renderAllegatoItem(spesa.allegati[0], false, true, { k: 'spese', r: 1 }));
    assert.strictEqual(app.__get('state').spese[0].allegati.length, 0);
    assert.match(r.avvisi[0], /resta conservato/); assert.strictEqual(segnalati, 0);
  });
  it('caricamento: solo gli allegati delle spese hanno il segno che ne permette la cancellazione a chi ha "Modifica"', async () => {
    for (const [tipo, atteso] of [['spesa', { contabile: 'si' }], ['verbale', undefined], ['scadenza', undefined], ['documento', { condiviso: 'no' }]]) {
      const { app } = mkFile(); let meta;
      app._fb.uploadBytes = async (_r, _f, m) => { meta = m; };
      app.__set('state', { ...app.__get('state'), pendingFiles: [], modal: { type: tipo, data: null } });
      app.document.getElementById = () => null;
      await app.handleFilesDrop([{ name: 'a.pdf', size: 10, type: 'application/pdf' }]);
      assert.strictEqual(JSON.stringify(meta.customMetadata), JSON.stringify(atteso), tipo);
    }
  });
  it('registro: l\'autore delle impostazioni si legge anche nelle voci vecchie, senza righe tecniche', () => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), condomini: [{ id: 1, uid: 'u1', nome: 'Anna' }] });
    const e = { type: 'record.updated', collection: 'impostazioni', recordId: 'email', actorUid: null, changes: { aggiornatoDa: { from: 'u0', to: 'u1' }, aggiornatoIl: { from: 1, to: 2 }, giorniPreavviso: { from: 3, to: 5 } } };
    assert.strictEqual(app.regChi(app.regAutoreUid(e)), 'Anna');
    assert.ok(app.regCorrisponde(e, 'impostazioni', 'u1'));
    assert.strictEqual(app.regDettagli(e).length, 1);
    assert.strictEqual(app.regAutoreUid({ ...e, collection: 'expenses' }), null, 'solo per le impostazioni');
  });
  it('schede con la stessa email: avviso al salvataggio e dopo l\'archiviazione; altro condominio, archiviati e sé stessi non contano', async () => {
    const app = loadApp(), avvisi = [], domande = [];
    const c = (id, x) => ({ id, nome: 'N' + id, appartamento: 'Int. ' + id, email: 'a@qa.test', edificioId: 1, ...x });
    app.avvisa = (t) => avvisi.push(t); app.chiedi = async (t) => { domande.push(t); return false; }; app._fb = undefined;
    app.__set('state', { ...app.__get('state'), condomini: [c(1), c(2, { email: 'A@qa.test ', isAdmin: true }), c(3, { disabled: true }), c(4, { edificioId: 2 }), c(5, { email: '' }), c(6, { email: '' })] });
    assert.deepStrictEqual([...app.schedeStessaEmail('a@qa.test', 1, 1)].map((x) => x.id).join(), '2');
    assert.strictEqual(await app.emailUsabileQui('a@qa.test', 1, 1), false); assert.match(domande[0], /"N2"/);
    assert.strictEqual(await app.emailUsabileQui('nuova@qa.test', 1), true);
    app.avvisaAltreSchede(app.__get('state').condomini[0]); assert.match(avvisi[0], /"N2" \(Int\. 2, Amm\. Edificio\)/);
    app.avvisaAltreSchede(app.__get('state').condomini[4]); assert.strictEqual(avvisi.length, 1);
  });
});

// Consolidato QA-CONS-022 (ADV-FUNC-009): un rappresentante per appartamento nei millesimi; "Riattiva" non per chi è uscito con un subentro
describe('UNIT — QA-CONS-022: appartamento con più condomini e Riattiva dopo un subentro', () => {
  const Y = new Date().getFullYear();
  const CFG = { attivo: true, dal: `${Y}-01-01`, categorie: {}, tabelle: [
    { id: 'generale', nome: 'Generale', valori: { 'int. 1': 400, 'int. 2': 300, 'int. 3': 300 } }] };
  const mk = (condomini) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], spese: [], entrate: [],
      user: { id: 101, nome: 'Anna', isAdmin: true, canEdit: true, edificioId: 1 }, condomini });
    app.__get('_millesimi')[1] = CFG;
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    return app;
  };
  const base = () => [
    { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 },
    { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
    { id: 103, nome: 'Bea', appartamento: 'Int. 2', edificioId: 1 },
    { id: 104, nome: 'Dora', appartamento: 'Int. 3', edificioId: 1 },
  ];
  const perc = (p, id) => p.split.find((x) => x.id === id).perc;
  const somma = (p, ids) => Math.round(ids.reduce((a, id) => a + perc(p, id), 0) * 100) / 100;

  it('senza rappresentante: l\'appartamento conta UNA volta (peso diviso tra i suoi condomini) e viene segnalato', () => {
    const app = mk(base());
    const p = app.propostaMillesimi('generale', `${Y}-06-01`);
    assert.strictEqual(somma(p, [102, 103]), 30, 'Int. 2 deve valere il 30%, non il 46,15%');
    assert.strictEqual(perc(p, 101), 40);
    assert.strictEqual(perc(p, 104), 30);
    assert.strictEqual(Math.round(p.split.reduce((a, x) => a + x.perc, 0) * 100), 10000);
    assert.deepStrictEqual(Array.from(p.senzaRappresentante), ['Int. 2']);
    assert.deepStrictEqual(Array.from(app.appartamentiSenzaRappresentante().map((a) => a.etichetta)), ['Int. 2']);
  });

  it('con il rappresentante: porta tutto il peso dell\'appartamento, l\'altro 0%; nessun avviso', () => {
    const c = base(); c[2] = { ...c[2], rappresentante: true };
    const app = mk(c);
    const p = app.propostaMillesimi('generale', `${Y}-06-01`);
    assert.deepStrictEqual([perc(p, 101), perc(p, 102), perc(p, 103), perc(p, 104)], [40, 0, 30, 30]);
    assert.deepStrictEqual(Array.from(p.senzaRappresentante), []);
    assert.deepStrictEqual(Array.from(p.senza), [], 'il cointestatario senza peso non è "senza millesimi"');
    assert.strictEqual(app.appartamentiSenzaRappresentante().length, 0);
  });

  it('il rappresentante vale solo tra chi è presente alla data: uscito lui, resta il peso diviso e l\'avviso', () => {
    const c = base(); c[2] = { ...c[2], rappresentante: true, disabled: true, dataUscita: `${Y}-03-01` };
    const app = mk(c);
    const p = app.propostaMillesimi('generale', `${Y}-06-01`);
    assert.strictEqual(perc(p, 102), 30, 'Bruno resta solo: porta il suo appartamento');
    assert.ok(!p.split.some((x) => x.id === 103), 'chi è uscito non è alla data');
    assert.deepStrictEqual(Array.from(p.senzaRappresentante), []);
  });

  it('salvataggio scheda: spuntare "Rappresentante" toglie la spunta agli altri dello stesso appartamento', () => {
    const c = base(); c[1] = { ...c[1], rappresentante: true };
    const app = mk(c);
    let salvati = null;
    app.save = (k, v) => { if (k === 'cm_condomini') salvati = v; };
    const campi = { 'm-nome': { value: 'Bea' }, 'm-apt': { value: 'Int. 2' }, 'm-email': { value: '' }, 'm-ruolo': { value: 'lettura' },
      'm-edificio': { value: '1' }, 'm-ingresso': { value: '' }, 'm-tel': { value: '' }, 'm-username': { value: '' },
      'm-email-notifiche': { checked: true }, 'm-wa-notifiche': { checked: true }, 'm-rappresentante': { checked: true } };
    app.document.getElementById = (id) => campi[id] || null;
    return app.salvaSchedaCondomino({ data: { id: 103 } }).then(() => {
      assert.ok(salvati, 'non salvato');
      assert.strictEqual(salvati.find((x) => x.id === 103).rappresentante, true);
      assert.strictEqual(salvati.find((x) => x.id === 102).rappresentante, false);
    });
  });

  it('Riattiva: chi è uscito per un subentro non si riattiva (avviso, nessun salvataggio); gli altri sì', async () => {
    const c = base();
    c[0] = { ...c[0], disabled: true, disabledOn: `${Y}-07-01T00:00:00.000Z`, dataUscita: `${Y}-07-01`, disabledNote: 'Subentro: Carlo dal 01/07/' + Y };
    c[1] = { ...c[1], disabled: true, disabledOn: `${Y}-05-01T00:00:00.000Z`, dataUscita: `${Y}-05-01`, disabledNote: 'Trasferito' };
    c.push({ id: 105, nome: 'Carlo', appartamento: 'Int. 1', edificioId: 1, dataIngresso: `${Y}-07-01` });
    const app = mk(c);
    let salvati = null;
    app.save = (k, v) => { salvati = v; };
    app.chiedi = async () => true;
    assert.ok(app.motivoNoRiattiva(c[0]) && !app.motivoNoRiattiva(c[1]));
    await app.riattivaCondomino(101);
    assert.strictEqual(salvati, null, 'nessun salvataggio per chi è uscito per subentro');
    assert.ok(app.__alerts.some((m) => /subentro/i.test(m) && /Anna/.test(m)), app.__alerts.join('|'));
    const anna = app.__get('state').condomini.find((x) => x.id === 101);
    assert.ok(anna.disabled && anna.dataUscita === `${Y}-07-01`, 'la data di uscita deve restare');
    await app.riattivaCondomino(102);
    assert.ok(salvati && salvati.find((x) => x.id === 102).disabled === false);
  });
});

// Consolidato QA-CONS-023 (ADV-FUNC-010, RA-3/D3) e QA-CONS-025 (ADV-FUNC-012, D6-bis)
describe('UNIT — QA-CONS-023: subentro a data futura', () => {
  const Y = new Date().getFullYear();
  const mk = () => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], entrate: [],
      user: { id: 900, nome: 'Admin', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 201, nome: 'Dario', appartamento: 'Int. 3', edificioId: 1, color: '#000' }],
      spese: [{ id: 1, data: `${Y + 2}-03-10`, consuntivo: '', preventivo: '200', split: [{ id: 201, perc: 100 }], edificioId: 1 }] });
    app.save = () => true;
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    return app;
  };
  const registra = async (app, data) => {
    app.__set('state', { ...app.__get('state'), modal: { type: 'subentro', data: { id: 201 } } });
    const campi = { 'btn-sub-conferma': { dataset: { cond: '201' } }, 'sub-data': { value: data }, 'sub-nome': { value: 'Elena' },
      'sub-email': { value: '' }, 'sub-ruolo': { value: 'lettura' }, 'sub-passa': { checked: true }, 'sub-err': { style: {} } };
    app.document.getElementById = (id) => campi[id] || null;
    app.bindSchedaSubentro();
    await campi['btn-sub-conferma'].onclick();
    const s = app.__get('state');
    return { dario: s.condomini.find((c) => c.id === 201), elena: s.condomini.find((c) => c.nome === 'Elena') };
  };

  it('data futura: chi esce resta attivo (solo dataUscita, niente disabled) fino alla data; chi entra ha dataIngresso', async () => {
    const data = `${Y + 1}-06-01`;
    const { dario, elena } = await registra(mk(), data);
    assert.ok(!dario.disabled, 'chi esce non deve essere archiviato subito');
    assert.strictEqual(dario.dataUscita, data);
    assert.ok(/Subentro: Elena/.test(dario.disabledNote));
    assert.strictEqual(elena.dataIngresso, data);
    const app = mk();
    await registra(app, data);
    const alla = (d) => Array.from(app.condominiAllaData(d, 1).map((c) => c.nome).sort());
    assert.deepStrictEqual(alla(`${Y + 1}-05-31`), ['Dario'], 'prima della data: chi esce compare, chi entra no');
    assert.deepStrictEqual(alla(data), ['Elena'], 'dalla data: chi entra compare, chi esce no');
  });

  it('data odierna o passata: come prima, chi esce è archiviato subito', async () => {
    for (const data of [`${Y}-01-01`, new Date().toLocaleDateString('sv-SE')]) {
      const { dario, elena } = await registra(mk(), data);
      assert.ok(dario.disabled === true && dario.dataUscita === data && dario.disabledOn, data);
      assert.strictEqual(elena.dataIngresso, data);
    }
  });

  it('elenco Condomini: chi esce con data futura è tra gli attivi, chi ha la data già arrivata tra gli archiviati', () => {
    const app = mk();
    app.__set('state', { ...app.__get('state'), page: 'condomini', condomini: [
      { id: 301, nome: 'Esce', appartamento: 'A1', edificioId: 1, dataUscita: `${Y + 1}-06-01` },
      { id: 302, nome: 'Uscito', appartamento: 'A2', edificioId: 1, dataUscita: `${Y - 1}-06-01` },
      { id: 303, nome: 'Entra', appartamento: 'A3', edificioId: 1, dataIngresso: `${Y + 1}-06-01` }] });
    const html = app.renderCondomini();
    const [attivi, archiviati] = html.split('Archiviati');
    assert.ok(/Esce/.test(attivi) && /Entra/.test(attivi) && !/Uscito/.test(attivi));
    assert.ok(/Uscito/.test(archiviati) && !/Esce/.test(archiviati));
    assert.ok(/Entra il/.test(attivi) && /Esce il/.test(attivi));
  });
});

describe('UNIT — QA-CONS-025: un condomino con movimenti non si elimina', () => {
  const mk = (extra) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [],
      user: { id: 900, nome: 'Admin', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1, disabled: true }],
      spese: [], entrate: [], ...extra });
    let salvati = null;
    app.save = (k, v) => { salvati = v; };
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    let chiesto = 0;
    app.chiedi = async () => { chiesto++; return true; };
    return { app, salvati: () => salvati, chiesto: () => chiesto };
  };
  const elimina = async (app, id) => {
    const btn = { dataset: { delCond: String(id) } };
    app.document.querySelectorAll = (sel) => (sel === '[data-del-cond]' ? [btn] : []);
    app.bindAzioniCondomini();
    await btn.onclick();
  };

  it('haMovimenti: quota maggiore di zero, versamento (anche previsionale); zero e altri condomini no', () => {
    const app = loadApp();
    const spese = [{ split: [{ id: 1, perc: 50 }, { id: 2, perc: 0 }] }];
    assert.strictEqual(app.haMovimenti(1, spese, []), true);
    assert.strictEqual(app.haMovimenti(2, spese, []), false);
    assert.strictEqual(app.haMovimenti(3, spese, [{ condominoId: 3, previsionale: true }]), true);
    assert.strictEqual(app.haMovimenti(4, spese, [{ condominoId: 3 }]), false);
    assert.strictEqual(app.haMovimenti(4, undefined, undefined), false);
  });

  it('con una quota o con un versamento: avviso "Ha movimenti: usa Archivia", nessuna conferma, nessun salvataggio', async () => {
    for (const extra of [{ spese: [{ id: 1, split: [{ id: 101, perc: 100 }] }] }, { entrate: [{ id: 1, condominoId: 101, importo: '10' }] }]) {
      const t = mk(extra);
      await elimina(t.app, 101);
      assert.strictEqual(t.salvati(), null);
      assert.strictEqual(t.chiesto(), 0);
      assert.ok(t.app.__alerts.some((m) => /Ha movimenti: usa Archivia/.test(m)), t.app.__alerts.join('|'));
      assert.ok(t.app.__get('state').condomini.some((c) => c.id === 101));
    }
  });

  it('già archiviato ma con movimenti: non si elimina nemmeno; senza movimenti l\'eliminazione resta disponibile', async () => {
    const t = mk({ entrate: [{ id: 1, condominoId: 102, importo: '10' }] });
    await elimina(t.app, 102);
    assert.strictEqual(t.salvati(), null);
    assert.ok(t.app.__get('state').condomini.some((c) => c.id === 102));
    const u = mk({ entrate: [{ id: 1, condominoId: 101, importo: '10' }] });
    await elimina(u.app, 102);
    assert.strictEqual(u.chiesto(), 1);
    assert.deepStrictEqual(Array.from(u.salvati().map((c) => c.id)), [101]);
  });
});

describe('UNIT — CONS-028: segnalazione all\'amministratore di versamenti e quote dell\'editor su sé stesso (nessun blocco)', () => {
  const NOW = Date.UTC(2026, 9, 24);
  const GG = 86400000;
  const condomini = [
    { id: 1, nome: 'Edi Tore', edificioId: 1, uid: 'u-ed', canEdit: true, isAdmin: false },
    { id: 2, nome: 'Ammi Nistra', edificioId: 1, uid: 'u-ad', canEdit: true, isAdmin: true },
    { id: 3, nome: 'Solo Lettura', edificioId: 1, uid: 'u-rd', canEdit: false, isAdmin: false },
    { id: 4, nome: 'Edi Altrove', edificioId: 2, uid: 'u-ed2', canEdit: true, isAdmin: false },
  ];
  const mkAutori = (m) => (t, r) => m[t + ':' + r.id] || null;
  const run = (app, extra) => app.segnalazioniEditor({ condomini, edificioId: 1, adesso: NOW, entrate: [], spese: [], autore: () => null, ...extra });

  it('versamento intestato all\'editor e scritto da lui: segnalato; di altri, o scritto da un altro: no', () => {
    const app = loadApp();
    const entrate = [
      { id: 10, edificioId: 1, condominoId: 1, importo: '50', data: '2026-10-20' }, // editor su sé stesso
      { id: 11, edificioId: 1, condominoId: 3, importo: '50', data: '2026-10-20' }, // editor per un altro
      { id: 12, edificioId: 1, condominoId: 1, importo: '50', data: '2026-10-20' }, // intestato all'editor, ma scritto dall'amministratore
      { id: 13, edificioId: 1, condominoId: 2, importo: '50', data: '2026-10-20' }, // l'amministratore su sé stesso: non è un editor
    ];
    const autore = mkAutori({
      'entrata:10': { by: 'u-ed', at: NOW - GG }, 'entrata:11': { by: 'u-ed', at: NOW - GG },
      'entrata:12': { by: 'u-ad', at: NOW - GG }, 'entrata:13': { by: 'u-ad', at: NOW - GG },
    });
    const r = run(app, { entrate, autore });
    assert.deepStrictEqual(Array.from(r.map((x) => x.rec.id)), [10]);
    assert.strictEqual(r[0].editor.nome, 'Edi Tore');
  });

  it('quota: spesa con una quota maggiore di zero dell\'editor scritta da lui è segnalata; quota zero o assente no', () => {
    const app = loadApp();
    const spese = [
      { id: 20, edificioId: 1, titolo: 'A', split: [{ id: 1, perc: 50 }, { id: 3, perc: 50 }] },
      { id: 21, edificioId: 1, titolo: 'B', split: [{ id: 1, perc: 0 }, { id: 3, perc: 100 }] },
      { id: 22, edificioId: 1, titolo: 'C', split: [{ id: 3, perc: 100 }] },
    ];
    const autore = mkAutori(Object.fromEntries([20, 21, 22].map((i) => ['spesa:' + i, { by: 'u-ed', at: NOW - GG }])));
    assert.deepStrictEqual(Array.from(run(app, { spese, autore }).map((x) => x.rec.id)), [20]);
  });

  it('oltre 60 giorni, altro edificio, senza autore noto o senza uid collegato: nessuna segnalazione', () => {
    const app = loadApp();
    const entrate = [
      { id: 30, edificioId: 1, condominoId: 1, importo: '5' },
      { id: 31, edificioId: 2, condominoId: 4, importo: '5' },
      { id: 32, edificioId: 1, condominoId: 1, importo: '5' },
    ];
    const autore = mkAutori({ 'entrata:30': { by: 'u-ed', at: NOW - 61 * GG }, 'entrata:31': { by: 'u-ed2', at: NOW - GG } });
    assert.deepStrictEqual(Array.from(run(app, { entrate, autore })), []);
    const senzaUid = condomini.map((c) => ({ ...c, uid: undefined }));
    const ok = mkAutori({ 'entrata:32': { by: 'u-ed', at: NOW - GG } });
    assert.deepStrictEqual(Array.from(run(app, { entrate, autore: ok, condomini: senzaUid })), []);
    assert.strictEqual(run(app, { entrate, autore: ok }).length, 1);
  });

  it('riquadro in pagina: lo vede solo l\'amministratore, con nome e importo; ricordaAutore() lo alimenta e un amministratore lo spegne', () => {
    const app = loadApp();
    const adesso = Date.now();
    const base = { condomini, entrate: [{ id: 10, edificioId: 1, condominoId: 1, importo: '50', data: '2026-10-20' }], spese: [], edificioAttivo: 1 };
    const ts = (ms) => ({ toMillis: () => ms });
    app.ricordaAutore('buildings/1/payments/10', { _updatedBy: 'u-ed', _updatedAt: ts(adesso - GG) });
    app.__set('state', { ...app.__get('state'), ...base, user: { isAdmin: true, canEdit: true } });
    const html = app.renderSegnalazioniEditor('entrata');
    assert.ok(html.includes('Edi Tore') && html.includes('data-segnalazioni-editor="cm_entrate"') && /50,00/.test(html), html);
    assert.strictEqual(app.renderSegnalazioniEditor('spesa'), '');
    // un editor o un condomino semplice non vedono il riquadro
    for (const user of [{ canEdit: true }, {}]) {
      app.__set('state', { ...app.__get('state'), user });
      assert.strictEqual(app.renderSegnalazioniEditor('entrata'), '');
    }
    // l'amministratore ritocca il versamento: l'autore diventa lui e la segnalazione sparisce
    app.__set('state', { ...app.__get('state'), user: { isAdmin: true, canEdit: true } });
    app.ricordaAutore('buildings/1/payments/10', { _updatedBy: 'u-ad', _updatedAt: ts(adesso) });
    assert.strictEqual(app.renderSegnalazioniEditor('entrata'), '');
  });

  it('il nome nel riquadro passa da esc() (nessun HTML iniettato)', () => {
    const app = loadApp();
    const ts = { toMillis: () => Date.now() };
    app.ricordaAutore('buildings/1/expenses/20', { _updatedBy: 'u-ed', _updatedAt: ts });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, user: { isAdmin: true },
      condomini: [{ ...condomini[0], nome: '<img src=x onerror=1>' }], entrate: [],
      spese: [{ id: 20, edificioId: 1, titolo: '<b>x</b>', data: '2026-10-01', split: [{ id: 1, perc: 100 }] }] });
    const html = app.renderSegnalazioniEditor('spesa');
    assert.ok(html.includes('&lt;img') && html.includes('&lt;b&gt;') && !/<img|<b>/.test(html), html);
  });
});

// QA-CONS-029 (ADV-FUNC-018, scelta del proprietario RA-5/D7): nessun blocco sugli anni passati, ma un avviso con conferma.
describe('UNIT — QA-CONS-029: avviso con conferma quando si modifica un anno già passato', () => {
  const Y = new Date().getFullYear();
  const MSG = /Stai modificando un anno già passato: i riporti e i rendiconti già inviati cambiano\./;
  const split = [{ id: 101, perc: 50 }, { id: 102, perc: 50 }];
  const spesaVecchia = { id: 1, titolo: 'Tetto', descrizione: '', categoria: 'tetto', tipoSpesa: 'ordinaria', preventivo: '', consuntivo: '1000', data: `${Y - 1}-03-01`, split, edificioId: 1, allegati: [] };
  const versVecchio = { id: 5, condominoId: 101, importo: '100', data: `${Y - 1}-04-10`, descrizione: 'Rata', categoria: 'quote', edificioId: 1, previsionale: false };
  const mk = (extra = {}, risposta = true) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], pendingFiles: [],
      user: { id: 900, nome: 'Admin', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }],
      spese: [spesaVecchia], entrate: [versVecchio], ...extra });
    const r = { salvati: [], chiesti: [] };
    app.save = (k, v) => { r.salvati.push(k); };
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    app.chiedi = async (t) => { r.chiesti.push(String(t)); return risposta; };
    return { app, r };
  };
  const campiSpesa = (app, v = {}) => {
    const campi = { 'm-titolo': { value: 'Tetto' }, 'm-desc': { value: '' }, 'm-cat': { value: 'tetto' }, 'm-tipo': { value: 'ordinaria' }, 'm-prev': { value: '' },
      'm-cons': { value: '1000' }, 'm-data': { value: `${Y - 1}-03-01` }, 'm-err': { style: {}, textContent: '' }, ...v };
    app.document.getElementById = (id) => campi[id] || null;
    app.document.querySelectorAll = (sel) => sel === '.split-perc-inp' ? [[101, 50], [102, 50]].map(([id, p]) => ({ dataset: { cid: String(id) }, value: String(p) })) : [];
  };
  const campiEntrata = (app, v = {}) => {
    const campi = { 'm-previsionale': { value: '0' }, 'entrata-err': { style: {}, textContent: '' }, 'm-condo-s': { value: '101' }, 'm-importo-s': { value: '100' },
      'm-data-s': { value: `${Y - 1}-04-10` }, 'm-desc-s': { value: 'Rata' }, 'm-cat-s': { value: 'quote' }, ...v };
    app.document.getElementById = (id) => campi[id] || null;
  };

  it('modificaAnnoPassato: anno corrente e futuro mai; anno passato per nuovo ed eliminato; modifica solo se cambiano data, importi, quote o condomino', () => {
    const app = loadApp();
    const f = (a, b, c) => app.modificaAnnoPassato(a, b, c || app.__get('CAMPI_ANNO_SPESA'));
    assert.strictEqual(f(null, { data: `${Y}-01-01` }), false);
    assert.strictEqual(f(null, { data: `${Y + 1}-01-01` }), false);
    assert.strictEqual(f(null, { data: `${Y - 1}-12-31` }), true);
    assert.strictEqual(f({ data: `${Y - 1}-12-31` }, null), true);
    assert.strictEqual(f(null, null), false);
    const base = { data: `${Y - 1}-05-05`, preventivo: '', consuntivo: '10', split };
    assert.strictEqual(f(base, { ...base, titolo: 'altro', descrizione: 'x', categoria: 'y' }), false, 'solo testo');
    assert.strictEqual(f(base, { ...base, consuntivo: '10.00' }), false, 'stesso importo scritto diversamente');
    assert.strictEqual(f(base, { ...base, split: [...split, { id: 103, perc: 0 }] }), false, 'riga a zero');
    assert.strictEqual(f(base, { ...base, consuntivo: '11' }), true);
    assert.strictEqual(f(base, { ...base, data: `${Y - 1}-05-06` }), true);
    assert.strictEqual(f(base, { ...base, data: `${Y}-01-02` }), true, 'spostata fuori dall\'anno passato');
    assert.strictEqual(f(base, { ...base, split: [{ id: 101, perc: 60 }, { id: 102, perc: 40 }] }), true);
    const v = { data: `${Y - 1}-05-05`, condominoId: 101, importo: '100', previsionale: undefined };
    assert.strictEqual(f(v, { ...v, previsionale: false, descrizione: 'x' }, app.__get('CAMPI_ANNO_ENTRATA')), false);
    assert.strictEqual(f(v, { ...v, condominoId: 102 }, app.__get('CAMPI_ANNO_ENTRATA')), true);
    assert.strictEqual(f(v, { ...v, importo: '90' }, app.__get('CAMPI_ANNO_ENTRATA')), true);
    assert.strictEqual(f(v, { ...v, previsionale: true }, app.__get('CAMPI_ANNO_ENTRATA')), true);
  });

  it('nuova spesa in un anno passato: chiede conferma; se si annulla non salva; se si conferma salva', async () => {
    for (const [risposta, attesi] of [[false, 0], [true, 1]]) {
      const { app, r } = mk({ spese: [] }, risposta);
      campiSpesa(app);
      await app.salvaSchedaSpesa({ data: null });
      assert.strictEqual(r.chiesti.length, 1);
      assert.match(r.chiesti[0], MSG);
      assert.strictEqual(r.salvati.length, attesi);
    }
  });

  it('spesa nell\'anno corrente: nessun avviso (e il salvataggio resta immediato)', () => {
    const { app, r } = mk({ spese: [] });
    campiSpesa(app, { 'm-data': { value: `${Y}-03-01` } });
    app.salvaSchedaSpesa({ data: null });
    assert.strictEqual(r.chiesti.length, 0);
    assert.strictEqual(r.salvati.length, 1, 'salvata senza attese');
  });

  it('spesa di un anno passato: cambiare il solo titolo non avvisa; cambiare il consuntivo avvisa', async () => {
    const a = mk();
    campiSpesa(a.app, { 'm-titolo': { value: 'Tetto condominiale' } });
    await a.app.salvaSchedaSpesa({ data: spesaVecchia });
    assert.strictEqual(a.r.chiesti.length, 0);
    assert.strictEqual(a.r.salvati.length, 1);
    const b = mk();
    campiSpesa(b.app, { 'm-cons': { value: '1200' } });
    await b.app.salvaSchedaSpesa({ data: spesaVecchia });
    assert.strictEqual(b.r.chiesti.length, 1);
    assert.match(b.r.chiesti[0], MSG);
  });

  it('versamento: nuovo in un anno passato avvisa; modifica della sola descrizione no; cambio di importo sì e, se rifiutato, non salva', async () => {
    const nuovo = mk({ entrate: [] });
    campiEntrata(nuovo.app);
    await nuovo.app.salvaSchedaEntrata({ data: null });
    assert.strictEqual(nuovo.r.chiesti.length, 1);
    assert.strictEqual(nuovo.r.salvati.length, 1);
    const testo = mk();
    campiEntrata(testo.app, { 'm-desc-s': { value: 'Rata di aprile' } });
    await testo.app.salvaSchedaEntrata({ data: versVecchio });
    assert.strictEqual(testo.r.chiesti.length, 0);
    assert.strictEqual(testo.r.salvati.length, 1);
    const importo = mk({}, false);
    campiEntrata(importo.app, { 'm-importo-s': { value: '90' } });
    await importo.app.salvaSchedaEntrata({ data: versVecchio });
    assert.strictEqual(importo.r.chiesti.length, 1);
    assert.match(importo.r.chiesti[0], MSG);
    assert.strictEqual(importo.r.salvati.length, 0, 'rifiutato: nessun salvataggio');
  });

  it('versamento dell\'anno corrente: nessun avviso', () => {
    const { app, r } = mk({ entrate: [] });
    campiEntrata(app, { 'm-data-s': { value: `${Y}-02-01` } });
    app.salvaSchedaEntrata({ data: null });
    assert.strictEqual(r.chiesti.length, 0);
    assert.strictEqual(r.salvati.length, 1);
  });

  it('eliminare un versamento o una spesa di un anno passato: la stessa domanda di conferma porta l\'avviso; dell\'anno corrente no', async () => {
    const prova = async (bind, sel, attr, id, extra) => {
      const { app, r } = mk(extra);
      const btn = { dataset: { [attr]: String(id) } };
      app.document.querySelectorAll = (s) => (s === sel ? [btn] : []);
      app[bind]();
      await btn.onclick();
      return r.chiesti.find((t) => /^Eliminare/.test(t));
    };
    assert.match(await prova('bindAzioniEntrate', '[data-del-entrata]', 'delEntrata', 5), MSG);
    assert.match(await prova('bindAzioniSpese', '[data-del-spesa]', 'delSpesa', 1), MSG);
    assert.doesNotMatch(await prova('bindAzioniEntrate', '[data-del-entrata]', 'delEntrata', 5, { entrate: [{ ...versVecchio, data: `${Y}-04-10` }] }), MSG);
    assert.doesNotMatch(await prova('bindAzioniSpese', '[data-del-spesa]', 'delSpesa', 1, { spese: [{ ...spesaVecchia, data: `${Y}-03-01` }] }), MSG);
  });
});

// Consolidato (2026-10-25): QA-CONS-027 (allegati delle spese ricorrenti) e QA-CONS-010 (impostazioni per edificio).
describe('UNIT — QA-CONS-027: allegati delle occorrenze ricorrenti', () => {
  const allegato = { id: 'a1', nome: 'f.pdf', mime: 'application/pdf', size: 10, storagePath: 'buildings/1/allegati/a1_f.pdf' };
  it('le occorrenze nascono senza gli allegati della prima spesa, che resta com\'è', () => {
    const app = loadApp();
    const base = { data: '2027-01-15', frequenza: 'mensile', ricorrente: true, preventivo: '90', edificioId: 1, allegati: [allegato] };
    const occ = app.generaOccorrenze(base, '2027-06-30');
    assert.ok(occ.length >= 3);
    occ.forEach((o) => assert.strictEqual(JSON.stringify(o.allegati), '[]'));
    assert.strictEqual(JSON.stringify(base.allegati), JSON.stringify([allegato]));
  });
  it('allegatoRiferito(): vero finché un altro record usa lo stesso file, falso quando nessuno lo usa', () => {
    const app = loadApp();
    const A = { id: 1, allegati: [allegato] }, B = { id: 2, allegati: [allegato] }, B0 = { id: 2, allegati: [] };
    app.__set('state', { ...app.__get('state'), spese: [A, B], verbali: [] });
    assert.strictEqual(app.allegatoRiferito(allegato.storagePath, { spese: [A, B0] }), true);
    assert.strictEqual(app.allegatoRiferito(allegato.storagePath, { spese: [{ ...A, allegati: [] }, B0] }), false);
    assert.strictEqual(app.allegatoRiferito(''), false);
  });

  // Elimina un allegato dalla scheda di `idScheda`, con le spese `spese` in memoria.
  const elimina = async (spese, idScheda) => {
    const app = loadApp();
    const cancellati = [], salvati = [];
    app._fb = { storage: {}, ref: (_s, p) => p, deleteObject: async (p) => { cancellati.push(p); } };
    const scheda = spese.find((s) => s.id === idScheda);
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, spese, verbali: [], modal: { type: 'spesa', data: { ...scheda } } });
    app.chiedi = async () => true;
    app.save = (k, v) => { salvati.push(v); return Promise.resolve(true); };
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    app.render = () => {};
    const btn = { dataset: { delAllegato: JSON.stringify({ id: 'a1', k: 'spese', r: idScheda }) }, closest: () => null };
    app.document.querySelectorAll = (sel) => (sel === '[data-del-allegato]' ? [btn] : []);
    app.bindAllegatiInTable([{ records: spese, stateKey: 'spese', appdataKey: 'cm_spese' }]);
    await btn.onclick();
    await new Promise((r) => setTimeout(r, 0));
    return { cancellati, salvati };
  };
  it('togliere l\'allegato da una spesa lo lascia alle altre che lo hanno già e non cancella il file condiviso', async () => {
    const spese = [{ id: 1, allegati: [allegato] }, { id: 2, allegati: [allegato] }, { id: 3, allegati: [allegato] }];
    const { cancellati, salvati } = await elimina(spese, 2);
    assert.strictEqual(salvati.length, 1);
    assert.deepStrictEqual(salvati[0].map((s) => s.allegati.length), [1, 0, 1]);
    assert.deepStrictEqual(cancellati, [], 'file condiviso cancellato');
  });
  it('se nessun altro record lo riferisce il file viene cancellato da Storage', async () => {
    const { cancellati, salvati } = await elimina([{ id: 1, allegati: [allegato] }, { id: 2, allegati: [] }], 1);
    assert.deepStrictEqual(salvati[0].map((s) => s.allegati.length), [0, 0]);
    assert.deepStrictEqual(cancellati, [allegato.storagePath]);
  });
  it('scheda chiusa senza salvare: i file appena caricati si cancellano, ma non se un record li usa', () => {
    const app = loadApp();
    const cancellati = [];
    app._fb = { storage: {}, ref: (_s, p) => p, deleteObject: async (p) => { cancellati.push(p); } };
    const nuovo = { id: 'n1', nome: 'n.pdf', mime: 'application/pdf', size: 1, storagePath: 'buildings/1/allegati/n1_n.pdf' };
    app.__set('state', { ...app.__get('state'), spese: [{ id: 1, allegati: [allegato] }], verbali: [], pendingFiles: [nuovo, allegato] });
    app.scartaFilePendenti();
    assert.deepStrictEqual(cancellati, [nuovo.storagePath]);
    assert.strictEqual(app.__get('state').pendingFiles.length, 0);
  });
});

describe('UNIT — QA-CONS-010: impostazioni per edificio riviste dal server prima di salvare', () => {
  const snapDi = (ms, extra = {}) => ({ exists: () => ms !== null, data: () => (ms === null ? undefined : { ...extra, aggiornatoIl: { toMillis: () => ms } }) });
  const fbCon = (lettura, scritture = []) => conTransazione({
    auth: { currentUser: { uid: 'u' } }, db: {}, serverTimestamp: () => 'ORA',
    doc: (_db, ...p) => ({ path: p.join('/'), id: p[p.length - 1] }),
    getDoc: async (ref) => lettura(ref), setDoc: async (ref, dati) => { scritture.push({ path: ref.path, dati }); },
  });

  it('impostazioneCambiataAltrove(): nessun avviso se la versione è la stessa o se non c\'è una versione di partenza', async () => {
    const app = loadApp();
    app._fb = fbCon(() => snapDi(5));
    let dialoghi = 0; app.chiedi = async () => { dialoghi++; return true; };
    assert.strictEqual(await app.impostazioneCambiataAltrove(1, 'affitti', 'v5', 'Affitti', () => {}), false);
    assert.strictEqual(await app.impostazioneCambiataAltrove(1, 'affitti', undefined, 'Affitti', () => {}), false);
    assert.strictEqual(dialoghi, 0);
  });
  it('impostazioneCambiataAltrove(): versione diversa o documento comparso/sparito = salvataggio fermato, con scelta di ricaricare', async () => {
    for (const [att, base] of [[9, 'v5'], [null, 'v5'], [5, 'assente']]) {
      const app = loadApp();
      app._fb = fbCon(() => snapDi(att, { tabelle: [] }));
      const domande = [];
      app.chiedi = async (t, o) => { domande.push({ t, o }); return true; };
      let ricaricato = null;
      assert.strictEqual(await app.impostazioneCambiataAltrove(1, 'millesimi', base, 'Millesimi', (d, f) => { ricaricato = { d, f }; }), true, `${att}/${base}`);
      assert.strictEqual(domande.length, 1);
      assert.match(domande[0].t, /cambiate da un'altra persona/);
      assert.ok(ricaricato, 'la scelta Ricarica non ha applicato i valori');
      assert.strictEqual(ricaricato.f, att === null ? 'assente' : 'v' + att);
      // "Resta qui": si ferma lo stesso e non ricarica.
      app.chiedi = async () => false;
      ricaricato = null;
      assert.strictEqual(await app.impostazioneCambiataAltrove(1, 'millesimi', base, 'Millesimi', () => { ricaricato = true; }), true);
      assert.strictEqual(ricaricato, null);
    }
  });

  // Salvataggio degli appartamenti in affitto, con il server che nel frattempo è (o non è) cambiato.
  const salvaAffitti = async (versioneServer) => {
    const app = loadApp();
    const scritture = [];
    app._fb = fbCon(() => snapDi(versioneServer, { appartamenti: { 'int. 1': true } }), scritture);
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, condomini: [{ id: 1, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }] });
    app.__get('_affitti')[1] = null;
    app.__get('_affittiVer')[1] = 'v5';
    const box = { innerHTML: '', querySelectorAll: () => [] };
    const salva = {};
    app.document.getElementById = (id) => (id === 'affitti-box' ? box : id === 'affitti-salva' ? salva : id === 'affitti-err' ? { style: {} } : null);
    app.chiedi = async () => false;
    app.render = () => {};
    app.disegnaAffitti();
    await salva.onclick();
    return { scritture, avvisi: app.__alerts };
  };
  it('Appartamenti in affitto: se un altro ha salvato dopo la lettura non si scrive nulla', async () => {
    const { scritture } = await salvaAffitti(9);
    assert.deepStrictEqual(scritture, []);
  });
  it('Appartamenti in affitto: con la versione letta ancora attuale il salvataggio avviene', async () => {
    const { scritture } = await salvaAffitti(5);
    assert.strictEqual(scritture.length, 1);
    assert.strictEqual(scritture[0].path, 'buildings/1/impostazioni/affitti');
  });

  it('dati globali (categorie): se sul server sono cambiati non si sovrascrivono e si torna a ciò che c\'è sul server', async () => {
    const app = loadApp();
    app.render = () => {};
    const scritture = [];
    const base = [{ id: 'a', label: 'A' }], altrui = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
    const server = altrui;
    app._fb = fbCon(() => ({ exists: () => true, data: () => ({ value: JSON.stringify(server) }) }), scritture);
    app.setServerSnap('cm_categorie', base);
    const mie = [{ id: 'a', label: 'A2' }];
    assert.strictEqual(await app.save('cm_categorie', mie), false);
    assert.deepStrictEqual(scritture, [], 'sovrascritto in silenzio');
    assert.deepStrictEqual(app.load('cm_categorie'), altrui);
    assert.ok(app.__alerts.some((m) => /modificat[io] da un'altra persona/.test(m)), app.__alerts.join('|'));
    // Rifatta la modifica sopra la versione aggiornata, il salvataggio passa.
    assert.strictEqual(await app.save('cm_categorie', [...altrui, { id: 'c', label: 'C' }]), true);
    assert.strictEqual(scritture.length, 1);
  });
  it('dati globali: server invariato = salvataggio normale; base mai letta = nessun confronto', async () => {
    const app = loadApp();
    app.render = () => {};
    const scritture = [];
    const base = [{ id: 'a' }];
    app._fb = fbCon(() => ({ exists: () => true, data: () => ({ value: JSON.stringify(base) }) }), scritture);
    app.setServerSnap('cm_categorie', base);
    assert.strictEqual(await app.save('cm_categorie', [{ id: 'a', label: 'x' }]), true);
    const app2 = loadApp();
    app2.render = () => {};
    const s2 = [];
    app2._fb = fbCon(() => ({ exists: () => true, data: () => ({ value: '[]' }) }), s2);
    assert.strictEqual(await app2.save('cm_branding', { nomeProdotto: 'X' }), true);
    assert.strictEqual(s2.length, 1);
  });

  it('millesimi (ADV-FUNC-026): dopo un minuto si rileggono in silenzio e la scheda spesa vede la tabella nuova; mai con una scheda aperta', async () => {
    const app = loadApp();
    let versione = 1;
    app._fb = fbCon(() => snapDi(versione, { attivo: true, dal: '2027-01-01', tabelle: [{ id: 't' + versione }] }));
    let ridisegni = 0; app.renderPresto = () => { ridisegni++; };
    app.__set('state', { ...app.__get('state'), user: { id: 1 }, edificioAttivo: 1, page: 'spese', modal: null });
    app.assicuraMillesimi();
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(app.tabelleMillesimi(1)[0].id, 't1');
    versione = 2;
    app.assicuraMillesimi(); // appena letti: nessuna nuova lettura
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(app.tabelleMillesimi(1)[0].id, 't1');
    app.__get('_millesimiLetti')[1] = Date.now() - 61000;
    app.__set('state', { ...app.__get('state'), modal: { type: 'spesa', data: null } });
    app.assicuraMillesimi(); // scheda aperta: non si tocca
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(app.tabelleMillesimi(1)[0].id, 't1');
    app.__set('state', { ...app.__get('state'), modal: null });
    const prima = ridisegni;
    app.assicuraMillesimi();
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(app.tabelleMillesimi(1)[0].id, 't2');
    assert.strictEqual(ridisegni, prima + 1);
  });
});

// Lotto A (2026-10-25): ADV-FUNC-032/034/017/026, ADV-TECH-020, CR-004/005/006.
describe('UNIT — lotto A: subentro futuro, rappresentante, editor, millesimi, piano rate', () => {
  const Y = new Date().getFullYear();
  const FUT = `${Y + 1}-06-01`;
  const base = (extra = {}) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], pendingFiles: [], spese: [], entrate: [],
      user: { id: 900, nome: 'Admin', isAdmin: true, canEdit: true, edificioId: 1 }, ...extra });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    return app;
  };
  const condSubentro = () => [
    { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, dataUscita: FUT, disabledNote: 'Subentro: Carlo dal 01/06/' + (Y + 1) },
    { id: 105, nome: 'Carlo', appartamento: 'Int. 1', edificioId: 1, dataIngresso: FUT },
    { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
  ];

  // ADV-FUNC-032
  it('ADV-FUNC-032: su chi ha un subentro futuro il pulsante Subentro e la conferma sono bloccati con un avviso', async () => {
    const app = base({ condomini: condSubentro() });
    const btn = { dataset: { subentroCond: '101' } };
    app.document.querySelectorAll = (s) => (s === '[data-subentro-cond]' ? [btn] : []);
    app.bindAzioniCondomini();
    btn.onclick();
    assert.ok(!app.__get('state').modal, 'la scheda del secondo subentro non deve aprirsi');
    assert.ok(app.__alerts.some((m) => /ha già un subentro registrato/.test(m)), app.__alerts.join('|'));
    // anche la conferma, se la scheda fosse già aperta
    app.__set('state', { ...app.__get('state'), modal: { type: 'subentro', data: { id: 101 } } });
    let salvati = 0; app.save = () => { salvati++; return true; };
    const campi = { 'btn-sub-conferma': { dataset: { cond: '101' } }, 'sub-data': { value: `${Y + 1}-08-01` }, 'sub-nome': { value: 'Elena' },
      'sub-email': { value: '' }, 'sub-ruolo': { value: 'lettura' }, 'sub-passa': { checked: false }, 'sub-err': { style: {}, textContent: '' } };
    app.document.getElementById = (id) => campi[id] || null;
    app.bindSchedaSubentro();
    await campi['btn-sub-conferma'].onclick();
    assert.strictEqual(salvati, 0);
    assert.strictEqual(app.__get('state').condomini.length, 3, 'creato un secondo subentrante');
    assert.ok(/ha già un subentro registrato/.test(campi['sub-err'].textContent));
  });

  it('ADV-FUNC-032: Archivia su chi ha un subentro futuro chiede conferma e non sostituisce la nota; senza conferma non cambia nulla', async () => {
    for (const risposta of [false, true]) {
      const app = base({ condomini: condSubentro() });
      let salvati = null; app.save = (k, v) => { salvati = v; };
      let chiesto = 0; app.chiedi = async () => { chiesto++; return risposta; };
      const campi = { 'btn-confirm-disable': { dataset: { uid: '101' } }, 'disable-note': { value: 'Trasloco' }, 'disable-uscita': { value: `${Y}-01-05` } };
      app.document.getElementById = (id) => campi[id] || null;
      app.bindSchedaCondomini();
      await campi['btn-confirm-disable'].onclick();
      assert.strictEqual(chiesto, 1);
      const anna = app.__get('state').condomini.find((c) => c.id === 101);
      if (!risposta) {
        assert.strictEqual(salvati, null, 'salvato senza conferma');
        assert.strictEqual(anna.dataUscita, FUT);
        assert.ok(!anna.disabled);
      } else {
        assert.ok(/^Subentro: Carlo/.test(anna.disabledNote), anna.disabledNote);
        // la motivazione è riservata agli amministratori: non sta nella scheda che legge tutto il condominio
        assert.ok(!anna.disabledNote.includes('Trasloco'));
        assert.strictEqual(anna.notaRiservata, 'Trasloco');
      }
    }
    // chi non ha un subentro: nessuna domanda in più
    const app = base({ condomini: condSubentro() });
    app.save = () => {}; let chiesto = 0; app.chiedi = async () => { chiesto++; return true; };
    const campi = { 'btn-confirm-disable': { dataset: { uid: '102' } }, 'disable-note': { value: '' }, 'disable-uscita': { value: `${Y}-01-05` } };
    app.document.getElementById = (id) => campi[id] || null;
    app.bindSchedaCondomini();
    await campi['btn-confirm-disable'].onclick();
    assert.strictEqual(chiesto, 0);
    assert.ok(app.__get('state').condomini.find((c) => c.id === 102).disabled);
  });

  it('ADV-FUNC-032: "Uscito il" non si svuota su chi ha un subentro futuro (resterebbero attivi sia lui sia chi entra); cambiarlo è consentito', async () => {
    const campiBase = (uscita) => ({ 'm-nome': { value: 'Anna' }, 'm-apt': { value: 'Int. 1' }, 'm-email': { value: '' }, 'm-ruolo': { value: 'lettura' },
      'm-edificio': { value: '1' }, 'm-ingresso': { value: '' }, 'm-tel': { value: '' }, 'm-username': { value: '' }, 'm-uscita': { value: uscita },
      'm-email-notifiche': { checked: true }, 'm-wa-notifiche': { checked: true } });
    const app = base({ condomini: condSubentro() });
    let salvati = null; app.save = (k, v) => { salvati = v; };
    let campi = campiBase('');
    app.document.getElementById = (id) => campi[id] || null;
    await app.salvaSchedaCondomino({ data: { id: 101 } });
    assert.strictEqual(salvati, null, 'salvato con la data svuotata');
    assert.ok(app.__alerts.some((m) => /non si può lasciare vuota la data di uscita/.test(m)), app.__alerts.join('|'));
    assert.strictEqual(app.__get('state').condomini.find((c) => c.id === 101).dataUscita, FUT);
    campi = campiBase(`${Y + 1}-07-01`);
    await app.salvaSchedaCondomino({ data: { id: 101 } });
    assert.strictEqual(salvati.find((c) => c.id === 101).dataUscita, `${Y + 1}-07-01`);
  });

  // ADV-FUNC-034
  it('ADV-FUNC-034: nominare il nuovo rappresentante non toglie il flag a chi è uscito: la proposta alle date passate non cambia', async () => {
    const CFG = { attivo: true, dal: `${Y}-01-01`, categorie: {}, tabelle: [{ id: 'generale', nome: 'Generale', valori: { 'int. 1': 400, 'int. 2': 300, 'int. 3': 300 } }] };
    const condomini = [
      { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 },
      { id: 102, nome: 'Aldo', appartamento: 'Int. 2', edificioId: 1, rappresentante: true, disabled: true, disabledOn: `${Y}-03-01T00:00:00.000Z`, dataUscita: `${Y}-03-01` },
      { id: 103, nome: 'Bea', appartamento: 'Int. 2', edificioId: 1 },
      { id: 104, nome: 'Dora', appartamento: 'Int. 3', edificioId: 1 },
      { id: 106, nome: 'Ciro', appartamento: 'Int. 2', edificioId: 1, dataIngresso: `${Y}-03-01` },
    ];
    const app = base({ condomini });
    app.__get('_millesimi')[1] = CFG;
    let salvati = null; app.save = (k, v) => { salvati = v; };
    const campi = { 'm-nome': { value: 'Ciro' }, 'm-apt': { value: 'Int. 2' }, 'm-email': { value: '' }, 'm-ruolo': { value: 'lettura' }, 'm-edificio': { value: '1' },
      'm-ingresso': { value: `${Y}-03-01` }, 'm-tel': { value: '' }, 'm-username': { value: '' }, 'm-email-notifiche': { checked: true }, 'm-wa-notifiche': { checked: true }, 'm-rappresentante': { checked: true } };
    app.document.getElementById = (id) => campi[id] || null;
    await app.salvaSchedaCondomino({ data: { id: 106 } });
    assert.strictEqual(salvati.find((c) => c.id === 106).rappresentante, true);
    assert.strictEqual(salvati.find((c) => c.id === 102).rappresentante, true, 'il flag di chi è uscito è stato tolto');
    const p = app.propostaMillesimi('generale', `${Y}-02-01`);
    const perc = (id) => p.split.find((x) => x.id === id).perc;
    assert.strictEqual(perc(102), 30, 'Aldo era il rappresentante prima di marzo');
    assert.strictEqual(perc(103), 0);
  });

  // ADV-FUNC-017
  describe('ADV-FUNC-017', () => {
    const NOW = Date.UTC(2026, 9, 24);
    const condomini = [{ id: 1, nome: 'Edi Tore', edificioId: 1, uid: 'u-ed', canEdit: true, isAdmin: false, dataIngresso: '2020-01-01' },
      { id: 3, nome: 'Altro', edificioId: 1 }];
    const run = (app, spese, by = 'u-ed') => app.segnalazioniEditor({ condomini, edificioId: 1, adesso: NOW, entrate: [], spese,
      autore: () => ({ by, at: NOW - 86400000 }) });
    it('editor con la quota a 0% o senza riga, presente alla data: segnalato con il motivo; senza data valida o non ancora entrato: no', () => {
      const app = loadApp();
      const spese = [
        { id: 20, edificioId: 1, titolo: 'A', data: '2026-10-01', split: [{ id: 1, perc: 0 }, { id: 3, perc: 100 }] },
        { id: 21, edificioId: 1, titolo: 'B', data: '2026-10-01', split: [{ id: 3, perc: 100 }] },
        { id: 22, edificioId: 1, titolo: 'C', data: '2019-10-01', split: [{ id: 3, perc: 100 }] }, // l'editor non c'era ancora
        { id: 23, edificioId: 1, titolo: 'D', split: [{ id: 3, perc: 100 }] }, // nessuna data
        { id: 24, edificioId: 1, titolo: 'E', data: '2026-10-01', split: [{ id: 1, perc: 40 }, { id: 3, perc: 60 }] },
      ];
      const r = run(app, spese);
      assert.deepStrictEqual(Array.from(r.map((x) => x.rec.id).sort()), [20, 21, 24]);
      assert.strictEqual(r.find((x) => x.rec.id === 20).quota, 'zero');
      assert.strictEqual(r.find((x) => x.rec.id === 21).quota, 'assente');
      assert.strictEqual(r.find((x) => x.rec.id === 24).quota, undefined);
      assert.deepStrictEqual(Array.from(run(app, spese, 'u-altro')), [], 'scritta da un altro: nessuna segnalazione');
    });
    it('il riquadro in pagina dice quando la quota dell\'editor è a 0% o tolta', () => {
      const app = loadApp();
      app.ricordaAutore('buildings/1/expenses/20', { _updatedBy: 'u-ed', _updatedAt: { toMillis: () => Date.now() } });
      app.__set('state', { ...app.__get('state'), edificioAttivo: 1, user: { isAdmin: true }, condomini, entrate: [],
        spese: [{ id: 20, edificioId: 1, titolo: 'Luce', data: '2026-10-01', split: [{ id: 3, perc: 100 }] }] });
      const html = app.renderSegnalazioniEditor('spesa');
      assert.ok(/senza la sua riga/.test(html) && html.includes('Edi Tore'), html);
    });
  });

  // ADV-FUNC-026 e CR-004
  describe('millesimi: rilettura all\'apertura della scheda spesa e nessun ridisegno con scheda aperta', () => {
    const snapDi = (ms, extra) => ({ exists: () => true, data: () => ({ ...extra, aggiornatoIl: { toMillis: () => ms } }) });
    const fb = (lettura) => ({ auth: { currentUser: { uid: 'u' } }, db: {}, doc: (_db, ...p) => ({ path: p.join('/') }), getDoc: async () => lettura() });
    it('ADV-FUNC-026: rileggiMillesimiSeVecchi legge solo se l\'ultima lettura ha più di un minuto; "+ Aggiungi spesa" aspetta la lettura prima di aprire la scheda', async () => {
      let versione = 1; let letture = 0;
      const app = base();
      app._fb = fb(() => { letture++; return snapDi(versione, { attivo: true, dal: `${Y}-01-01`, tabelle: [{ id: 't' + versione }] }); });
      app.__get('_millesimi')[1] = { attivo: true, dal: `${Y}-01-01`, tabelle: [{ id: 't1' }] };
      app.__get('_millesimiLetti')[1] = Date.now();
      versione = 2;
      await app.rileggiMillesimiSeVecchi();
      assert.strictEqual(letture, 0, 'letti da poco: nessuna lettura');
      app.__get('_millesimiLetti')[1] = Date.now() - 120000;
      const btn = {};
      app.document.getElementById = (id) => (id === 'btn-add-spesa' ? btn : null);
      app.document.querySelectorAll = () => [];
      app.bindAzioniSpese();
      const ordine = [];
      const setStatePrima = app.setState;
      app.setState = (p) => { if (p.modal) ordine.push('apre:' + app.tabelleMillesimi(1)[0].id); return setStatePrima(p); };
      await btn.onclick();
      assert.strictEqual(letture, 1);
      assert.deepStrictEqual(ordine, ['apre:t2'], 'la scheda si apre dopo la rilettura, con la tabella nuova');
    });
    it('CR-004: se durante la lettura si apre una scheda, i dati si aggiornano ma la pagina non viene ridisegnata', async () => {
      let versione = 1;
      const app = base({ page: 'spese', modal: null, user: { id: 1 } });
      app._fb = fb(() => snapDi(versione, { attivo: true, dal: `${Y}-01-01`, tabelle: [{ id: 't' + versione }] }));
      let ridisegni = 0; app.renderPresto = () => { ridisegni++; };
      app.assicuraMillesimi();
      await new Promise((r) => setTimeout(r, 0));
      const dopoPrima = ridisegni;
      versione = 2;
      app.__get('_millesimiLetti')[1] = Date.now() - 120000;
      app._fb = fb(() => { app.__set('state', { ...app.__get('state'), modal: { type: 'spesa', data: null } }); return snapDi(versione, { attivo: true, dal: `${Y}-01-01`, tabelle: [{ id: 't2' }] }); });
      app.assicuraMillesimi();
      await new Promise((r) => setTimeout(r, 0));
      assert.strictEqual(app.tabelleMillesimi(1)[0].id, 't2');
      assert.strictEqual(ridisegni, dopoPrima, 'ridisegno con una scheda aperta');
    });
  });

  // ADV-TECH-020
  describe('ADV-TECH-020: il subentro calcola il passaggio delle quote dopo la conferma dei condomini', () => {
    const prepara = () => {
      const app = base({ condomini: [{ id: 201, nome: 'Dario', appartamento: 'Int. 3', edificioId: 1 }],
        spese: [{ id: 5, data: `${Y + 1}-03-01`, titolo: 'Tetto', preventivo: '1000', consuntivo: '', edificioId: 1, split: [{ id: 201, perc: 100 }] }],
        modal: { type: 'subentro', data: { id: 201 } } });
      let sblocca; const attesa = new Promise((r) => { sblocca = r; });
      const salvateSpese = [];
      app.save = (k, v) => { if (k === 'cm_condomini') return attesa.then(() => true); salvateSpese.push(v); return Promise.resolve(true); };
      const campi = { 'btn-sub-conferma': { dataset: { cond: '201' } }, 'sub-data': { value: `${Y + 1}-01-01` }, 'sub-nome': { value: 'Elena' },
        'sub-email': { value: '' }, 'sub-ruolo': { value: 'lettura' }, 'sub-passa': { checked: true }, 'sub-err': { style: {} } };
      app.document.getElementById = (id) => campi[id] || null;
      app.bindSchedaSubentro();
      return { app, salvateSpese, sblocca, clic: () => campi['btn-sub-conferma'].onclick() };
    };
    it('una correzione fatta durante l\'attesa resta, e la quota passa comunque sulla spesa aggiornata', async () => {
      const t = prepara();
      const p = t.clic();
      await new Promise((r) => setTimeout(r, 0));
      t.app.__set('state', { ...t.app.__get('state'), spese: t.app.__get('state').spese.map((s) => ({ ...s, titolo: 'Tetto corretto', preventivo: '1200' })) });
      t.sblocca();
      await p;
      assert.strictEqual(t.salvateSpese.length, 1);
      const s = t.salvateSpese[0][0];
      assert.strictEqual(s.titolo, 'Tetto corretto', 'la correzione è stata annullata');
      assert.strictEqual(s.preventivo, '1200');
      assert.strictEqual(s.split.find((x) => x.id === 201).perc, 0);
      assert.strictEqual(s.split.find((x) => x.id !== 201).perc, 100);
      assert.ok(t.app.__alerts.some((m) => /^✅ Subentro registrato/.test(m)), t.app.__alerts.join('|'));
    });
    it('se nell\'attesa la spesa viene eliminata non si dice "Subentro registrato" e basta: avviso', async () => {
      const t = prepara();
      const p = t.clic();
      await new Promise((r) => setTimeout(r, 0));
      t.app.__set('state', { ...t.app.__get('state'), spese: [] });
      t.sblocca();
      await p;
      assert.strictEqual(t.salvateSpese.length, 0, 'quote passate su una spesa eliminata');
      assert.ok(!t.app.__alerts.some((m) => /^✅ Subentro registrato/.test(m)), t.app.__alerts.join('|'));
      assert.ok(t.app.__alerts.some((m) => /nessuna quota è passata/.test(m)), t.app.__alerts.join('|'));
    });
  });

  // CR-005
  describe('CR-005: spesa vecchia con la quota di un condomino che non esiste più', () => {
    const prova = (split) => {
      const app = base({ condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }] });
      let salvati = 0; app.save = () => { salvati++; };
      const err = { style: {}, textContent: '' };
      const campi = { 'm-titolo': { value: 'Tetto' }, 'm-desc': { value: '' }, 'm-cat': { value: 'tetto' }, 'm-tipo': { value: 'ordinaria' }, 'm-prev': { value: '' },
        'm-cons': { value: '1000' }, 'm-data': { value: `${Y}-03-01` }, 'm-err': err };
      app.document.getElementById = (id) => campi[id] || null;
      app.document.querySelectorAll = (sel) => (sel === '.split-perc-inp' ? [[101, 30], [102, 30]].map(([id, p]) => ({ dataset: { cid: String(id) }, value: String(p) })) : []);
      const vecchia = { id: 1, titolo: 'Tetto', categoria: 'tetto', tipoSpesa: 'ordinaria', consuntivo: '1000', data: `${Y}-03-01`, edificioId: 1, allegati: [], split };
      return app.salvaSchedaSpesa({ data: vecchia }).then(() => ({ err, salvati: () => salvati }));
    };
    it('resta bloccata al 100% ma il messaggio spiega la causa e cosa fare', async () => {
      const r = await prova([{ id: 101, perc: 30 }, { id: 102, perc: 30 }, { id: 999, perc: 40 }]);
      assert.strictEqual(r.salvati(), 0, 'il blocco al 100% è stato indebolito');
      assert.ok(/non esiste più/.test(r.err.textContent) && /40,00%/.test(r.err.textContent) && /Parti uguali/.test(r.err.textContent), r.err.textContent);
    });
    it('senza quote orfane il messaggio resta quello generico', async () => {
      const r = await prova([{ id: 101, perc: 30 }, { id: 102, perc: 30 }]);
      assert.strictEqual(r.salvati(), 0);
      assert.ok(/ora fa 60,00%/.test(r.err.textContent) && !/non esiste più/.test(r.err.textContent), r.err.textContent);
    });
  });

  // CR-006
  it('CR-006: piano rate di un anno passato: lo stato si rilegge dopo la conferma, così un versamento arrivato nell\'attesa non viene perso', async () => {
    const vecchia = { id: 50, condominoId: 101, importo: '10', importoPrevisto: '10', data: `${Y - 1}-03-01`, descrizione: 'Rata', categoria: 'quote', edificioId: 1, previsionale: true, pianoRataAuto: true, pianoAnno: Y - 1, pianoRataN: 1 };
    const app = base({ condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }], entrate: [vecchia], filterAnno: Y - 1, filterAnni: [Y - 1] });
    let salvate = null; app.save = (k, v) => { salvate = v; };
    app.chiedi = async () => {
      // nell'attesa arriva un versamento nuovo
      app.__set('state', { ...app.__get('state'), entrate: [...app.__get('state').entrate, { id: 777, condominoId: 101, importo: '5', data: `${Y}-01-02`, edificioId: 1 }] });
      return true;
    };
    const btn = {};
    app.document.getElementById = (id) => (id === 'btn-conferma-rate-piano' ? btn : null);
    app.document.querySelectorAll = () => [];
    app.bindAzioniEntrate();
    await btn.onclick();
    assert.ok(salvate, 'non salvato');
    assert.ok(salvate.some((e) => e.id === 777), 'il versamento arrivato nell\'attesa è stato cancellato dalla copia vecchia');
    assert.ok(!salvate.some((e) => e.id === 50), 'la proposta non più necessaria doveva essere rimossa');
  });
});

// ─── Lotto B (2026-10-25) ───────────────────────────────────────────────────
describe('UNIT — lotto B: data di ingresso, serie con importo vecchio, tipi di allegato, versione dopo setUserRole', () => {
  const fs = require('fs');
  const path = require('path');
  const Y = new Date().getFullYear();
  const base = (extra = {}) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], pendingFiles: [], spese: [], entrate: [], page: 'spese', filterAnno: Y,
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }], ...extra });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    return app;
  };

  // DAT-001: stessa semantica del server (functions/notifiche.js, ingressoFuturo)
  describe('DAT-001: data di ingresso', () => {
    const male = ['25/12/2099', '2099', '2099-12', '2099-1-5', '31-12-2099', '2099-13-45', '2099-02-30', '2099-12-01T10:00', ' 2099-12-01', 'domani', '', 20991201, true, { a: 1 }, ['2099-12-01'], null, undefined];
    it('una data non ISO o impossibile vale "nessuna data": non esclude dalle email né segnala un ingresso futuro', () => {
      const app = loadApp();
      for (const dataIngresso of male) {
        assert.strictEqual(app.ingressoFuturo({ dataIngresso }, '2026-11-30'), false, JSON.stringify(dataIngresso));
        assert.strictEqual(app.motivoNoEmail({ email: 'a@qa.test', dataIngresso }), null, JSON.stringify(dataIngresso));
      }
      assert.strictEqual(app.ingressoFuturo({ dataIngresso: '2099-12-01' }, '2026-11-30'), true);
      assert.strictEqual(app.ingressoFuturo({ dataIngresso: '2026-11-30' }, '2026-11-30'), false);
      assert.strictEqual(app.motivoNoEmail({ email: 'a@qa.test', dataIngresso: '2099-12-01' }), 'non ancora entrato');
    });
    it('client e server danno lo stesso risultato su ogni caso', () => {
      process.env.FUNCTIONS_EMULATOR = 'true';
      const fnReq = require('module').createRequire(path.join(__dirname, '..', 'functions', 'package.json'));
      const server = fnReq('./notifiche')._test.ingressoFuturo;
      const app = loadApp();
      for (const dataIngresso of [...male, '2099-12-01', '2026-11-30', '2026-11-29', '2024-02-29', '2099-02-29', '2100-02-29', '2000-01-01']) {
        assert.strictEqual(app.ingressoFuturo({ dataIngresso }, '2026-11-30'), server({ dataIngresso }, '2026-11-30'), JSON.stringify(dataIngresso));
      }
    });
    it('la lista dei condomini non mostra "Entra il" per una data non ISO', () => {
      const app = base({ page: 'condomini', condomini: [
        { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1, dataIngresso: '25/12/2099' },
        { id: 103, nome: 'Carla', appartamento: 'Int. 3', edificioId: 1, dataIngresso: '2099-12-25' }] });
      const html = app.renderCondomini();
      assert.strictEqual((html.match(/Entra il/g) || []).length, 1, 'solo la data ISO futura');
    });
  });

  // DAT-003: la serie copia l'importo della spesa; un importo vecchio non valido farebbe rifiutare l'intero lotto
  describe('DAT-003: spesa ricorrente con un importo vecchio non valido', () => {
    const campi = (extra = {}) => ({ 'm-titolo': { value: 'Pulizie' }, 'm-desc': { value: '' }, 'm-cat': { value: 'pulizie' }, 'm-tipo': { value: 'ordinaria' },
      'm-prev': { value: '' }, 'm-cons': { value: '' }, 'm-data': { value: `${Y}-03-01` }, 'm-err': { style: {}, textContent: '' },
      'm-ricorrente': { checked: false }, 'm-freq': { value: 'mensile' }, 'm-freq-fine': { value: '' }, 'm-serie-applica': { checked: false }, ...extra });
    const prova = async (vecchia, c, spese = vecchia ? [vecchia] : []) => {
      const app = base({ spese });
      let salvate = null; app.save = (k, v) => { salvate = v; };
      app.document.getElementById = (id) => c[id] || null;
      app.document.querySelectorAll = (sel) => (sel === '.split-perc-inp' ? [{ dataset: { cid: '102' }, value: '100' }] : []);
      await app.salvaSchedaSpesa({ data: vecchia });
      return { salvate, errore: c['m-err'].textContent, avvisi: app.__alerts };
    };
    const vecchia = (extra = {}) => ({ id: 9, titolo: 'Pulizie', categoria: 'pulizie', tipoSpesa: 'ordinaria', data: `${Y}-03-01`, split: [{ id: 102, perc: 100 }], edificioId: 1, allegati: [], ...extra });

    it('nuova serie con importo valido: crea la spesa e le occorrenze', async () => {
      const r = await prova(null, campi({ 'm-prev': { value: '90' }, 'm-ricorrente': { checked: true }, 'm-freq-fine': { value: `${Y}-06-30` } }));
      assert.ok(r.salvate && r.salvate.length === 4, 'attese 4 spese (marzo-giugno), ottenute ' + (r.salvate && r.salvate.length));
      assert.ok(r.salvate.every((s) => s.preventivo === '90'));
    });
    it('una spesa vecchia con preventivo 0 o consuntivo negativo, resa ricorrente: nessun salvataggio, messaggio chiaro nella scheda', async () => {
      for (const [prev, cons] of [['0', ''], ['', '-50'], ['0', '500'], ['10.999', ''], ['', '0.00']]) {
        const v = vecchia({ preventivo: prev, consuntivo: cons });
        const r = await prova(v, campi({ 'm-prev': { value: prev }, 'm-cons': { value: cons }, 'm-ricorrente': { checked: true }, 'm-freq-fine': { value: `${Y}-06-30` } }));
        assert.strictEqual(r.salvate, null, `salvata la serie con ${prev}/${cons}`);
        assert.match(r.errore, /occorrenze della serie copiano l'importo/);
        assert.match(r.errore, /maggiore di zero/);
      }
    });
    it('cambiare la data di fine di una serie esistente con un importo vecchio non valido è bloccato allo stesso modo', async () => {
      const v = vecchia({ preventivo: '0', consuntivo: '', ricorrente: true, frequenza: 'mensile', ricorrenzaFine: `${Y}-05-31`, ricGruppoId: 'g1' });
      const r = await prova(v, campi({ 'm-prev': { value: '0' }, 'm-ricorrente': { checked: true }, 'm-freq-fine': { value: `${Y}-08-31` } }));
      assert.strictEqual(r.salvate, null);
      assert.match(r.errore, /occorrenze della serie/);
    });
    it('"Applica anche alle successive" con un preventivo vecchio non valido che le successive non hanno: bloccato; se è lo stesso valore, no', async () => {
      const v = vecchia({ preventivo: '0', consuntivo: '500', ricorrente: true, frequenza: 'mensile', ricorrenzaFine: `${Y}-05-31`, ricGruppoId: 'g1' });
      const succ = (prev) => ({ ...vecchia({ id: 10, data: `${Y}-04-01`, preventivo: prev, consuntivo: '', ricorrente: true, frequenza: 'mensile', ricorrenzaFine: `${Y}-05-31`, ricGruppoId: 'g1' }) });
      const c = () => campi({ 'm-prev': { value: '0' }, 'm-cons': { value: '500' }, 'm-ricorrente': { checked: true }, 'm-freq-fine': { value: `${Y}-05-31` }, 'm-serie-applica': { checked: true } });
      let r = await prova(v, c(), [v, succ('90')]);
      assert.strictEqual(r.salvate, null, 'scriverebbe 0 nelle successive');
      assert.match(r.errore, /occorrenze della serie copiano/);
      r = await prova(v, c(), [v, succ('0')]);
      assert.ok(r.salvate, 'le successive hanno già lo stesso valore: la regola le lascia passare');
    });
    it('senza serie, una spesa vecchia con un importo non valido lasciato com\'è si salva come prima', async () => {
      const v = vecchia({ preventivo: '0', consuntivo: '500' });
      const r = await prova(v, campi({ 'm-prev': { value: '0' }, 'm-cons': { value: '500' } }));
      assert.ok(r.salvate, 'bloccata una modifica che non crea occorrenze');
    });
    it('un importo valido corretto sulla spesa permette di creare la serie', async () => {
      const v = vecchia({ preventivo: '0', consuntivo: '' });
      const r = await prova(v, campi({ 'm-prev': { value: '120' }, 'm-ricorrente': { checked: true }, 'm-freq-fine': { value: `${Y}-05-31` } }));
      assert.ok(r.salvate && r.salvate.length === 3, 'serie non creata (attese la spesa e 2 occorrenze)');
    });
  });

  // DAT-009: le tre copie dell'elenco dei tipi di allegato devono coincidere
  describe('DAT-009: elenco dei tipi di allegato uguale in regole Firestore, regole Storage e pagina', () => {
    const root = path.join(__dirname, '..');
    const leggi = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
    // regole Firestore: la quarta parte dell'espressione regolare di formaAllegato (dopo l'ultimo "<("), a corrispondenza intera
    const daFirestore = () => {
      const m = /function formaAllegato\(b\) \{[\s\S]*?\+ b \+ "((?:[^"\\]|\\.)*)";/.exec(leggi('firestore.rules'));
      assert.ok(m, 'formaAllegato non trovata in firestore.rules');
      const lett = m[1].replace(/\\\\/g, '\\'); // dentro la stringa delle regole la barra è raddoppiata
      const mime = lett.slice(lett.lastIndexOf('<(') + 1);
      return new RegExp('^' + mime + '$');
    };
    // regole Storage: le espressioni di allowedType, in alternativa tra loro, a corrispondenza intera
    const daStorage = () => {
      const corpo = /function allowedType\(\) \{([\s\S]*?)\n\}/.exec(leggi('storage.rules'));
      assert.ok(corpo, 'allowedType non trovata in storage.rules');
      const parti = [...corpo[1].matchAll(/contentType\.matches\('((?:[^'\\]|\\.)*)'\)/g)].map((x) => x[1].replace(/\\\\/g, '\\'));
      assert.ok(parti.length >= 4, 'attese almeno 4 espressioni, trovate ' + parti.length);
      return new RegExp('^(?:' + parti.join('|') + ')$');
    };
    const tipi = ['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/heic', 'image/heif', 'image/bmp', 'image/tiff', 'image/svg+xml', 'image/x-icon', 'image/avif',
      'application/pdf', 'application/octet-stream', 'application/msword', 'application/rtf', 'application/zip', 'application/json', 'application/javascript', 'application/xhtml+xml',
      'application/vnd.ms-excel', 'application/vnd.ms-powerpoint', 'application/vnd.ms-word',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
      'application/vnd.openxmlformats-officedocument.evil', 'application/vnd.oasis.opendocument.text', 'application/vnd.oasis.opendocument.spreadsheet',
      'application/vnd.oasis.opendocument.presentation', 'application/vnd.oasis.opendocument.graphics', 'application/vnd.oasis.opendocument.formula',
      'application/vnd.oasis.opendocument.formula-template', 'text/plain', 'text/csv', 'text/html', 'text/css', 'text/javascript', 'text/xml',
      'APPLICATION/PDF', 'application/pdf;x=1', 'image/png<x', 'pdf', '', ' image/png', 'image/png\n'];
    it('le tre copie accettano e rifiutano esattamente gli stessi tipi', () => {
      const app = loadApp();
      const client = app.__get('MIME_ALLEGATI');
      const fire = daFirestore();
      const stor = daStorage();
      const accettati = tipi.filter((t) => fire.test(t));
      assert.ok(accettati.length >= 20 && accettati.length < tipi.length, 'elenco di prova non significativo: ' + accettati.length);
      for (const t of tipi) {
        assert.strictEqual(client.test(t), fire.test(t), `pagina e regole Firestore divergono su "${t}"`);
        assert.strictEqual(stor.test(t), fire.test(t), `regole Storage e Firestore divergono su "${t}"`);
      }
    });
    it('il tipo scelto dalla pagina per un file senza tipo (octet-stream) è ammesso da tutte e tre', () => {
      const app = loadApp();
      assert.ok(app.__get('MIME_ALLEGATI').test('application/octet-stream') && daFirestore().test('application/octet-stream') && daStorage().test('application/octet-stream'));
    });
    it('la pagina ha una sola copia dell\'elenco (MIME_ALLEGATI): nessun\'altra espressione con gli stessi tipi in js/', () => {
      const trovati = [];
      const visita = (dir) => {
        for (const n of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
          const rel = path.posix.join(dir, n.name);
          if (n.isDirectory()) { if (n.name !== 'vendor') visita(rel); } else if (n.name.endsWith('.js')) {
            if (/oasis\\?\.opendocument/.test(leggi(rel))) trovati.push(rel);
          }
        }
      };
      visita('js');
      assert.deepStrictEqual(trovati, ['js/sezioni/allegati.js']);
    });
  });

  // ADV-TECH-021: setUserRole scrive la scheda lato server; la pagina riprende la versione prima di salvare la stessa scheda
  describe('ADV-TECH-021: versione della scheda dopo setUserRole', () => {
    const finta = (leggi) => ({ db: {}, doc: (db, ...p) => ({ path: p.join('/') }), getDoc: leggi });
    it('rinfrescaVersione memorizza la versione scritta dal server, così il salvataggio della scheda non risulta un conflitto', async () => {
      const app = base();
      app.window._fb = finta(async () => ({ exists: () => true, data: () => ({ id: 103, _updatedBy: 'u-admin1', _updatedAt: { toMillis: () => 4242 } }) }));
      app.__get('_versioni').cm_condomini = new Map([['buildings/1/members/103', 1111]]);
      await app.rinfrescaVersione('cm_condomini', { id: 103, edificioId: 1 });
      assert.strictEqual(app.__get('_versioni').cm_condomini.get('buildings/1/members/103'), 4242);
    });
    it('se la lettura non riesce la versione si dimentica (nessun controllo, come prima) e non si lancia nessun errore', async () => {
      const app = base();
      app.window._fb = finta(async () => { throw new Error('rete'); });
      app.__get('_versioni').cm_condomini = new Map([['buildings/1/members/103', 1111]]);
      await app.rinfrescaVersione('cm_condomini', { id: 103, edificioId: 1 });
      assert.ok(!app.__get('_versioni').cm_condomini.has('buildings/1/members/103'));
    });
    it('la scheda che cambia ruolo riprende la versione dopo setUserRole e prima di salvare', async () => {
      const app = base({ condomini: [{ id: 103, nome: 'Marta', appartamento: 'Int. 3', edificioId: 1, uid: 'u-member1' }] });
      const ordine = [];
      app.window._fb = { ...finta(async () => { ordine.push('lettura'); return { exists: () => true, data: () => ({ id: 103, _updatedAt: { toMillis: () => 5 } }) }; }),
        functionsInstance: {}, httpsCallable: () => async () => { ordine.push('setUserRole'); return { data: { ok: true } }; } };
      app.save = () => { ordine.push('salvataggio'); return true; };
      const sel = { dataset: { ruoloId: '103' }, value: 'modifica' };
      app.document.querySelectorAll = (q) => (q === '.ruolo-select' ? [sel] : []);
      app.bindAzioniCondomini();
      await sel.onchange();
      assert.deepStrictEqual(ordine, ['setUserRole', 'lettura', 'salvataggio']);
    });
  });

  // ADV-TECH-023: la versione si adotta solo se sul server sono cambiati soltanto i flag di ruolo
  describe('ADV-TECH-023: rinfrescaVersione non assorbe le modifiche di altri', () => {
    const finta = (dati) => ({ db: {}, doc: (db, ...p) => ({ path: p.join('/') }), getDoc: async () => ({ exists: () => true, data: () => dati }) });
    const caricato = { id: 103, nome: 'Marta', appartamento: 'Int. 3', edificioId: 1, uid: 'u-member1', isAdmin: false, canEdit: false, email: 'm@qa.test' };
    const prepara = (dati) => {
      const app = base();
      app.window._fb = finta(dati);
      app.__get('_versioni').cm_condomini = new Map([['buildings/1/members/103', 1111]]);
      app.__get('_serverSnap').cm_condomini = [caricato];
      return app;
    };
    const scheda = (extra, ms) => ({ id: 103, nome: 'Marta', appartamento: 'Int. 3', edificioId: 1, uid: 'u-member1', isAdmin: false, canEdit: false,
      _updatedBy: 'u-admin1', _updatedAt: { toMillis: () => ms }, ...extra });
    it('se sul server cambiano solo i flag di ruolo la versione nuova si adotta', async () => {
      const app = prepara(scheda({ canEdit: true }, 4242));
      await app.rinfrescaVersione('cm_condomini', { id: 103, edificioId: 1 });
      assert.strictEqual(app.__get('_versioni').cm_condomini.get('buildings/1/members/103'), 4242);
    });
    it('se un altro amministratore ha cambiato altro (appartamento) la versione resta quella vecchia e il salvataggio dà conflitto', async () => {
      const app = prepara(scheda({ canEdit: true, appartamento: 'Int. 9' }, 4242));
      await app.rinfrescaVersione('cm_condomini', { id: 103, edificioId: 1 });
      assert.strictEqual(app.__get('_versioni').cm_condomini.get('buildings/1/members/103'), 1111, 'la modifica di un altro è stata assorbita');
      await assert.rejects(() => app.controllaConflitti('cm_condomini', [[{ path: 'buildings/1/members/103' }, {}, { merge: true }]], app._fb.getDoc), (e) => e.code === 'conflitto');
    });
    it('anche un campo aggiunto o tolto da un altro, o un record archiviato/cancellato, non viene assorbito', async () => {
      for (const extra of [{ dataUscita: '2026-12-01' }, { nome: undefined }, { _deleted: true }]) {
        const app = prepara(scheda({ canEdit: true, ...extra }, 4242));
        await app.rinfrescaVersione('cm_condomini', { id: 103, edificioId: 1 });
        assert.strictEqual(app.__get('_versioni').cm_condomini.get('buildings/1/members/103'), 1111, JSON.stringify(extra));
      }
    });
  });

  // ADV-TECH-024: il subentro non lascia una scheda spesa con la ripartizione di prima
  describe('ADV-TECH-024: scheda spesa aperta mentre il subentro attende la conferma', () => {
    const prepara = (modal) => {
      const app = base({ condomini: [{ id: 201, nome: 'Dario', appartamento: 'Int. 3', edificioId: 1 }],
        spese: [{ id: 5, data: `${Y + 1}-03-01`, titolo: 'Tetto', preventivo: '1000', consuntivo: '', edificioId: 1, split: [{ id: 201, perc: 100 }] },
          { id: 6, data: `${Y + 1}-04-01`, titolo: 'Altra', preventivo: '500', consuntivo: '', edificioId: 1, split: [{ id: 201, perc: 100 }] }],
        modal: { type: 'subentro', data: { id: 201 } } });
      let sblocca; const attesa = new Promise((r) => { sblocca = r; });
      app.save = (k) => (k === 'cm_condomini' ? attesa.then(() => true) : Promise.resolve(true));
      const campi = { 'btn-sub-conferma': { dataset: { cond: '201' } }, 'sub-data': { value: `${Y + 1}-01-01` }, 'sub-nome': { value: 'Elena' },
        'sub-email': { value: '' }, 'sub-ruolo': { value: 'lettura' }, 'sub-passa': { checked: true }, 'sub-err': { style: {} } };
      app.document.getElementById = (id) => campi[id] || null;
      app.bindSchedaSubentro();
      return { app, sblocca, clic: () => campi['btn-sub-conferma'].onclick() };
    };
    const apriNellAttesa = async (t, id) => {
      const p = t.clic();
      await new Promise((r) => setTimeout(r, 0));
      const s = t.app.__get('state');
      t.app.__set('state', { ...s, modal: { type: 'spesa', data: { ...s.spese.find((x) => x.id === id) } } }); // ripartizione di prima
      t.sblocca();
      await p;
    };
    it('la scheda della spesa toccata dal subentro si chiude, con avviso: non si può salvare con la ripartizione vecchia', async () => {
      const t = prepara();
      await apriNellAttesa(t, 5);
      const st = t.app.__get('state');
      assert.strictEqual(st.modal, null, 'la scheda con la ripartizione vecchia è rimasta aperta');
      assert.ok(st.spese.find((x) => x.id === 5).split.some((x) => x.id !== 201 && x.perc === 100), 'quota non passata');
      assert.ok(t.app.__alerts.some((m) => /scheda della spesa/.test(m)), t.app.__alerts.join('|'));
    });
    it('una scheda aperta su una spesa non toccata, o una scheda nuova, resta aperta', async () => {
      const t = prepara();
      const p = t.clic();
      await new Promise((r) => setTimeout(r, 0));
      t.app.__set('state', { ...t.app.__get('state'), modal: { type: 'spesa', data: null } });
      t.sblocca();
      await p;
      assert.strictEqual(t.app.__get('state').modal?.type, 'spesa');
    });
  });

  // ADV-TECH-025: la data di uscita conta solo se è AAAA-MM-GG esistente, come sul server
  describe('ADV-TECH-025: data di uscita non ISO', () => {
    const male = ['01/12/2099', '25/12/2099', '2099', '2099-12', '2099-1-5', '31-12-2099', '2099-13-45', '2099-02-30', '2099-12-01T10:00', ' 2099-12-01', 'domani', '', 20991201, true, { a: 1 }, ['2099-12-01'], null, undefined];
    it('una data non ISO vale "nessuna uscita": non archivia, non esclude dalle email né da WhatsApp', () => {
      const app = loadApp();
      for (const dataUscita of male) {
        assert.strictEqual(app.uscitaArrivata({ dataUscita }, '2026-11-30'), false, JSON.stringify(dataUscita));
        assert.strictEqual(app.uscitaFutura({ dataUscita }, '2026-11-30'), false, JSON.stringify(dataUscita));
        assert.strictEqual(app.motivoNoEmail({ email: 'a@qa.test', dataUscita }), null, JSON.stringify(dataUscita));
      }
      assert.strictEqual(app.uscitaArrivata({ dataUscita: '2026-11-30' }, '2026-11-30'), true);
      assert.strictEqual(app.uscitaArrivata({ dataUscita: '2026-11-29' }, '2026-11-30'), true);
      assert.strictEqual(app.uscitaFutura({ dataUscita: '2099-12-01' }, '2026-11-30'), true);
      assert.strictEqual(app.motivoNoEmail({ email: 'a@qa.test', dataUscita: '2020-01-01' }), 'archiviato');
    });
    it('client e server danno lo stesso risultato su ogni caso', () => {
      process.env.FUNCTIONS_EMULATOR = 'true';
      const fnReq = require('module').createRequire(path.join(__dirname, '..', 'functions', 'package.json'));
      const server = fnReq('./notifiche')._test.uscitaArrivata;
      const app = loadApp();
      for (const dataUscita of [...male, '2099-12-01', '2026-11-30', '2026-11-29', '2024-02-29', '2099-02-29', '2100-02-29', '2000-01-01']) {
        assert.strictEqual(app.uscitaArrivata({ dataUscita }, '2026-11-30'), server({ dataUscita }, '2026-11-30'), JSON.stringify(dataUscita));
      }
    });
    it('la lista dei condomini non archivia chi ha una data di uscita non ISO', () => {
      const app = base({ page: 'condomini', condomini: [
        { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1, dataUscita: '01/12/2099' },
        { id: 103, nome: 'Carla', appartamento: 'Int. 3', edificioId: 1, dataUscita: '2020-01-01' }] });
      const html = app.renderCondomini();
      assert.ok(/Bruno/.test(html) && /Carla/.test(html));
      assert.strictEqual((html.match(/Esce il/g) || []).length, 0, 'una data non ISO non è un\'uscita futura');
    });
  });
});

// ═══════════════════════════════════════════════════════════════
// PERF-001/003/005/006/007 (misuratore-prestazioni, 2026-10-27): accesso più rapido
// ═══════════════════════════════════════════════════════════════
describe('UNIT — PERF: accesso più rapido senza cambiare cosa vede ciascun ruolo', () => {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');
  const radice = path.join(__dirname, '..');

  // Archivio finto: percorso → [[idDocumento, dati], ...]
  const ARCHIVIO = {
    'buildings': [['1', { id: 1, nome: 'Uno' }], ['2', { id: 2, nome: 'Due' }]],
    'buildings/1/members': [['101', { id: 101, nome: 'Ada', appartamento: 'Int. 1', edificioId: 1 }]],
    'buildings/2/members': [['201', { id: 201, nome: 'Bruno', appartamento: 'Int. 1', edificioId: 2 }]],
    'buildings/1/contatti': [['101', { email: 'ada@qa.test' }]],
    'buildings/2/contatti': [['201', { email: 'bruno@qa.test' }]],
    'buildings/1/expenses': [['1', { id: 1, titolo: 'Luce', edificioId: 1, data: '2026-01-10' }]],
    'buildings/2/expenses': [['2', { id: 2, titolo: 'Acqua', edificioId: 2, data: '2026-01-10' }]],
  };
  // Gli array della sandbox hanno un altro prototipo: si confrontano come JSON.
  const uguali = (a, b) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b);
  const docDi = (percorso, id, dati) => ({ id, ref: { path: percorso + '/' + id }, exists: () => true, data: () => dati });

  // Firebase finto con registro delle richieste (nell'istante in cui partono).
  function fbFinto({ ritardoDocEdificio = null } = {}) {
    const log = [];
    const fb = {
      log,
      auth: { currentUser: { uid: 'u1' } }, db: {},
      doc: (_db, ...p) => ({ path: p.join('/') }),
      collection: (_db, ...p) => ({ path: p.join('/') }),
      where: (...w) => w.join(' '), query: (ref, ...w) => ({ ...ref, filtro: w.join(', ') }),
      getDoc: async (ref) => {
        log.push('getDoc ' + ref.path);
        if (ritardoDocEdificio && /^buildings\/[^/]+$/.test(ref.path)) await ritardoDocEdificio;
        const m = ref.path.match(/^buildings\/([^/]+)$/);
        const trovato = m && ARCHIVIO.buildings.find(([id]) => id === m[1]);
        return trovato ? docDi('buildings', trovato[0], trovato[1])
          : { exists: () => false, data: () => undefined, ref };
      },
      getDocs: async (ref) => {
        log.push('getDocs ' + ref.path + (ref.filtro ? ' [' + ref.filtro + ']' : ''));
        const docs = (ARCHIVIO[ref.path] || []).map(([id, d]) => docDi(ref.path, id, d));
        return { docs, size: docs.length };
      },
    };
    return fb;
  }
  const ruoloPrima = (app) => app.__get('_cache');

  describe('PERF-005: token appena emesso', () => {
    it('si salta il rinnovo solo per un token emesso da meno di un minuto', () => {
      const app = loadApp();
      const adesso = Date.parse('2026-10-27T10:00:00Z');
      const tk = (iso) => ({ issuedAtTime: iso });
      assert.strictEqual(app.tokenAppenaEmesso(tk('2026-10-27T09:59:30Z'), adesso), true);
      assert.strictEqual(app.tokenAppenaEmesso(tk('2026-10-27T10:00:00Z'), adesso), true);
      assert.strictEqual(app.tokenAppenaEmesso(tk('2026-10-27T09:58:59Z'), adesso), false, 'più vecchio di un minuto: rinnovo obbligatorio (SEC-03)');
      assert.strictEqual(app.tokenAppenaEmesso(tk('2026-10-27T09:00:00Z'), adesso), false, 'sessione ripristinata dopo un riavvio');
      assert.strictEqual(app.tokenAppenaEmesso(tk('2026-10-27T11:00:00Z'), adesso), false, 'orologio indietro: età negativa = non nuovo');
      for (const male of [null, undefined, {}, { issuedAtTime: 'non una data' }, { issuedAtTime: '' }]) {
        assert.strictEqual(app.tokenAppenaEmesso(male, adesso), false, JSON.stringify(male));
      }
    });
  });

  describe('PERF-003: profilo provvisorio dal token', () => {
    it('ricava ruolo ed edificio solo da claim utilizzabili', () => {
      const app = loadApp();
      const P = (claims) => app.profiloDaToken({ claims });
      uguali(JSON.parse(JSON.stringify(P({ role: 'superAdmin' }))), { superAdmin: true, isAdmin: true, canEdit: true });
      uguali(JSON.parse(JSON.stringify(P({ role: 'adminEdificio', buildingId: '1' }))), { edificioId: '1', isAdmin: true, canEdit: true });
      uguali(JSON.parse(JSON.stringify(P({ role: 'editor', buildingId: 2 }))), { edificioId: '2', isAdmin: false, canEdit: true });
      uguali(JSON.parse(JSON.stringify(P({ role: 'member', buildingId: '1' }))), { edificioId: '1', isAdmin: false, canEdit: false });
      for (const male of [{}, { role: 'member' }, { role: 'member', buildingId: '' }, { role: 'boh', buildingId: '1' }, { buildingId: '1' }]) {
        assert.strictEqual(P(male), null, JSON.stringify(male));
      }
      assert.strictEqual(app.profiloDaToken(null), null);
    });
    it('la lettura anticipata vale solo con lo stesso edificio, lo stesso tipo di ruolo e gli stessi diritti di modifica', () => {
      const app = loadApp();
      const prov = { edificioId: '1', isAdmin: false, canEdit: false };
      const C = app.letturaCoincideConProfilo;
      assert.strictEqual(C(prov, { edificioId: 1, isAdmin: false, canEdit: false }), true);
      assert.strictEqual(C(prov, { edificioId: 2, canEdit: false }), false, 'edificio diverso: vale whoami');
      assert.strictEqual(C(prov, { edificioId: 1, canEdit: true }), false, 'può modificare: servono i contatti');
      assert.strictEqual(C(prov, { superAdmin: true }), false, 'whoami dice superAdmin');
      assert.strictEqual(C({ superAdmin: true, isAdmin: true, canEdit: true }, { edificioId: 1, isAdmin: false, canEdit: false }), false, 'il token diceva superAdmin, whoami no');
      assert.strictEqual(C({ superAdmin: true, isAdmin: true, canEdit: true }, { superAdmin: true, isAdmin: true, canEdit: true }), true);
      assert.strictEqual(C(null, { edificioId: 1 }), false);
    });
  });

  describe('PERF-003: fbLoadBuildings legge in parallelo e applica a parte', () => {
    it('un non superAdmin: documento edificio e collezioni partono insieme, senza aspettare il documento', async () => {
      const app = loadApp();
      let sblocca; const gate = new Promise((r) => { sblocca = r; });
      const fb = fbFinto({ ritardoDocEdificio: gate });
      app._fb = fb;
      const p = app.fbLoadBuildings({ edificioId: '1', isAdmin: false, canEdit: false }, { soloLettura: true });
      await new Promise((r) => setTimeout(r, 0));
      // Il documento dell'edificio è ancora in attesa, ma le collezioni sono già state richieste.
      assert.ok(fb.log.includes('getDoc buildings/1'));
      for (const coll of ['members', 'expenses', 'payments', 'suppliers', 'notices', 'minutes', 'works', 'resolutions', 'deadlines']) {
        assert.ok(fb.log.includes('getDocs buildings/1/' + coll), 'collezione non richiesta in anticipo: ' + coll);
      }
      assert.ok(!fb.log.some((r) => /contatti/.test(r)), 'un condomino semplice non chiede i contatti');
      assert.ok(fb.log.includes('getDocs buildings/1/documents [riservato == false, _deleted == false]'), 'documenti: chiede solo i condivisi');
      sblocca();
      const r = await p;
      uguali(r.edifici.map((e) => e.id), [1]);
      uguali(r.perKey.cm_condomini.map((c) => c.nome), ['Ada']);
      assert.strictEqual(r.perKey.cm_condomini[0].email, undefined, 'nessun contatto a un condomino semplice');
      uguali(r.perKey.cm_spese.map((s) => s.titolo), ['Luce']);
    });
    it('soloLettura non tocca la memoria dell\'app; fbApplicaBuildings sì (stesso risultato di prima)', async () => {
      const app = loadApp();
      app._fb = fbFinto();
      const cache = ruoloPrima(app);
      assert.strictEqual(cache.cm_edifici, undefined);
      const r = await app.fbLoadBuildings({ edificioId: '1', isAdmin: true, canEdit: true }, { soloLettura: true });
      assert.strictEqual(cache.cm_edifici, undefined, 'lettura anticipata: nessun dato adottato');
      assert.strictEqual(cache.cm_condomini, undefined);
      assert.strictEqual(app.__get('_serverSnap').cm_edifici, undefined);
      app.fbApplicaBuildings(r);
      uguali(cache.cm_edifici.map((e) => e.id), [1]);
      assert.strictEqual(cache.cm_condomini[0].email, 'ada@qa.test', 'un amministratore riceve i contatti');
      uguali(cache.cm_spese.map((s) => s.titolo), ['Luce']);
      assert.ok(app.__get('_serverSnap').cm_spese, 'copia del server per il confronto dei salvataggi');
      assert.ok(app.__get('_contattiNoti').has('buildings/1/contatti/101'));
      assert.ok(app.__get('_versioni').cm_edifici.has('buildings/1'));
    });
    it('senza opzioni si comporta come prima: legge e adotta', async () => {
      const app = loadApp();
      app._fb = fbFinto();
      await app.fbLoadBuildings({ edificioId: '2', isAdmin: false, canEdit: false });
      uguali(ruoloPrima(app).cm_condomini.map((c) => c.nome), ['Bruno']);
      uguali(ruoloPrima(app).cm_spese.map((s) => s.titolo), ['Acqua']);
    });
    it('edificio assente: nessun dato, come prima', async () => {
      const app = loadApp();
      app._fb = fbFinto();
      const r = await app.fbLoadBuildings({ edificioId: '9', isAdmin: false, canEdit: false }, { soloLettura: true });
      uguali(r.edifici, []);
      uguali(r.perKey.cm_condomini, []);
      uguali(r.perKey.cm_spese, []);
    });
    it('il superAdmin legge tutti gli edifici, nell\'ordine', async () => {
      const app = loadApp();
      app._fb = fbFinto();
      const r = await app.fbLoadBuildings({ superAdmin: true, isAdmin: true, canEdit: true }, { soloLettura: true });
      uguali(r.edifici.map((e) => e.id), [1, 2]);
      uguali(r.perKey.cm_spese.map((s) => s.titolo).sort(), ['Acqua', 'Luce']);
      assert.strictEqual(r.perKey.cm_condomini.find((c) => c.id === 201).email, 'bruno@qa.test');
    });
  });

  describe('PERF-006: registro accessi e configurazione non si chiedono dove le rules li negano', () => {
    it('fbLoadAll senzaLoginStats non legge cm_login_stats; senza opzione lo legge come prima', async () => {
      const app = loadApp();
      const fb = fbFinto(); app._fb = fb;
      await app.fbLoadAll({ senzaLoginStats: true });
      assert.ok(fb.log.some((r) => r === 'getDoc appdata/cm_categorie'));
      assert.ok(!fb.log.some((r) => /cm_login_stats|cm_config/.test(r)), fb.log.join(', '));
      fb.log.length = 0;
      await app.fbLoadAll();
      assert.ok(fb.log.some((r) => r === 'getDoc appdata/cm_login_stats'));
      assert.ok(!fb.log.some((r) => /cm_config/.test(r)), 'cm_config lo legge loadSuperAdminConfig');
    });
  });

  describe('PERF-007: impostazioni dell\'edificio lette prima del primo disegno', () => {
    it('millesimi, affitti e WhatsApp (solo amministratori) dell\'edificio del profilo', async () => {
      const app = loadApp();
      const fb = fbFinto(); app._fb = fb;
      await app.precaricaImpostazioni({ edificioId: '1', isAdmin: true, canEdit: true });
      assert.ok(fb.log.includes('getDoc buildings/1/impostazioni/millesimi'));
      assert.ok(fb.log.includes('getDoc buildings/1/impostazioni/affitti'));
      assert.ok(fb.log.includes('getDoc buildings/1/impostazioni/whatsapp'));
      assert.ok('1' in app.__get('_millesimi') && '1' in app.__get('_affitti'), 'già in memoria: assicura* non rilegge');
      assert.strictEqual(app.__get('_impWaDi'), 'u1/1');
      // Un condomino semplice non legge le impostazioni WhatsApp (come assicuraWhatsApp).
      const app2 = loadApp(); const fb2 = fbFinto(); app2._fb = fb2;
      await app2.precaricaImpostazioni({ edificioId: '1', isAdmin: false, canEdit: false });
      assert.ok(!fb2.log.some((r) => /whatsapp/.test(r)));
      assert.ok(fb2.log.some((r) => /millesimi/.test(r)));
    });
    it('dopo il precaricamento il disegno non rilegge le impostazioni', async () => {
      const app = loadApp();
      const fb = fbFinto(); app._fb = fb;
      app.__set('state', { ...app.__get('state'), user: { id: 1, edificioId: '1', isAdmin: true, canEdit: true }, edificioAttivo: '1' });
      await app.precaricaImpostazioni({ edificioId: '1', isAdmin: true, canEdit: true });
      const letture = fb.log.length;
      app.assicuraMillesimi(); app.assicuraAffitti(); app.assicuraWhatsApp();
      await new Promise((r) => setTimeout(r, 0));
      assert.strictEqual(fb.log.length, letture, 'nessuna lettura in più, nessun secondo disegno: ' + fb.log.slice(letture).join(', '));
    });
    it('una lettura che fallisce non blocca l\'accesso', async () => {
      const app = loadApp();
      const fb = fbFinto(); app._fb = fb;
      fb.getDoc = async () => { throw Object.assign(new Error('negato'), { code: 'permission-denied' }); };
      await app.precaricaImpostazioni({ edificioId: '1', isAdmin: true, canEdit: true });
    });
  });

  // L'accesso completo (onAuthStateChanged) con Firebase finto.
  describe('PERF-003/005/006/007: l\'accesso, passo per passo', () => {
    async function accedi({ claims, profilo, whoamiRitardo = null, issuedAtTime = null }) {
      const app = loadApp();
      const fb = fbFinto();
      const eventi = [];
      let callback;
      let rinnovi = 0;
      let uscito = false;
      Object.assign(fb, {
        functionsInstance: {},
        httpsCallable: (_i, nome) => async () => {
          eventi.push(nome + ':inizio'); fb.log.push(nome + ':inizio');
          if (whoamiRitardo) await whoamiRitardo;
          eventi.push(nome + ':fine'); fb.log.push(nome + ':fine');
          return { data: { profile: profilo } };
        },
        onAuthStateChanged: (_a, cb) => { callback = cb; },
        signOut: async () => { uscito = true; },
      });
      app._fb = fb; app._fbReady = true;
      app.document.getElementById = () => ({ innerHTML: '', style: {}, classList: { add() {}, remove() {}, toggle() {} } });
      const renders = [];
      app.render = () => { renders.push(fb.log.length); };
      app.renderPresto = () => { renders.push('presto'); };
      await app.initApp();
      const utente = {
        getIdTokenResult: async () => ({ claims, issuedAtTime: issuedAtTime || new Date().toISOString() }),
        getIdToken: async () => { rinnovi++; return 't'; },
      };
      await callback(utente);
      return { app, fb, rinnovi: () => rinnovi, uscito: () => uscito, renders, eventi };
    }
    const indice = (fb, re) => fb.log.findIndex((r) => re.test(r));

    it('condomino con ruolo nel token: i dati partono prima della risposta di whoami e le richieste negate non partono', async () => {
      let rilascia; const gate = new Promise((r) => { rilascia = r; });
      const p = accedi({ claims: { role: 'member', buildingId: '1' }, profilo: { id: 101, nome: 'Ada', edificioId: 1, appartamento: 'Int. 1' }, whoamiRitardo: gate });
      await new Promise((r) => setTimeout(r, 30));
      rilascia();
      const { app, fb, rinnovi, uscito } = await p;
      assert.ok(indice(fb, /getDocs buildings\/1\/expenses/) < indice(fb, /whoami:fine/), 'i dati dell\'edificio dovevano partire prima della fine di whoami');
      assert.ok(!fb.log.some((r) => /cm_config|cm_login_stats/.test(r)), 'documenti negati ai non superAdmin: ' + fb.log.join(', '));
      assert.strictEqual(rinnovi(), 0, 'token appena emesso: nessun rinnovo');
      assert.strictEqual(uscito(), false);
      uguali(app.__get('state').condomini.map((c) => c.nome), ['Ada']);
      assert.strictEqual(app.__get('state').user.nome, 'Ada');
      assert.strictEqual(app.__get('state').edificioAttivo, 1);
      assert.strictEqual(fb.log.filter((r) => r === 'getDocs buildings/1/members').length, 1, 'una sola lettura dei dati');
      assert.ok('1' in app.__get('_millesimi'), 'impostazioni già lette prima del disegno');
    });

    it('token vecchio (riavvio con sessione salvata): il rinnovo resta', async () => {
      const vecchio = new Date(Date.now() - 20 * 60000).toISOString();
      const { rinnovi } = await accedi({ claims: { role: 'member', buildingId: '1' }, issuedAtTime: vecchio, profilo: { id: 101, nome: 'Ada', edificioId: 1 } });
      assert.strictEqual(rinnovi(), 1);
    });

    it('whoami dice un edificio diverso da quello del token: vale whoami, i dati del token non si adottano', async () => {
      const { app, fb } = await accedi({ claims: { role: 'member', buildingId: '2' }, profilo: { id: 101, nome: 'Ada', edificioId: 1 } });
      uguali(app.__get('state').condomini.map((c) => c.nome), ['Ada'], 'solo l\'edificio 1');
      uguali(app.__get('state').spese.map((s) => s.titolo), ['Luce']);
      assert.strictEqual(app.__get('state').edificioAttivo, 1);
      assert.ok(fb.log.includes('getDocs buildings/1/expenses'));
    });

    it('whoami toglie il diritto di modifica che il token prometteva: nessun contatto in memoria', async () => {
      const { app } = await accedi({ claims: { role: 'editor', buildingId: '1' }, profilo: { id: 101, nome: 'Ada', edificioId: 1, isAdmin: false, canEdit: false } });
      const ada = app.__get('state').condomini[0];
      assert.strictEqual(ada.email, undefined, 'senza diritto di modifica i contatti non devono comparire');
    });

    it('whoami dice account disattivato: uscita, e nessun dato letto in anticipo resta in memoria', async () => {
      const { app, uscito } = await accedi({ claims: { role: 'member', buildingId: '1' }, profilo: { id: 101, nome: 'Ada', edificioId: 1, disabled: true } });
      assert.strictEqual(uscito(), true);
      const cache = app.__get('_cache');
      assert.strictEqual(cache.cm_condomini, undefined);
      assert.strictEqual(cache.cm_spese, undefined);
      assert.strictEqual(app.__get('state').user, null);
    });

    it('primo accesso (nessun ruolo nel token): si aspetta whoami e si rinnova il token, come prima', async () => {
      const { app, fb, rinnovi } = await accedi({ claims: {}, profilo: { id: 101, nome: 'Ada', edificioId: 1 } });
      assert.ok(indice(fb, /whoami:fine/) < indice(fb, /getDocs buildings\/1\/expenses/), 'senza ruolo nel token i dati partono dopo whoami');
      assert.strictEqual(rinnovi(), 1, 'ruolo appena assegnato da whoami: rinnovo del token');
      uguali(app.__get('state').condomini.map((c) => c.nome), ['Ada']);
    });

    it('superAdmin: legge cm_config, non il registro accessi prima del disegno; lo rilegge dopo', async () => {
      const { app, fb, renders } = await accedi({ claims: { role: 'superAdmin' }, profilo: { id: 0, nome: 'Super Admin', superAdmin: true, isAdmin: true, canEdit: true } });
      assert.ok(fb.log.includes('getDoc appdata/cm_config'));
      uguali(app.__get('state').edifici.map((e) => e.id), [1, 2]);
      const iStats = indice(fb, /cm_login_stats/);
      assert.ok(iStats >= 0, 'il registro accessi si rilegge');
      const disegni = renders.filter((x) => typeof x === 'number');
      assert.ok(disegni.length >= 1);
      assert.ok(iStats >= disegni[disegni.length - 1], 'il registro accessi parte dopo l\'ultimo disegno dell\'accesso');
    });
  });

  describe('PERF-001: riscaldamento di whoami', () => {
    const src = fs.readFileSync(path.join(radice, 'js', 'firebase.js'), 'utf8').split(String.fromCharCode(13)).join('');
    const corpo = src.match(/function riscaldaWhoami\(\) \{[\s\S]*?\n\}\n/)[0];
    const esegui = (contesto) => {
      const chiamate = [];
      const sb = { fetch: (url, opz) => { chiamate.push({ url, opz }); return Promise.resolve({}); }, ...contesto };
      vm.createContext(sb);
      vm.runInContext(corpo + '\nriscaldaWhoami();', sb);
      return chiamate;
    };
    it('una sola chiamata, senza credenziali né dati, all\'indirizzo della funzione in europe-west1', () => {
      const c = esegui({ firebaseConfig: { projectId: 'progetto-x' }, functionsInstance: { emulatorOrigin: null } });
      assert.strictEqual(c.length, 1);
      assert.strictEqual(c[0].url, 'https://europe-west1-progetto-x.cloudfunctions.net/whoami');
      assert.strictEqual(c[0].opz.method, 'POST');
      assert.strictEqual(c[0].opz.credentials, 'omit');
      assert.strictEqual(c[0].opz.body, '{"data":{}}');
      const intestazioni = Object.keys(c[0].opz.headers).map((h) => h.toLowerCase());
      uguali(intestazioni, ['content-type'], 'nessun Authorization né token');
    });
    it('sugli emulatori usa l\'origine dell\'emulatore', () => {
      const c = esegui({ firebaseConfig: { projectId: 'demo-qa' }, functionsInstance: { emulatorOrigin: 'http://127.0.0.1:5001' } });
      assert.strictEqual(c[0].url, 'http://127.0.0.1:5001/demo-qa/europe-west1/whoami');
    });
    it('un errore di rete o una fetch che lancia non disturbano l\'avvio', async () => {
      const sb = { fetch: () => Promise.reject(new Error('offline')), firebaseConfig: { projectId: 'p' }, functionsInstance: {} };
      vm.createContext(sb);
      vm.runInContext(corpo + '\nriscaldaWhoami();', sb);
      const sb2 = { fetch: () => { throw new Error('boom'); }, firebaseConfig: { projectId: 'p' }, functionsInstance: {} };
      vm.createContext(sb2);
      vm.runInContext(corpo + '\nriscaldaWhoami();', sb2);
      await new Promise((r) => setTimeout(r, 0));
    });
    it('parte una volta sola per caricamento della pagina e la CSP consente le funzioni', () => {
      assert.strictEqual((src.match(/riscaldaWhoami\(\)/g) || []).length, 2, 'una definizione e una sola chiamata');
      assert.ok(!/setInterval|addEventListener\(['"](focus|visibilitychange|online)/.test(corpo), 'nessuna ripetizione');
      const html = fs.readFileSync(path.join(radice, 'index.html'), 'utf8');
      assert.ok(/connect-src[^;]*https:\/\/\*\.cloudfunctions\.net/.test(html));
    });
  });
});

describe('UNIT — date dei record non si stampano senza escape (audit 2026-10-30)', () => {
  const Y = new Date().getFullYear();
  const xss = '<img src=x onerror=alert(1)>';
  const app = loadApp();
  it('scheda del lavoro: la data dell\'ultimo aggiornamento è neutralizzata', () => {
    const html = app.renderLavoroCard({ id: 1, titolo: 'T', stato: 'in_corso', percentuale: 10,
      storicoAggiornamenti: [{ data: xss, autore: 'a', nota: 'n' }] }, false);
    assert.ok(!html.includes('<img'), 'tag non escapato');
    assert.ok(html.includes('&lt;img'));
  });
  it('riquadro della serie: la data "fino al" è neutralizzata', () => {
    const serie = [{ id: 1, ricGruppoId: 9, data: `${Y + 1}-01-01`, preventivo: '1', split: [] },
      { id: 2, ricGruppoId: 9, data: `9${xss}`, preventivo: '1', consuntivo: '', split: [] }];
    app.__set('state', { ...app.__get('state'), spese: serie });
    const html = app.renderBoxSerie(serie[0]);
    assert.ok(html.includes('occorrenza successiva'));
    assert.ok(!html.includes('<img'), 'tag non escapato');
  });
});

describe('UNIT — operazioni massive e profilo (audit avversario regole 2026-10-31)', () => {
  const fbBatch = (batch) => conTransazione({ auth: { currentUser: { uid: 'u' } }, db: {}, doc: (_db, ...p) => ({ path: p.join('/'), id: p[p.length - 1] }),
    serverTimestamp: () => 'ORA', deleteField: () => 'TOGLI', getDoc: async () => { throw new Error('no'); },
    writeBatch: () => { const n = { sets: 0 }; batch.push(n); return { set: () => { n.sets++; }, commit: async () => { n.fatto = true; } }; } });
  const molte = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, titolo: 'S' + i, preventivo: '10', edificioId: 1 }));
  it('ADV-FUNC-035: oltre 400 scritture non si scrive nulla e il messaggio dice la verità', async () => {
    const app = loadApp();
    app.render = () => {};
    const batch = [];
    app._fb = fbBatch(batch);
    const base = molte(401);
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, spese: [] });
    app.setServerSnap('cm_spese', base);
    await assert.rejects(() => app.saveRecords('cm_spese', []), /Troppe modifiche insieme \(401\): al massimo 400 alla volta/);
    assert.strictEqual(batch.length, 0, 'è stato aperto un batch');
    // Tramite il salvataggio dell'app: ripristino dello stato e avviso.
    app.__set('state', { ...app.__get('state'), spese: [] });
    assert.strictEqual(await app.fbSaveKey('cm_spese', []), false);
    assert.strictEqual(app.__get('state').spese.length, 401, 'lo schermo non è tornato al salvato');
    assert.ok(app.__alerts.some((a) => /Troppe modifiche insieme/.test(a) && /annullata/.test(a)));
  });
  it('ADV-FUNC-035: esattamente 400 scritture = un solo batch', async () => {
    const app = loadApp();
    const batch = [];
    app._fb = fbBatch(batch);
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1 });
    app.setServerSnap('cm_spese', molte(400));
    app.__get('_versioni').cm_spese = new Map();
    await app.saveRecords('cm_spese', []);
    assert.deepStrictEqual(batch.map((b) => [b.sets, b.fatto]), [[400, true]]);
  });
  it('ADV-FUNC-035: "Elimina selezionate" oltre 400 avvisa e non salva', async () => {
    const app = loadApp();
    const Y = new Date().getFullYear();
    const spese = molte(401).map((s) => ({ ...s, categoria: 'luce', data: Y + '-02-01' }));
    app.__set('state', { ...app.__get('state'), page: 'spese', user: { id: 1, nome: 'A', isAdmin: true, canEdit: true, edificioId: 1 }, edificioAttivo: 1,
      spese, speseSelezionate: new Set(spese.map((s) => String(s.id))) });
    app.render = () => {};
    app.renderSpese();
    const bottone = {};
    const gid = app.document.getElementById;
    app.document.getElementById = (id) => (id === 'btn-del-sel' ? bottone : gid.call(app.document, id));
    let salvato = false;
    app.save = () => { salvato = true; };
    app.bindAzioniSpese();
    await bottone.onclick();
    assert.strictEqual(salvato, false);
    assert.ok(app.__alerts.some((a) => /Troppe modifiche insieme \(401\)/.test(a)));
  });
  describe('ADV-FUNC-043: ripristino da backup oltre 400 record (eccezione al tetto)', () => {
    const leggi = (app, backup) => {
      app.FileReader = class { readAsText() { setTimeout(() => this.onload({ target: { result: JSON.stringify(backup) } }), 0); } };
      app.importaDati({ nome: 'backup.json' });
      return new Promise((ok) => setTimeout(ok, 30));
    };
    const prepara = (commit) => {
      const app = loadApp();
      const batch = [];
      app.render = () => {};
      app._fb = conTransazione({ ...fbBatch(batch), runTransaction: undefined, writeBatch: () => { const n = { sets: 0 }; batch.push(n); return { set: () => { n.sets++; }, commit: async () => { await commit(n, batch); n.fatto = true; } }; } });
      app.__set('state', { ...app.__get('state'), edificioAttivo: 1, spese: [] });
      app.setServerSnap('cm_spese', []);
      app.__get('_versioni').cm_spese = new Map();
      return { app, batch };
    };
    it('più di 400 record: si scrive a blocchi da 400 e compare il messaggio di successo', async () => {
      const { app, batch } = prepara(async () => {});
      await leggi(app, { version: 3, data: { cm_spese: molte(401) } });
      assert.deepStrictEqual(batch.map((b) => [b.sets, b.fatto]), [[400, true], [1, true]]);
      assert.ok(app.__alerts.some((a) => /Dati ripristinati con successo/.test(a)));
      assert.ok(!app.__alerts.some((a) => /INCOMPLETO|Troppe modifiche/.test(a)));
    });
    it('un salvataggio che fallisce: niente messaggio di successo, ripristino dichiarato incompleto', async () => {
      const { app } = prepara(async (n, batch) => { if (batch.length > 1) throw new Error('rete caduta'); });
      await leggi(app, { version: 3, data: { cm_spese: molte(401) } });
      assert.ok(!app.__alerts.some((a) => /Dati ripristinati con successo/.test(a)), 'successo dichiarato a torto');
      assert.ok(app.__alerts.some((a) => /Ripristino INCOMPLETO/.test(a) && /Ricarica la pagina/.test(a)));
    });
    it('un salvataggio normale resta limitato a 400 (nessuna eccezione per gli altri)', async () => {
      const { app, batch } = prepara(async () => {});
      assert.strictEqual(await app.save('cm_spese', molte(401)), false);
      assert.strictEqual(batch.length, 0);
    });
  });
  it('ADV-FUNC-042: la selezione tiene una spesa con id testuale', () => {
    const app = loadApp();
    const Y = new Date().getFullYear();
    app.__set('state', { ...app.__get('state'), page: 'spese', user: { id: 1, nome: 'A', isAdmin: true, canEdit: true, edificioId: 1 }, edificioAttivo: 1,
      spese: [{ id: 'abc-1', titolo: 'Luce', categoria: 'luce', data: Y + '-02-01', edificioId: 1, preventivo: '10' },
        { id: 2, titolo: 'Acqua', categoria: 'acqua', data: Y + '-03-01', edificioId: 1, preventivo: '10' }],
      speseSelezionate: new Set(['abc-1', '2']) });
    app.renderSpese();
    assert.deepStrictEqual([...app.__get('state').speseSelezionate].sort(), ['2', 'abc-1']);
    assert.deepStrictEqual([...app.__get('_idsSpeseFiltrate')].sort(), ['2', 'abc-1']);
  });
  it('ADV-FUNC-036: un condomino in sola lettura non ha caselle né "Elimina selezionate"', () => {
    const app = loadApp();
    const Y = new Date().getFullYear();
    app.__set('state', { ...app.__get('state'), page: 'spese', user: { id: 3, nome: 'M', edificioId: 1 }, edificioAttivo: 1,
      spese: [{ id: 1, titolo: 'Luce', categoria: 'luce', data: Y + '-02-01', edificioId: 1, preventivo: '10' }],
      speseSelezionate: new Set(['1']) });
    const html = app.renderSpese();
    assert.ok(!/chk-spesa|chk-all-spese|btn-del-sel/.test(html));
  });
  describe('ADV-FUNC-044: la scheda profilo dice a quale indirizzo arrivano le comunicazioni', () => {
    const scheda = (profilo) => {
      const app = loadApp();
      app.__set('state', { ...app.__get('state'), user: { id: 5, edificioId: 1, nome: 'A' }, edifici: [{ id: 1, nome: 'Cond' }] });
      return app.renderModalProfilo({ profilo: { id: 5, nome: 'A', username: '', appartamento: '', dataIngresso: '', emailNotifiche: true, whatsappNotifiche: true, telefono: '', emailInAttesa: null, ...profilo } });
    };
    it('email dei contatti diversa da quella di accesso: avviso con l\'indirizzo reale', () => {
      const html = scheda({ emailAccesso: 'nuova@qa.test', email: 'vecchia@qa.test' });
      assert.match(html, /arrivano a <strong>vecchia@qa\.test<\/strong>/);
      assert.match(html, /chiedi all'amministratore/);
      assert.ok(!html.includes('Con questa email entri nell\'app e ricevi le comunicazioni'));
    });
    it('nessuna email nei contatti: avviso che le comunicazioni non arrivano (ADV-FUNC-046)', () => {
      const html = scheda({ emailAccesso: 'a@qa.test', email: '' });
      assert.match(html, /non c'è un indirizzo per le comunicazioni/);
      assert.ok(!html.includes('ricevi le comunicazioni del condominio'));
    });
    it('"Ricevo le email" tolto: la scheda non promette le comunicazioni (ADV-FUNC-046)', () => {
      const html = scheda({ emailAccesso: 'a@qa.test', email: 'a@qa.test', emailNotifiche: false });
      assert.match(html, /hai tolto "Ricevo le email"/);
    });
    it('stessa email (anche con maiuscole diverse): nessun avviso', () => {
      const html = scheda({ emailAccesso: 'a@qa.test', email: 'A@qa.test' });
      assert.ok(!html.includes('è diverso dall\'email con cui accedi'));
      assert.ok(html.includes('Con questa email entri nell\'app e ricevi le comunicazioni'));
    });
    it('l\'email dei contatti è neutralizzata', () => {
      const html = scheda({ emailAccesso: 'a@qa.test', email: '<img src=x onerror=1>' });
      assert.ok(!html.includes('<img'));
    });
  });
  describe('ADV-FUNC-040: applicaMioProfilo e versioni', () => {
    const prepara = (nota) => {
      const app = loadApp();
      app._fb = { auth: { currentUser: { uid: 'me' } }, db: {}, doc: (_db, ...p) => ({ path: p.join('/') }) };
      app.__set('state', { ...app.__get('state'), user: { id: 5, edificioId: 1, isAdmin: true, canEdit: true }, condomini: [{ id: 5, nome: 'A', edificioId: 1 }] });
      app.__get('_versioni').cm_condomini = new Map([['buildings/1/members/5', nota]]);
      return app;
    };
    const p = { id: 5, nome: 'A', username: '', emailNotifiche: true, whatsappNotifiche: true, telefono: '' };
    it('adotta la versione se l\'ultima modifica è dell\'utente e il documento era come lo conosceva', () => {
      const app = prepara(100);
      app.applicaMioProfilo(p, { members: { ms: 200, by: 'me' } }, { members: { ms: 100, by: 'x' } });
      assert.strictEqual(app.__get('_versioni').cm_condomini.get('buildings/1/members/5'), 200);
    });
    it('non adotta la versione se l\'ultima modifica è di un altro amministratore', () => {
      const app = prepara(100);
      app.applicaMioProfilo(p, { members: { ms: 200, by: 'altro-admin' } }, { members: { ms: 150, by: 'altro-admin' } });
      assert.strictEqual(app.__get('_versioni').cm_condomini.get('buildings/1/members/5'), 100);
    });
    it('non adotta la versione se prima della scrittura il documento era già cambiato da altri', () => {
      const app = prepara(100);
      app.applicaMioProfilo(p, { members: { ms: 200, by: 'me' } }, { members: { ms: 150, by: 'altro-admin' } });
      assert.strictEqual(app.__get('_versioni').cm_condomini.get('buildings/1/members/5'), 100);
    });
  });
});

describe("UNIT — bozza dell'informativa privacy (solo Super Admin)", () => {
  const app = loadApp();
  it('il formato produce titoli, elenchi, grassetto e paragrafi', () => {
    const h = app.formattaInformativa('## Titolo\nTesto **forte**\n\n- uno\n- due');
    assert.ok(h.includes('<h4>Titolo</h4>'));
    assert.ok(h.includes('<strong>forte</strong>'));
    assert.ok(h.includes('<ul><li>uno</li><li>due</li></ul>'));
  });
  it('il testo è sempre escapato: nessun tag o attributo passa', () => {
    const h = app.formattaInformativa('<img src=x onerror=alert(1)> **<script>alert(1)</script>** & ');
    assert.ok(!h.includes('<img') && !h.includes('<script'));
    assert.ok(h.includes('&lt;img'));
    assert.ok(h.includes('<strong>&lt;script&gt;'));
  });
  it('conta le parti tra parentesi quadre ancora da compilare', () => {
    assert.strictEqual(app.segnapostiPrivacy('a [uno] b [due]'), 2);
    assert.strictEqual(app.segnapostiPrivacy('niente'), 0);
  });
  it('senza bozza salvata si parte dal testo iniziale; con una salvata vale quella', () => {
    const a = loadApp();
    assert.strictEqual(a.privacyCorrente().predefinita, true);
    assert.ok(a.privacyCorrente().testo.length > 500);
    a.save('cm_privacy', { testo: 'mio testo', aggiornatoIl: '2026-11-01T10:00:00.000Z' });
    assert.strictEqual(a.privacyCorrente().testo, 'mio testo');
  });
  it("la bozza non si legge all'accesso di tutti (solo dalla scheda del Super Admin)", () => {
    const fs = require('fs');
    const dati = fs.readFileSync(require('path').join(__dirname, '..', 'js', 'core', 'dati.js'), 'utf8');
    assert.ok(/k !== 'cm_privacy'/.test(dati));
  });
});

describe('UNIT — competenza nei subentri: sempre per giorno (spese, ricorrenze, rate)', () => {
  const mk = (condomini, extra = {}) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate',
      user: { id: 1, nome: 'Admin', isAdmin: true, canEdit: true, edificioId: 1 }, condomini, spese: [], entrate: [], ...extra });
    return app;
  };
  const rossi = (uscita) => ({ id: 201, nome: 'Rossi', appartamento: 'Int. 1', edificioId: 1, dataUscita: uscita });
  const bianchi = (ingresso) => ({ id: 202, nome: 'Bianchi', appartamento: 'Int. 1', edificioId: 1, dataIngresso: ingresso });
  const dora = { id: 203, nome: 'Dora', appartamento: 'Int. 2', edificioId: 1 };

  it('la competenza è del giorno: uscita il 15/06 → Rossi fino al 14/06, Bianchi dal 15/06', () => {
    const a = mk([rossi('2027-06-15'), bianchi('2027-06-15'), dora]);
    const nomi = (l) => Array.from(l.map((c) => c.nome)).sort().join(',');
    assert.strictEqual(nomi(a.condominiAllaData('2027-06-14', 1)), 'Dora,Rossi');
    assert.strictEqual(nomi(a.condominiAllaData('2027-06-15', 1)), 'Bianchi,Dora');
  });
  it('una spesa ricorrente segue il giorno come una puntuale: nessun arrotondamento al mese', () => {
    const a = mk([rossi('2027-06-15'), bianchi('2027-06-15'), dora]);
    const puntuale = { id: 1, data: '2027-06-05', preventivo: '1000', edificioId: 1 };
    const ricorrente = { ...puntuale, id: 2, ricGruppoId: 'g1' };
    for (const s of [puntuale, ricorrente]) {
      assert.strictEqual(a.quotaSuSpesa(s, 201, 1000, 2), 500);
      assert.strictEqual(a.quotaSuSpesa(s, 202, 1000, 2), 0);
    }
  });

  describe('piano rate per periodo', () => {
    const Y = new Date().getFullYear() + 1;
    const scenario = () => mk([rossi(`${Y}-07-01`), bianchi(`${Y}-07-01`), dora], {
      filterAnno: Y, filterAnni: [Y],
      spese: [
        { id: 1, data: `${Y}-03-15`, titolo: 'Caldaia', categoria: 'altro', preventivo: '1200', consuntivo: '', edificioId: 1 },
        { id: 2, data: `${Y}-09-20`, titolo: 'Ascensore', categoria: 'altro', preventivo: '900', consuntivo: '', edificioId: 1 },
      ] });
    const mese = (r) => +r.data.slice(5, 7);
    it('Rossi non ha rate dopo l\'uscita, Bianchi non ne ha prima dell\'ingresso; chi c\'è sempre le ha tutte', () => {
      const piano = scenario().calcolaPianoRate(Y);
      assert.strictEqual(piano.coperto, false);
      for (const r of piano.rate) {
        const pc = (id) => r.perCondomino.find((c) => c.id === id);
        if (mese(r) >= 7) { assert.strictEqual(pc(201).importo, 0, 'Rossi ' + r.data); assert.strictEqual(pc(201).fuoriCompetenza, true); }
        if (mese(r) <= 6) { assert.strictEqual(pc(202).importo, 0, 'Bianchi ' + r.data); assert.strictEqual(pc(202).fuoriCompetenza, true); }
        assert.ok(pc(203).importo > 0, 'Dora ' + r.data);
      }
    });
    it('la somma delle rate di chi ha rate nel suo periodo è la sua quota di competenza', () => {
      const piano = scenario().calcolaPianoRate(Y);
      const somma = (id) => Math.round(piano.rate.reduce((a, r) => a + r.perCondomino.find((c) => c.id === id).importo, 0) * 100) / 100;
      const haRate = (id) => piano.rate.some((r) => r.perCondomino.find((c) => c.id === id).importo > 0);
      if (haRate(201)) assert.ok(Math.abs(somma(201) - 600) <= 0.05, 'Rossi ' + somma(201));
      if (haRate(202)) assert.ok(Math.abs(somma(202) - 450) <= 0.05, 'Bianchi ' + somma(202));
      assert.ok(Math.abs(somma(203) - 1050) <= 0.05, 'Dora ' + somma(203));
    });
    it('chi non ha nessuna rata nel suo periodo non ne riceve una aggiunta d\'ufficio: la quota è segnalata', () => {
      const piano = scenario().calcolaPianoRate(Y);
      const senza = Array.from(piano.senzaRataNelPeriodo.map((x) => x.nome));
      const haRate = (id) => piano.rate.some((r) => r.perCondomino.find((c) => c.id === id).importo > 0);
      assert.strictEqual(senza.includes('Bianchi'), !haRate(202));
      assert.strictEqual(senza.includes('Rossi'), !haRate(201));
      assert.ok(!senza.includes('Dora'));
    });
    it('senza subentri il piano è quello di sempre: tutti hanno tutte le rate e il totale torna', () => {
      const app = mk([{ id: 301, nome: 'A', edificioId: 1 }, { id: 302, nome: 'B', edificioId: 1 }], {
        filterAnno: Y, filterAnni: [Y],
        spese: [{ id: 1, data: `${Y}-03-15`, titolo: 'Caldaia', categoria: 'altro', preventivo: '1000', consuntivo: '', edificioId: 1 }] });
      const piano = app.calcolaPianoRate(Y);
      assert.strictEqual(Array.from(piano.senzaRataNelPeriodo).length, 0);
      for (const r of piano.rate) {
        assert.ok(r.perCondomino.every((c) => !c.fuoriCompetenza));
        assert.ok(Math.abs(r.perCondomino.reduce((a, c) => a + c.importo, 0) - r.importoTotale) < 0.005);
      }
    });
  });
});

describe('UNIT — avvisi di competenza sulla ripartizione scritta a mano (subentri)', () => {
  const mk = (condomini) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], condomini, spese: [], entrate: [] });
    return app;
  };
  const rossi = { id: 201, nome: 'Rossi', edificioId: 1, dataUscita: '2027-07-01' };
  const bianchi = { id: 202, nome: 'Bianchi', edificioId: 1, dataIngresso: '2027-07-01' };
  const dora = { id: 203, nome: 'Dora', edificioId: 1 };

  it('caso B: dopo il subentro la quota a Rossi si segnala; caso C: Bianchi senza quota si segnala', () => {
    const app = mk([rossi, bianchi, dora]);
    const righe = app.avvisiCompetenzaSpesa({ data: '2027-09-20', edificioId: 1, split: [{ id: 201, perc: 50 }, { id: 203, perc: 50 }] });
    assert.strictEqual(righe.length, 2);
    assert.ok(/Rossi.*50(,00)?%.*non fa parte.*fino al 30\/06\/2027/.test(righe[0]), righe[0]);
    assert.ok(/Bianchi.*non ha nessuna quota/.test(righe[1]), righe[1]);
  });
  it('una ripartizione coerente con la data non segnala nulla', () => {
    const app = mk([rossi, bianchi, dora]);
    assert.deepStrictEqual(Array.from(app.avvisiCompetenzaSpesa({ data: '2027-09-20', edificioId: 1, split: [{ id: 202, perc: 50 }, { id: 203, perc: 50 }] })), []);
    assert.deepStrictEqual(Array.from(app.avvisiCompetenzaSpesa({ data: '2027-03-15', edificioId: 1, split: [{ id: 201, perc: 50 }, { id: 203, perc: 50 }] })), []);
  });
  it('senza ripartizione scritta, o senza subentri nel condominio, nessun avviso', () => {
    const app = mk([rossi, bianchi, dora]);
    assert.deepStrictEqual(Array.from(app.avvisiCompetenzaSpesa({ data: '2027-09-20', edificioId: 1, split: [] })), []);
    const senza = mk([{ id: 1, nome: 'A', edificioId: 1 }, { id: 2, nome: 'B', edificioId: 1 }]);
    assert.deepStrictEqual(Array.from(senza.avvisiCompetenzaSpesa({ data: '2027-09-20', edificioId: 1, split: [{ id: 1, perc: 100 }] })), []);
  });
  it('una spesa ricorrente si valuta come una puntuale, sul giorno', () => {
    const a = mk([{ ...rossi, dataUscita: '2027-06-15' }, { ...bianchi, dataIngresso: '2027-06-15' }, dora]);
    const split = [{ id: 201, perc: 50 }, { id: 203, perc: 50 }];
    assert.strictEqual(a.avvisiCompetenzaSpesa({ data: '2027-06-05', edificioId: 1, split, ricGruppoId: 'g' }).length, 0, 'il 5/06 Rossi c\'è ancora');
    assert.ok(a.avvisiCompetenzaSpesa({ data: '2027-06-20', edificioId: 1, split, ricGruppoId: 'g' }).length > 0, 'il 20/06 non c\'è più');
  });
});

describe('UNIT — lavori straordinari con delibera: competenza alla data della delibera (dal 2027)', () => {
  const rossi = { id: 201, nome: 'Rossi', appartamento: 'Int. 1', edificioId: 1, dataUscita: '2027-07-01' };
  const bianchi = { id: 202, nome: 'Bianchi', appartamento: 'Int. 1', edificioId: 1, dataIngresso: '2027-07-01' };
  const dora = { id: 203, nome: 'Dora', appartamento: 'Int. 2', edificioId: 1 };
  const delibera = (extra = {}) => ({ id: 77, descrizioneSintetica: 'Rifacimento tetto', dataApprovazione: '2027-03-10', stato: 'approvata', edificioId: 1, ...extra });
  const mk = (extra = {}) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate',
      user: { id: 1, nome: 'Admin', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [rossi, bianchi, dora], delibere: [delibera()], spese: [], entrate: [], ...extra });
    return app;
  };
  const tetto = (extra = {}) => ({ id: 1, data: '2027-09-20', titolo: 'Tetto', categoria: 'tetto', tipoSpesa: 'straordinaria', preventivo: '1200', consuntivo: '', edificioId: 1, ...extra });
  const nomi = (l) => Array.from(l.map((c) => c.nome)).sort().join(',');

  it('con la delibera collegata paga chi c\'era alla delibera, anche se la spesa è dopo la vendita', () => {
    const a = mk();
    assert.strictEqual(a.dataCompetenzaSpesa(tetto({ delibereRifId: 77 })), '2027-03-10');
    assert.strictEqual(nomi(a.condominiDellaSpesa(tetto({ delibereRifId: 77 }), 1)), 'Dora,Rossi');
    assert.strictEqual(a.quotaSuSpesa(tetto({ delibereRifId: 77 }), 201, 1200, 2), 600);
    assert.strictEqual(a.quotaSuSpesa(tetto({ delibereRifId: 77 }), 202, 1200, 2), 0);
  });
  it('senza delibera collegata resta per giorno della spesa: paga chi c\'è quel giorno', () => {
    const a = mk();
    assert.strictEqual(nomi(a.condominiDellaSpesa(tetto(), 1)), 'Bianchi,Dora');
    assert.strictEqual(a.quotaSuSpesa(tetto(), 202, 1200, 2), 600);
  });
  it('vale solo dal 2027 e solo per le straordinarie: le spese del 2026 e le ordinarie non cambiano', () => {
    const a = mk();
    assert.strictEqual(a.deliberaDellaSpesa(tetto({ delibereRifId: 77, data: '2026-09-20' })), null);
    assert.strictEqual(a.deliberaDellaSpesa(tetto({ delibereRifId: 77, tipoSpesa: 'ordinaria' })), null);
    assert.strictEqual(a.deliberaDellaSpesa(tetto({ delibereRifId: 999 })), null, 'delibera inesistente');
    assert.ok(a.deliberaDellaSpesa(tetto({ delibereRifId: 77 })));
  });
  it('una delibera di un altro edificio non conta', () => {
    const a = mk({ delibere: [delibera({ edificioId: 2 })] });
    assert.strictEqual(a.deliberaDellaSpesa(tetto({ delibereRifId: 77 })), null);
  });
  it('il subentro non passa al nuovo condomino i lavori deliberati', () => {
    const a = mk({ spese: [
      tetto({ id: 1, delibereRifId: 77, split: [{ id: 201, perc: 50 }, { id: 203, perc: 50 }] }),
      tetto({ id: 2, tipoSpesa: 'ordinaria', titolo: 'Pulizie', split: [{ id: 201, perc: 50 }, { id: 203, perc: 50 }] }),
    ] });
    const da = Array.from(a.speseDaPassare(201, '2027-07-01', 1).map((s) => s.id));
    assert.deepStrictEqual(da, [2]);
  });
  it('avviso all\'uscita: elenca i lavori deliberati a suo carico con la quota; nessun avviso se non ne ha', () => {
    const a = mk({ spese: [tetto({ delibereRifId: 77 })], entrate: [
      { id: 1, condominoId: 201, importo: '100', data: '2027-02-01', edificioId: 1 },
      { id: 2, condominoId: 201, importo: '200', previsionale: true, data: '2027-10-01', edificioId: 1 }] });
    const txt = a.avvisoUscitaLavori(rossi);
    assert.ok(/Tetto/.test(txt) && /10\/03\/2027/.test(txt), txt);
    assert.ok(/600/.test(txt) && /100/.test(txt) && /200/.test(txt), txt);
    assert.strictEqual(a.avvisoUscitaLavori(bianchi), '');
    assert.strictEqual(mk({ spese: [tetto()] }).avvisoUscitaLavori(rossi), '');
  });
  it('avvisi sulla scheda: straordinaria senza delibera dal 2027, e quota a chi non c\'era alla delibera', () => {
    const a = mk();
    const senza = a.avvisiCompetenzaSpesa(tetto());
    assert.ok(senza.some((r) => /senza delibera collegata/.test(r)));
    assert.ok(!a.avvisiCompetenzaSpesa(tetto({ data: '2026-09-20' })).some((r) => /senza delibera/.test(r)));
    const con = a.avvisiCompetenzaSpesa(tetto({ delibereRifId: 77, split: [{ id: 202, perc: 50 }, { id: 203, perc: 50 }] }));
    assert.ok(con.some((r) => /Bianchi.*alla data della delibera \(10\/03\/2027\)/.test(r)), con.join('|'));
    assert.ok(con.some((r) => /Rossi.*non ha nessuna quota/.test(r)), con.join('|'));
  });

  describe('piano rate', () => {
    const Y = new Date().getFullYear() + 1;
    it('la quota del lavoro deliberato resta a chi esce anche sulle rate dopo l\'uscita; il subentrante non ne ha', () => {
      const a = mk({ filterAnno: Y, filterAnni: [Y],
        delibere: [delibera({ dataApprovazione: `${Y}-01-20` })],
        condomini: [{ ...rossi, dataUscita: `${Y}-07-01` }, { ...bianchi, dataIngresso: `${Y}-07-01` }, dora],
        spese: [tetto({ data: `${Y}-09-15`, delibereRifId: 77 })] });
      const piano = a.calcolaPianoRate(Y);
      assert.strictEqual(piano.coperto, false);
      const somma = (id) => Math.round(piano.rate.reduce((s, r) => s + r.perCondomino.find((c) => c.id === id).importo, 0) * 100) / 100;
      assert.ok(Math.abs(somma(201) - 600) <= 0.05, 'Rossi ' + somma(201));
      assert.ok(Math.abs(somma(203) - 600) <= 0.05, 'Dora ' + somma(203));
      assert.strictEqual(somma(202), 0, 'Bianchi non paga il lavoro');
      const dopoUscita = piano.rate.filter((r) => r.data >= `${Y}-07-01` && r.importoTotale > 0);
      for (const r of dopoUscita) {
        const ro = r.perCondomino.find((c) => c.id === 201);
        assert.ok(ro.importo > 0 && !ro.fuoriCompetenza, 'Rossi ' + r.data);
      }
    });
  });
});

describe('UNIT — conti e millesimi: competenza alla delibera, chi è uscito, fornitore archiviato (audit 2026-12-26)', () => {
  const rossi = { id: 201, nome: 'Rossi', appartamento: 'Int. 1', edificioId: 1, dataUscita: '2027-06-01' };
  const bianchi = { id: 202, nome: 'Bianchi', appartamento: 'Int. 1', edificioId: 1, dataIngresso: '2027-06-01' };
  const dora = { id: 203, nome: 'Dora', appartamento: 'Int. 2', edificioId: 1 };
  const meta = [{ id: 201, perc: 50 }, { id: 203, perc: 50 }];
  const tetto = (extra = {}) => ({ id: 1, data: '2027-04-15', titolo: 'Tetto', categoria: 'tetto', tipoSpesa: 'straordinaria', preventivo: '1000', consuntivo: '', edificioId: 1, delibereRifId: 77, split: meta, ...extra });
  const mk = (extra = {}, now = '2027-10-15T12:00:00') => {
    const app = loadApp({ now });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: 2027, filterAnni: [2027], pendingFiles: [],
      user: { id: 203, nome: 'Dora', isAdmin: true, canEdit: true, edificioId: 1 }, condomini: [rossi, bianchi, dora],
      delibere: [{ id: 77, descrizioneSintetica: 'Tetto', dataApprovazione: '2027-02-01', stato: 'approvata', edificioId: 1 }], spese: [], entrate: [], ...extra });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    return app;
  };
  const chi = (s) => Array.from(s.split.filter((x) => x.perc > 0).map((x) => x.id)).sort().join(',');

  it('119: lavoro deliberato a rate: dopo la vendita le quote restano al venditore; senza delibera seguono la data', () => {
    const serie = { ricorrente: true, frequenza: 'bimestrale' };
    const con = mk().generaOccorrenze(tetto(serie), '2027-12-31');
    assert.strictEqual(con.length, 4);
    for (const o of con) assert.strictEqual(chi(o), '201,203', o.data);
    const senza = mk().generaOccorrenze(tetto({ ...serie, delibereRifId: null }), '2027-12-31');
    for (const o of senza) assert.strictEqual(chi(o), '202,203', o.data);
  });
  it('119: "Applica anche alle successive" copia la delibera collegata e la toglie se non c\'è più', async () => {
    for (const [scelta, attesa, quote] of [['77', 77, '201,203'], ['', undefined, '202,203']]) {
      const prima = tetto({ ricorrente: true, frequenza: 'bimestrale', ricorrenzaFine: '2027-06-30', ricGruppoId: 'g', delibereRifId: scelta ? undefined : 77 });
      const poi = { ...prima, id: 2, data: '2027-06-15' };
      const app = mk({ page: 'spese', spese: [prima, poi], modal: { type: 'spesa', data: prima } }, '2027-03-01T12:00:00');
      const campi = { 'm-titolo': { value: 'Tetto' }, 'm-cat': { value: 'tetto' }, 'm-tipo': { value: 'straordinaria' }, 'm-prev': { value: '1000' }, 'm-cons': { value: '' }, 'm-data': { value: prima.data },
        'm-ricorrente': { checked: true }, 'm-freq': { value: 'bimestrale' }, 'm-freq-fine': { value: '2027-06-30' }, 'm-delibera-rif': { value: scelta }, 'm-serie-applica': { checked: true } };
      app.document.getElementById = (id) => campi[id] || null;
      app.document.querySelectorAll = (sel) => sel === '.split-perc-inp' ? meta.map((x) => ({ dataset: { cid: String(x.id) }, value: String(x.perc) })) : [];
      app.chiedi = async () => true;
      let salvate = null; app.save = (k, v) => { salvate = v; };
      await app.salvaSchedaSpesa(app.__get('state').modal);
      const s = salvate.find((x) => x.id === 2);
      assert.strictEqual(s.delibereRifId, attesa);
      assert.strictEqual(chi(s), quote);
    }
  });
  it('112: "Applica i millesimi" assegna un lavoro deliberato a chi c\'era alla delibera, non a chi ha comprato dopo', () => {
    const app = mk({ page: 'impostazioni', spese: [tetto({ data: '2027-09-20', split: [] })] });
    app.__get('_millesimi')[1] = { attivo: true, dal: '2027-01-01', categorie: {}, tabelle: [{ id: 't1', nome: 'Generale', valori: { 'int. 1': 600, 'int. 2': 400 } }] };
    const { nuove } = app.calcolaApplicazioneMillesimi();
    assert.strictEqual(nuove.length, 1);
    assert.strictEqual(nuove[0].split.find((x) => x.id === 201).perc, 60);
    assert.ok(!nuove[0].split.some((x) => x.id === 202));
    app.__get('state').spese = [tetto({ data: '2027-09-20', split: nuove[0].split })];
    assert.strictEqual(app.ripartizioneAMano(app.__get('state').spese[0]), false, 'la proposta appena applicata non è "a mano"');
  });
  it('124: straordinaria dal 2027 senza delibera: avviso anche senza nessun subentro; con la delibera no', () => {
    const app = mk({ condomini: [{ id: 1, nome: 'A', edificioId: 1 }, { id: 2, nome: 'B', edificioId: 1 }] });
    const split = [{ id: 1, perc: 50 }, { id: 2, perc: 50 }];
    const righe = app.avvisiCompetenzaSpesa(tetto({ split, delibereRifId: null }));
    assert.strictEqual(righe.length, 1);
    assert.match(righe[0], /senza delibera collegata/);
    assert.strictEqual(app.avvisiCompetenzaSpesa(tetto({ split })).length, 0);
  });
  it('149: il fornitore archiviato resta scelto nella sua spesa e non compare nelle altre', () => {
    const app = mk({ page: 'spese', fornitori: [{ id: 5, nome: 'Vecchia Ditta', categoria: 'altro', edificioId: 1, disabled: true }] });
    assert.match(app.renderModalSpesa(tetto({ fornitoreId: 5 })), /<option value="5" selected>[^<]*Vecchia Ditta \(archiviato\)/);
    assert.ok(!app.renderModalSpesa(null).includes('Vecchia Ditta'));
  });
  const ricalcola = async (condomini, entrate, spese) => {
    const app = mk({ condomini, entrate, spese });
    let salvate = null; app.save = (k, v) => { salvate = v; };
    const btn = {};
    app.document.getElementById = (id) => (id === 'btn-conferma-rate-piano' ? btn : null);
    app.document.querySelectorAll = () => [];
    app.bindAzioniEntrate();
    await btn.onclick();
    return salvate;
  };
  const rata = (extra = {}) => ({ id: 50, condominoId: 201, importo: '450', importoPrevisto: '450', data: '2027-01-10', descrizione: 'Piano rate 2027 - Rata 1 (Gen)', categoria: 'quote', edificioId: 1, previsionale: true, pianoRataAuto: true, pianoAnno: 2027, pianoRataN: 1, ...extra });
  const pulizie = { id: 9, data: '2027-12-20', titolo: 'Pulizie', categoria: 'pulizie', tipoSpesa: 'ordinaria', preventivo: '900', consuntivo: '', edificioId: 1 };
  it('120: la rata scaduta di chi è uscito resta sua, con la scheda archiviata o con la sola data di uscita', async () => {
    for (const chiEsce of [rossi, { ...rossi, disabled: true }]) {
      const dopo = await ricalcola([chiEsce, bianchi, dora], [rata()], [pulizie]);
      const r = dopo.find((e) => e.id === 50);
      assert.ok(r, 'rata tolta');
      assert.deepStrictEqual([r.importo, r.data, !!r.fuoriCompetenza], ['450', '2027-01-10', false]);
    }
  });
  it('120: la rata con scadenza dopo l\'uscita va a zero; la sua parte di un lavoro deliberato no', async () => {
    const dopo = await ricalcola([rossi, bianchi, dora], [rata({ data: '2027-11-10' })], [pulizie]);
    assert.strictEqual(dopo.find((e) => e.id === 50).importo, '');
    const lavoro = await ricalcola([rossi, bianchi, dora], [rata({ data: '2027-11-10' })], [tetto({ data: '2027-12-20' })]);
    assert.ok(parseFloat(lavoro.find((e) => e.id === 50).importo) > 0, 'quota del lavoro azzerata');
  });
});

// 2026-12-26: due difetti del piano rate trovati simulando il 2027. Nessun dato reale.
describe('UNIT — piano rate: quota non attribuita con due subentri e rate distribuite', () => {
  const Y = 2027;
  const split = [{ id: 101, perc: 40 }, { id: 102, perc: 30 }, { id: 104, perc: 30 }];
  const spesa = (id, data, preventivo) => ({ id, data, titolo: 'S' + id, categoria: 'altro', preventivo: String(preventivo), consuntivo: '', split, edificioId: 1 });
  // Anna è già uscita (1/2); con `futuro` anche Dora uscirà (1/9) e al suo posto entrerà Elia.
  const mk = (spese, { futuro = true, now = '2027-03-05T10:00:00', condomini } = {}) => {
    const app = loadApp({ now });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: Y, filterAnni: [Y],
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 }, spese, entrate: [],
      condomini: condomini || [
        { id: 101, nome: 'Anna', edificioId: 1, disabled: true, dataUscita: '2027-02-01' },
        { id: 103, nome: 'Carlo', edificioId: 1, dataIngresso: '2027-02-01' },
        { id: 102, nome: 'Bruno', edificioId: 1 },
        { id: 104, nome: 'Dora', edificioId: 1, ...(futuro ? { dataUscita: '2027-09-01' } : {}) },
        ...(futuro ? [{ id: 105, nome: 'Elia', edificioId: 1, dataIngresso: '2027-09-01' }] : []),
      ] });
    return app;
  };
  const mensili = () => ['04', '05', '06', '07', '08', '09', '10', '11', '12'].map((m, i) => spesa(i + 1, `2027-${m}-01`, 200));
  const cent = (n) => Math.round(n * 100) / 100;

  it('un subentro futuro non nasconde la quota di chi è già uscito: 720 € su 1.800 segnalati con il nome', () => {
    for (const futuro of [false, true]) {
      const app = mk(mensili(), { futuro });
      const piano = app.calcolaPianoRate(Y);
      assert.ok(Math.abs(piano.totNonAttribuito - 720) <= 0.05, `futuro=${futuro}: ${piano.totNonAttribuito}`);
      assert.strictEqual(piano.nonAttribuitoDettaglio[0].nome, 'Anna');
      assert.ok(Math.abs(piano.nonAttribuitoDettaglio[0].importo - 720) <= 0.05);
      const tot = piano.rate.reduce((a, r) => a + r.importoTotale, 0);
      assert.ok(Math.abs(tot - 1800) <= 0.05, 'il totale delle rate non torna: ' + tot);
      for (const r of piano.rate) assert.ok(Math.abs(cent(r.perCondomino.reduce((a, c) => a + c.importo, 0) + r.nonAttribuito - r.importoTotale)) <= 0.01, r.data);
      const h = app.renderPianoRateBox(Y, true);
      assert.ok(h.includes('Quota non attribuita') && h.includes('Anna') && h.includes('720,00'));
    }
  });
  it('con un subentro futuro il grafico della cassa conta solo quanto si incassa davvero', () => {
    const piano = mk(mensili()).calcolaPianoRate(Y);
    assert.ok(Math.abs(piano.serieMensile[11].saldo - (1080 - 1800)) <= 0.05, String(piano.serieMensile[11].saldo));
  });
  it('con solo un subentro futuro (nessuno già uscito) non compare nessuna quota non attribuita', () => {
    const condomini = [{ id: 101, nome: 'Anna', edificioId: 1 }, { id: 102, nome: 'Bruno', edificioId: 1 },
      { id: 104, nome: 'Dora', edificioId: 1, dataUscita: '2027-09-01' }, { id: 105, nome: 'Elia', edificioId: 1, dataIngresso: '2027-09-01' }];
    const app = mk(mensili(), { condomini });
    assert.strictEqual(app.calcolaPianoRate(Y).totNonAttribuito, 0);
    assert.ok(!app.renderPianoRateBox(Y, true).includes('Quota non attribuita'));
  });
  it('una sola grossa spesa a dicembre: tre rate uguali prima della spesa, non quasi tutto sulla prima', () => {
    const condomini = [{ id: 101, nome: 'Anna', edificioId: 1 }, { id: 102, nome: 'Bruno', edificioId: 1 }, { id: 104, nome: 'Dora', edificioId: 1 }];
    for (const now of ['2026-12-20T10:00:00', '2027-01-02T10:00:00', '2027-05-10T10:00:00', '2027-08-01T10:00:00']) {
      const piano = mk([spesa(1, '2027-12-01', 1200)], { condomini, now }).calcolaPianoRate(Y);
      assert.deepStrictEqual(Array.from(piano.rate.map((r) => r.importoTotale)), [400, 400, 400], now);
      assert.strictEqual(piano.ancoraInRottura, false, now);
      assert.ok(piano.rate.every((r) => r.data <= '2027-11-16'), now + ' rata a meno di 15 giorni dalla spesa');
      for (let i = 1; i < 3; i++) assert.ok((piano.rate[i].dataObj - piano.rate[i - 1].dataObj) / 86400000 >= 29.9, now + ' rate troppo vicine');
    }
  });
  it('spesa troppo vicina per distribuire le rate: resta la prima rata rinforzata', () => {
    const condomini = [{ id: 101, nome: 'Anna', edificioId: 1 }, { id: 102, nome: 'Bruno', edificioId: 1 }, { id: 104, nome: 'Dora', edificioId: 1 }];
    const piano = mk([spesa(1, '2027-12-01', 1200)], { condomini, now: '2027-11-10T10:00:00' }).calcolaPianoRate(Y);
    assert.ok(piano.rate[0].importoTotale > 1100, String(piano.rate[0].importoTotale));
    assert.ok(Math.abs(piano.rate.reduce((a, r) => a + r.importoTotale, 0) - 1200) <= 0.05);
  });
});

// Decisione del 2026-12-26: con la cassa in rosso le rate coprono le spese più il debito, contato
// una volta sola, mostrato a parte e chiesto a chi ha l'arretrato. Nessun dato reale.
describe('UNIT — piano rate con la cassa di partenza in rosso', () => {
  const Y = 2027;
  const q = [{ id: 101, perc: 50 }, { id: 102, perc: 30 }, { id: 104, perc: 20 }];
  const cond = [{ id: 101, nome: 'Anna', edificioId: 1 }, { id: 102, nome: 'Bruno', edificioId: 1 }, { id: 104, nome: 'Dora', edificioId: 1 }];
  const vecchia = (importo, extra = {}) => ({ id: 9, data: '2026-05-10', titolo: 'Vecchia', categoria: 'altro', preventivo: String(importo), consuntivo: String(importo), split: q, edificioId: 1, ...extra });
  const future = ['04', '07', '10'].map((m, i) => ({ id: i + 1, data: `2027-${m}-10`, titolo: 'S' + m, categoria: 'altro', preventivo: '400', consuntivo: '', split: q, edificioId: 1 }));
  const versa = (id, importo, data = '2026-05-01') => ({ id: 5000 + id, condominoId: id, importo: String(importo), data, edificioId: 1 });
  const mk = (extra, now = '2027-01-02T10:00:00') => {
    const app = loadApp({ now });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: Y, filterAnni: [Y],
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 }, condomini: cond, spese: [], entrate: [], ...extra });
    return app;
  };
  const tot = (p) => Math.round(p.rate.reduce((a, r) => a + r.importoTotale, 0) * 100) / 100;
  const debiti = (p) => Object.fromEntries(p.rate[0].perCondomino.map((c) => [c.nome, c.debito]));

  it('il debito è contato una volta sola, tutto sulla prima rata, in ogni data', () => {
    for (const [now, entrate] of [['2026-12-20T10:00:00', []], ['2027-01-02T10:00:00', []], ['2027-03-05T10:00:00', []]]) {
      for (const buco of [50, 300, 1000]) {
        const p = mk({ spese: [vecchia(buco), ...future], entrate }, now).calcolaPianoRate(Y);
        assert.strictEqual(p.debitoPartenza, buco, now);
        assert.strictEqual(tot(p), 1200 + buco, now + ' ' + buco);
        assert.deepStrictEqual(Array.from(p.rate.map((r) => r.importoTotale)), [400 + buco, 400, 400], now);
        assert.strictEqual(p.ancoraInRottura, false);
        assert.strictEqual(p.serieMensile[11].saldo, 0, 'a fine anno la cassa torna a zero');
      }
    }
  });
  it('lo paga chi ha l\'arretrato, in proporzione; chi è in regola o in credito no', () => {
    // Quote 500/300/200. Anna versa 200 (deve 300), Bruno 200 (deve 100), Dora 300 (credito 100): cassa -300.
    const p = mk({ spese: [vecchia(1000), ...future], entrate: [versa(101, 200), versa(102, 200), versa(104, 300)] }).calcolaPianoRate(Y);
    assert.strictEqual(p.debitoPartenza, 300);
    assert.deepStrictEqual(debiti(p), { Anna: 225, Bruno: 75, Dora: 0 }); // 300 × 300/400 e 300 × 100/400
    assert.deepStrictEqual(Array.from(p.rate[0].perCondomino.map((c) => c.importo)), [425, 195, 80]);
    assert.strictEqual(p.totNonAttribuito, 0);
  });
  it('l\'arretrato di chi è uscito resta suo: segnalato con il nome, non addebitato agli altri', () => {
    const condomini = [{ ...cond[0], disabled: true, dataUscita: '2026-12-01' }, cond[1], cond[2], { id: 103, nome: 'Carlo', edificioId: 1, dataIngresso: '2026-12-01' }];
    const nuove = future.map((s) => ({ ...s, split: [{ id: 103, perc: 50 }, { id: 102, perc: 30 }, { id: 104, perc: 20 }] }));
    const app = mk({ condomini, spese: [vecchia(1000), ...nuove], entrate: [versa(102, 300), versa(104, 200)] });
    const p = app.calcolaPianoRate(Y);
    assert.strictEqual(p.totNonAttribuito, 500);
    assert.deepStrictEqual(Array.from(p.nonAttribuitoDettaglio.map((x) => [x.nome, x.importo].join(' '))), ['Anna 500']);
    assert.deepStrictEqual(debiti(p), { Bruno: 0, Dora: 0, Carlo: 0 });
    assert.strictEqual(tot(p), 1700);
    const h = app.renderPianoRateBox(Y, true);
    assert.ok(h.includes('Quota non attribuita') && h.includes('Anna') && h.includes('500,00'));
  });
  it('anno futuro: contano anche le spese ancora aperte e i versamenti previsti prima di quell\'anno', () => {
    const aperta = vecchia(1000, { consuntivo: '', data: '2026-12-30' });
    const p = mk({ spese: [aperta, ...future], entrate: [{ ...versa(101, 500, '2026-12-28'), previsionale: true }] }, '2026-12-20T10:00:00').calcolaPianoRate(Y);
    assert.strictEqual(p.debitoPartenza, 500);
    assert.deepStrictEqual(debiti(p), { Anna: 0, Bruno: 300, Dora: 200 });
  });
  it('cassa in rosso e nessuna spesa prevista: una sola rata per il debito, non "anno coperto"', () => {
    const p = mk({ spese: [vecchia(900)] }).calcolaPianoRate(Y);
    assert.strictEqual(p.coperto, false);
    assert.deepStrictEqual(Array.from(p.rate.map((r) => r.importoTotale)), [900]);
  });
  it('pochi centesimi di arrotondamento non diventano una rata', () => {
    const p = mk({ spese: [vecchia(100)], entrate: [versa(101, 99.98)] }).calcolaPianoRate(Y);
    assert.strictEqual(p.coperto, true);
  });
  it('la schermata mostra il debito a parte e le rate create lo riportano nella descrizione', async () => {
    const app = mk({ spese: [vecchia(300), ...future] });
    const h = app.renderPianoRateBox(Y, true);
    assert.ok(h.includes('La cassa parte in rosso di') && h.includes('rosso di cassa') && h.includes('per la cassa in rosso') && h.includes('1500,00'), h.slice(0, 900));
    let salvate = null;
    app.save = (k, v) => { if (k === 'cm_entrate') salvate = v; return Promise.resolve(true); };
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    const bottoni = { 'btn-conferma-rate-piano': {} };
    app.document.getElementById = (id) => bottoni[id] || null;
    app.document.querySelectorAll = () => [];
    app.bindAzioniEntrate();
    await bottoni['btn-conferma-rate-piano'].onclick();
    assert.strictEqual(salvate.reduce((a, e) => a + parseFloat(e.importo), 0), 1500);
    const anna = salvate.find((e) => e.condominoId === 101 && e.pianoRataN === 1);
    assert.strictEqual(anna.importo, '350'); // 200 di quota + 150 di arretrato
    assert.ok(/arretrato/.test(anna.descrizione));
    assert.ok(!/arretrato/.test(salvate.find((e) => e.condominoId === 101 && e.pianoRataN === 2).descrizione));
  });
  it('con la cassa a zero o positiva il piano non cambia', () => {
    const p = mk({ spese: future }).calcolaPianoRate(Y);
    assert.strictEqual(p.debitoPartenza, 0);
    assert.deepStrictEqual(Array.from(p.rate.map((r) => r.importoTotale)), [400, 400, 400]);
    assert.ok(!mk({ spese: future }).renderPianoRateBox(Y, true).includes('rosso'));
  });
});

// Decisioni del 2026-12-27: le rate chiedono solo quanto manca, la differenza va sulle rate che restano,
// chi è uscito paga i lavori deliberati quando era proprietario. Dati inventati.
describe('UNIT — piano rate: quanto manca davvero', () => {
  const Y = 2027;
  const cond = [{ id: 101, nome: 'Anna', edificioId: 1 }, { id: 102, nome: 'Bruno', edificioId: 1 }, { id: 104, nome: 'Dora', edificioId: 1 }];
  const spesa = (id, data, importo, extra = {}) => ({ id, data, titolo: 'S' + id, categoria: 'altro', tipoSpesa: 'ordinaria', preventivo: String(importo), consuntivo: '', edificioId: 1, ...extra });
  const versa = (id, condominoId, importo, data, extra = {}) => ({ id, condominoId, importo: String(importo), data, edificioId: 1, categoria: 'quote', ...extra });
  const mk = (extra = {}, now = '2027-01-02T10:00:00') => {
    const app = loadApp({ now });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: Y, filterAnni: [Y], delibere: [],
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 }, condomini: cond, spese: [], entrate: [], ...extra });
    return app;
  };
  const cent = (n) => Math.round(n * 100) / 100;
  const tot = (p) => cent(p.rate.reduce((a, r) => a + r.importoTotale, 0));
  const di = (p, id) => cent(p.rate.reduce((a, r) => a + (r.perCondomino.find((c) => c.id === id)?.importo || 0), 0));
  const conferma = async (app) => {
    let salvate = null; app.save = (k, v) => { salvate = v; };
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    const btn = {};
    app.document.getElementById = (id) => (id === 'btn-conferma-rate-piano' ? btn : null);
    app.document.querySelectorAll = () => [];
    app.bindAzioniEntrate();
    await btn.onclick();
    return salvate;
  };
  const previste = (l) => l.filter((e) => e.previsionale);
  const somma = (l) => cent(l.reduce((a, e) => a + (parseFloat(e.importo) || 0), 0));

  it('113: 1.000 € in cassa e 1.200 € di spese: le rate chiedono 200 €, in parti uguali se sono tutti alla pari', () => {
    const app = mk({ spese: [spesa(1, '2027-12-01', 1200)], entrate: cond.map((c, i) => versa(i + 1, c.id, i ? 333.33 : 333.34, '2026-05-01')) });
    const p = app.calcolaPianoRate(Y);
    assert.strictEqual(p.daChiedere, 200);
    assert.strictEqual(tot(p), 200);
    for (const c of cond) assert.ok(Math.abs(di(p, c.id) - 66.67) <= 0.03, c.nome + ' ' + di(p, c.id));
    const h = app.renderPianoRateBox(Y, true);
    assert.ok(h.includes('200,00') && /spese [^<]*1200,00[^<]*già in cassa [^<]*1000,00/.test(h), h.slice(0, 1500));
  });
  it('113: chi ha già versato di più riceve rate più basse', () => {
    const p = mk({ spese: [spesa(1, '2027-12-01', 1200)], entrate: [versa(1, 101, 300, '2026-05-01')] }).calcolaPianoRate(Y);
    assert.strictEqual(tot(p), 900);
    [[101, 100], [102, 400], [104, 400]].forEach(([id, q]) => assert.ok(Math.abs(di(p, id) - q) <= 0.03, id + ' ' + di(p, id)));
  });
  it('101: rata 1 pagata e spese aumentate: la differenza va sulle rate 2 e 3, la rata pagata non si tocca', async () => {
    const auto = (id, c, n, importo, data, previsionale) => versa(id, c, importo, data, { previsionale, pianoRataAuto: true, pianoAnno: Y, pianoRataN: n });
    const entrate = [];
    cond.forEach((c, i) => { entrate.push(auto(10 + i, c.id, 1, 100, '2027-01-02', false), auto(20 + i, c.id, 2, 100, '2027-05-01', true), auto(30 + i, c.id, 3, 100, '2027-09-01', true)); });
    const app = mk({ spese: [spesa(1, '2027-12-01', 1500)], entrate }, '2027-03-05T10:00:00'); // il preventivo era 900
    const p = app.calcolaPianoRate(Y);
    assert.deepStrictEqual(Array.from(p.rate.map((r) => r.n)), [2, 3]);
    assert.strictEqual(p.rate[0].data, '2027-05-01', 'resta la data già annunciata');
    assert.ok(Math.abs(p.rate[0].importoTotale - p.rate[1].importoTotale) <= 0.02);
    const dopo = await conferma(app);
    assert.strictEqual(somma(dopo), 1500);
    assert.strictEqual(somma(dopo.filter((e) => !e.previsionale)), 300);
    assert.deepStrictEqual(Array.from(previste(dopo).map((e) => e.id)).sort(), [20, 21, 22, 30, 31, 32], 'stessi record, aggiornati');
  });
  it('101: rata pagata solo da alcuni: chi non l\'ha pagata la tiene, e nessuno paga due volte', async () => {
    const auto = (id, c, n, importo, data, previsionale) => versa(id, c, importo, data, { previsionale, pianoRataAuto: true, pianoAnno: Y, pianoRataN: n });
    const app = mk({ spese: [spesa(1, '2027-12-01', 1500)], entrate: [auto(10, 101, 1, 100, '2027-01-02', false), auto(11, 102, 1, 100, '2027-01-02', true), auto(12, 104, 1, 100, '2027-01-02', true)] }, '2027-03-05T10:00:00');
    assert.ok(app.renderPianoRateBox(Y, true).includes('2 rate già chieste e non ancora incassate'));
    const dopo = await conferma(app);
    for (const c of cond) assert.ok(Math.abs(somma(dopo.filter((e) => e.condominoId === c.id)) - 500) <= 0.02, c.nome);
    assert.deepStrictEqual([11, 12].map((id) => { const e = dopo.find((x) => x.id === id); return [e.importo, e.data]; }), [['100', '2027-01-02'], ['100', '2027-01-02']]);
  });
  it('anno intero: pagando a turno e ricalcolando ogni mese, versato + previsto è sempre pari alle spese e nessuno supera la sua quota', async () => {
    let entrate = [], spese = ['03', '06', '09', '12'].map((m, i) => spesa(i + 1, `2027-${m}-20`, 300.01 + i * 100));
    for (let m = 1; m <= 11; m++) {
      const oggi = `2027-${String(m).padStart(2, '0')}-03`;
      spese = spese.map((s) => (s.data < oggi && !s.consuntivo ? { ...s, consuntivo: s.preventivo } : s));
      if (m === 5) spese = [...spese, spesa(50, '2027-11-10', 250)];
      const app = mk({ spese, entrate }, oggi + 'T10:00:00');
      if (app.calcolaPianoRate(Y).coperto === false) entrate = Array.from(await conferma(app));
      const totale = cent(spese.reduce((a, s) => a + parseFloat(s.preventivo), 0));
      assert.ok(Math.abs(somma(entrate) - totale) <= 0.15, oggi + ': ' + somma(entrate) + ' invece di ' + totale);
      for (const c of cond) { const x = somma(entrate.filter((e) => e.condominoId === c.id)); assert.ok(Math.abs(x - totale / 3) <= 0.15, `${oggi} ${c.nome}: ${x} invece di ${cent(totale / 3)}`); }
      // Ogni mese paga una persona diversa la sua prima rata scaduta.
      const chi = cond[m % 3].id;
      const sua = entrate.filter((e) => e.previsionale && e.condominoId === chi && e.data <= oggi).sort((a, b) => a.data.localeCompare(b.data))[0];
      if (sua) entrate = entrate.map((e) => (e.id === sua.id ? { ...e, previsionale: false, data: oggi } : e));
    }
  });
  it('116: a fine anno meno rate e mai una dopo il 31 dicembre', () => {
    for (const [now, n] of [['2027-12-27', 1], ['2027-12-10', 1], ['2027-11-20', 2], ['2027-10-20', 3]]) {
      const app = mk({ spese: [spesa(1, '2027-12-31', 1200)], entrate: [versa(1, 101, 700, '2027-01-05')] }, now + 'T10:00:00');
      const p = app.calcolaPianoRate(Y);
      assert.strictEqual(p.rate.length, n, now);
      assert.ok(p.rate.every((r) => r.data <= '2027-12-31'), now);
      assert.strictEqual(tot(p), 500, now);
    }
  });
  it('117 e 118: spese degli anni chiusi e versamenti a mano si segnalano con l\'importo, senza cambiare le rate', () => {
    const base = { spese: [spesa(1, '2027-12-01', 900)] };
    const app = mk({ spese: [...base.spese, spesa(2, '2026-11-10', 420)], entrate: [versa(7, 101, 150, '2027-06-01', { previsionale: true })] });
    const h = app.renderPianoRateBox(Y, true);
    assert.ok(h.includes('1 spesa di anni già chiusi ancora senza consuntivo: € 420,00') || /1 spesa di anni già chiusi ancora senza consuntivo: [^<]*420,00/.test(h), h.slice(0, 1500));
    assert.ok(/1 versamento previsto inserito a mano per il 2027: [^<]*150,00/.test(h));
    assert.strictEqual(tot(app.calcolaPianoRate(Y)), tot(mk(base).calcolaPianoRate(Y)));
    assert.ok(!/anni già chiusi|a mano per il/.test(mk(base).renderPianoRateBox(Y, true)));
  });
  it('121: la parte del lavoro deliberato va al venditore uscito, con la scheda archiviata o no; il resto solo segnalato', () => {
    const delibere = [{ id: 77, descrizioneSintetica: 'Tetto', dataApprovazione: '2027-02-01', stato: 'approvata', edificioId: 1 }];
    const spese = [spesa(1, '2027-12-01', 1200, { tipoSpesa: 'straordinaria', delibereRifId: 77 }), spesa(2, '2027-05-01', 300)];
    const esiti = [false, true].map((disabled) => {
      const condomini = [{ ...cond[0], dataUscita: '2027-06-01', disabled }, cond[1], cond[2], { id: 105, nome: 'Elia', edificioId: 1, dataIngresso: '2027-06-01' }];
      const p = mk({ condomini, spese, delibere }, '2027-07-05T10:00:00').calcolaPianoRate(Y);
      return [di(p, 101), di(p, 102), di(p, 104), di(p, 105), p.totNonAttribuito, p.nonAttribuitoDettaglio.map((x) => x.nome + ' ' + x.importo).join()];
    });
    // Chi è uscito aveva già pagato la prima rata: il piano gli chiede solo il resto.
    const pagata = versa(9, 101, 200, '2027-01-02', { pianoRataAuto: true, pianoAnno: Y, pianoRataN: 1 });
    const scaduta = versa(8, 102, 100, '2027-01-02', { previsionale: true, pianoRataAuto: true, pianoAnno: Y, pianoRataN: 1 });
    const oltre = versa(7, 101, 90, '2027-09-02', { previsionale: true, pianoRataAuto: true, pianoAnno: Y, pianoRataN: 1 });
    const p = mk({ condomini: [{ ...cond[0], dataUscita: '2027-06-01', disabled: true }, cond[1], cond[2]], spese: [spese[0]], delibere, entrate: [pagata, scaduta, oltre] }, '2027-07-05T10:00:00').calcolaPianoRate(Y);
    [[101, 200], [102, 300], [104, 400]].forEach(([id, q]) => assert.ok(Math.abs(di(p, id) - q) <= 0.03, id + ' ' + di(p, id)));
    assert.deepStrictEqual(Array.from(p.idTenute), [8], 'la rata con scadenza dopo l\'uscita si ricalcola');
    [400, 500, 500, 0, 100].forEach((q, i) => assert.ok(Math.abs(esiti[0][i] - q) <= 0.03, i + ': ' + esiti[0][i]));
    assert.strictEqual(esiti[0][5], 'Anna 100');
    assert.deepStrictEqual(esiti[1], esiti[0]);
  });
});

describe('UNIT — salvataggi e linea che cade (audit 2026-12-26)', () => {
  const caduta = () => Object.assign(new Error('giù'), { code: 'unavailable' });
  const app0 = () => { const app = loadApp(); app.setTimeout = (f, ms) => setTimeout(f, ms > 100 ? 1 : ms); return app; };
  it('conLinea(): riprova finché la linea torna, senza ripetere un salvataggio già arrivato', async () => {
    const app = app0();
    let giri = 0;
    assert.strictEqual(await app.conLinea(async () => { if (++giri < 3) throw caduta(); return 'fatto'; }), 'fatto');
    assert.strictEqual(giri, 3);
    giri = 0;
    await app.conLinea(async () => { giri++; throw caduta(); }, async () => true);
    assert.strictEqual(giri, 1, 'arrivato al primo tentativo: non va riscritto');
  });
  it('conLinea(): un rifiuto vero resta un rifiuto; uno falso (era già salvato) no', async () => {
    const app = app0();
    const no = async () => { throw Object.assign(new Error('no'), { code: 'permission-denied' }); };
    await assert.rejects(() => app.conLinea(no, async () => false), /no/);
    await app.conLinea(no, async () => true);
  });
  it('scritturaPresente(): riconosce la propria scrittura, non quella di un altro', () => {
    const app = app0();
    app._fb = { deleteField: () => 'TOGLI' };
    const mia = { titolo: 'A', nota: 'TOGLI', _updatedBy: 'u', _deleted: false };
    assert.strictEqual(app.scritturaPresente({ titolo: 'A', altro: 1, _updatedBy: 'u' }, mia), true);
    for (const cur of [null, { titolo: 'A', _updatedBy: 'x' }, { titolo: 'B', _updatedBy: 'u' }, { titolo: 'A', nota: 'c', _updatedBy: 'u' }, { titolo: 'A', _updatedBy: 'u', _deleted: true }]) assert.strictEqual(app.scritturaPresente(cur, mia), false, JSON.stringify(cur));
  });
  it('scriviImpostazione(): se un altro ha salvato in quell\'istante si ferma; senza linea lo dice in italiano', async () => {
    const app = app0();
    const scritte = [];
    const doc = (ms) => ({ exists: () => true, data: () => ({ aggiornatoIl: { toMillis: () => ms }, aggiornatoDa: 'altro' }) });
    const fb = (get) => ({ db: {}, doc: (_d, ...p) => ({ path: p.join('/') }), getDocFromServer: get, runTransaction: async (_d, f) => f({ get, set: (r, d) => scritte.push(d) }) });
    app._fb = fb(async () => doc(9));
    await assert.rejects(() => app.scriviImpostazione(1, 'email', { aggiornatoDa: 'u' }, 'v5'), /altra persona/);
    assert.strictEqual(scritte.length, 0);
    await app.scriviImpostazione(1, 'email', { aggiornatoDa: 'u' }, 'v9');
    assert.strictEqual(scritte.length, 1);
    app._fb = fb(async () => { throw caduta(); });
    await assert.rejects(() => app.scriviImpostazione(1, 'email', { aggiornatoDa: 'u' }, 'v9'), /connessione è caduta/);
    await assert.rejects(() => app.impostazioneCambiataAltrove(1, 'email', 'v9', 'Email', () => {}), /manca la connessione/);
  });
});

describe('UNIT — preventivo e nomi degli appartamenti (audit 2026-12-26)', () => {
  const o = (id, data, titolo, preventivo, consuntivo, extra = {}) => ({ id, data, titolo, categoria: 'pulizie', tipoSpesa: 'ordinaria', preventivo, consuntivo, split: [], edificioId: 1, ...extra });
  const mk = (spese, now = '2026-12-01T10:00:00', extra = {}) => {
    const app = loadApp({ now });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, page: 'preventivo', edifici: [{ id: 1, nome: 'E' }], fornitori: [], entrate: [], delibere: [], pendingFiles: [], spese,
      user: { id: 900, nome: 'Admin', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }], ...extra });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    return app;
  };
  const trimestri = ['02', '05', '08', '11'];
  const storico = trimestri.map((m, i) => o(i + 1, `2026-${m}-10`, 'Pulizie', '', '150'));
  const K = 'o|pulizie|*';
  const date = (l) => Array.from(l, (s) => s.data).join(' ');

  it('125: nel preventivo conta anche la spesa con il solo consuntivo, nel totale, nelle categorie e nell\'elenco', () => {
    const app = mk([o(1, '2027-02-01', 'Pulizie', '1000', ''), o(2, '2027-03-01', 'Pulizie', '', '700')], '2027-06-01T10:00:00');
    const d = app.datiRendiconto(2027, { preventivo: true });
    assert.deepStrictEqual([d.uscite, d.categorie[0].preventivo, d.registroSpese[1].preventivo], [1700, 1700, 700]);
    assert.strictEqual(app.datiRendiconto(2027).uscite, 700, 'il rendiconto non cambia');
  });
  it('126: la spesa tolta dopo la conferma si mostra e torna solo a richiesta; quella spostata di data non manca', () => {
    const app = mk(storico), b = app.bozzaPrevVuota(2027);
    const create = app.numeraSpesePreventivo(2027, app.componiPreventivo(2027, b).spese, new Set());
    assert.strictEqual(create.length, 4);
    app.__set('state', { ...app.__get('state'), spese: [...storico, ...create.filter((_, i) => i !== 2).map((s, i) => i === 0 ? { ...s, data: '2027-03-20' } : s)] });
    let c = app.componiPreventivo(2027, b), r = c.righe[0];
    assert.deepStrictEqual([date(r.mancano), r.completa, c.spese.length, c.totale], ['2027-08-10', true, 0, 450]);
    assert.ok(/Manca una spesa prevista/.test(app.tabellaPreventivo('ordinaria', c)));
    app.scegliVoce(b, K, { ricrea: true }); c = app.componiPreventivo(2027, b);
    assert.deepStrictEqual([date(c.spese), c.spese[0].preventivo, c.totale], ['2027-08-10', '150', 600]);
  });
  it('126: una voce già confermata per intero non segnala nulla', () => {
    const app = mk(storico), b = app.bozzaPrevVuota(2027);
    app.__set('state', { ...app.__get('state'), spese: [...storico, ...app.numeraSpesePreventivo(2027, app.componiPreventivo(2027, b).spese, new Set())] });
    assert.strictEqual(app.componiPreventivo(2027, b).righe[0].mancano.length, 0);
  });
  it('127: ad anno iniziato la conferma dice quante spese hanno una data passata', async () => {
    const app = mk(storico, '2027-06-30T10:00:00'), domande = [];
    app._fb = app.window._fb = { db: {}, collection: () => 0, where: () => 0, query: () => 0, getDocsFromServer: async () => ({ docs: [] }) };
    app.chiedi = async (t) => { domande.push(t); return false; };
    const c = app.componiPreventivo(2027, app.bozzaPrevVuota(2027));
    await app.confermaPreventivo(async () => c);
    assert.ok(/2 spese hanno una data già passata \(10\/02\/2027, 10\/05\/2027\)[^\n]*300,00/.test(domande[0]), domande[0]);
  });
  it('200: cifra più bassa di quanto già in Spese, o a zero: la riga lo dice', () => {
    const app = mk([...storico, o(9, '2027-02-10', 'Pulizie', '150', '')]), b = app.bozzaPrevVuota(2027);
    app.scegliVoce(b, K, { importo: 100 });
    assert.ok(app.componiPreventivo(2027, b).righe[0].avvisi.some((a) => /Hai scritto [^,]*100,00/.test(a)));
    const z = mk(storico), bz = z.bozzaPrevVuota(2027);
    z.scegliVoce(bz, K, { importo: 0 });
    assert.ok(z.componiPreventivo(2027, bz).righe[0].avvisi.some((a) => /a zero/.test(a)));
  });
  it('156: con solo l\'ultima spesa già inserita il resto va sui mesi vuoti, non tutto alla fine', () => {
    const app = mk([...storico, o(9, '2027-11-10', 'Pulizie', '150', '')]);
    const s = app.componiPreventivo(2027, app.bozzaPrevVuota(2027)).spese;
    assert.deepStrictEqual([date(s), s.map((x) => x.preventivo).join()], ['2027-02-10 2027-05-10 2027-08-10', '150,150,150']);
  });
  it('194: cambio di condominio con la bozza modificata: senza conferma si resta', async () => {
    const app = mk(storico); app.render = () => {}; app.save = () => {};
    app.lasciareBozzaPrev = async () => false;
    await app.cambiaEdificio(2, true);
    assert.strictEqual(app.__get('state').edificioAttivo, 1);
    app.lasciareBozzaPrev = async () => true;
    await app.cambiaEdificio(2, true);
    assert.strictEqual(app.__get('state').edificioAttivo, 2);
  });
  it('158: "Applica i millesimi" comprende gli anni successivi, non quelli passati', () => {
    const app = mk([o(1, '2025-05-01', 'P', '10', ''), o(2, '2026-12-05', 'P', '10', ''), o(3, '2027-05-01', 'P', '10', ''), o(4, '2027-06-01', 'P', '10', '10')]);
    assert.strictEqual(Array.from(app.speseDaRipartireMillesimi(), (s) => s.id).join(), '2,3');
  });

  // Server finto con le due impostazioni: percorso → contenuto.
  const conServer = (dati, condomini) => {
    const app = mk([], undefined, { condomini });
    const server = { 'buildings/1/impostazioni/millesimi': dati.millesimi, 'buildings/1/impostazioni/affitti': dati.affitti };
    app._fb = app.window._fb = conTransazione({ db: {}, auth: { currentUser: { uid: 'u' } }, serverTimestamp: () => 'ORA', doc: (_d, ...p) => ({ path: p.join('/') }),
      getDoc: async (ref) => { if (server.guasto) throw new Error('offline'); const v = server[ref.path]; return { exists: () => !!v, data: () => JSON.parse(JSON.stringify(v)) }; },
      setDoc: async (ref, d) => { server[ref.path] = JSON.parse(JSON.stringify(d)); } });
    app.salvati = null; app.save = async (k, v) => { app.salvati = v; return true; };
    app.domande = []; app.risposta = true; app.chiedi = async (t) => { app.domande.push(t); return app.risposta; };
    app.scrivi = (apt) => { const c = { 'm-nome': 'Anna', 'm-apt': apt, 'm-email': '', 'm-ruolo': 'lettura', 'm-edificio': '1', 'm-tel': '', 'm-username': '', 'm-ingresso': '' };
      app.document.getElementById = (id) => (id in c ? { value: c[id] } : null); return app.salvaSchedaCondomino({ data: { id: 101 } }); };
    return { app, server, mill: () => server['buildings/1/impostazioni/millesimi'].tabelle[0].valori };
  };
  const MILL = () => ({ attivo: true, dal: '2026-01-01', categorie: {}, tabelle: [{ id: 'g', nome: 'Generale', valori: { 'int. 1': 500, 'int. 2': 500 } }] });
  const CASA = () => [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 99, nome: 'Aldo', appartamento: 'int. 1', edificioId: 1, disabled: true, dataUscita: '2026-03-01' }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }];

  it('130: "Int. 1" diventa "Interno 1": millesimi, affitto e schede archiviate seguono il nome, dopo conferma', async () => {
    const t = conServer({ millesimi: MILL(), affitti: { appartamenti: { 'int. 1': true } } }, CASA());
    t.app.risposta = false;
    await t.app.scrivi('Interno 1');
    assert.ok(t.app.salvati === null && /Generale 500[\s\S]*affitto[\s\S]*Aldo \(archiviato\)/.test(t.app.domande[0]), t.app.domande[0]);
    assert.deepStrictEqual(t.mill(), { 'int. 1': 500, 'int. 2': 500 });
    t.app.risposta = true;
    await t.app.scrivi('Interno 1');
    assert.deepStrictEqual(t.mill(), { 'int. 2': 500, 'interno 1': 500 });
    assert.deepStrictEqual(t.server['buildings/1/impostazioni/affitti'].appartamenti, { 'interno 1': true });
    assert.deepStrictEqual(Array.from(t.app.salvati, (c) => c.appartamento), ['Interno 1', 'Interno 1', 'Int. 2']);
  });
  it('130: se il salvataggio delle schede fallisce il nome vecchio conserva i millesimi; senza linea non si salva', async () => {
    const t = conServer({ millesimi: MILL() }, CASA());
    t.app.save = async () => false;
    await t.app.scrivi('Interno 1');
    assert.strictEqual(t.mill()['int. 1'], 500);
    const g = conServer({ millesimi: MILL() }, CASA());
    g.server.guasto = true;
    await g.app.scrivi('Interno 1');
    assert.ok(g.app.salvati === null && /Non salvato/.test(g.app.__alerts.join()));
  });
  it('130: trasferimento in un appartamento che esiste, o niente di collegato: nessuna domanda', async () => {
    const t = conServer({ millesimi: MILL() }, CASA());
    await t.app.scrivi('Int. 2');
    assert.ok(t.app.domande.length === 0 && t.mill()['int. 1'] === 500 && t.app.salvati[0].appartamento === 'Int. 2');
    const v = conServer({}, [CASA()[0], CASA()[2]]);
    await v.app.scrivi('Interno 1');
    assert.ok(v.app.domande.length === 0 && v.app.salvati[0].appartamento === 'Interno 1');
  });
});

describe('UNIT — vendite e delibere corrette dopo (audit 2026-12-26)', () => {
  const Y = 2027;
  const sp = (id, data, extra = {}) => ({ id, data, titolo: 'S' + id, categoria: 'altro', preventivo: '1000', consuntivo: '', edificioId: 1, split: [{ id: 101, perc: 50 }, { id: 102, perc: 50 }], ...extra });
  const mk = (extra = {}, now = '2027-06-20T10:00:00') => {
    const app = loadApp({ now });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], pendingFiles: [], fornitori: [], entrate: [], delibere: [], spese: [],
      user: { id: 900, nome: 'Admin', isAdmin: true, canEdit: true, edificioId: 1 }, ...extra });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    app.salvati = []; app.save = async (k) => { app.salvati.push(k); return true; };
    app.domande = []; app.risposta = true; app.chiedi = async (t) => { app.domande.push(t); return app.risposta; };
    return app;
  };
  const perc = (app, id, chi) => app.__get('state').spese.find((s) => s.id === id).split.find((x) => x.id === chi)?.perc || 0;
  const campi = (app, v) => { const c = { 'm-nome': 'Anna', 'm-apt': 'Int. 1', 'm-email': '', 'm-ruolo': 'lettura', 'm-edificio': '1', 'm-tel': '', 'm-username': '', ...v };
    app.document.getElementById = (id) => (id in c ? { value: c[id] } : null); };
  const vendita = (data, disabled = true) => [
    { id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1, dataUscita: data, disabled, disabledNote: 'Subentro: Carlo dal ' + data.split('-').reverse().join('/') },
    { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 },
    { id: 105, nome: 'Carlo', appartamento: 'Int. 1', edificioId: 1, dataIngresso: data }];
  const diCarlo = [{ id: 105, perc: 50 }, { id: 102, perc: 50 }];

  it('104: il rogito slitta dal 1° aprile al 1° giugno: le due schede e le quote in mezzo tornano ad Anna, dopo conferma', async () => {
    const app = mk({ condomini: vendita('2027-04-01'), spese: [sp(1, '2027-03-10'), sp(2, '2027-04-10', { split: diCarlo, consuntivo: '1000' }), sp(3, '2027-05-31', { split: diCarlo }), sp(4, '2027-06-01', { split: diCarlo })] });
    campi(app, { 'm-uscita': '2027-06-01', 'm-ingresso': '' });
    app.risposta = false;
    await app.salvaSchedaCondomino({ data: { id: 101 } });
    assert.strictEqual(app.salvati.length, 0);
    assert.ok(/da Carlo a Anna le quote di queste 2 spese[\s\S]*Totale: [^\n]*1000,00/.test(app.domande[0]), app.domande[0]);
    app.risposta = true;
    await app.salvaSchedaCondomino({ data: { id: 101 } });
    const c = app.__get('state').condomini;
    assert.strictEqual(c.find((x) => x.id === 105).dataIngresso, '2027-06-01');
    assert.ok(c.find((x) => x.id === 101).dataUscita === '2027-06-01' && /Subentro: Carlo dal 01\/06\/2027/.test(c.find((x) => x.id === 101).disabledNote));
    assert.deepStrictEqual([1, 2, 3, 4].map((id) => [perc(app, id, 101), perc(app, id, 105)]), [[50, 0], [50, 0], [50, 0], [0, 50]]);
    assert.deepStrictEqual([...app.salvati], ['cm_condomini', 'cm_spese'].map(String));
  });
  it('104: data anticipata dalla scheda di chi entra: le quote passano a Carlo; con una data futura Anna torna attiva', async () => {
    const app = mk({ condomini: vendita('2027-06-01'), spese: [sp(1, '2027-04-10'), sp(2, '2027-02-10')] });
    campi(app, { 'm-nome': 'Carlo', 'm-ingresso': '2027-04-01', 'm-uscita': '' });
    await app.salvaSchedaCondomino({ data: { id: 105 } });
    assert.deepStrictEqual([perc(app, 1, 105), perc(app, 1, 101), perc(app, 2, 101)], [50, 0, 50]);
    const b = mk({ condomini: vendita('2027-06-01') });
    campi(b, { 'm-uscita': '2027-09-01', 'm-ingresso': '' });
    await b.salvaSchedaCondomino({ data: { id: 101 } });
    assert.strictEqual(b.__get('state').condomini.find((x) => x.id === 101).disabled, false);
  });
  it('104: modifiche senza cambio di data, o senza un subentro riconoscibile, non chiedono nulla', async () => {
    const app = mk({ condomini: vendita('2027-06-01') });
    campi(app, { 'm-uscita': '2027-06-01', 'm-ingresso': '' });
    await app.salvaSchedaCondomino({ data: { id: 101 } });
    campi(app, { 'm-nome': 'Bruno', 'm-apt': 'Int. 2', 'm-ingresso': '2020-01-01' });
    await app.salvaSchedaCondomino({ data: { id: 102 } });
    assert.strictEqual(app.domande.length, 0);
  });
  it('122: la vendita salta: Anna resta, Carlo si toglie e le quote tornano; con un versamento o a data arrivata no', async () => {
    const dati = () => ({ condomini: vendita('2027-09-01', false), spese: [sp(1, '2027-10-01', { split: [{ id: 101, perc: 0 }, { id: 102, perc: 50 }, { id: 105, perc: 50 }] })],
      entrate: [{ id: 9, condominoId: 105, importo: '10', data: '2027-10-01', previsionale: true, pianoRataAuto: true, edificioId: 1 }] });
    const app = mk(dati());
    await app.annullaSubentro(105);
    const st = app.__get('state');
    assert.deepStrictEqual(Array.from(st.condomini, (c) => c.id), [101, 102]);
    assert.ok(!st.condomini[0].dataUscita && !st.condomini[0].disabledNote);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st.spese[0].split)), [{ id: 101, perc: 50 }, { id: 102, perc: 50 }]);
    assert.strictEqual(st.entrate.length, 0);
    assert.deepStrictEqual([...app.salvati], ['cm_spese', 'cm_entrate', 'cm_condomini']);
    const v = mk({ ...dati(), entrate: [{ id: 9, condominoId: 105, importo: '10', data: '2027-06-01', edificioId: 1 }] });
    await v.annullaSubentro(105);
    assert.ok(v.salvati.length === 0 && /già un versamento/.test(v.__alerts.join()));
    const tardi = mk(dati(), '2027-09-02T10:00:00');
    await tardi.annullaSubentro(105);
    assert.strictEqual(tardi.salvati.length, 0);
    const editor = mk({ ...dati(), user: { id: 2, canEdit: true, edificioId: 1 } });
    await editor.annullaSubentro(105);
    assert.strictEqual(editor.salvati.length, 0);
  });
  it('123: cambiare o eliminare una delibera elenca le spese collegate; senza spese nessuna domanda in più', () => {
    const d = { id: 77, descrizioneSintetica: 'Tetto', dataApprovazione: '2027-02-10', stato: 'approvata', edificioId: 1 };
    const app = mk({ delibere: [d], spese: [sp(1, '2027-08-01', { tipoSpesa: 'straordinaria', delibereRifId: 77 }), sp(2, '2027-08-01')] });
    const t = app.avvisoSpeseDelibera(d, '2027-07-10');
    assert.ok(/Una spesa è collegata/.test(t) && /S1/.test(t) && !/S2/.test(t) && /dal 10\/02\/2027 al 10\/07\/2027/.test(t), t);
    assert.ok(/nel giorno della spesa/.test(app.avvisoSpeseDelibera(d, null)));
    assert.strictEqual(app.avvisoSpeseDelibera({ ...d, id: 78 }, null), '');
  });
});

// Pagina "Registro modifiche" dell'amministratore (js/sezioni/registro.js). Dati inventati.
describe('UNIT — registro modifiche dell\'amministratore', () => {
  const COND = [{ id: 101, nome: 'Anna', uid: 'u-anna', edificioId: 1, isAdmin: true }, { id: 102, nome: 'Bruno <b>', uid: 'u-bruno', edificioId: 1 }];
  const mk = (user = { id: 101, uid: 'u-anna', nome: 'Anna', isAdmin: true, canEdit: true, edificioId: 1 }, extra = {}) => {
    const app = loadApp({ now: '2027-01-12T10:00:00' });
    app.__set('state', { ...app.__get('state'), page: 'registro', edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], user, condomini: COND, spese: [], fornitori: [], delibere: [],
      entrate: [{ id: 7, condominoId: 102, edificioId: 1 }], ...extra });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    return app;
  };
  const ts = (n) => ({ toDate: () => new Date(2027, 0, 1, 0, n) });
  const ev = (n, extra = {}) => ({ type: 'record.updated', buildingId: '1', collection: 'expenses', recordId: '1', titolo: 'Voce ' + n, actorUid: 'u-anna', changes: { titolo: { from: 'a', to: 'b' } }, at: ts(n), ...extra });
  // Server finto: rispetta condominio, periodo, cursore e limite.
  const server = (app, tutte, opz = {}) => {
    const richieste = [];
    app.window._fb = { db: {}, collection: () => ({}), where: (c, o, v) => ({ w: [c, o, v] }), orderBy: () => ({}), startAfter: (d) => ({ dopo: d }), limit: (n) => ({ n }),
      query: (_c, ...v) => v,
      getDocs: async (v) => {
        richieste.push(v);
        if (opz.errore) throw opz.errore;
        if (opz.attesa) await opz.attesa;
        let l = tutte.slice().sort((a, b) => b.at.toDate() - a.at.toDate());
        for (const x of v.filter((y) => y.w)) {
          const [c, o, val] = x.w;
          l = l.filter((e) => c === 'buildingId' ? e.buildingId === val : o === '>=' ? e.at.toDate() >= val : e.at.toDate() < val);
        }
        const cur = v.find((y) => y.dopo);
        if (cur) l = l.slice(l.indexOf(cur.dopo.e) + 1);
        return { docs: l.slice(0, v.find((y) => y.n).n).map((e) => ({ e, data: () => e })) };
      } };
    return richieste;
  };
  const righe = (h) => (h.match(/<li>/g) || []).length;

  it('frasi leggibili: spesa, quote persona per persona, versamento, nomina', () => {
    const app = mk();
    const e = ev(1, { titolo: 'Pulizia', changes: { preventivo: { from: '400', to: '450.5' }, data: { from: '2027-01-01', to: '2027-02-01' }, color: { from: 'x', to: 'y' },
      split: { from: [{ id: 101, perc: 50 }, { id: 102, perc: 30 }], to: [{ id: 101, perc: 50 }, { id: 102, perc: 25.5 }] } } });
    assert.strictEqual(app.regFrase(e), 'ha modificato la spesa «Pulizia»');
    assert.deepStrictEqual(Array.from(app.regDettagli(e), (r) => `${r.campo}: ${r.da} → ${r.a}`), ['Preventivo: € 400,00 → € 450,50', 'Data: 01/01/2027 → 01/02/2027', 'Quota di Bruno <b>: 30% → 25,5%']);
    const v = ev(2, { type: 'record.deleted', collection: 'payments', recordId: '99', titolo: 'Rata 1', changes: {}, riepilogo: { importo: '200', data: '2027-01-10', condominoId: 102 } });
    assert.strictEqual(app.regFrase(v), 'ha cancellato il versamento «Rata 1» di Bruno <b>');
    assert.deepStrictEqual(Array.from(app.regDettagli(v), (r) => r.campo + ' ' + r.testo), ['Data 10/01/2027', 'Importo € 200,00']);
    assert.strictEqual(app.regFrase(ev(3, { collection: 'payments', recordId: '7', titolo: null })), 'ha modificato il versamento di Bruno <b>'); // voce vecchia, senza riepilogo
    assert.ok(app.regFrase({ type: 'role.nominated', titolo: 'Bruno', role: 'adminEdificio', previousRole: 'member' }).includes('Bruno: amministratore del condominio (prima: in sola lettura)'));
  });
  it('voce vecchia con le quote tagliate: lo dice, senza inventare', () => {
    const r = mk().regDettagli(ev(1, { changes: { split: { from: '[{"id":101,"pe…', to: [{ id: 101, perc: 10 }] } } }));
    assert.ok(r.length === 1 && /non è stato conservato/.test(r[0].testo));
  });
  it('autore: Super Admin, sistema e sconosciuti non prendono mai il nome di un altro', () => {
    const app = mk();
    app.__set('SUPER_ADMIN_UID', 'u-super');
    assert.deepStrictEqual(['u-bruno', 'u-super', 'sistema', 'permessiUsciti', null, 'abcdefghi'].map((u) => app.regChi(u)),
      ['Bruno <b>', 'Gestore del servizio', 'Sistema (automatico)', 'Sistema (automatico)', 'Autore non registrato', 'Utente non più in elenco (abcdef…)']);
  });
  it('gestore del servizio segnato dal server, cancellazione tecnica, scheda del condominio e configurazione', () => {
    const app = mk();
    assert.strictEqual(app.regAutore(ev(1, { actorUid: 'u-ignoto', gestore: true })), 'Gestore del servizio');
    assert.strictEqual(app.regAutore(ev(1, { type: 'record.purged', actorUid: null })), 'Fuori dall\'app (intervento tecnico)');
    assert.strictEqual(app.regAutore(ev(1)), 'Anna');
    assert.strictEqual(app.regFrase(ev(1, { collection: 'buildings', titolo: 'E' })), 'ha modificato la scheda del condominio «E»');
    assert.strictEqual(app.regFrase(ev(1, { collection: 'appdata', recordId: 'cm_categorie', titolo: null })), 'ha modificato la configurazione «Categorie di spesa»');
    app.renderRegistro(); // imposta la chiave
    Object.assign(app.__get('_reg'), { voci: [ev(1, { actorUid: 'u-ignoto', gestore: true })], finito: true });
    const h = app.renderRegistro();
    assert.ok(h.includes('<strong>Gestore del servizio</strong>') && h.includes('<option value="u-ignoto" >Gestore del servizio</option>') && !h.includes('non più in elenco'));
  });
  it('valori lunghi: si vede il punto che cambia; tabelle millesimali riga per riga', () => {
    const app = mk();
    const lungo = 'parola '.repeat(40);
    const riga = (changes, extra) => Array.from(app.regDettagli(ev(1, { changes, ...extra })), (r) => r.testo != null ? r.campo + ': ' + r.testo : r.campo + ': ' + r.da + ' → ' + r.a);
    const [r] = riga({ note: { from: lungo + 'vecchio', to: lungo + 'nuovo' } });
    assert.ok(r.includes('vecchio → ') && r.endsWith('nuovo'), r);
    const tab = (v, altre = []) => [{ id: 'generale', nome: 'Generale', valori: { 'int. 1': 500, 'int. 2': v } }, ...altre];
    assert.deepStrictEqual(riga({ tabelle: { from: tab(400), to: tab(410, [{ id: 't2', nome: 'Scale', valori: {} }]) } }, { collection: 'impostazioni', recordId: 'millesimi' }),
      ['Tabelle › Generale › int. 2: 400 → 410', 'Tabelle › Scale: aggiunta']);
    assert.deepStrictEqual(riga({ allegati: { from: [], to: [{ id: 1, nome: 'b.pdf' }], parziale: true } }), ['Allegati (solo ciò che cambia): nessuno → b.pdf']);
  });
  it('i testi sono protetti: niente HTML dai dati', () => {
    const app = mk();
    const h = app.registroDettagliHtml(ev(1, { changes: { '<img src=x>': { from: '<script>', to: '"><img onerror=1>' } } }));
    assert.ok(!/<img|<script/.test(h) && h.includes('&lt;script&gt;'));
  });
  it('chi non è amministratore non vede né la pagina né la voce di menu, e non parte nessuna richiesta', async () => {
    for (const user of [{ id: 102, uid: 'u-bruno', canEdit: true, edificioId: 1 }, { id: 102, uid: 'u-bruno', edificioId: 1 }]) {
      const app = mk(user);
      const r = server(app, [ev(1)]);
      assert.ok(app.renderPage().includes('Accesso non consentito'));
      assert.ok(!app.renderApp().includes('data-page="registro"'));
      app.bindAzioniRegistro(); await app.regCarica();
      assert.strictEqual(r.length, 0);
    }
    assert.ok(mk().renderApp().includes('data-page="registro"'));
  });
  it('chiede solo il condominio attivo, mostra 50 voci e poi le altre senza doppioni', async () => {
    const app = mk();
    const r = server(app, [...Array.from({ length: 230 }, (_, i) => ev(i)), ev(500, { buildingId: '2', titolo: 'ALTRUI' })]);
    app.renderRegistro();
    await app.regCarica();
    assert.deepStrictEqual(Array.from(r[0][0].w), ['buildingId', '==', '1']);
    let h = app.renderRegistro();
    assert.ok(righe(h) === 50 && h.includes('Voce 229') && !h.includes('ALTRUI') && h.includes('Mostra altre'));
    const el = { 'reg-altre': {} };
    app.document.getElementById = (id) => el[id] || null;
    app.bindAzioniRegistro();
    for (let i = 0; i < 4; i++) { el['reg-altre'].onclick(); await new Promise((ok) => setTimeout(ok, 5)); }
    h = app.renderRegistro();
    assert.strictEqual(righe(h), 230);
    assert.strictEqual(new Set(h.match(/Voce \d+/g)).size, 230);
    assert.ok(!h.includes('id="reg-altre"'));
  });
  it('filtro raro: al massimo 1000 voci per tocco, poi "Cerca più indietro" prosegue', async () => {
    const app = mk();
    const r = server(app, [ev(0, { collection: 'minutes', titolo: 'Verbale raro' }), ...Array.from({ length: 1300 }, (_, i) => ev(i + 1))]);
    app.renderRegistro();
    app.__get('_reg').tipo = 'minutes';
    await app.regCarica();
    assert.strictEqual(r.length, 5);
    assert.ok(app.renderRegistro().includes('Cerca più indietro'));
    await app.regCarica();
    const h = app.renderRegistro();
    assert.ok(righe(h) === 1 && h.includes('Verbale raro') && !h.includes('id="reg-altre"'));
  });
  it('periodo: il giorno "Al" è compreso', async () => {
    const app = mk();
    server(app, [ev(1), ev(60 * 24 + 5), ev(60 * 48 + 5)]); // 1, 2 e 3 gennaio
    app.renderRegistro();
    Object.assign(app.__get('_reg'), { dal: '2027-01-02', al: '2027-01-02' });
    await app.regCarica();
    assert.deepStrictEqual(Array.from(app.__get('_reg').voci, (e) => e.titolo), ['Voce ' + (60 * 24 + 5)]);
  });
  it('cambio di condominio o di persona: si riparte da zero e una risposta in ritardo non entra', async () => {
    const app = mk();
    let via; const attesa = new Promise((ok) => { via = ok; });
    server(app, [ev(1)], { attesa });
    app.renderRegistro();
    const p = app.regCarica();
    app.setState({ edificioAttivo: 2 });
    app.renderRegistro();
    via(); await p;
    assert.strictEqual(app.__get('_reg').voci.length, 0);
  });
  it('errore: messaggio, "Riprova" e nessun ciclo di richieste', async () => {
    const app = mk();
    const r = server(app, [], { errore: Object.assign(new Error('x'), { code: 'permission-denied' }) });
    app.renderRegistro();
    await app.regCarica();
    app.bindAzioniRegistro(); app.bindAzioniRegistro();
    assert.strictEqual(r.length, 1);
    const h = app.renderRegistro();
    assert.ok(h.includes('esci e rientra') && h.includes('Riprova') && !h.includes('Nessuna modifica registrata'));
  });
});

describe('UNIT — scadenze del condominio', () => {
  const mk = (scadenze = [], user = { id: 102, nome: 'Bruno', isAdmin: true, edificioId: 1 }) => {
    const app = loadApp({ now: '2027-01-10T09:00:00' });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], page: 'vita', vitaTab: 'scadenze', user, scadenze, pendingFiles: [],
      fornitori: [{ id: 5, nome: 'Assicura <b>', edificioId: 1 }],
      condomini: [{ id: 102, nome: 'Bruno', isAdmin: true, email: 'b@qa.test', edificioId: 1 }, { id: 103, nome: 'Marta', email: 'm@qa.test', edificioId: 1 }] });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    app.salvati = [];
    app.save = (k, v) => { app.salvati.push(k); return Promise.resolve(true); };
    return app;
  };
  const s = (id, data, extra = {}) => ({ id, titolo: 'Voce ' + id, data, tipo: 'altro', ripetiMesi: 0, edificioId: 1, ...extra });
  // Finta pagina con i soli campi indicati.
  const campi = (app, valori) => { const el = {}; app.document.getElementById = (id) => el[id] || null;
    for (const [k, v] of Object.entries(valori)) el[k] = { style: {}, dataset: {}, ...v }; return el; };

  it('prossima data: fine mese, anno bisestile, ritardi lunghi e valori non validi', () => {
    const app = mk();
    assert.strictEqual(app.prossimaScadenza('2027-01-31', 1, '2027-01-31'), '2027-02-28');
    assert.strictEqual(app.prossimaScadenza('2027-01-31', 1, '2027-02-28'), '2027-03-31');
    assert.strictEqual(app.prossimaScadenza('2028-02-29', 12, '2028-03-01'), '2029-02-28');
    assert.strictEqual(app.prossimaScadenza('2020-12-15', 6, '2027-01-10'), '2027-06-15');
    assert.strictEqual(app.prossimaScadenza('2027-03-31', 12, '2027-01-10'), '2028-03-31', 'fatta in anticipo: mai la stessa data');
    assert.strictEqual(app.prossimaScadenza('2027-02-30', 12), '');
    assert.strictEqual(app.prossimaScadenza('2027-01-31', 0), '');
  });
  it('giorni mancanti: esatti anche attraverso il cambio dell\'ora', () => {
    const app = mk();
    assert.strictEqual(app.giorniAllaScadenza('2027-03-29', '2027-03-27'), 2);
    assert.strictEqual(app.giorniAllaScadenza('2027-11-01', '2027-10-30'), 2);
    assert.strictEqual(app.giorniAllaScadenza('non valida'), null);
  });
  it('elenco: dalla più vicina, scadute in rosso, concluse a parte, testo sempre protetto', () => {
    const app = mk([s(1, '2027-06-01'), s(2, '2027-01-08', { titolo: '<img src=x>', fornitoreId: 5 }), s(3, '2026-05-01', { chiusa: true }), s(4, '2027-01-10'), s(9, '2027-01-11', { edificioId: 2 })]);
    const h = app.renderScadenzeTab();
    assert.ok(h.indexOf('data-scadenza="2"') < h.indexOf('data-scadenza="4"') && h.indexOf('data-scadenza="4"') < h.indexOf('data-scadenza="1"'));
    assert.ok(h.includes('Scaduta da 2 giorni') && h.includes('Scade oggi') && h.includes('Scadenze concluse (1)'));
    assert.ok(!h.includes('data-scadenza="9"'), 'altro condominio');
    assert.ok(!h.includes('<img src=x>') && h.includes('Assicura &lt;b&gt;'));
  });
  it('chi non amministra vede le scadenze ma nessun pulsante per cambiarle', () => {
    const app = mk([s(1, '2027-06-01'), s(3, '2026-05-01', { chiusa: true })], { id: 103, nome: 'Marta', canEdit: true, edificioId: 1 });
    const h = app.renderScadenzeTab();
    assert.ok(h.includes('Voce 1'));
    assert.ok(!/btn-nuova-scadenza|data-(edit|del|fatta|riapri)-scadenza/.test(h));
  });
  it('la scheda dice chi riceve i promemoria e avvisa se non li riceve nessuno', () => {
    const app = mk();
    assert.ok(app.renderModalScadenza(null).includes('La riceve: Bruno.'));
    app.__get('state').condomini[0].emailNotifiche = false;
    assert.ok(app.renderModalScadenza(null).includes('non la riceverebbe nessuno'));
  });
  it('"Fatta": chi si ripete passa alla data dopo e resta aperta, chi non si ripete si conclude; lo storico cresce', () => {
    const prova = (rec, extra) => {
      const app = mk([rec]);
      const el = campi(app, { 'btn-conferma-fatta': { dataset: { id: '1' } }, 'sf-data': { value: '2027-01-09' }, 'sf-nota': { value: 'ok' }, 'sf-err': {}, ...extra });
      app.bindSchedaScadenze();
      el['btn-conferma-fatta'].onclick();
      return { r: app.__get('state').scadenze[0], el, app };
    };
    const a = prova(s(1, '2027-01-08', { ripetiMesi: 12, storicoAggiornamenti: [{ data: '2026-01-08', autore: 'X', nota: 'Fatta' }] }), { 'sf-prossima': { value: '2028-01-08' } });
    assert.strictEqual(a.r.data, '2028-01-08'); assert.strictEqual(a.r.chiusa, false);
    assert.strictEqual(a.r.storicoAggiornamenti.length, 2);
    assert.strictEqual(a.r.storicoAggiornamenti[1].nota, 'Fatta (scadenza del 08/01/2027): ok');
    assert.strictEqual(a.r.storicoAggiornamenti[1].autore, 'Bruno');
    const b = prova(s(1, '2027-01-08'), {});
    assert.strictEqual(b.r.chiusa, true); assert.strictEqual(b.r.data, '2027-01-08');
    const c = prova(s(1, '2027-01-08', { ripetiMesi: 12 }), { 'sf-prossima': { value: '2027-01-08' } });
    assert.strictEqual(c.app.salvati.length, 0, 'data non successiva: non si salva');
    assert.match(c.el['sf-err'].textContent, /dopo quella del 08\/01\/2027/);
    const d = prova(s(1, '2027-01-08'), { 'sf-data': { value: '2027-01-11' } });
    assert.strictEqual(d.app.salvati.length, 0, 'fatta nel futuro: non si salva');
  });
  it('la modifica conserva storico e allegati; senza titolo o data non si salva', () => {
    const app = mk([s(1, '2027-06-01', { storicoAggiornamenti: [{ nota: 'x' }], allegati: [{ id: 7 }] })]);
    const el = campi(app, { 'btn-save-scadenza': { dataset: { id: '1' } }, 'sc-titolo': { value: '' }, 'sc-data': { value: '2027-07-01' }, 'sc-tipo': { value: 'contratto' },
      'sc-ripeti': { value: '6' }, 'sc-fornitore': { value: '5' }, 'sc-note': { value: '' }, 'sc-promemoria': { checked: false }, 'sc-err': {} });
    app.bindSchedaScadenze();
    el['btn-save-scadenza'].onclick();
    assert.strictEqual(app.salvati.length, 0);
    el['sc-titolo'].value = 'Nuovo';
    el['btn-save-scadenza'].onclick();
    const r = app.__get('state').scadenze[0];
    assert.deepStrictEqual([r.titolo, r.data, r.ripetiMesi, r.fornitoreId, r.promemoria, r.storicoAggiornamenti.length, r.allegati.length], ['Nuovo', '2027-07-01', 6, 5, false, 1, 1]);
  });
});

describe('UNIT — archivio documenti', () => {
  const ADMIN = { id: 102, nome: 'Bruno', isAdmin: true, edificioId: 1 }, MARTA = { id: 103, nome: 'Marta', canEdit: true, edificioId: 1 };
  const f = (id) => ({ id, nome: 'f' + id + '.pdf', mime: 'application/pdf', size: 10, storagePath: 'buildings/1/documenti/' + id });
  const d = (id, extra = {}) => ({ id, titolo: 'Doc ' + id, categoria: 'contratti', data: '2026-03-01', validoFino: '', riservato: true, edificioId: 1, allegati: [f(id * 10)], ...extra });
  // Finto server: `passi` registra l'ordine di file e scheda; `guasti` fa fallire un passo.
  const mk = (documenti = [], user = ADMIN, { salva = true, guasti = {}, server } = {}) => {
    const app = loadApp({ now: '2027-01-10T09:00:00' });
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], page: 'documenti', user, documenti, pendingFiles: [], scadenze: [], condomini: [], fornitori: [{ id: 5, nome: 'Assicura <b>', edificioId: 1 }] });
    app.setState = (p) => app.__set('state', { ...app.__get('state'), ...p });
    app.passi = []; app.domande = [];
    const passo = (nome) => { app.passi.push(nome); if (guasti[nome]) throw Object.assign(new Error('x'), { code: guasti[nome] }); };
    app.save = async (k) => { app.passi.push('scheda'); if (!salva) { await new Promise((r) => setTimeout(r, 0)); app.__get('state').documenti = documenti; } return salva; };
    app.chiedi = async (t) => { app.domande.push(t); return true; };
    app.reportClientError = () => {};
    app._fb = { storage: {}, db: {}, doc: (_d, ...p) => p.join('/'), ref: (_s, p) => p.split('/').pop(),
      getDoc: async () => ({ exists: () => true, data: () => server || documenti[0] }),
      updateMetadata: async (r, m) => passo((m.customMetadata.condiviso === 'si' ? 'apre ' : 'chiude ') + r), deleteObject: async (r) => passo('cancella ' + r) };
    return app;
  };
  const scheda = (app, md, valori = {}, tutti = false) => {
    app.__get('state').modal = { type: 'documento', data: md };
    const v = { 'doc-titolo': 'Polizza', 'doc-data': '2027-01-02', 'doc-fine': '', 'doc-categoria': 'assicurazione', 'doc-fornitore': '5', 'doc-note': '', ...valori };
    const el = { 'btn-save-documento': { dataset: {} }, 'doc-err': { style: {} }, 'doc-vede-tutti': { checked: tutti } };
    for (const [k, x] of Object.entries(v)) el[k] = { value: x };
    app.document.getElementById = (id) => el[id] || null;
    app.bindSchedaDocumenti();
    return { el, salva: () => el['btn-save-documento'].onclick() };
  };

  it('elenco: categorie, riservatezza, validità; testo protetto; altro condominio escluso', () => {
    const app = mk([d(1, { titolo: '<img src=x>', validoFino: '2027-01-08', fornitoreId: 5 }), d(2, { riservato: false, validoFino: '2027-02-01', categoria: 'regolamento' }), d(3, { validoFino: '2028-01-01', allegati: [f(30), { ...f(31), data: '2025-03-01' }] }), d(9, { edificioId: 2 })]);
    const h = app.renderDocumenti();
    assert.ok(h.includes('Scaduto il 08/01/2027') && h.includes('Valido fino al 01/02/2027') && h.includes('Versioni precedenti (1)') && h.includes('del 01/03/2025'));
    assert.ok(h.includes('🔒 Solo amministratori') && h.includes('👥 Tutto il condominio') && h.includes('3 documenti'));
    assert.ok(!h.includes('data-documento="9"') && !h.includes('<img src=x>') && h.includes('Assicura &lt;b&gt;'));
    assert.ok(h.indexOf('data-documento="2"') < h.indexOf('data-documento="3"'), 'regolamento prima dei contratti');
    assert.strictEqual((h.match(/data-del-allegato/g) || []).length, 1, 'si elimina una versione precedente, mai il file attuale');
  });
  it('chi non amministra: solo i condivisi (un valore mancante vale riservato), nessun pulsante, nemmeno nella ricerca', () => {
    const app = mk([d(1), d(2, { riservato: false }), d(3, { riservato: undefined })], MARTA);
    const h = app.renderDocumenti();
    assert.ok(h.includes('data-documento="2"') && !h.includes('data-documento="1"') && !h.includes('data-documento="3"'));
    assert.ok(!/btn-nuovo-documento|data-(edit|del|versione)-documento|data-del-allegato|Solo amministratori/.test(h));
    assert.deepStrictEqual(app.cercaNelSito('doc').gruppi.find((g) => g.chiave === 'documenti').voci.map((v) => v.id), [2]);
  });
  it('filtri: parole senza accenti, categoria e anno insieme', () => {
    const app = mk([d(1, { titolo: 'Conformità ascensore', categoria: 'impianti', data: '2024-05-01' }), d(2, { titolo: 'Conformità gas', categoria: 'impianti' }), d(3)]);
    const ids = (p) => { Object.assign(app.__get('state'), { docQ: '', docCat: 'all', docAnno: 'all', ...p }); return app.documentiFiltrati().map((x) => x.id); };
    assert.deepStrictEqual([ids({ docQ: 'conformita' }), ids({ docCat: 'contratti' }), ids({ docAnno: '2024' }), ids({ docQ: 'gas', docAnno: '2024' })], [[2, 1], [3], [1], []]);
  });
  it('nuovo: nasce riservato e senza aprire il file; servono file, titolo e date sensate', async () => {
    const app = mk();
    assert.ok(/id="doc-vede-admin" value="admin" checked/.test(app.renderModalDocumento(null)));
    let s = scheda(app, null);
    await s.salva();
    assert.match(s.el['doc-err'].textContent, /file/);
    app.__get('state').pendingFiles = [f(70)];
    for (const [v, atteso] of [[{ 'doc-titolo': '' }, /titolo/], [{ 'doc-data': '' }, /data/], [{ 'doc-fine': '2026-12-31' }, /validità/]]) {
      s = scheda(app, null, v); await s.salva(); assert.match(s.el['doc-err'].textContent, atteso);
    }
    assert.deepStrictEqual(app.passi, []);
    await scheda(app, null).salva();
    const r = app.__get('state').documenti[0];
    assert.deepStrictEqual([r.riservato, r.allegati[0].id, r.fornitoreId, app.passi.join()], [true, 70, 5, 'scheda']);
    assert.strictEqual(app.domande.length, 0);
  });
  it('mostrare a tutti: conferma e salva la scheda, il file lo apre il server; riservato: scheda e poi chiude i file', async () => {
    const app = mk([d(1, { allegati: [f(10), f(11)] })]);
    await scheda(app, { id: 1 }, {}, true).salva();
    assert.match(app.domande[0], /a tutto il condominio[\s\S]*versioni precedenti/);
    assert.deepStrictEqual(app.passi, ['scheda'], 'la pagina non apre mai un file');
    app.passi.length = 0;
    await scheda(app, { id: 1 }).salva();
    assert.deepStrictEqual(app.passi, ['scheda', 'chiude 10', 'chiude 11']);
    assert.strictEqual(app.__get('state').documenti[0].riservato, true);
  });
  it('rendere riservato: scheda rifiutata, file non toccati; file non chiuso dalla pagina, la scheda resta salvata (lo chiude il server)', async () => {
    const cond = [d(1, { riservato: false })];
    let app = mk(cond, ADMIN, { salva: false });
    await scheda(app, { id: 1 }).salva();
    assert.deepStrictEqual(app.passi, ['scheda']);
    app = mk(cond, ADMIN, { guasti: { 'chiude 10': 'storage/unknown' } });
    await scheda(app, { id: 1 }).salva();
    assert.deepStrictEqual([app.passi.join(), app.__get('state').documenti[0].riservato, app.__alerts.length], ['scheda,chiude 10', true, 0]);
  });
  it('nuova versione: la vecchia resta con le sue date; salvataggio rifiutato: il file nuovo si cancella', async () => {
    const prima = d(1, { validoFino: '2027-03-01', allegati: [f(10), { ...f(11), data: '2025-03-01' }] });
    let app = mk([prima]);
    app.__get('state').pendingFiles = [f(12)];
    await scheda(app, { ...prima, nuovaVersione: true }).salva();
    const r = app.__get('state').documenti[0];
    assert.strictEqual(JSON.stringify(r.allegati.map((a) => [a.id, a.data || ''])), JSON.stringify([[12, ''], [10, '2026-03-01'], [11, '2025-03-01']]));
    assert.deepStrictEqual([r.allegati[1].validoFino, r.data, r.validoFino, 'nuovaVersione' in r], ['2027-03-01', '2027-01-02', '', false]);
    app = mk([prima], ADMIN, { salva: false });
    app.__get('state').pendingFiles = [f(12)];
    await scheda(app, { ...prima, nuovaVersione: true }).salva();
    assert.deepStrictEqual(app.passi, ['scheda', 'cancella 12']);
  });
  it('fine validità: propone la scadenza; se il documento è riservato avvisa e non passa il fornitore; niente doppioni', async () => {
    const fine = { 'doc-fine': '2027-12-31' };
    let app = mk([d(1)]);
    await scheda(app, { id: 1 }, fine).salva();
    let m = app.__get('state').modal;
    assert.match(app.domande[0], /tutto il condominio: prima di salvare controlla il titolo/);
    assert.deepStrictEqual([m.type, m.data.titolo, m.data.data, m.data.tipo, m.data.fornitoreId, m.data.id], ['scadenza', 'Polizza', '2027-12-31', 'assicurazione', null, undefined]);
    assert.ok(app.renderModalScadenza(m.data).includes('riservato agli amministratori') && !app.renderModalScadenza(null).includes('sc-riservato'));
    app = mk([d(1)]); app.__get('state').scadenze = [{ id: 8, titolo: 'polizza', data: '2027-01-31', edificioId: 1 }];
    await scheda(app, { id: 1 }, fine).salva();
    m = app.__get('state').modal;
    assert.deepStrictEqual([m.data.id, m.data.data], [8, '2027-12-31'], 'apre quella che c\'è');
    app = mk([d(1, { validoFino: '2027-12-31' })]);
    await scheda(app, { id: 1 }, fine).salva();
    assert.strictEqual(app.domande.length, 0, 'fine validità non cambiata');
  });
  it('eliminare: prima la scheda e poi tutti i file; con la scheda rifiutata i file restano', async () => {
    for (const [salva, atteso] of [[true, ['scheda', 'cancella 10', 'cancella 11']], [false, ['scheda']]]) {
      const app = mk([d(1, { allegati: [f(10), f(11)] })], ADMIN, { salva });
      const b = { dataset: { delDocumento: '1' } };
      app.document.getElementById = () => null;
      app.document.querySelectorAll = (s) => s === '[data-del-documento]' ? [b] : [];
      app.bindAzioniDocumenti();
      await b.onclick();
      assert.deepStrictEqual(app.passi, atteso);
    }
  });
  it('eliminare: se c\'è una scadenza con lo stesso titolo chiede se togliere anche quella', async () => {
    for (const risposta of [true, false]) {
      const app = mk([d(1)]);
      app.__get('state').scadenze = [{ id: 8, titolo: 'doc 1', data: '2027-05-01', edificioId: 1 }, { id: 9, titolo: 'Altra', data: '2027-05-01', edificioId: 1 }];
      app.chiedi = async (x) => { app.domande.push(x); return app.domande.length === 1 || risposta; };
      const b = { dataset: { delDocumento: '1' } };
      app.document.getElementById = () => null;
      app.document.querySelectorAll = (s) => s === '[data-del-documento]' ? [b] : [];
      app.bindAzioniDocumenti();
      await b.onclick();
      assert.match(app.domande[1], /doc 1.*01\/05\/2027/);
      assert.strictEqual(app.__get('state').scadenze.map((s) => s.id).join(), risposta ? '9' : '8,9');
    }
  });
  it('lettura negata: l\'app parte lo stesso e la pagina lo dice', async () => {
    const app = mk();
    app._fb = { db: {}, collection: (_d, ...p) => p.join('/'), query: (c) => c, where: () => 0, getDocs: async (c) => { if (/documents/.test(c)) throw new Error('negato'); return { docs: [] }; } };
    const r = await app.leggiRecordEdifici(MARTA, [{ id: 1 }]);
    assert.strictEqual(r.documentiNonLetti, true);
    app.fbApplicaBuildings({ edifici: [], docsEdifici: [], ...r });
    assert.ok(app.renderDocumenti().includes('non sono stati caricati'));
  });
});

// Preparazione del preventivo (js/sezioni/preventivo.js). Dati inventati.
describe('UNIT — esito della copia dei file', () => {
  it('riuscita, in corso, non riuscita, non attiva, mai eseguita; testo sempre protetto', () => {
    const app = loadApp(), at = new Date();
    assert.ok(app.opsFileHtml(null).includes('nessun esito'));
    const ok = app.opsFileHtml({ ok: true, at, totale: 12, totaleMB: 3.4, copiati: 1, inAttesa: 2, liberoMB: 10240, rimasti: 0 });
    assert.ok(ok.includes('1 nuovo copiato') && ok.includes('90 giorni') && ok.includes('10 GB') && !ok.includes('⏳'), ok);
    assert.ok(app.opsFileHtml({ ok: true, at, totale: 12, totaleMB: 3.4, copiati: 5, rimasti: 7 }).includes('7 file ancora da copiare'));
    assert.ok(app.opsFileHtml({ ok: false, configurata: false }).includes('non attiva'));
    const male = app.opsFileHtml({ ok: false, at, error: '<img src=x>', errori: 2, copiati: 1 });
    assert.ok(male.includes('NON riuscita') && !male.includes('<img'));
  });
});

describe('UNIT — prepara preventivo', () => {
  const Y = new Date().getFullYear(), N = Y + 1;
  const o = (id, data, titolo, categoria, preventivo, consuntivo, extra = {}) => ({ id, data, titolo, categoria, tipoSpesa: 'ordinaria', preventivo, consuntivo, split: [], edificioId: 1, ...extra });
  const base = (spese, extra) => {
    const app = loadApp();
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, page: 'preventivo', edifici: [{ id: 1, nome: 'E' }], fornitori: [], entrate: [], delibere: [],
      user: { id: 101, nome: 'Anna', isAdmin: true, canEdit: true, edificioId: 1 },
      condomini: [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }, { id: 103, nome: 'Carla', appartamento: 'Int. 3', edificioId: 1 }],
      spese, ...extra });
    return app;
  };
  const STORICO = [
    o(1, `${Y}-01-20`, `Luce gennaio ${Y}`, 'luce_comuni', '90', '100'),
    o(2, `${Y}-07-20`, 'Luce luglio', 'luce_comuni', '90', '50.01'),
    o(3, `${Y}-12-20`, 'Pulizie dicembre', 'pulizie', '80', ''),
    o(4, `${Y}-05-02`, 'Rifacimento tetto', 'tetto', '9000', '9500', { tipoSpesa: 'straordinaria' }),
    o(5, `${Y - 1}-03-20`, 'Luce marzo', 'luce_comuni', '', '300'),
    o(6, `${Y - 1}-06-10`, 'Giardino', 'giardinaggio', '', '70'),
    o(7, `${Y}-05-02`, 'Altro condominio', 'pulizie', '', '999', { edificioId: 2 }),
  ];
  const b = (app, x) => ({ ...app.bozzaPrevVuota(N), ...x });
  const somma = (l) => Math.round(l.reduce((a, s) => a + Number(s.preventivo), 0) * 100) / 100;

  it('ordinarie dal consuntivo (o dal preventivo se aperte), straordinarie mai riprese', () => {
    const app = base(STORICO), c = app.componiPreventivo(N, b(app));
    assert.strictEqual(c.righe.map((r) => r.titolo + '=' + r.importo).sort().join(' '), 'Luce=150.01 Pulizie=80');
    assert.strictEqual(c.totStr, 0);
    assert.strictEqual(c.totale, 230.01);
    assert.ok(c.righe.find((r) => r.titolo === 'Pulizie').avvisi.some((a) => a.includes('non ancora a consuntivo')));
    assert.ok(c.righe.find((r) => r.titolo === 'Luce').avvisi.some((a) => a.includes('molto più bassa')));
    assert.strictEqual(c.mancanti.map((m) => m.titolo).join(), 'Giardino');
  });
  it('anno di partenza a scelta: due anni prima, con l\'ultimo accanto per confronto', () => {
    const app = base(STORICO), c = app.componiPreventivo(N, b(app, { annoBase: Y - 1 }));
    assert.strictEqual(c.altro, Y);
    assert.strictEqual(c.righe.map((r) => r.titolo + '=' + r.importo).sort().join(' '), 'Giardino=70 Luce=300');
  });
  it('aumento generale, percentuale di riga, importo a mano ed esclusione', () => {
    const app = base(STORICO), x = b(app, { aumento: 10 });
    const luce = app.componiPreventivo(N, x).righe.find((r) => r.titolo === 'Luce').k, pul = app.componiPreventivo(N, x).righe.find((r) => r.titolo === 'Pulizie').k;
    assert.strictEqual(app.componiPreventivo(N, x).totale, 253.01);
    app.scegliVoce(x, luce, { perc: 0 });
    assert.strictEqual(app.componiPreventivo(N, x).totale, 238.01);
    app.scegliVoce(x, luce, { importo: 200, perc: undefined }); app.scegliVoce(x, pul, { inclusa: false });
    assert.strictEqual(app.componiPreventivo(N, x).totale, 200);
    app.scegliVoce(x, luce, { importo: undefined }); app.scegliVoce(x, pul, { inclusa: undefined });
    assert.strictEqual(x.voci.length, 0, 'senza scelte la bozza torna pulita');
  });
  it('spese create: stesse date dell\'anno di partenza, importi al centesimo, solo preventivo, quote al 100%', () => {
    const app = base(STORICO), x = b(app, { aumento: 3.3 }), c = app.componiPreventivo(N, x);
    assert.strictEqual(c.spese.map((s) => s.data).sort().join(), `${N}-01-20,${N}-07-20,${N}-12-20`);
    assert.strictEqual(somma(c.spese), c.totale);
    for (const s of c.spese) {
      assert.ok(app.importoValido(s.preventivo), s.preventivo); assert.strictEqual(s.consuntivo, ''); assert.strictEqual(s.edificioId, 1);
      assert.strictEqual(Math.round(s.split.reduce((a, q) => a + q.perc, 0) * 100), 10000);
    }
  });
  it('dopo la conferma non si crea nulla una seconda volta, anche se il titolo cambia', () => {
    const app = base(STORICO), x = b(app, { manuali: [{ id: 'm1', tipo: 'straordinaria', titolo: 'Terrazzo', categoria: 'tetto', importo: 1000, cadenza: 'u06' }] });
    const c = app.componiPreventivo(N, x);
    assert.strictEqual(c.totStr, 1000);
    app.__get('state').spese = [...STORICO, ...c.spese.map((s) => ({ ...s, titolo: 'Rinominata' }))];
    const dopo = app.componiPreventivo(N, x);
    assert.strictEqual(dopo.spese.length, 0);
    assert.strictEqual(dopo.totale, c.totale);
  });
  it('spesa dell\'anno già inserita in parte: la conferma aggiunge solo il resto, dopo quella data', () => {
    const app = base([...STORICO, o(20, `${N}-01-25`, 'Luce gennaio', 'luce_comuni', '', '60')]), c = app.componiPreventivo(N, b(app));
    const luce = c.spese.filter((s) => s.titolo === 'Luce');
    assert.strictEqual(luce.map((s) => s.data + ' ' + s.preventivo).join(), `${N}-07-20 90.01`);
    assert.strictEqual(c.totale, 230.01);
    const x = b(app); app.scegliVoce(x, c.righe.find((r) => r.titolo === 'Luce').k, { inclusa: false });
    assert.strictEqual(app.componiPreventivo(N, x).totale, 140, 'esclusa: resta solo quella già inserita');
  });
  it('spesa inserita a mano per l\'anno e non proposta: conta nel totale, in sola lettura', () => {
    const app = base([...STORICO, o(21, `${N}-04-01`, 'Antincendio', 'impianti', '500', '', { tipoSpesa: 'straordinaria' })]), c = app.componiPreventivo(N, b(app));
    assert.strictEqual(c.totStr, 500);
    assert.ok(!c.spese.some((s) => s.titolo === 'Antincendio'));
  });
  it('una riga per categoria: titoli diversi uniti, totale sommato, un pagamento al mese come nell\'anno di partenza', () => {
    const app = base([...STORICO, o(22, `${Y}-01-28`, 'Enel', 'luce_comuni', '', '40'), o(23, `${Y}-10-05`, 'Enel ottobre', 'luce_comuni', '', '30')]), x = b(app);
    const c = app.componiPreventivo(N, x), luce = c.righe.filter((r) => r.categoria === 'luce_comuni');
    assert.strictEqual(luce.map((r) => r.titolo + '=' + r.importo).join(), 'Luce parti comuni=220.01');
    assert.strictEqual(c.spese.filter((s) => s.categoria === 'luce_comuni').map((s) => s.data + ' ' + s.preventivo).sort().join(), `${N}-01-20 140,${N}-07-20 50.01,${N}-10-05 30`);
    assert.ok(app.tabellaPreventivo('ordinaria', c).includes('Unisce: Luce, Enel'));
    // divisa: due righe, stesso totale; riunita torna com'era
    app.scegliVoce(x, luce[0].k, { separa: true });
    const d = app.componiPreventivo(N, x);
    assert.strictEqual(d.righe.filter((r) => r.categoria === 'luce_comuni').map((r) => r.titolo + '=' + r.importo).sort().join(), 'Enel=70,Luce=150.01');
    assert.strictEqual(d.totale, c.totale);
    assert.ok(app.tabellaPreventivo('ordinaria', d).includes('data-pv-unisci'));
    app.scegliVoce(x, luce[0].k, { separa: undefined });
    assert.strictEqual(x.voci.length, 0);
  });
  it('riga unita: dopo la conferma niente doppioni, né se le spese erano state create con le righe divise', () => {
    const storico = [...STORICO, o(22, `${Y}-01-28`, 'Enel', 'luce_comuni', '', '40')];
    for (const separa of [undefined, true]) {
      const app = base(storico), x = b(app);
      if (separa) app.scegliVoce(x, 'o|luce_comuni|*', { separa });
      const c = app.componiPreventivo(N, x);
      app.__get('state').spese = [...storico, ...c.spese];
      for (const y of [x, b(app)]) { const dopo = app.componiPreventivo(N, y); assert.strictEqual(dopo.spese.length, 0); assert.strictEqual(dopo.totale, c.totale); }
      assert.ok(!app.tabellaPreventivo('ordinaria', app.componiPreventivo(N, x)).includes('data-pv-dividi'), 'già in Spese: non si divide più');
    }
  });
  it('"Altro" resta diviso per titolo; ripartizioni a mano diverse nella stessa riga sono segnalate', () => {
    const app = base([o(1, `${Y}-03-10`, 'Antenna', 'altro', '', '10'), o(2, `${Y}-04-10`, 'Cancelleria', 'altro', '', '20'),
      o(3, `${Y}-03-10`, 'Contatore A', 'acqua', '', '100', { split: [{ id: 101, perc: 70 }, { id: 102, perc: 30 }] }), o(4, `${Y}-04-10`, 'Contatore B', 'acqua', '', '100', { split: [{ id: 101, perc: 20 }, { id: 103, perc: 80 }] })]);
    const c = app.componiPreventivo(N, b(app));
    assert.strictEqual(c.righe.map((r) => r.titolo).sort().join(), 'Acqua,Antenna,Cancelleria');
    assert.ok(c.righe.find((r) => r.titolo === 'Acqua').avvisi.some((a) => a.includes('dividi la riga')));
  });
  it('spesa dell\'anno con un altro nome nella stessa categoria: è la stessa voce, non si somma', () => {
    const app = base([...STORICO, o(22, `${N}-02-01`, 'Impresa Rossi', 'pulizie', '85', '')]), c = app.componiPreventivo(N, b(app));
    assert.strictEqual(c.totOrd, 235.01);
    assert.ok(!c.spese.some((s) => s.categoria === 'pulizie'));
    // con la categoria divisa restano due voci: segnalato, non deciso dall'app
    const x = b(app); app.scegliVoce(x, 'o|pulizie|*', { separa: true });
    const d = app.componiPreventivo(N, x);
    assert.ok(d.righe.find((r) => r.titolo === 'Pulizie').avvisi.some((a) => a.includes('Impresa Rossi')));
    assert.strictEqual(d.totOrd, 315.01);
  });
  it('ripartizione a mano ripresa e adattata a un subentro; altrimenti parti uguali tra chi c\'è', () => {
    const app = base([o(1, `${Y}-03-10`, 'Acqua', 'acqua', '', '100', { split: [{ id: 101, perc: 70 }, { id: 102, perc: 30 }] }), o(2, `${Y}-03-10`, 'Pulizie', 'pulizie', '', '90')]);
    const st = app.__get('state');
    st.condomini = [...st.condomini.map((c) => c.id === 102 ? { ...c, dataUscita: `${N}-01-01` } : c), { id: 104, nome: 'Dino', appartamento: 'Int. 2', edificioId: 1, dataIngresso: `${N}-01-01` }];
    const q = (t) => app.componiPreventivo(N, b(app)).spese.find((s) => s.titolo === t).split.filter((x) => x.perc > 0).map((x) => x.id + ':' + x.perc).sort().join();
    assert.strictEqual(q('Acqua'), '101:70,104:30');
    assert.ok(q('Pulizie').includes('104:') && !q('Pulizie').includes('102:'));
  });
  it('cadenze: divisione esatta, fine mese e anno bisestile', () => {
    const app = loadApp();
    assert.strictEqual(app.dividiImporto(100, [1, 1, 1]).join(), '33.34,33.33,33.33');
    assert.strictEqual(app.calendarioVoce(2027, 'come', [['02-29', 1], ['01-31', 2]]).map((d) => d.data).join(), '2027-02-28,2027-01-31');
    assert.strictEqual(app.calendarioVoce(2027, 'm3').map((d) => d.data).join(), '2027-03-15,2027-06-15,2027-09-15,2027-12-15');
    assert.strictEqual(app.calendarioVoce(2027, 'm1').length, 12);
    assert.strictEqual(app.calendarioVoce(2027, 'u06')[0].data, '2027-06-15');
  });
  it('importo delle singole spese: la pagina mostra ciò che la conferma crea, anche ritoccato a mano', () => {
    // Otto pulizie irregolari per 700 €: "Ogni mese" ne fa dodici.
    const importi = [90, 90, 90, 70, 90, 90, 90, 90];
    const app = base(importi.map((x, i) => o(i + 1, `${Y}-${String(i + 1).padStart(2, '0')}-10`, 'Pulizie', 'pulizie', '', String(x))));
    const x = b(app), k = app.componiPreventivo(N, x).righe[0].k;
    const vedi = () => { const c = app.componiPreventivo(N, x), r = c.righe[0]; return { c, r, html: app.quandoVoce(r, c), tot: somma(c.spese), n: c.spese.length }; };
    let v = vedi();
    assert.ok(v.html.includes('8 spese, da ') && v.html.includes('data-pv-singola="7"') && !v.html.includes('data-pv-ognuna'), 'importi diversi');
    app.scegliVoce(x, k, { cadenza: 'm1' }); v = vedi();
    assert.strictEqual(v.n, 12); assert.strictEqual(v.tot, 700);
    assert.ok(v.html.includes('12 spese da') && v.html.includes('data-pv-ognuna="12"') && v.html.includes('value="58.33"'), v.html);
    // A mano: 100 a gennaio, 0 a febbraio, 50 negli altri mesi.
    const date = app.calendarioVoce(N, 'm1');
    app.scegliVoce(x, k, { singoli: date.map((d, i) => ({ data: d.data, importo: [100, 0][i] ?? 50 })), importo: 600 }); v = vedi();
    assert.strictEqual(v.c.spese.map((s) => s.preventivo).join(), '100,50,50,50,50,50,50,50,50,50,50');
    assert.ok(!v.c.spese.some((s) => s.data === `${N}-02-15`), 'data a zero: nessuna spesa');
    assert.ok(v.html.includes('data-pv-ridividi') && v.html.includes('11 spese, da '));
    app.scegliVoce(x, k, { importo: 1200 }); v = vedi();
    assert.strictEqual(v.c.spese[0].preventivo, '200', 'cambiato il totale, le proporzioni restano'); assert.strictEqual(v.tot, 1200);
    // Un'altra cadenza, o ritocchi non validi: divisione automatica, senza perdere nulla.
    app.scegliVoce(x, k, { cadenza: 'm3' }); v = vedi();
    assert.strictEqual(v.c.spese.map((s) => s.preventivo).join(), '300,300,300,300');
    for (const singoli of [date.map((d) => ({ data: d.data, importo: 0 })), 'x', [null], date.map((d) => ({ data: d.data, importo: -5 }))]) {
      app.scegliVoce(x, k, { cadenza: 'm1', singoli }); assert.strictEqual(vedi().tot, 1200); assert.strictEqual(vedi().n, 12);
    }
  });
  it('importo delle singole spese con una parte già inserita: si aggiunge solo il resto, mai perso', () => {
    const app = base([...[1, 2, 3].map((m) => o(m, `${Y}-0${m}-10`, 'Pulizie', 'pulizie', '', '100')), o(9, `${N}-01-10`, 'Pulizie', 'pulizie', '100', '')]);
    const x = b(app); let c = app.componiPreventivo(N, x);
    assert.strictEqual(c.spese.map((s) => s.data + '=' + s.preventivo).join(), `${N}-02-10=100,${N}-03-10=100`);
    const html = app.quandoVoce(c.righe[0], c);
    assert.ok(html.includes('2 spese da aggiungere') && !html.includes('<input'), html);
    app.scegliVoce(x, c.righe[0].k, { singoli: [['01', 300], ['02', 0], ['03', 0]].map(([m, importo]) => ({ data: `${N}-${m}-10`, importo })), importo: 300 });
    c = app.componiPreventivo(N, x);
    assert.strictEqual(somma(c.spese), 200, 'date rimaste a zero: il resto non sparisce');
  });
  it('pagina e documento: testo sempre protetto, quote che tornano, stato intatto dopo le rate indicative', () => {
    const male = '<img src=x onerror=alert(1)>';
    const app = base([...STORICO, o(30, `${Y}-02-02`, male, 'pulizie', '', '10')]);
    const x = b(app, { nota: male, manuali: [{ id: 'm1"><b>', tipo: 'ordinaria', titolo: male, categoria: male, importo: 5, motivo: male }] }), c = app.componiPreventivo(N, x);
    const html = app.riepilogoPreventivo(c, x) + app.tabellaPreventivo('ordinaria', c) + app.tabellaPreventivo('straordinaria', c);
    assert.ok(!html.includes('<img') && !html.includes('"><b>'), 'HTML dai dati');
    assert.strictEqual(app.__get('state').spese.length, STORICO.length + 1);
    const d = app.datiRendiconto(N, { bozza: c.spese });
    assert.strictEqual(Math.round(d.uscite * 100), Math.round(c.totale * 100));
    assert.ok(Math.abs(d.riparto.reduce((a, r) => a + r.dovuto, 0) - c.totale) < 0.01);
  });
  it('voce aggiunta a mano senza titolo o importo: si ferma e lo dice', () => {
    const app = base(STORICO);
    const c = app.componiPreventivo(N, b(app, { manuali: [{ id: 'm1', tipo: 'straordinaria', titolo: '', categoria: 'tetto', importo: 0 }] }));
    assert.ok(app.problemiPreventivo(c).includes('titolo e importo'));
    assert.strictEqual(app.problemiPreventivo(app.componiPreventivo(N, b(app))), '');
  });
  it('chi non è amministratore non vede pagina né pulsante', () => {
    const app = base(STORICO, { user: { id: 102, nome: 'Bruno', canEdit: true, edificioId: 1 } });
    assert.ok(app.renderPage().includes('Accesso non consentito'));
    app.__get('state').page = 'bilancio';
    assert.ok(!app.renderBilancio().includes('btn-prepara-preventivo'));
  });
  it('anno in corso: preventivo e rendiconto distinti, le rate già versate restano nel preventivo', () => {
    const app = base(STORICO, { entrate: [{ id: 9, data: `${Y}-01-05`, importo: '40', condominoId: 101, edificioId: 1 }] });
    const p = app.datiRendiconto(Y, { preventivo: true }), r = app.datiRendiconto(Y);
    assert.strictEqual(p.uscite, 9260); assert.strictEqual(p.entratePreviste, 40);
    assert.strictEqual(r.preventivo, false); assert.strictEqual(Math.round(r.uscite * 100), 965001);
    const menu = app.renderModalRendiconto({ anno: Y });
    for (const v of [`"${Y}p"`, `"${Y}"`, `"${Y - 1}"`, `"${N}"`]) assert.ok(menu.includes('value=' + v), v);
  });
  it('i documenti si generano davvero: bozza (anche ad anno iniziato), preventivo e rendiconto', () => {
    const { jsPDF } = require('jspdf'), m = require('jspdf-autotable');
    const app = base(STORICO);
    app.jspdf = { jsPDF }; app.autoTable = m.default || m.autoTable;
    const testo = (o) => Buffer.from(app.generaRendicontoPDF({ tipo: 'dettagliato', riparto: true, note: 'nota', ...o }, true).base64, 'base64').toString('latin1');
    app.__set('_prev', { b: b(app) });
    const bozza = testo({ anno: N, bozza: true });
    assert.ok(bozza.includes('bozza per discussione') && bozza.includes('Pulizie'));
    app.__set('_prev', { b: { ...app.bozzaPrevVuota(Y) } });
    assert.ok(testo({ anno: Y, bozza: true }).includes('Cassa a inizio esercizio'));
    assert.ok(testo({ anno: Y, preventivo: true }).includes('BILANCIO PREVENTIVO'));
    for (const anno of [Y, Y - 1]) assert.ok(testo({ anno }).includes('RENDICONTO'), String(anno));
  });
  it('da luglio si prepara l\'anno prossimo, prima quello appena iniziato', () => {
    const app = loadApp();
    app.__get('state').filterAnno = Y;
    assert.strictEqual(app.annoDaPreparare(new Date(Y, 11, 26)), N);
    assert.strictEqual(app.annoDaPreparare(new Date(Y, 0, 10)), Y);
  });
});

// Controllo settimanale di librerie e versioni (functions/tecnologia.js), con fonti finte: nessuna richiesta in rete.
describe('UNIT — controllo settimanale della tecnologia', () => {
  let t;
  before(() => {
    process.env.FUNCTIONS_EMULATOR = 'true';
    t = require('module').createRequire(require('path').join(__dirname, '..', 'functions', 'package.json'))('./tecnologia')._test;
  });
  const ORA = Date.parse('2026-12-28T07:30:00Z');
  const lock = (v) => JSON.stringify({ packages: { '': { dependencies: { nodemailer: '^10' } }, 'node_modules/nodemailer': { version: v },
    'node_modules/nodemailer/node_modules/@a/interna': { version: '1.0.0' } } });
  const VUL = { summary: 'Prova <b>', database_specific: { severity: 'HIGH' }, affected: [{ package: { name: 'nodemailer' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '9.0.1' }, { fixed: '10.6.12' }] }] }] };
  // Fonti finte: `vul` = librerie vulnerabili, `ultime` = ultima versione, `rotte` = host che non rispondono.
  const fonti = ({ vul = [], ultime = {}, rotte = [], eol = '2030-04-30', chieste = [] } = {}) => async (url, opz) => {
    chieste.push([url, opz?.body || '']);
    if (rotte.some((r) => url.includes(r))) throw new Error('non risponde');
    if (url.endsWith('js/firebase.js')) return "from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js'";
    if (url.endsWith('rendiconto.js')) return "['js/vendor/jspdf-4.2.1.umd.min.js', 'js/vendor/jspdf-autotable-5.0.8.min.js']";
    if (url.endsWith('querybatch')) return JSON.stringify({ results: JSON.parse(opz.body).queries.map((q) => (vul.includes(q.package.name) ? { vulns: [{ id: 'GHSA-x' }] } : {})) });
    if (url.includes('/v1/vulns/')) return JSON.stringify(VUL);
    if (url.includes('registry.npmjs.org')) { const n = decodeURIComponent(url.split('/')[3]); return JSON.stringify({ version: ultime[n] || { nodemailer: '10.6.11', firebase: '12.19.0', jspdf: '4.2.1', 'jspdf-autotable': '5.0.8' }[n] }); }
    if (url.includes('endoflife.date')) return JSON.stringify([{ cycle: '22', eol }]);
    throw new Error('richiesta non prevista: ' + url);
  };
  const esamina = (o = {}) => t.esamina({ prendi: fonti(o), ora: ORA, node: 'v22.20.0', lockPubblicato: lock('10.6.11') });

  it('tutto aggiornato: nessuna voce, e l\'email dice che è tutto a posto', async () => {
    const e = await esamina();
    assert.deepStrictEqual(e, { daFare: [], daPianificare: [], minori: [], nonVerificati: [] });
    assert.match(t.componi(e).oggetto, /tutto a posto/);
  });
  it('vulnerabilità nelle funzioni: da fare, con gravità e prima versione corretta successiva a quella usata', async () => {
    const e = await esamina({ vul: ['nodemailer'] });
    const f = e.daFare.find((x) => x.includes('nelle funzioni'));
    assert.match(f, /nodemailer 10\.6\.11 .*vulnerabilità alta \(GHSA-x\).*Corretta dalla 10\.6\.12/);
    assert.ok(!t.componi(e).html.includes('Prova <b>'), 'testo esterno senza escape');
  });
  it('librerie della pagina riconosciute; versione grande da pianificare, piccola fra le minori', async () => {
    const e = await esamina({ ultime: { firebase: '13.5.1', jspdf: '4.2.2' } });
    assert.ok(e.daPianificare.some((x) => x.startsWith('firebase (pagina): 12.19.0 → 13.5.1')));
    assert.ok(e.minori.some((x) => x.startsWith('jspdf (pagina): 4.2.1 → 4.2.2')));
  });
  it('fine del supporto di Node: niente oltre 180 giorni, da pianificare prima, da fare negli ultimi 60 e dopo', async () => {
    const dove = async (eol) => { const e = await esamina({ eol }); return e.daFare.some((x) => x.startsWith('Node 22')) ? 'fare' : e.daPianificare.some((x) => x.startsWith('Node 22')) ? 'pianificare' : 'niente'; };
    assert.deepStrictEqual(await Promise.all(['2028-04-30', '2027-04-30', '2027-02-01', '2026-12-01', true].map(dove)), ['niente', 'pianificare', 'fare', 'fare', 'fare']);
  });
  it('fonti che non rispondono: mai "tutto a posto", e le altre verifiche si fanno lo stesso', async () => {
    const e = await esamina({ rotte: ['osv.dev', 'endoflife.date'], ultime: { jspdf: '4.2.2' } });
    assert.strictEqual(e.nonVerificati.length, 3);
    assert.strictEqual(e.minori.length, 1);
    assert.match(t.componi(e).oggetto, /controllo incompleto/);
    assert.strictEqual((await esamina({ rotte: ['neridarimini20'] })).nonVerificati.length, 1);
  });
  it('alle fonti vanno solo nomi e versioni di librerie', async () => {
    const chieste = [];
    await t.esamina({ prendi: fonti({ chieste }), ora: ORA, node: 'v22.20.0', lockPubblicato: lock('10.6.11') });
    const host = new Set(chieste.map(([u]) => new URL(u).host));
    assert.deepStrictEqual([...host].sort(), ['api.osv.dev', 'endoflife.date', 'neridarimini20.it', 'registry.npmjs.org']);
    for (const [, corpo] of chieste.filter(([, c]) => c)) for (const q of JSON.parse(corpo).queries) assert.deepStrictEqual(Object.keys(q), ['package', 'version']);
  });
});

// Valori prima e dopo nelle voci del registro (functions/differenze.js).
describe('UNIT — registro: differenze dei valori lunghi', () => {
  const { cambiamento } = require('../functions/differenze');
  it('valori corti interi; testo lungo: solo il punto che cambia', () => {
    assert.deepStrictEqual(cambiamento('a', undefined), { from: 'a', to: null });
    const base = 'x'.repeat(2000);
    const c = cambiamento(base + ' vecchio ' + base, base + ' nuovo ' + base);
    assert.ok(c.parziale && c.from.includes('vecchio') && c.to.includes('nuovo') && c.from.length < 120 && c.from.startsWith('…') && c.from.endsWith('…'));
    assert.ok(cambiamento(null, base).to.length > 1900, 'un testo aggiunto resta leggibile');
  });
  it('tabella con 60 appartamenti: resta il solo appartamento cambiato, con il nome della tabella', () => {
    const valori = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ['interno ' + i, 16.6]));
    const t = (v) => [{ id: 'generale', nome: 'Generale', valori: v }, { id: 'scale', nome: 'Scale', valori }];
    assert.deepStrictEqual(cambiamento(t(valori), t({ ...valori, 'interno 59': 20 })),
      { from: [{ id: 'generale', nome: 'Generale', valori: { 'interno 59': 16.6 } }], to: [{ id: 'generale', nome: 'Generale', valori: { 'interno 59': 20 } }], parziale: true });
  });
  it('elenchi lunghi: aggiunti e tolti; ordine e doppioni non inventano differenze di contenuto', () => {
    const l = Array.from({ length: 80 }, (_, i) => 'argomento numero ' + i);
    assert.deepStrictEqual(cambiamento(l, [...l.slice(1), 'nuovo']), { from: ['argomento numero 0'], to: ['nuovo'], parziale: true });
    const f = Array.from({ length: 9 }, (_, i) => ({ id: i, nome: 'f' + i, storagePath: 'p'.repeat(80) + i }));
    assert.deepStrictEqual(cambiamento(f, f.slice(1)), { from: [f[0]], to: [], parziale: true });
  });
});

// Fondo cassa minimo (richiesta del 2026-12-27): importo fisso per condominio. Dati inventati.
describe('UNIT — fondo cassa minimo', () => {
  const Y = 2027, NOW = '2027-01-02T10:00:00';
  const cond = [{ id: 101, nome: 'Anna', appartamento: 'Int. 1', edificioId: 1 }, { id: 102, nome: 'Bruno', appartamento: 'Int. 2', edificioId: 1 }, { id: 104, nome: 'Dora', appartamento: 'Int. 3', edificioId: 1 }];
  const spesa = (id, data, importo, extra = {}) => ({ id, data, titolo: 'S' + id, categoria: 'altro', tipoSpesa: 'ordinaria', preventivo: String(importo), consuntivo: '', edificioId: 1, ...extra });
  const versa = (id, condominoId, importo, data = '2026-05-01', extra = {}) => ({ id, condominoId, importo: String(importo), data, edificioId: 1, categoria: 'quote', ...extra });
  const mk = (minimo, extra = {}, now = NOW) => {
    const app = loadApp({ now });
    app.__get('_fondo')[1] = minimo == null ? null : { minimo };
    app.__set('state', { ...app.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: Y, filterAnni: [Y], delibere: [], lavori: [], verbali: [], avvisi: [], scadenze: [],
      user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 }, condomini: cond, spese: [], entrate: [], ...extra });
    return app;
  };
  const cent = (n) => Math.round(n * 100) / 100;
  const tot = (p) => cent(p.rate.reduce((a, r) => a + r.importoTotale, 0));
  const di = (p, id) => cent(p.rate.reduce((a, r) => a + (r.perCondomino.find((c) => c.id === id)?.importo || 0), 0));

  it('senza fondo, o a zero, il piano è identico a prima', () => {
    const dati = { spese: [spesa(1, '2027-06-10', 900), spesa(2, '2027-11-10', 600)], entrate: [versa(1, 101, 200)] };
    const pulito = (p) => JSON.stringify(p.rate);
    assert.strictEqual(pulito(mk(0, dati).calcolaPianoRate(Y)), pulito(mk(null, dati).calcolaPianoRate(Y)));
    assert.strictEqual(tot(mk(0, dati).calcolaPianoRate(Y)), 1300);
  });
  it('le rate chiedono spese + fondo meno la cassa, e la cassa non scende mai sotto il fondo', () => {
    for (const cassa of [0, 90, 300, 900]) for (const spese of [[spesa(1, '2027-12-01', 1200)], [spesa(1, '2027-02-10', 700), spesa(2, '2027-08-10', 500)]]) {
      const p = mk(300, { spese, entrate: cassa ? cond.map((c, i) => versa(i + 1, c.id, cassa / 3)) : [] }).calcolaPianoRate(Y);
      assert.strictEqual(tot(p), 1500 - cassa, 'cassa ' + cassa);
      assert.strictEqual(p.ancoraInRottura, false);
      assert.strictEqual(p.perFondo, Math.max(0, 300 - cassa));
      for (const m of p.serieMensile) assert.ok(m.saldo >= 299.98, cassa + ' ' + m.mese + ' ' + m.saldo);
      assert.ok(p.rate[0].importoTotale >= 300 - cassa);
      for (const c of cond) assert.ok(Math.abs(di(p, c.id) - (1500 - cassa) / 3) <= 0.03);
    }
  });
  it('cassa sopra le spese ma non abbastanza per il fondo: si chiede solo la differenza', () => {
    const p = mk(300, { spese: [spesa(1, '2027-10-01', 1000)], entrate: cond.map((c, i) => versa(i + 1, c.id, 400)) }).calcolaPianoRate(Y);
    assert.strictEqual(p.coperto, false);
    assert.strictEqual(tot(p), 100);
    const q = mk(200, { spese: [spesa(1, '2027-10-01', 1000)], entrate: cond.map((c, i) => versa(i + 1, c.id, 400)) });
    assert.strictEqual(q.calcolaPianoRate(Y).coperto, true);
    assert.ok(q.renderPianoRateBox(Y, true).includes('lasciando sempre in cassa il fondo minimo'));
  });
  it('nessuna spesa e fondo intaccato: una sola rata per tornare al minimo; pochi centesimi non si chiedono', () => {
    const p = mk(300, { entrate: cond.map((c, i) => versa(i + 1, c.id, 60)) }).calcolaPianoRate(Y);
    assert.strictEqual(p.rate.length, 1);
    assert.strictEqual(tot(p), 120);
    assert.strictEqual(mk(300, { entrate: cond.map((c, i) => versa(i + 1, c.id, 99.99)) }).calcolaPianoRate(Y).coperto, true);
    assert.strictEqual(mk(300, { entrate: cond.map((c, i) => versa(i + 1, c.id, 100)) }).calcolaPianoRate(Y).coperto, true);
  });
  it('una volta versato, l\'anno dopo il fondo non si paga di nuovo', () => {
    const p = mk(300, { spese: [spesa(1, '2027-09-01', 600)], entrate: cond.map((c, i) => versa(i + 1, c.id, 100)) }).calcolaPianoRate(Y);
    assert.strictEqual(tot(p), 600);
    for (const c of cond) assert.ok(Math.abs(di(p, c.id) - 200) < 0.025); // 3 rate da 66,67
  });
  it('cassa in rosso: il rosso va a chi è in arretrato, il fondo si divide tra tutti', () => {
    const spese = [spesa(9, '2026-06-01', 300, { consuntivo: '300' }), spesa(1, '2027-10-01', 600)];
    const p = mk(300, { spese, entrate: [versa(1, 101, 100), versa(2, 102, 100)] }).calcolaPianoRate(Y);
    assert.strictEqual(p.debitoPartenza, 100);
    assert.strictEqual(tot(p), 1000);
    assert.ok(Math.abs(di(p, 104) - 400) <= 0.03 && Math.abs(di(p, 101) - 300) <= 0.03, di(p, 104) + ' ' + di(p, 101));
  });
  it('con i millesimi il fondo segue la tabella principale; chi è uscito non lo paga', () => {
    const app = mk(300);
    app.__get('_millesimi')[1] = { attivo: true, dal: '2027-01-01', categorie: {}, tabelle: [{ id: 'g', nome: 'Generale', valori: { 'int. 1': 500, 'int. 2': 300, 'int. 3': 200 } }] };
    const p = app.calcolaPianoRate(Y);
    assert.deepStrictEqual([101, 102, 104].map((id) => di(p, id)), [150, 90, 60]);
    const uscita = mk(300, { condomini: [{ ...cond[0], dataUscita: '2026-10-01', disabled: true }, cond[1], cond[2]] }).calcolaPianoRate(Y);
    assert.deepStrictEqual([101, 102, 104].map((id) => di(uscita, id)), [0, 150, 150]);
    assert.strictEqual(uscita.totNonAttribuito, 0);
  });
  it('confermare e ricalcolare il piano non chiede il fondo due volte', async () => {
    const spese = [spesa(1, '2027-12-01', 1200)];
    let app = mk(300, { spese }), entrate = [];
    const conferma = async (a) => {
      let salvate = null; a.save = (k, v) => { salvate = v; };
      a.setState = (p) => a.__set('state', { ...a.__get('state'), ...p });
      const btn = {};
      a.document.getElementById = (id) => (id === 'btn-conferma-rate-piano' ? btn : null);
      a.document.querySelectorAll = () => [];
      a.bindAzioniEntrate(); await btn.onclick();
      return Array.from(salvate);
    };
    const somma = () => cent(entrate.reduce((a, e) => a + Number(e.importo || 0), 0));
    entrate = await conferma(app);
    assert.ok(Math.abs(somma() - 1500) <= 0.03, String(somma()));
    entrate = entrate.map((e) => (e.pianoRataN === 1 ? { ...e, previsionale: false } : e));
    app = mk(300, { spese, entrate }, '2027-03-05T10:00:00');
    entrate = await conferma(app);
    assert.ok(Math.abs(somma() - 1500) <= 0.05, String(somma()));
  });
  it('avviso in Dashboard e in Bilancio: sotto il minimo, in arrivo, tutto a posto', () => {
    const vista = (minimo, extra, now) => { const a = mk(minimo, { page: 'dashboard', ...extra }, now); return [a.renderDashboard(), a.renderBilancio()]; };
    for (const h of vista(300, { entrate: [versa(1, 101, 180)] })) assert.ok(/Fondo cassa sotto il minimo/.test(h) && /mancano [^<]*120,00/.test(h));
    for (const h of vista(300, { entrate: [versa(1, 101, 500)], spese: [spesa(1, '2027-03-10', 350)] })) assert.ok(h.includes('scenderà sotto il minimo entro Mar'), (/Il fondo cassa[^<]*/.exec(h) || [])[0]);
    for (const h of vista(300, { entrate: [versa(1, 101, 900)], spese: [spesa(1, '2027-03-10', 350)] })) assert.ok(!h.includes('avviso-fondo'));
    for (const h of vista(0, {})) assert.ok(!h.includes('avviso-fondo'));
  });
  it('Impostazioni: salva l\'importo, rifiuta i negativi, 0 lo spegne', async () => {
    const app = mk(null); const scritti = [];
    const campi = { 'fondo-box': {}, 'fondo-minimo': { value: '' }, 'fondo-err': { style: {} }, 'fondo-salva': {} };
    app.document.getElementById = (id) => campi[id] || null;
    app.impostazioneCambiataAltrove = async () => false;
    app.scriviImpostazione = async (ed, nome, dati) => { scritti.push([ed, nome, dati.minimo]); };
    app.render = () => {};
    app._fb = { serverTimestamp: () => 'T', auth: { currentUser: { uid: 'u1' } } };
    app.disegnaFondoCassa();
    for (const v of ['-5', '10.123', 'abc', '2000000']) { campi['fondo-minimo'].value = v; await campi['fondo-salva'].onclick(); }
    assert.strictEqual(scritti.length, 0);
    for (const v of ['300', '0', '']) { campi['fondo-minimo'].value = v; await campi['fondo-salva'].onclick(); }
    assert.deepStrictEqual(scritti, [[1, 'cassa', 300], [1, 'cassa', 0], [1, 'cassa', 0]]);
    assert.strictEqual(app.fondoCassaMinimo(1), 0);
  });
});

describe('UNIT — audit 2026-12-27: modifiche altrui subito dopo il salvataggio, subentro nel piano rate, riepilogo del preventivo', () => {
  it('146: se un altro cambia la voce fra il salvataggio e la rilettura, il salvataggio dopo si ferma', async () => {
    const app = loadApp();
    const t = (ms) => ({ toMillis: () => ms }), ref = { path: 'buildings/1/expenses/5' }, nuovo = { path: 'buildings/1/expenses/6' };
    const server = { [ref.path]: { titolo: 'Mia', _updatedBy: 'io', _updatedAt: t(200) }, [nuovo.path]: { titolo: 'Nuova', _updatedBy: 'altri', _updatedAt: t(300) } };
    app._fb = { getDocFromServer: async (r) => ({ exists: () => true, data: () => server[r.path] }) };
    const mia = [ref, { titolo: 'Mia', _updatedBy: 'io' }, { merge: true }];
    const versioni = app.__get('_versioni'); versioni.cm_spese = new Map([[ref.path, 100]]);
    await app.aggiornaVersioni('cm_spese', [mia]);
    assert.strictEqual(versioni.cm_spese.get(ref.path), 200);
    const leggi = (r) => app._fb.getDocFromServer(r);
    await app.controllaConflitti('cm_spese', [mia], leggi);
    server[ref.path] = { titolo: 'Di un altro', _updatedBy: 'altri', _updatedAt: t(300) };
    await app.aggiornaVersioni('cm_spese', [mia, [nuovo, { titolo: 'Nuova', _updatedBy: 'io' }, null]]);
    await assert.rejects(app.controllaConflitti('cm_spese', [mia], leggi), /modificata da un'altra persona/);
    await assert.rejects(app.controllaConflitti('cm_spese', [[nuovo, { titolo: 'x' }, { merge: true }]], leggi), /modificata da un'altra persona/);
  });
  it('128: dopo un subentro e un nuovo piano le rate previste più il pagato fanno il totale delle spese', async () => {
    const quote = (o) => Object.entries(o).map(([id, perc]) => ({ id: Number(id), perc, locked: false }));
    const spesa = (id, data, split) => ({ id, data, titolo: 'S' + id, categoria: 'altro', tipoSpesa: 'ordinaria', preventivo: '1200', consuntivo: '', edificioId: 1, split });
    const mk = (st, now) => { const a = loadApp({ now }); a.__set('state', { ...a.__get('state'), edificioAttivo: 1, edifici: [{ id: 1, nome: 'E' }], fornitori: [], page: 'entrate', filterAnno: 2027, filterAnni: [2027], delibere: [], user: { id: 102, nome: 'Bruno', isAdmin: true, canEdit: true, edificioId: 1 }, ...st }); return a; };
    const conferma = async (a) => {
      let s = null; a.save = (k, v) => { s = v; }; a.setState = (p) => a.__set('state', { ...a.__get('state'), ...p });
      const b = {}; a.document.getElementById = (id) => (id === 'btn-conferma-rate-piano' ? b : null); a.document.querySelectorAll = () => [];
      a.bindAzioniEntrate(); await b.onclick(); return Array.from(s);
    };
    const esce = { id: 101, nome: 'Anna', edificioId: 1 }, altri = [{ id: 102, nome: 'Bruno', edificioId: 1 }, { id: 103, nome: 'Carlo', edificioId: 1 }];
    const prima = [spesa(1, '2027-03-15', quote({ 101: 40, 102: 30, 103: 30 })), spesa(2, '2027-09-15', quote({ 101: 40, 102: 30, 103: 30 }))];
    for (const [pagate, giorno] of [[0, '2027-07-10'], [1, '2027-07-10'], [2, '2027-07-10'], [1, '2027-04-10']]) {
      let entrate = await conferma(mk({ condomini: [esce, ...altri], spese: prima, entrate: [] }, '2027-01-02T10:00:00'));
      const date = [...new Set(entrate.map((e) => e.data))].sort();
      entrate = entrate.map((e) => (date.indexOf(e.data) < pagate ? { ...e, previsionale: false } : e));
      const spese = [{ ...prima[0], consuntivo: '1200' }, { ...prima[1], split: quote({ 101: 0, 104: 40, 102: 30, 103: 30 }) }];
      const condomini = [{ ...esce, dataUscita: giorno, disabled: true }, { id: 104, nome: 'Dora', edificioId: 1, dataIngresso: giorno }, ...altri];
      const dopo = await conferma(mk({ condomini, spese, entrate }, giorno + 'T10:00:00'));
      const tot = dopo.reduce((a, e) => a + (Number(e.importo) || 0), 0);
      assert.ok(Math.abs(tot - 2400) <= 0.05, pagate + ' ' + giorno + ': ' + tot);
    }
  });
});

describe('UNIT — copie e file senza scheda (audit 2026-12-27, gruppo 13)', () => {
  const F = (n, s = 'allegati') => 'buildings/1/' + s + '/' + n;
  const ORA = Date.parse('2026-12-27T12:00:00Z'), vecchio = '2026-11-01T10:00:00Z';
  // Archivio e schede finti: raccolte = { 'buildings/1/expenses': [record] }.
  const finto = (raccolte, file) => {
    const via = [];
    const fb = { db: {}, storage: {}, collection: (_d, ...p) => p.join('/'), ref: (_s, p) => p,
      getDocsFromServer: async (p) => { const l = raccolte[p]; if (l instanceof Error) throw l; return { docs: (l || []).map((r) => ({ id: String(r.id), data: () => r })) }; },
      listAll: async (p) => ({ items: Object.keys(file).filter((f) => f.startsWith(p + '/')).map((f) => ({ fullPath: f, name: f.split('/').pop() })) }),
      getMetadata: async (f) => ({ size: 10, timeCreated: file[f.fullPath], contentType: 'application/pdf' }),
      deleteObject: async (p) => { via.push(p); delete file[p]; } };
    const app = loadApp(); app._fb = app.window._fb = fb;
    return { app, via, raccolte, file };
  };
  const base = () => finto({ buildings: [{ id: 1 }, { id: 2 }],
    'buildings/1/expenses': [{ id: 1, allegati: [{ storagePath: F('1_usato.pdf') }] }, { id: 2, _deleted: true, allegati: [{ storagePath: F('2_eliminata.pdf') }, { storagePath: F('1_usato.pdf') }] }],
    'buildings/1/documents': [{ id: 3, allegati: [{ storagePath: F('3_polizza.pdf', 'documenti') }] }],
    'buildings/2/works': [{ id: 4, allegati: [{ storagePath: F('4_altrove.pdf') }] }] },
  { [F('1_usato.pdf')]: vecchio, [F('2_eliminata.pdf')]: vecchio, [F('3_polizza.pdf', 'documenti')]: vecchio, [F('4_altrove.pdf')]: vecchio,
    [F('5_perso.pdf')]: '2026-10-01T10:00:00Z', [F('6_recente.pdf')]: '2026-12-25T10:00:00Z' });

  it('185: elenca solo i file che nessuna scheda viva cita, di nessun condominio; quelli recenti si contano e basta', async () => {
    const o = await base().app.cercaFileOrfani(1, ORA);
    assert.deepStrictEqual(Array.from(o.file, (f) => [f.nome, f.motivo]), [['perso.pdf', 'nessuna scheda'], ['eliminata.pdf', 'scheda eliminata']]);
    assert.strictEqual(o.recenti, 1);
  });
  it('185: se una raccolta non si legge ci si ferma, non si dichiara orfano nulla', async () => {
    const p = base(); p.raccolte['buildings/2/works'] = new Error('rete');
    await assert.rejects(p.app.cercaFileOrfani(1, ORA), /rete/);
    await assert.rejects(p.app.eliminaFileOrfani(1, [F('5_perso.pdf')]), /rete/);
    assert.deepStrictEqual(p.via, []);
  });
  it('185: prima di eliminare si ricontrolla: un file tornato in uso resta', async () => {
    const p = base();
    p.raccolte['buildings/1/minutes'] = [{ id: 9, allegati: [{ storagePath: F('5_perso.pdf') }] }];
    const e = await p.app.eliminaFileOrfani(1, [F('5_perso.pdf'), F('2_eliminata.pdf'), F('1_usato.pdf')]);
    assert.deepStrictEqual([Array.from(e.eliminati), e.inUso, e.errori], [[F('2_eliminata.pdf')], 2, 0]);
    assert.deepStrictEqual(p.via, [F('2_eliminata.pdf')]);
  });
  it('185: il nome del file non diventa codice nella pagina', () => {
    const app = loadApp(); app.__set('state', { ...app.__get('state'), edificioAttivo: 1 });
    const h = app.renderFileOrfani({ edId: 1, recenti: 0, file: [{ nome: '"><img src=x onerror=alert(1)>', size: 1, caricato: vecchio, motivo: 'nessuna scheda' }] });
    assert.ok(!h.includes('<img'), h);
    assert.ok(!app.renderFileOrfani({ edId: 2, recenti: 0, file: [{ nome: 'altro condominio', size: 1 }] }).includes('altro condominio'));
  });
  it('180: il backup manuale porta le impostazioni di ogni condominio e il ripristino le rimette firmate', async () => {
    const imp = { millesimi: { attivo: true, aggiornatoDa: 'x', aggiornatoIl: 1 }, cassa: { minimo: 10, aggiornatoDa: 'x', aggiornatoIl: 1 } };
    const p = finto({ 'buildings/1/impostazioni': Object.entries(imp).map(([id, v]) => ({ id, ...v })) }, {});
    p.app._fb.getDocsFromServer = async (q) => ({ docs: q === 'buildings/1/impostazioni' ? Object.entries(imp).map(([id, v]) => ({ id, data: () => v })) : [] });
    p.app.__set('state', { ...p.app.__get('state'), edifici: [{ id: 1, nome: 'Uno' }] });
    const b = JSON.parse(JSON.stringify(await p.app.leggiImpostazioniBackup()));
    assert.deepStrictEqual(b, { 1: { millesimi: { attivo: true }, cassa: { minimo: 10 } } });
    const scritte = [];
    Object.assign(p.app._fb, { auth: { currentUser: { uid: 'io' } }, serverTimestamp: () => 'TS' });
    p.app.scriviImpostazione = async (ed, nome, dati) => { if (nome === 'cassa') throw new Error('no'); scritte.push([ed, nome, dati]); };
    assert.strictEqual(await p.app.ripristinaImpostazioni({ ...b, 7: { cassa: { minimo: 1 } } }), 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(scritte)), [['1', 'millesimi', { attivo: true, aggiornatoDa: 'io', aggiornatoIl: 'TS' }]]);
  });
});

describe('UNIT — storico delle email: chi non è stato raggiunto', () => {
  const disegna = (voce) => {
    const app = loadApp();
    const box = { innerHTML: '' };
    app.document.getElementById = (id) => (id === 'email-storico' ? box : null);
    app.__set('_storicoEmail', { at: 0, voci: [{ tipo: 'avviso', oggetto: 'Prova', n: 2, destinatari: [{ id: 1, nome: 'Anna' }, { id: 2, nome: 'Bruno' }], ...voce }] });
    app.disegnaStoricoEmail();
    return box.innerHTML;
  };
  it('"in parte": il non raggiunto sta a parte, non fra chi l\'ha ricevuta; testo con escape', () => {
    const html = disegna({ stato: 'in parte', errori: [{ id: 2, nome: 'Bruno', errore: 'Indirizzo <b>' }] });
    assert.match(html, /Chi l'ha ricevuta<\/summary><p>Anna<\/p>/);
    assert.match(html, /Non raggiunti: Bruno \(Indirizzo &lt;b&gt;\)/);
  });
  it('"inviata": elenco come prima; "errore": non dice che qualcuno l\'ha ricevuta', () => {
    assert.match(disegna({ stato: 'inviata' }), /Chi l'ha ricevuta<\/summary><p>Anna, Bruno<\/p><\/details>/);
    assert.ok(!/ricevuta/.test(disegna({ stato: 'errore' })));
  });
  it('messaggio dopo l\'invio: segno di spunta solo se qualcuno è stato raggiunto', () => {
    const app = loadApp();
    assert.match(app.esitoInvio({ inviati: 1, errori: [{ nome: 'Bruno' }] }), /^✅ .*1 non riuscite \(Bruno\)/);
    assert.match(app.esitoInvio({ inviati: 0, errori: [{ nome: 'Bruno' }] }), /^⚠️ /);
  });
});
