// Prepara in dist/ i soli file del sito, per Firebase Hosting (firebase.json). Il resto del repository (script, test,
// funzioni, regole) non va mai pubblicato: si copia un elenco chiuso, non "tutto tranne".
// Parte da solo prima di ogni pubblicazione di Hosting: la CLI indica il progetto in GCLOUD_PROJECT, e da quello si
// sceglie la configurazione, così la pagina di prova non può finire in produzione o viceversa.
// A mano, solo per guardare il risultato:  node scripts/prepara-sito.js --project=<id>
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

// Il sito sta in progetti suoi, sul piano gratuito e senza carta: Hosting non può generare addebiti. Dati, accessi e
// funzioni restano nei progetti di sempre, indicati dalla configurazione. Quei progetti non compaiono qui apposta:
// pubblicarci il sito per sbaglio si ferma subito.
const PROGETTI = {
  'neridarimini-sito': { pagina: 'index.html', config: 'js/config.js' },
  'neridarimini-sito-prova': { pagina: 'index.staging.html', config: 'js/config.staging.js' },
};
const CARTELLE = ['css', 'js', 'img', 'fonts'];
const FILE = ['manifest.webmanifest'];

function prepara(progetto, dest = path.join(root, 'dist')) {
  const scelta = Object.hasOwn(PROGETTI, progetto || '') ? PROGETTI[progetto] : null;
  if (!scelta) throw new Error(`Progetto non riconosciuto: ${progetto || '(nessuno)'}. Previsti: ${Object.keys(PROGETTI).join(', ')}`);
  // L'altra configurazione non si pubblica; e la pagina deve caricare proprio la sua.
  const altre = Object.values(PROGETTI).map((p) => p.config).filter((c) => c !== scelta.config);
  const html = fs.readFileSync(path.join(root, scelta.pagina), 'utf8');
  if (!html.includes(`src="${scelta.config}?v=`) || altre.some((c) => html.includes(`src="${c}`))) throw new Error(`${scelta.pagina} non carica ${scelta.config}: esegui node scripts/sync-staging.js`);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, 'index.html'), html);
  for (const f of FILE) fs.copyFileSync(path.join(root, f), path.join(dest, f));
  for (const c of CARTELLE) {
    fs.cpSync(path.join(root, c), path.join(dest, c), { recursive: true,
      filter: (da) => !altre.includes(path.relative(root, da).split(path.sep).join('/')) });
  }
  return dest;
}

if (require.main === module) {
  const arg = process.argv.find((a) => a.startsWith('--project='));
  try { console.log('Sito pronto in ' + prepara(arg ? arg.slice(10) : process.env.GCLOUD_PROJECT)); }
  catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { prepara, PROGETTI };
