// Rimette nell'app i file mancanti prendendoli dalla copia su Google Drive (functions/drive-file.js).
// Non sovrascrive mai un file presente. Senza --confirm mostra soltanto cosa farebbe.
//
//   node scripts/restore-file-drive.js --project=<id>                          (anteprima di tutti i mancanti)
//   node scripts/restore-file-drive.js --project=<id> --filtro=123_fattura     (solo i percorsi che lo contengono)
//   node scripts/restore-file-drive.js --project=<id> --filtro=… --confirm     (ripristino)
//
// Comprende i file cancellati dall'app negli ultimi 90 giorni: con --confirm usare --filtro, o tornano
// tutti. Torna il file, non la riga che lo mostra: se è stata tolta anche quella, va ripresa dal backup
// dei dati (scripts/restore-backup.js) oppure si riallega il file a mano.
// Credenziali del Drive: dal segreto DRIVE_BACKUP del progetto, oppure --credenziali=<file.json>.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { adminDb, FieldValue, getStorage } = require('./lib/firebase-admin');
const req = require('module').createRequire(path.join(__dirname, '..', 'functions', 'package.json'));
const { ripristinaFile } = req('./drive-file');

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.match(/^--([^=]+)(?:=(.*))?$/)).filter(Boolean).map((m) => [m[1], m[2] ?? true]));
if (typeof args.project !== 'string' || !/^[a-z0-9-]+$/.test(args.project)) {
  console.error('Uso: node scripts/restore-file-drive.js --project=<id> [--filtro=<testo>] [--credenziali=<file.json>] [--bucket=<nome>] [--confirm]');
  process.exit(1);
}
function leggiCredenziali() {
  if (typeof args.credenziali === 'string') return fs.readFileSync(args.credenziali, 'utf8');
  const r = spawnSync('npx', ['-y', 'firebase-tools@15', 'functions:secrets:access', 'DRIVE_BACKUP', '--project', args.project], { encoding: 'utf8', shell: true });
  const m = /\{[\s\S]*\}/.exec(r.stdout || '');
  if (r.status !== 0 || !m) throw new Error('Non riesco a leggere il segreto DRIVE_BACKUP del progetto ' + args.project + '.');
  return m[0];
}
(async () => {
  const db = adminDb(args.project);
  const bucket = getStorage().bucket(typeof args.bucket === 'string' ? args.bucket : args.project + '.firebasestorage.app');
  const conferma = args.confirm === true, filtro = typeof args.filtro === 'string' ? args.filtro : '';
  const r = await ripristinaFile(leggiCredenziali(), bucket, { conferma, filtro });
  console.log(`Copie sul Drive: ${r.copie}. File mancanti nell'app${filtro ? ` che contengono "${filtro}"` : ''}: ${r.mancanti.length}`);
  r.mancanti.forEach((m) => console.log(`  ${m.nome} (${Math.ceil(m.size / 1024)} KB)${m.sparitoIl ? ' — non più nell\'app dal ' + m.sparitoIl : ''}`));
  if (!conferma) { console.log('Anteprima: nessuna scrittura. Aggiungi --confirm per ripristinare su ' + args.project + '.'); process.exit(0); }
  if (r.ripristinati) await db.collection('auditEvents').add({ type: 'backup.restored', file: 'File da Google Drive', docs: r.ripristinati, actorUid: process.env.USERNAME || 'script', at: FieldValue.serverTimestamp() });
  console.log(`Ripristinati ${r.ripristinati} file.`);
  if (r.mancanti.some((m) => /\/documenti\//.test(m.nome))) console.log('File della pagina Documenti: tornano visibili ai soli amministratori. Per quelli mostrati a tutto il condominio, apri il documento con "Modifica" e salva.');
  r.errori.forEach((e) => console.error('NON ripristinato: ' + e));
  process.exit(r.errori.length ? 2 : 0);
})().catch((e) => { console.error(e.message || e); process.exit(2); });
