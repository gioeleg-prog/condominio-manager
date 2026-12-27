// Email al Super Admin per ogni nomina o revoca di un amministratore (decisione del 2026-12-27).
// Una per evento (serviceAlerts/ruolo_{id}), al massimo MAX_GIORNO in 24 ore: qualcuno che accende e spegne
// lo stesso permesso non deve consumare i messaggi giornalieri della casella. Le altre restano nel registro.
// Un'email non partita non ferma nulla: la segnala il controllo delle 7:30 (controllo.js).
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { posta } = require('./notifiche');
const { interni } = require('./controllo');

const { EMULATORE, spedisci, pagina, escHtml, unaRiga, uscitaArrivata } = posta;
const MAX_GIORNO = 20;
const PIEDE = 'Avviso automatico di Condominio Manager per il Super Admin: arriva a ogni nomina o revoca di un amministratore. Tutte le modifiche sono in Impostazioni › Stato del servizio.';

const amministra = (m) => !!m && m._deleted !== true && m.isAdmin === true && !m.disabled && !uscitaArrivata(m);

async function avvisaRuolo({ id, buildingId, persona, attore, nominato }) {
  const db = getFirestore();
  try {
    const ora = Date.now();
    const recenti = (await db.collection('serviceAlerts').where('creatoIl', '>=', new Date(ora - 86400000)).get()).docs
      .filter((d) => d.data().tipo === 'ruolo' && d.id !== `ruolo_${id}`).length;
    if (recenti >= MAX_GIORNO) { console.warn('avvisaRuolo: troppi avvisi nelle ultime 24 ore, email non inviata'); return 'troppi'; }
    const [edificio, a] = await Promise.all([db.doc(`buildings/${buildingId}`).get(), interni.destinatari()]);
    const nome = unaRiga(edificio.data()?.nome || 'Condominio ' + buildingId, 100);
    const titolo = nominato ? 'Nuovo amministratore' : 'Amministratore revocato';
    const frase = `${unaRiga(persona || 'Una persona', 100)} ${nominato ? 'ora amministra' : 'non amministra più'} il condominio «${nome}».`;
    const righe = [frase, `Modifica fatta da: ${unaRiga(attore, 100)}.`, ...(recenti === MAX_GIORNO - 1 ? ['Molte nomine in un giorno: per le prossime 24 ore non arriveranno altre email. Controlla il registro.'] : [])];
    const oggetto = unaRiga(`Condominio Manager: ${titolo.toLowerCase()}, ${nome}`, 160);
    const ref = db.doc(`serviceAlerts/ruolo_${id}`);
    if (await interni.prenota(ref, { tipo: 'ruolo', oggetto, destinatari: a, stato: 'in invio', simulata: EMULATORE, inInvioDal: FieldValue.serverTimestamp() }, ora)) return 'già inviata';
    if (!a.length) { await ref.update({ stato: 'nessun destinatario' }); return 'nessun destinatario'; }
    try {
      await spedisci({ a, oggetto, html: pagina('Condominio Manager', titolo, righe.map((r) => `<p style="font-size:15px;line-height:1.55;margin:0 0 10px">${escHtml(r)}</p>`).join(''), PIEDE), testo: [...righe, PIEDE].join('\n\n') });
      await ref.update({ stato: EMULATORE ? 'simulata' : 'inviata', inviataIl: FieldValue.serverTimestamp() });
      return 'inviata';
    } catch (e) { await ref.update({ stato: 'errore', errore: unaRiga(e.message, 300) }); throw e; }
  } catch (e) {
    console.error('avvisaRuolo', e.message);
    return 'errore';
  }
}

module.exports = { avvisaRuolo, amministra, MAX_GIORNO };
