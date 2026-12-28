// Rimette nell'app i file mancanti prendendoli dalla copia su Google Drive (functions/drive-file.js).
// Non sovrascrive mai un file presente. Senza --confirm mostra soltanto cosa farebbe.
//
//   node scripts/restore-file-drive.js --project=<id>                          (anteprima di tutti i mancanti)
//   node scripts/restore-file-drive.js --project=<id> --solo-citati            (solo quelli che una scheda mostra)
//   node scripts/restore-file-drive.js --project=<id> --filtro=123_fattura     (solo i percorsi che lo contengono)
//   node scripts/restore-file-drive.js --project=<id> --filtro=… --confirm     (ripristino)
//
//   … --filtro=123_fattura --versione=<codice> --confirm                        (una versione precisa)
//   … --versione=<codice> --salva-in=<file sul computer>                        (la scarica soltanto)
//
// Se di un file esistono più versioni l'anteprima le elenca con data e codice: senza --versione quel file non
// si ripristina, per non rimettere quella sbagliata.
// Comprende i file cancellati dall'app negli ultimi 90 giorni: con --confirm usare --solo-citati
// (dopo un ripristino dei dati) o --filtro, altrimenti tornano tutti. Torna il file, non la riga che lo mostra: se è stata tolta anche quella, va ripresa dal backup
// dei dati (scripts/restore-backup.js) oppure si riallega il file a mano.
// Credenziali del Drive: dal segreto DRIVE_BACKUP del progetto, oppure --credenziali=<file.json>.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { adminDb, FieldValue, getStorage } = require('./lib/firebase-admin');
const req = require('module').createRequire(path.join(__dirname, '..', 'functions', 'package.json'));
const { ripristinaFile } = req('./drive-file');
const { allineaFile } = req('./documenti');
const { fileCitati } = req('./file-citati');

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.match(/^--([^=]+)(?:=(.*))?$/)).filter(Boolean).map((m) => [m[1], m[2] ?? true]));
if (typeof args.project !== 'string' || !/^[a-z0-9-]+$/.test(args.project)) {
  console.error('Uso: node scripts/restore-file-drive.js --project=<id> [--filtro=<testo>] [--solo-citati] [--credenziali=<file.json>] [--bucket=<nome>] [--confirm]');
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
  const versione = typeof args.versione === 'string' ? args.versione : '';
  if (typeof args['salva-in'] === 'string') {
    if (fs.existsSync(args['salva-in'])) throw new Error('Il file ' + args['salva-in'] + ' esiste già: scegli un altro nome.');
    const { nome, dati } = await ripristinaFile(leggiCredenziali(), bucket, { versione, scarica: true });
    fs.writeFileSync(args['salva-in'], dati);
    console.log(`Scaricato ${nome} in ${args['salva-in']}. Nell'app non è cambiato nulla.`);
    process.exit(0);
  }
  const soloPercorsi = args['solo-citati'] === true ? await fileCitati(db) : null;
  const r = await ripristinaFile(leggiCredenziali(), bucket, { conferma, filtro, versione, soloPercorsi });
  if (soloPercorsi) console.log(`File citati dalle schede: ${soloPercorsi.size}. Si guardano solo quelli.`);
  const elenca = (l) => l.forEach((x) => { console.log('  ' + x.nome); x.versioni.forEach((v) =>
    console.log(`    --versione=${v.versione}  copiata il ${new Date(v.copiataIl).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}, ${Math.ceil(v.size / 1024)} KB${v.sparitoIl ? ', non più nell\'app dal ' + v.sparitoIl : ''}`)); });
  console.log(`Copie sul Drive: ${r.copie}. File mancanti nell'app${filtro ? ` che contengono "${filtro}"` : ''}: ${r.mancanti.length}`);
  r.mancanti.forEach((m) => console.log(`  ${m.nome} (${Math.ceil(m.size / 1024)} KB)${m.sparitoIl ? ' — non più nell\'app dal ' + m.sparitoIl : ''}`));
  if (r.daScegliere.length) { console.log('Con più versioni, da scegliere con --versione:'); elenca(r.daScegliere); }
  if (r.sostituiti.length) { console.log('Presenti nell\'app, con versioni precedenti da scaricare (--versione e --salva-in):'); elenca(r.sostituiti); }
  if (!conferma) { console.log('Anteprima: nessuna scrittura. Aggiungi --confirm per ripristinare su ' + args.project + '.'); process.exit(0); }
  if (r.ripristinati) await db.collection('auditEvents').add({ type: 'backup.restored', file: 'File da Google Drive', docs: r.ripristinati, actorUid: process.env.USERNAME || 'script', at: FieldValue.serverTimestamp() });
  console.log(`Ripristinati ${r.ripristinati} file.`);
  // I file della pagina Documenti tornano chiusi: si riaprono quelli di una scheda mostrata a tutti.
  for (const b of new Set(r.percorsi.map((p) => /^buildings\/([^/]+)\/documenti\//.exec(p)?.[1]).filter(Boolean))) {
    for (const d of (await db.collection(`buildings/${b}/documents`).get()).docs) if ((d.data().allegati || []).some((a) => r.percorsi.includes(a?.storagePath))) await allineaFile(bucket, d.ref);
  }
  r.errori.forEach((e) => console.error('NON ripristinato: ' + e));
  process.exit(r.errori.length ? 2 : 0);
})().catch((e) => { console.error(e.message || e); process.exit(2); });
