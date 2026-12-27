// Valori "prima e dopo" delle voci del registro modifiche (auditTrail in index.js).
// Un valore corto si conserva intero. Oltre MAX_VALUE_LEN si conserva solo la parte che cambia: tagliando
// l'inizio, un testo lungo o una tabella millesimale risultavano uguali prima e dopo (audit 2026-12-27).
const MAX_VALUE_LEN = 500;
const MAX_PARTE = 4000;   // tetto della parte che cambia: il documento del registro resta piccolo
const CONTORNO = 40;      // caratteri uguali tenuti intorno alla parte cambiata di un testo

// Serializzazione con chiavi ordinate, per confrontare due versioni di un campo.
function stableStringify(v) {
  if (v && typeof v.toDate === 'function') return JSON.stringify(v.toDate().toISOString());
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
  }
  return JSON.stringify(v ?? null);
}

const testo = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
function clip(v, max = MAX_VALUE_LEN) {
  const s = v === undefined ? null : testo(v);
  if (s == null) return null;
  return s.length > max ? s.slice(0, max) + '…' : (typeof v === 'string' ? v : JSON.parse(s));
}

const oggetto = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.toDate !== 'function';

function testoCambiato(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const da = Math.max(0, i - CONTORNO), coda = Math.max(0, j - CONTORNO);
  const taglia = (s) => (da ? '…' : '') + s.slice(da, s.length - coda) + (coda ? '…' : '');
  return [taglia(a), taglia(b)];
}

// Tiene solo ciò che è diverso: [prima, dopo]. Gli elementi di un elenco con un id si confrontano fra loro
// (id e nome restano, per sapere di cosa si parla); gli altri risultano tolti o aggiunti.
function parteDiversa(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return testo(a).length + testo(b).length > MAX_VALUE_LEN ? testoCambiato(a, b) : [a, b];
  if (oggetto(a) && oggetto(b)) {
    const da = {}, al = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (stableStringify(a[k]) === stableStringify(b[k])) continue;
      const [x, y] = k in a && k in b ? parteDiversa(a[k], b[k]) : [a[k], b[k]];
      if (k in a) da[k] = x ?? null;
      if (k in b) al[k] = y ?? null;
    }
    return [da, al];
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const conId = (l) => l.every((x) => oggetto(x) && x.id != null) && new Set(l.map((x) => String(x.id))).size === l.length;
    if (conId(a) && conId(b)) {
      const mb = new Map(b.map((x) => [String(x.id), x])), da = [], al = [];
      const chi = (x) => ({ id: x.id, ...Object.fromEntries(['nome', 'label', 'titolo'].filter((k) => x[k] != null).map((k) => [k, x[k]])) });
      a.forEach((x) => {
        const y = mb.get(String(x.id));
        if (!y) { da.push(x); return; }
        mb.delete(String(x.id));
        if (stableStringify(x) === stableStringify(y)) return;
        const [p, q] = parteDiversa(x, y);
        da.push({ ...chi(x), ...p }); al.push({ ...chi(y), ...q });
      });
      return [da, [...al, ...mb.values()]];
    }
    const sa = new Set(a.map(stableStringify)), sb = new Set(b.map(stableStringify));
    return [a.filter((x) => !sb.has(stableStringify(x))), b.filter((x) => !sa.has(stableStringify(x)))];
  }
  return [a, b];
}

// { from, to } per una voce del registro; parziale: true se manca la parte rimasta uguale.
function cambiamento(prima, dopo) {
  const lungo = (v) => v !== undefined && v !== null && testo(v).length > MAX_VALUE_LEN;
  if (!lungo(prima) && !lungo(dopo)) return { from: clip(prima), to: clip(dopo) };
  if (prima == null || dopo == null) return { from: clip(prima, MAX_PARTE), to: clip(dopo, MAX_PARTE) };
  const [a, b] = parteDiversa(prima, dopo);
  return { from: clip(a, MAX_PARTE), to: clip(b, MAX_PARTE), parziale: true };
}

module.exports = { cambiamento, clip, stableStringify, MAX_VALUE_LEN };
