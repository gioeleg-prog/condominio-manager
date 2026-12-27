// Ripristina un backup creato da dailyBackup (functions/backup.js).
// Il --project va sempre passato esplicitamente. Prima di scrivere mostra
// cosa contiene il file e chiede --confirm.
//
// Uso:
//   node scripts/restore-backup.js --project=<id> --file=<percorso locale .json o .json.gz>   (anteprima)
//   node scripts/restore-backup.js --project=<id> --file=<percorso locale .json> --confirm    (ripristino)
//
// Il file si scarica dalla console Firebase → Storage → backups/ (.json), oppure dal
// Google Drive di notifichecondominio@ → cartella "Backup Condominio" (.json.gz).
// Sovrascrive i documenti presenti nel backup; non cancella quelli assenti.
// I file della pagina Documenti tornano aperti o chiusi come dice la scheda ripristinata: lo fanno le Cloud
// Functions pubblicate (functions/documenti.js) subito dopo la scrittura, e di nuovo ogni notte.
// I file allegati non sono nel backup: alla fine si elencano quelli che una scheda cita e nell'archivio mancano, con
// il comando per riprenderli dalla copia su Drive (scripts/restore-file-drive.js --solo-citati).
// I permessi degli account non sono nel backup: alla fine si riportano alle schede ripristinate, solo in meno
// (functions/permessi.js, riallineaDopoRipristino). Chi dovrebbe averne di più viene elencato: si alza dall'app.
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const { adminDb, FieldValue, getStorage } = require('./lib/firebase-admin');
const req = require('module').createRequire(path.join(__dirname, '..', 'functions', 'package.json'));
const { restoreBackup } = req('./backup');
const { riallineaDopoRipristino } = req('./permessi');
const { citatiMancanti } = req('./file-citati');

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.match(/^--([^=]+)(?:=(.*))?$/)).filter(Boolean)
  .map((m) => [m[1], m[2] === undefined ? true : m[2]]));
if (!args.project || !args.file) {
  console.error('Uso: node scripts/restore-backup.js --project=<id> --file=<backup.json | backup.json.gz> [--confirm]');
  process.exit(1);
}
const grezzo = fs.readFileSync(args.file);
const backup = JSON.parse((/\.gz$/i.test(args.file) ? zlib.gunzipSync(grezzo) : grezzo).toString('utf8'));
console.log(`Backup del ${backup.createdAt}: ${backup.docs} documenti in ${Object.keys(backup.collections).join(', ')}`);
if (!args.confirm) { console.log('Anteprima: nessuna scrittura. Aggiungi --confirm per ripristinare su ' + args.project + '.'); process.exit(0); }

(async () => {
  const db = adminDb(args.project);
  const n = await restoreBackup(db, backup);
  await db.collection('auditEvents').add({ type: 'backup.restored', file: path.basename(args.file),
    backupCreatedAt: backup.createdAt, docs: n, actorUid: process.env.USERNAME || 'script', at: FieldValue.serverTimestamp() });
  console.log(`Ripristinati ${n} documenti su ${args.project}.`);
  // Un errore qui non annulla il ripristino, ma va visto: finché non è a posto qualcuno può avere permessi di troppo.
  const p = await riallineaDopoRipristino('ripristino').catch((e) => { throw new Error('Dati ripristinati, ma permessi degli account NON riallineati: ' + (e.message || e) + '\nRilancia lo stesso comando.'); });
  console.log(`Permessi degli account: ${p.ridotti.length} ridotti.`);
  p.ridotti.forEach((x) => console.log(`  - ${x.uid}: da ${x.da} a ${x.a || 'nessuno'}`));
  if (p.daAlzare.length) console.log('Hanno meno permessi della loro scheda: controllali in Condomini, da Super Admin.');
  p.daAlzare.forEach((x) => console.log(`  - ${x.uid}: la scheda (condominio ${x.buildingId}) dice ${x.a}`));
  // Solo un controllo: un errore qui non tocca il ripristino già fatto.
  try {
    const mancano = await citatiMancanti(db, getStorage().bucket(typeof args.bucket === 'string' ? args.bucket : args.project + '.firebasestorage.app'));
    if (!mancano.length) console.log('File allegati: ci sono tutti.');
    else {
      console.log(`ATTENZIONE: ${mancano.length} file citati dalle schede mancano nell'archivio:`);
      mancano.forEach((x) => console.log('  - ' + x));
      console.log(`Per riprenderli dal Drive: node scripts/restore-file-drive.js --project=${args.project} --solo-citati (anteprima, poi --confirm)`);
    }
  } catch (e) { console.log('File allegati NON controllati: ' + (e.message || e) + '\nControllali con: node scripts/restore-file-drive.js --project=' + args.project + ' --solo-citati'); }
  process.exit(0);
})().catch((e) => { console.error(e.message || e); process.exit(2); });
