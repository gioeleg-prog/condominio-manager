// Sposta le motivazioni di disattivazione dalla scheda del condomino allo spazio dei soli amministratori.
// Logica in scripts/lib/note-migration.js (la stessa usata dai test).
// Va eseguito DOPO le regole con riservati/ e il merge dell'app che le legge lì. Non stampa mai il testo delle
// note né i nomi. Il --project va sempre passato. Senza --esegui non scrive nulla.
//   node scripts/separa-note.js --project=<id>            (prova, nessuna scrittura)
//   node scripts/separa-note.js --project=<id> --esegui   (sposta)
const { adminDb } = require('./lib/firebase-admin');
const { separaNote } = require('./lib/note-migration');

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.match(/^--([^=]+)(?:=(.*))?$/)).filter(Boolean)
  .map((m) => [m[1], m[2] === undefined ? true : m[2]]));
if (!args.project) {
  console.error('Uso: node scripts/separa-note.js --project=<id> [--esegui]');
  process.exit(1);
}

(async () => {
  console.log(`Progetto ${args.project}${args.esegui ? '' : ' (PROVA: nessuna scrittura)'}`);
  const db = adminDb(args.project);
  const esito = await separaNote(db, { dryRun: !args.esegui, log: (l) => console.log('  ' + l) });
  if (args.esegui) {
    const restano = (await separaNote(db, { dryRun: true })).daSpostare;
    console.log(restano ? `\nATTENZIONE: ${restano} note sono ancora nella scheda.` : '\nNOTE SPOSTATE E VERIFICATE.');
    process.exit(restano ? 1 : 0);
  }
  process.exit(esito.conflitti.length ? 1 : 0);
})().catch((e) => { console.error(e.message || e); process.exit(2); });
