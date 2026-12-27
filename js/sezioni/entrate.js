// Entrate e quote: versamenti, rate previsionali, piano rate e relativo grafico.
// Script classico: condivide le variabili globali con gli altri file di js/ (ordine in index.html).

function renderEntrateMobileCards(items, canEdit) {
  if (!items.length) return `<div class="empty">${svgEmpty()}<p>Nessun versamento registrato</p></div>`;
  return `<div class="mobile-card-list">
    ${items.map(e => {
      const cond = trovaPerId(state.condomini, e.condominoId)||{nome:'Sconosciuto',color:'var(--text2)'};
      const cat  = trovaPerId(getCategorie(), e.categoria)||{label:'—'};
      return `<div class="entrata-mobile-card ${e.previsionale?'previsionale-entrata':''}">
        <div class="avatar" style="${avatarStyle(cond.color)};width:38px;height:38px;font-size:13px;flex-shrink:0">${initials(cond.nome)}</div>
        <div class="emc-info">
          <div class="emc-name">${esc(cond.nome)} ${e.previsionale?'<span class="prev-badge">🔮 Prev.</span>':''}</div>
          <div class="emc-meta">${esc(e.data)} · ${esc(cond.appartamento)}${e.descrizione?' · '+esc(e.descrizione):''}</div>
          <span class="badge ${e.previsionale?'badge-amber':'badge-green'}" style="font-size:10px;margin-top:3px;display:inline-flex">${esc(cat.label)}</span>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
          <div class="emc-amount">${fmt(e.importo)}</div>
          ${e.importoPrevisto!=null && Math.abs(parseFloat(e.importoPrevisto)-parseFloat(e.importo))>=0.01 ? `<div style="font-size:10px;color:var(--text2)">previsto ${fmt(e.importoPrevisto)}</div>` : ''}
          ${e.previsionale && canEdit ? `<button class="btn-valida" data-valida-entrata="${e.id}">✅ Valida</button>` : ''}
          ${canEdit ? `<button class="allegato-btn" data-edit-entrata="${e.id}" style="font-size:13px" title="Modifica">✏️</button>` : ''}
          ${canEdit ? `<button class="allegato-btn danger" data-del-entrata="${e.id}" style="font-size:13px" title="Elimina">🗑</button>` : ''}
        </div>
      </div>`;
    }).join('')}
  </div>`;
}

// ===========================
// ENTRATE
// ===========================
function renderEntrate() {
  const canEdit = canUserEdit(state.user);
  const myEdId2 = getUserEdificio(state.user);
  let items = state.entrate.filter(e => e.edificioId === state.edificioAttivo);
  // Anni scelti con i pulsanti (uno o più; nessuno = tutti).
  const anniSel = anniSelezionati();
  items = items.filter(e=>inAnniSelezionati(e.data, anniSel));
  // I saldi per condomino non dipendono dalla ricerca (che vale per tutte le pagine): si calcolano sui versamenti degli anni scelti.
  const itemsAnni = items;
  if (state.searchQ) items = items.filter(e=>{
    const cond = trovaPerId(state.condomini, e.condominoId)||{nome:''};
    return cond.nome.toLowerCase().includes(state.searchQ.toLowerCase())||e.descrizione?.toLowerCase().includes(state.searchQ.toLowerCase());
  });
  items = [...items].sort((a,b)=>new Date(b.data)-new Date(a.data));
  // Totali per condomino in un solo passaggio sui versamenti, nello stesso
  // ordine dei vecchi filter+reduce (stessa somma al centesimo): prima tre
  // passaggi su tutti i versamenti per ogni condomino.
  const totCond = new Map();
  itemsAnni.forEach(e => {
    let t = totCond.get(e.condominoId);
    if (!t) { t = { tot: 0, versato: 0, previsto: 0 }; totCond.set(e.condominoId, t); }
    const v = importoNum(e.importo);
    t.tot = t.tot + v;
    if (e.previsionale) t.previsto = t.previsto + v; else t.versato = t.versato + v;
  });
  // Totale in verde = solo versamenti reali; le rate previste sono indicate a parte.
  const totale = items.filter(e=>!e.previsionale).reduce((a,e)=>a+importoNum(e.importo),0);
  const totalePrevisto = items.filter(e=>e.previsionale).reduce((a,e)=>a+importoNum(e.importo),0);

  const anni = getAnni();
  // Chi ha fatto parte del condominio negli anni scelti (anche se poi è uscito per un subentro), o vi ha versamenti.
  // ── Calcoli quota per condomino con split reali ──────────────────────────
  const _allSpeseEnt = state.spese.filter(s => !s.edificioId || s.edificioId === state.edificioAttivo);
  const speseAnno = _allSpeseEnt.filter(s=>inAnniSelezionati(s.data, anniSel));
  const nAttiviEnt = state.condomini.filter(c=>c.edificioId===state.edificioAttivo&&!c.disabled&&!c.superAdmin).length || 1;
  // Riporto dagli anni scelti: tutti gli anni NON scelti prima dell'ultimo anno scelto (con "Tutti" è zero).
  const annoMaxEnt    = anniSel.length ? anniSel[anniSel.length - 1] : 0;
  const nelRiportoEnt = (d) => { const a = annoDi(d); return a < annoMaxEnt && !anniSel.includes(a); };
  // Anche chi è uscito prima, se ha ancora un debito o un credito (stesso criterio del Bilancio "Per condomino").
  const haSaldoAperto = (c) => anniSel.length
    ? Math.abs(riportoCondomino(c.id, nelRiportoEnt, nAttiviEnt)) > 0.005 || haQuotaNelleSpese(c.id, speseAnno)
    : speseAnno.some(s => Math.abs(quotaSuSpesa(s, c.id, importoNum(s.consuntivo||s.preventivo), nAttiviEnt)) > 0.005);
  const perCondomino = state.condomini.filter(c=>c.edificioId===state.edificioAttivo&&!c.superAdmin
    && ((anniSel.length ? anniSel.some(a=>attivoNellAnno(c,a)) : !c.disabled) || totCond.has(c.id) || haSaldoAperto(c))).map(c=>{
    const tot = totCond.get(c.id)?.tot || 0;
    return {...c, totale:tot};
  });

  // Quota per ogni condomino usando split reali — divisa tra ord/straord
  function getQuotaCondomino(condId) {
    let ord = 0, straord = 0, ordPrev = 0, straordPrev = 0;
    speseAnno.forEach(s => {
      const hasCons = importoNum(s.consuntivo) > 0;
      const hasPrev = importoNum(s.preventivo) > 0;
      const refActual = importoNum(s.consuntivo);
      const refFull   = importoNum(s.consuntivo||s.preventivo);
      const getPerc = (ref) => quotaSuSpesa(s, condId, ref, nAttiviEnt); // regola comune (js/core/utils.js)
      if (hasCons) {
        if (s.tipoSpesa==='straordinaria') straord += getPerc(refActual);
        else ord += getPerc(refActual);
      }
      if (hasPrev && !hasCons) {
        if (s.tipoSpesa==='straordinaria') straordPrev += getPerc(refFull);
        else ordPrev += getPerc(refFull);
      }
    });
    return { ord, straord, ordPrev, straordPrev,
      totActual: ord + straord,
      totFull:   ord + straord + ordPrev + straordPrev };
  }

  return `
  <div>
    <div class="page-header">
      <div><div class="page-title">Entrate / Quote ${btnGuida()}</div><div class="page-sub">${items.length} versamenti</div></div>
      <div style="display:flex;gap:.5rem;flex-wrap:wrap">
      ${canUserAdmin(state.user)?`<button class="btn btn-secondary" id="btn-email-promemoria">📧 Invia promemoria</button>`:''}
      ${waAttivo('promemoria')?`<button class="btn btn-secondary" id="btn-wa-promemoria">💬 Promemoria WhatsApp</button>`:''}
      ${canEdit?`<button class="btn btn-primary" style="width:auto" id="btn-add-entrata">+ Registra versamento</button>`:''}
      </div>
    </div>

    <div class="spese-filters">
      <input type="text" class="spese-filter-search" placeholder="🔍 Cerca condomino…" id="search-entrate" value="${esc(state.searchQ)}">
    </div>
    ${renderSegnalazioniEditor('entrata')}
    ${renderFiltroAnni('filterAnni', anni, { nota: anniSel.length > 1 ? 'importi sommati' : '' })}

    <div class="card" style="margin-bottom:1.5rem">
      <div class="card-header">
        <h3>Stato versamenti per condomino (${etichettaAnni(anniSel)})</h3>
      </div>
      <div style="padding:.75rem 1.25rem 1rem">
        <!-- Legenda -->
        <div style="display:flex;gap:1.25rem;flex-wrap:wrap;margin-bottom:1rem;font-size:12px">
          <div style="display:flex;align-items:center;gap:5px"><div style="width:10px;height:10px;border-radius:2px;background:var(--green)"></div><span style="color:var(--text2)">Versato (reale)</span></div>
          <div style="display:flex;align-items:center;gap:5px"><div style="width:10px;height:10px;border-radius:2px;background:var(--accent-fill)"></div><span style="color:var(--text2)">Quota ord. (actual)</span></div>
          <div style="display:flex;align-items:center;gap:5px"><div style="width:10px;height:10px;border-radius:2px;background:var(--purple)"></div><span style="color:var(--text2)">Quota straord. (actual)</span></div>
          <div style="display:flex;align-items:center;gap:5px"><div style="width:10px;height:10px;border-radius:2px;background:var(--purple-border);opacity:.6"></div><span style="color:var(--text2)">Da consuntivare (prev.)</span></div>
        </div>

        <div class="condomini-grid" style="grid-template-columns:repeat(auto-fill,minmax(240px,1fr))">
          ${perCondomino.map(c=>{
            const versato       = totCond.get(c.id)?.versato || 0;
            const versatoPrev   = totCond.get(c.id)?.previsto || 0;
            const q             = getQuotaCondomino(c.id);
            // Riporto per questo condomino: tutti gli anni NON scelti che vengono
            // prima dell'ultimo anno scelto. Con un anno solo sono gli anni precedenti;
            // con anni non consecutivi entrano anche quelli in mezzo, così il saldo
            // resta la cassa vera a fine periodo; con "Tutti" è zero (già cumulativo).
            const nelRiporto    = nelRiportoEnt;
            const annoSel      = anniSel.length === 1 ? anniSel[0] : 0; // per l'etichetta "Versato <anno>"
            const riporto       = riportoCondomino(c.id, nelRiporto, nAttiviEnt);
            const diffActual    = versato - q.totActual;
            const saldoCassa    = riporto + diffActual;  // saldo reale con riporto
            const diffFull      = riporto + versato + versatoPrev - q.totFull; // con il riporto, come il saldo reale
            const percActual    = q.totActual>0 ? Math.min(100,Math.round(versato/q.totActual*100)) : 0;
            const percFull      = q.totFull>0   ? Math.min(100,Math.round((versato+versatoPrev)/q.totFull*100)) : 0;
            const coloreBar     = percActual>=100?'var(--green)':percActual>=60?'var(--amber)':'var(--red)';
            const statoOK       = saldoCassa >= 0;

            return `<div class="condomino-card">
              <!-- HEADER -->
              <div class="head">
                <div class="avatar" style="${avatarStyle(c.color)}">${initials(c.nome)}</div>
                <div style="flex:1;min-width:0">
                  <div class="name">${esc(c.nome)}</div>
                  <div class="apt">${esc(c.appartamento)}</div>
                </div>
                <span class="badge ${statoOK?'badge-green':'badge-red'}" style="font-size:10px">${statoOK?'✓ OK':'⚠ Scoperto'}</span>
              </div>

              <!-- SEZIONE 1: CASSA REALE -->
              <div style="background:var(--surface2);border-radius:var(--radius-sm);padding:.625rem .75rem;margin-bottom:.5rem">
                <div style="font-size:10px;font-weight:700;color:var(--green);letter-spacing:.06em;margin-bottom:5px">💰 INCASSI (ACTUAL)</div>
                <div class="row"><span>${annoSel ? 'Versato ' + annoSel : 'Versato ' + etichettaAnni(anniSel)}</span><span style="font-weight:600;color:var(--green)">${fmt(versato)}</span></div>
                ${riporto!==0?`<div class="row"><span style="color:var(--text2);font-size:12px">Riporto anni prec.</span><span style="font-size:12px;color:${riporto>=0?'var(--green)':'var(--red)'}">${riporto>=0?'+':''}${fmt(riporto)}</span></div>`:''}
                ${versatoPrev>0?`<div class="row"><span style="color:var(--purple);font-size:12px">🔮 Previsionali attesi</span><span style="font-size:12px;color:var(--purple)">${fmt(versatoPrev)}</span></div>`:''}
              </div>

              <!-- SEZIONE 2: SPESE ACTUAL -->
              <div style="padding:.5rem 0;border-top:1px solid var(--border)">
                <div style="font-size:10px;font-weight:700;color:var(--red);letter-spacing:.06em;margin-bottom:5px">📋 QUOTA SPESE (ACTUAL)</div>
                ${q.ord>0?`<div class="row" style="font-size:12px"><span style="color:var(--accent)">Ordinarie</span><span style="color:var(--accent)">${fmt(q.ord)}</span></div>`:''}
                ${q.straord>0?`<div class="row" style="font-size:12px"><span style="color:var(--purple)">Straordinarie</span><span style="color:var(--purple)">${fmt(q.straord)}</span></div>`:''}
                <div class="row" style="font-weight:700;border-top:1px dashed var(--border);margin-top:3px;padding-top:3px">
                  <span>Totale dovuto</span><span>${fmt(q.totActual)}</span>
                </div>
              </div>

              <!-- SEZIONE 3: SALDO REALE -->
              <div style="padding:.5rem 0;border-top:2px solid var(--border)">
                <div class="row" style="font-weight:700;font-size:14px">
                  <span>Saldo reale${riporto!==0?' (con riporto)':''}</span>
                  <span style="color:${saldoCassa>=0?'var(--green)':'var(--red)'}">${saldoCassa>=0?'+':''}${fmt(saldoCassa)}</span>
                </div>
                <div style="margin-top:5px">
                  <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text2);margin-bottom:3px">
                    <span>Copertura actual</span><span style="font-weight:600;color:${coloreBar}">${percActual}%</span>
                  </div>
                  <div class="progress-wrap">
                    <div class="progress-fill" style="width:${percActual}%;background:${coloreBar}"></div>
                  </div>
                </div>
              </div>

              <!-- SEZIONE 4: FORECAST aggregato (solo totali, dettaglio in fondo pagina) -->
              ${q.ordPrev>0||q.straordPrev>0?`
              <div style="padding:.5rem 0;border-top:1px solid var(--purple-border);margin-top:.25rem">
                <div style="font-size:10px;font-weight:700;color:var(--purple);letter-spacing:.06em;margin-bottom:5px">🔮 FORECAST</div>
                ${q.ordPrev>0?`<div class="row" style="font-size:12px;color:var(--purple)"><span>Ordinarie</span><span>${fmt(q.ordPrev)}</span></div>`:''}
                ${q.straordPrev>0?`<div class="row" style="font-size:12px;color:var(--purple)"><span>Straordinarie</span><span>${fmt(q.straordPrev)}</span></div>`:''}
                <div class="row" style="font-weight:700;color:var(--teal);border-top:1px dashed var(--purple-border);margin-top:3px;padding-top:3px">
                  <span>Quota proiettata</span><span>${fmt(q.totFull)}</span>
                </div>
                <div class="row" style="font-size:12px">
                  <span style="color:var(--text2)">Saldo proiettato</span>
                  <span style="font-weight:600;color:${diffFull>=0?'var(--green)':'var(--red)'}">${diffFull>=0?'+':''}${fmt(diffFull)}</span>
                </div>
                <div style="margin-top:5px">
                  <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text2);margin-bottom:3px">
                    <span>Copertura proiettata</span><span style="font-weight:600;color:var(--purple)">${percFull}%</span>
                  </div>
                  <div class="progress-wrap">
                    <div class="progress-fill" style="width:${percActual}%;background:${coloreBar}"></div>
                    <div style="width:${Math.max(0,percFull-percActual)}%;background:var(--purple);opacity:.35;height:100%"></div>
                  </div>
                </div>
              </div>`:''}
            </div>`;
          }).join('')}
        </div>
      </div>
    </div>

    <!-- DETTAGLIO SPESE FORECAST PRO-CAPITE -->
    ${(()=>{
      const speseAperte = speseAnno.filter(s=>importoNum(s.consuntivo)===0 && importoNum(s.preventivo)>0);
      if (speseAperte.length === 0) return '';
      return '<div class="card" style="margin-bottom:1rem">' +
        '<div class="card-header"><h3>🔮 Dettaglio spese forecast — quota per condomino</h3>' +
        '<span style="font-size:12px;color:var(--text2)">' + speseAperte.length + ' spese da consuntivare</span></div>' +
        '<div class="table-wrap"><table>' +
        '<thead><tr>' +
        '<th>Spesa</th><th>Tipo</th><th>Preventivo</th>' +
        perCondomino.map(c=>'<th style="text-align:right;font-size:11px">' + initials(c.nome) + '<br><span style="font-weight:400;color:var(--text2)">' + esc(c.appartamento) + '</span></th>').join('') +
        '</tr></thead><tbody>' +
        speseAperte.map(s=>{
          const ref = importoNum(s.preventivo);
          const quoteCond = perCondomino.map(c=>{
            const q = quotaSuSpesa(s, c.id, ref, nAttiviEnt);
            return '<td style="text-align:right;font-size:12px;color:var(--purple)">' + fmt(q) + '</td>';
          }).join('');
          return '<tr>' +
            '<td style="font-weight:500;font-size:13px">' + esc(s.titolo) + '</td>' +
            '<td><span class="badge ' + (s.tipoSpesa==='straordinaria'?'badge-purple':'badge-blue') + '" style="font-size:10px">' + (s.tipoSpesa==='straordinaria'?'Straord.':'Ord.') + '</span></td>' +
            '<td style="text-align:right;color:var(--amber);font-weight:500">' + fmt(ref) + '</td>' +
            quoteCond +
          '</tr>';
        }).join('') +
        '<tr style="border-top:2px solid var(--border);font-weight:700">' +
        '<td>Totale forecast</td><td></td>' +
        '<td style="text-align:right;color:var(--amber)">' + fmt(speseAperte.reduce((a,s)=>a+importoNum(s.preventivo),0)) + '</td>' +
        perCondomino.map(c=>{
          const tot = speseAperte.reduce((a,s)=>{
            const ref=importoNum(s.preventivo);
            return a + quotaSuSpesa(s, c.id, ref, nAttiviEnt);
          },0);
          return '<td style="text-align:right;color:var(--purple)">' + fmt(tot) + '</td>';
        }).join('') +
        '</tr></tbody></table></div></div>';
    })()}

    ${anniSel.length === 1 ? renderPianoRateBox(anniSel[0], canEdit) : (canEdit && anniSel.length > 1 ? '<div class="alert alert-info" style="font-size:13px;margin-bottom:1rem">📅 Il piano rate si calcola su un anno alla volta: lascia acceso un solo anno per vederlo.</div>' : '') /* con più anni o "Tutti" il piano non compare */}

    <div class="card">
      <div class="card-header"><h3>Tutti i versamenti</h3><div style="text-align:right"><strong style="color:var(--green)">${fmt(totale)}</strong>${totalePrevisto > 0 ? `<div style="font-size:11px;color:var(--purple)">+ ${fmt(totalePrevisto)} previsti</div>` : ''}</div></div>
      ${renderEntrateMobileCards(items.slice(0, righeMostrate('entrate')), canEdit)}
      <div class="table-wrap">
        ${items.length===0?`<div class="empty">${svgEmpty()}<p>Nessun versamento registrato</p></div>`:
        `<table>
          <thead><tr>
            ${canEdit?'<th style="width:90px">Azioni</th>':''}
            <th>Data</th><th>Condomino</th><th>Descrizione</th><th>Categoria</th><th>Importo</th><th>Stato</th>
          </tr></thead>
          <tbody>
          ${items.slice(0, righeMostrate('entrate')).map(e=>{
            const cond = trovaPerId(state.condomini, e.condominoId)||{nome:'Sconosciuto',color:'var(--text2)'};
            const cat  = trovaPerId(getCategorie(), e.categoria)||{label:e.categoria||'—'};
            return `<tr style="${e.previsionale?'background:var(--amber-light);':''}">
              ${canEdit?`<td><div class="inline-actions">
                <button class="btn btn-secondary btn-sm" data-edit-entrata="${e.id}" title="Modifica versamento">✏️</button>
                <button class="btn btn-danger btn-sm" data-del-entrata="${e.id}" title="Elimina versamento">🗑</button>
              </div></td>`:''}
              <td style="white-space:nowrap;font-size:13px">${esc(e.data)}</td>
              <td><div style="display:flex;align-items:center;gap:8px">
                <div class="avatar" style="${avatarStyle(cond.color)};width:28px;height:28px;font-size:11px">${initials(cond.nome)}</div>
                <div>
                  <div style="font-size:13px;font-weight:500">${esc(cond.nome)}</div>
                  <div style="font-size:11px;color:var(--text2)">${esc(cond.appartamento)}</div>
                </div>
              </div></td>
              <td style="font-size:13px"><div class="testo-2-righe" style="max-width:260px" title="${esc(e.descrizione||'')}">${esc(e.descrizione||'—')}</div></td>
              <td><span class="badge badge-green" style="font-size:10px">${esc(cat.label)}</span></td>
              <td class="${e.previsionale?'':'amount-pos'}" style="font-weight:700;color:${e.previsionale?'var(--amber)':'var(--green)'}">
                ${fmt(e.importo)}
                ${e.importoPrevisto!=null && Math.abs(parseFloat(e.importoPrevisto)-parseFloat(e.importo))>=0.01 ? `<div style="font-size:10px;font-weight:400;color:var(--text2)">previsto ${fmt(e.importoPrevisto)}</div>` : ''}
              </td>
              <td>${e.previsionale
                ? `<span class="prev-badge">🔮 Prev.</span>`
                : `<span class="badge badge-green" style="font-size:10px">✓ Effettivo</span>`}
                ${e.previsionale && canEdit ? `<button class="btn-valida" data-valida-entrata="${e.id}" style="margin-top:3px;font-size:11px">✅</button>` : ''}
              </td>
            </tr>`;
          }).join('')}
          </tbody>
        </table>`}
      </div>
      ${pulsanteAltreRighe('entrate', items.length)}
    </div>
  </div>`;
}

// Chi può comparire in un versamento: gli attivi e, in fondo, chi non lo è più (paga ancora i suoi arretrati).
// L'intestatario già salvato resta sempre in elenco, altrimenti riaprendo la scheda si perdeva.
function opzioniCondominoVersamento(scelto) {
  const tutti = state.condomini.filter(c => c.edificioId === state.edificioAttivo && !c.superAdmin);
  const voce = (c, nota = '') => `<option value="${esc(c.id)}" ${String(c.id) === String(scelto) ? 'selected' : ''}>${esc(c.nome)} — ${esc(c.appartamento)}${nota}</option>`;
  const usciti = tutti.filter(c => c.disabled);
  const ignoto = scelto != null && scelto !== '' && !tutti.some(c => String(c.id) === String(scelto));
  return tutti.filter(c => !c.disabled).map(c => voce(c)).join('')
    + (usciti.length ? `<optgroup label="Non più attivi">${usciti.map(c => voce(c, ' (non più attivo)')).join('')}</optgroup>` : '')
    + (ignoto ? `<option value="${esc(scelto)}" selected>Persona non più in elenco</option>` : '');
}

function renderModalEntrata(d) {
  const isPrevisionale = d?.previsionale || false;
  const isEdit = !!d?.id;
  const condominiList = (state.condomini.filter(c => c.edificioId === state.edificioAttivo)).filter(c=>!c.disabled && !c.superAdmin);
  const catOptions = getCategorie().filter(c=>c.tipo==='entrata'||c.tipo==='ordinaria').map(c=>`<option value="${c.id}" ${c.id===d?.categoria?'selected':''}>${esc(c.label)}</option>`).join('');

  return `
  <div class="modal-overlay" id="modal-overlay">
    <div class="modal" style="max-width:560px">
      <div class="modal-header">
        <h2>${isEdit && isPrevisionale ? '✅ Valida versamento' : isEdit ? 'Modifica versamento' : 'Registra versamento'}</h2>
        <button class="modal-close" id="modal-close">✕</button>
      </div>
      <div class="modal-body">

        <!-- Toggle effettivo/previsionale (solo su nuovo) -->
        ${!isEdit ? `
        <div style="display:flex;gap:.5rem;margin-bottom:1rem;background:var(--surface2);border-radius:var(--radius-sm);padding:4px">
          <button id="tab-effettivo" class="btn ${!isPrevisionale?'btn-primary':'btn-secondary'} btn-sm" style="flex:1">💰 Effettivo</button>
          <button id="tab-previsionale" class="btn ${isPrevisionale?'btn-primary':'btn-secondary'} btn-sm" style="flex:1">🔮 Previsionale / Rate</button>
        </div>` : ''}
        <input type="hidden" id="m-previsionale" value="${isPrevisionale&&!isEdit?'1':'0'}">

        <!-- INFO PREVISIONALE -->
        <div id="prev-info" style="display:${isPrevisionale&&!isEdit?'block':'none'};margin-bottom:.75rem">
          <div class="alert alert-warning" style="font-size:13px">🔮 I versamenti previsionali compaiono nel cashflow ma non nel saldo reale. Validali in seguito quando il pagamento arriva.</div>
        </div>

        <!-- SEZIONE RATE (solo previsionale nuovo) -->
        <div id="rate-section" style="display:${isPrevisionale&&!isEdit?'block':'none'}">
          <div style="font-weight:600;font-size:14px;margin-bottom:.75rem">📅 Piano versamenti (fino a 4 rate)</div>

          <!-- Condomino e categoria comuni a tutte le rate -->
          <div class="form-row" style="margin-bottom:.75rem">
            <div class="field">
              <label>Condomino *</label>
              <select id="m-condo">
                <option value="">— Seleziona —</option>
                ${condominiList.map(c=>`<option value="${c.id}">${esc(c.nome)} — ${esc(c.appartamento)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Categoria</label>
              <select id="m-cat"><option value="quote">Quote condominiali</option>${catOptions}</select>
            </div>
          </div>
          <div class="field" style="margin-bottom:1rem">
            <label>Descrizione comune</label>
            <input type="text" id="m-desc" placeholder="Es. Piano rate 2026" value="${esc(d?.descrizione||'')}">
          </div>

          <!-- Le 4 rate -->
          ${[1,2,3,4].map(i=>`
          <div class="rata-row" id="rata-row-${i}" style="display:${i<=2?'flex':'none'};align-items:center;gap:.5rem;margin-bottom:.5rem;padding:.625rem .75rem;background:var(--surface2);border-radius:var(--radius-sm)">
            <div style="font-size:12px;font-weight:600;color:var(--accent);min-width:20px">R${i}</div>
            <div class="field" style="flex:1;margin:0">
              <input type="date" id="rata-data-${i}" value="${i===1?ymdLocale(new Date()):''}">
            </div>
            <div class="field" style="flex:1;margin:0">
              <input type="number" id="rata-importo-${i}" placeholder="€ importo" min="0" step="0.01" style="width:100%">
            </div>
            <button class="allegato-btn" id="rata-toggle-${i+1}" title="${i<4?'Aggiungi rata '+(i+1):''}">
              ${i<4?'➕':''}
            </button>
          </div>`).join('')}

          <div id="rate-totale" style="font-size:13px;color:var(--text2);text-align:right;margin-top:.25rem">
            Totale: <strong id="rate-totale-val">€ 0,00</strong>
          </div>
        </div>

        <!-- VERSAMENTO SINGOLO (effettivo o modifica) -->
        <div id="singolo-section" style="display:${!isPrevisionale||isEdit?'block':'none'}">
          <div class="form-row">
            <div class="field">
              <label>Condomino *</label>
              <select id="m-condo-s">
                <option value="">— Seleziona —</option>
                ${opzioniCondominoVersamento(d?.condominoId)}
              </select>
            </div>
            <div class="field"><label>Data *</label><input type="date" id="m-data-s" value="${esc(d?.data||ymdLocale(new Date()))}"></div>
          </div>
          <div class="form-row">
            <div class="field">
              <label>Importo (€) *</label>
              <input type="number" id="m-importo-s" value="${esc(d?.importo||'')}" placeholder="0.00" min="0" step="0.01">
            </div>
            <div class="field">
              <label>Categoria</label>
              <select id="m-cat-s"><option value="quote">Quote condominiali</option>${catOptions}</select>
            </div>
          </div>
          <div class="field"><label>Descrizione</label><input type="text" id="m-desc-s" value="${esc(d?.descrizione||'')}" placeholder="Es. Acconto spese 2024…"></div>
        </div>

        <div id="entrata-err" class="alert alert-warning" style="display:none;margin-top:.5rem"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="modal-cancel">Annulla</button>
        ${isEdit && isPrevisionale
          ? `<button class="btn btn-secondary" id="modal-salva-prevista">💾 Salva, resta prevista</button>
             <button class="btn btn-success" id="modal-save">✅ Valida come effettivo</button>`
          : `<button class="btn btn-primary" id="modal-save">💾 ${isPrevisionale?'Pianifica rate':'Registra'}</button>`}
      </div>
    </div>
  </div>`;
}

// Di chi è il rosso di cassa con cui parte il piano (decisione del 2026-12-26): di chi ha versato
// meno delle sue quote, in proporzione all'arretrato; chi è in regola non paga per gli altri.
// Stessi movimenti del saldo di partenza: reali fino all'anno del piano (compreso, se è in corso);
// per un anno futuro anche spese ancora aperte e versamenti previsti degli anni in mezzo.
// Restituisce Map id -> importo; quel che resta fuori non ha un intestatario.
function debitoCassaPerCondomino(debito, anno, nAttivi) {
  const quote = new Map();
  if (!(debito > 0)) return quote;
  const annoOggi = new Date().getFullYear();
  const futuro = anno > annoOggi;
  const edOk = (r) => !r.edificioId || r.edificioId === state.edificioAttivo;
  const inMezzo = (d) => annoDi(d) >= annoOggi && annoDi(d) < anno;
  const arretrati = state.condomini.filter(c => c.edificioId === state.edificioAttivo && !c.superAdmin).map(c => {
    let saldo = riportoCondomino(c.id, (d) => futuro ? annoDi(d) < anno : annoDi(d) <= anno, nAttivi);
    if (futuro) {
      saldo += state.entrate.filter(e => edOk(e) && e.previsionale && e.condominoId === c.id && inMezzo(e.data)).reduce((a, e) => a + importoNum(e.importo), 0)
             - state.spese.filter(s => edOk(s) && inMezzo(s.data) && !(importoNum(s.consuntivo) > 0)).reduce((a, s) => a + quotaSuSpesa(s, c.id, importoNum(s.preventivo), nAttivi), 0);
    }
    return { id: c.id, arretrato: Math.max(0, -saldo) };
  }).filter(x => x.arretrato >= 0.005);
  const tot = arretrati.reduce((a, x) => a + x.arretrato, 0);
  const fattore = tot > 0 ? Math.min(1, debito / tot) : 0;
  arretrati.forEach(x => quote.set(x.id, Math.round(x.arretrato * fattore * 100) / 100));
  // Arrotondamento: il centesimo che avanza va all'arretrato più grande.
  const scarto = Math.round((debito - [...quote.values()].reduce((a, v) => a + v, 0)) * 100) / 100;
  if (scarto && Math.abs(scarto) <= arretrati.length * 0.01 + 0.0001) {
    const primo = arretrati.reduce((a, x) => x.arretrato > a.arretrato ? x : a);
    quote.set(primo.id, Math.round((quote.get(primo.id) + scarto) * 100) / 100);
  }
  return quote;
}

function calcolaPianoRate(anno, nRate = 3) {
  const MARGINE_GIORNI = 15;
  const MIN_GIORNI_TRA_RATE = 30;
  const oggi = new Date(); oggi.setHours(0,0,0,0);

  // Non ha senso generare un piano per un anno già chiuso
  if (anno < oggi.getFullYear()) {
    return { coperto:false, annoPassato:true, saldoPartenza:0, totDaRaccogliere:0, rate:[], nAttivi:0, margineGiorni:MARGINE_GIORNI };
  }

  const edId = state.edificioAttivo;
  // Stesso criterio di filtro edificio usato nel resto della pagina Entrate (include i dati "legacy" senza edificioId)
  const allSpese   = state.spese.filter(s => !s.edificioId || s.edificioId === edId);
  const allEntrate = state.entrate.filter(e => !e.edificioId || e.edificioId === edId);

  // ── 1. Saldo di partenza: riporto anni precedenti + movimenti reali già avvenuti nell'anno ──
  // Per un anno futuro: saldo stimato a inizio anno, cioè la cassa di oggi meno
  // le spese ancora da consuntivare e più i versamenti previsti prima di quell'anno
  // (prima si usava la sola cassa di oggi e le rate risultavano troppo basse).
  let saldoPartenza = getSaldoStimatoInizioAnno(anno).stimato;
  const speseRealizzateAnno   = allSpese.filter(s => annoDi(s.data)===anno && importoNum(s.consuntivo)>0);
  const entrateRealizzateAnno = allEntrate.filter(e => !e.previsionale && annoDi(e.data)===anno);
  saldoPartenza += entrateRealizzateAnno.reduce((a,e)=>a+importoNum(e.importo),0)
                 - speseRealizzateAnno.reduce((a,s)=>a+importoNum(s.consuntivo),0);
  saldoPartenza = Math.round(saldoPartenza*100)/100;
  // Cassa già in rosso (decisione del 2026-12-26): il debito si aggiunge UNA volta sola, alla prima
  // rata, e si mostra a parte. Le rate per le spese si calcolano come se la cassa partisse da zero:
  // prima il ribilanciamento sommava il debito a ogni tentativo, fino a sei volte.
  // Sotto 1 € è solo l'arrotondamento delle rate: non si chiede nulla.
  const debitoPartenza = saldoPartenza <= -1 ? -saldoPartenza : 0;
  const cassaIniziale = Math.max(0, saldoPartenza);

  // ── 2. Data della prima rata: 1° gennaio, o oggi se l'anno è già iniziato ──
  const gennaio1 = new Date(anno, 0, 1);
  const dataRata1 = gennaio1 > oggi ? gennaio1 : new Date(oggi);
  const forzataOggi = dataRata1.getTime() !== gennaio1.getTime();

  // ── 3. Condomini attivi e timeline delle uscite previste (solo preventivo, non consuntivate) ──
  const condominiAttivi = state.condomini.filter(c=>c.edificioId===edId && !c.disabled && !c.superAdmin);
  const nAttivi = condominiAttivi.length || 1;

  const speseAperte = allSpese
    .filter(s => annoDi(s.data)===anno)
    .filter(s => importoNum(s.consuntivo)===0 && importoNum(s.preventivo)>0);

  const uscite = speseAperte.map(s => {
    // Data locale (new Date('AAAA-MM-GG') è mezzanotte UTC, cioè l'1 o le 2 di notte
    // in Italia: una spesa del 31 finiva nel grafico del mese dopo).
    const [ya, ma, ga] = String(s.data).split('-').map(Number);
    let d = new Date(ya, ma - 1, ga);
    if (d < dataRata1) d = new Date(dataRata1); // spesa scaduta e non ancora pagata → rischio da subito
    return { data:d, importo:parseFloat(s.preventivo) };
  }).sort((a,b)=>a.data-b.data);

  const totDaRaccogliere = Math.round(uscite.reduce((a,u)=>a+u.importo,0)*100)/100;

  if (totDaRaccogliere <= 0 && debitoPartenza) nRate = 1; // nessuna spesa: basta una rata per il rosso
  if (totDaRaccogliere <= 0 && !debitoPartenza) {
    return { coperto:true, motivoCoperto:'nessuna_spesa', annoPassato:false, saldoPartenza, totDaRaccogliere:0, rate:[], nAttivi, margineGiorni:MARGINE_GIORNI, forzataOggi, dataRata1 };
  }

  // ── 4. Simulatore di cassa: dato un elenco di rate {data, importo}, calcola saldo minimo e prima data di rottura ──
  // Definito qui (prima del posizionamento delle rate) perché serve subito al punto 5 per capire
  // se il saldo attuale, DA SOLO, basta già a coprire tutto l'anno senza bisogno di nuove rate.
  function simula(rateArr) {
    const eventi = [
      ...rateArr.map(r => ({ data:r.data, delta: r.importo, entrata:true })),
      ...uscite.map(u => ({ data:u.data, delta: -u.importo, entrata:false })),
    ].sort((a,b) => a.data - b.data || (a.entrata ? -1 : 1)); // a parità di data, le entrate prima delle uscite
    let bal = cassaIniziale, minBal = bal, dataRottura = null;
    for (const ev of eventi) {
      bal += ev.delta;
      if (bal < minBal) minBal = bal;
      if (bal < 0 && !dataRottura) dataRottura = ev.data;
    }
    return { minBal, dataRottura, saldoFinale: bal };
  }

  // ── 5. Il saldo attuale copre già da solo tutte le spese previsionali dell'anno, senza mai
  //       andare sotto zero? Allora non serve proporre NESSUNA nuova rata, anche se ci sono
  //       spese previsionali > 0 (es. saldo 2568€, spese previste 2211€ → coperto). ──
  const testSenzaRate = simula([]);
  if (!debitoPartenza && testSenzaRate.minBal >= -0.005) {
    return {
      coperto:true, motivoCoperto:'saldo_sufficiente', annoPassato:false,
      saldoPartenza, totDaRaccogliere, rate:[], nAttivi, margineGiorni:MARGINE_GIORNI,
      forzataOggi, dataRata1, saldoMinimoPrevisto: Math.round(testSenzaRate.minBal*100)/100,
    };
  }

  // ── 6. Quota di ciascun condomino sul totale da raccogliere (rispetta gli split % definiti sulle spese, stessa logica usata altrove nell'app) ──
  const quotaCondomino = {};
  condominiAttivi.forEach(c => quotaCondomino[c.id] = 0);
  speseAperte.forEach(s => {
    const ref = importoNum(s.preventivo);
    if (!ref) return;
    condominiAttivi.forEach(c => { quotaCondomino[c.id] += quotaSuSpesa(s, c.id, ref, nAttivi); });
  });

  // Lavori straordinari con delibera (dal 2027): la quota resta a chi c'era alla data della delibera,
  // su TUTTE le rate, anche quelle con scadenza dopo la sua uscita (non si divide per periodo).
  const quotaDelibera = {};
  condominiAttivi.forEach(c => quotaDelibera[c.id] = 0);
  speseAperte.filter(s => deliberaDellaSpesa(s)).forEach(s => {
    const ref = importoNum(s.preventivo);
    if (!ref) return;
    condominiAttivi.forEach(c => { quotaDelibera[c.id] += quotaSuSpesa(s, c.id, ref, nAttivi); });
  });

  // Quote che restano a chi non è attivo (uscito, archiviato): decisione D1, restano sue e il
  // piano le segnala senza addebitarle a nessun altro. Quel che non ha un intestatario
  // (ripartizione incompleta, condomino eliminato) non compare per nome.
  const idAttivi = new Set(condominiAttivi.map(c => c.id));
  const quotaNonAttivi = state.condomini
    .filter(c => c.edificioId===edId && !c.superAdmin && !idAttivi.has(c.id))
    .map(c => {
      let q = 0;
      speseAperte.forEach(s => { const ref = importoNum(s.preventivo); if (ref) q += quotaSuSpesa(s, c.id, ref, nAttivi); });
      return { id:c.id, nome:c.nome, quota:q };
    });
  // Rate previste già a carico di chi non è attivo: restano sue, il ricalcolo non le toglie.
  const rateUscitiEsistenti = allEntrate.filter(e => e.previsionale && e.pianoRataAuto && e.pianoAnno===anno && !idAttivi.has(e.condominoId));

  // ── 7. Posizionamento greedy delle rate: la 1a è fissa, le successive si piazzano
  //       MARGINE_GIORNI prima del primo rischio di rottura previsto ──
  const importoBase = Math.round(totDaRaccogliere / nRate * 100) / 100;
  const rate = [{ n:1, data:new Date(dataRata1), importo:importoBase }];

  for (let i = 2; i <= nRate; i++) {
    const test = simula(rate);
    let prossima;
    if (test.dataRottura) {
      prossima = new Date(test.dataRottura);
      prossima.setDate(prossima.getDate() - MARGINE_GIORNI);
    } else {
      // nessuna criticità prevista con le rate piazzate finora: mantieni comunque
      // una cadenza di fatturazione regolare (più prevedibile per i condomini)
      prossima = new Date(anno, 0, 1);
      prossima.setMonth(Math.round(12 / nRate * (i-1)));
    }
    // Spaziatura minima dalla rata precedente: questa vince SEMPRE, anche sul tetto di
    // fine anno qui sotto — due rate non devono mai poter cadere sulla stessa data.
    const minSucc = new Date(rate[rate.length-1].data);
    minSucc.setDate(minSucc.getDate() + MIN_GIORNI_TRA_RATE);
    if (prossima < minSucc) prossima = minSucc;
    // Tetto: non oltre il 30 novembre, per lasciare tempo di incassare entro l'anno —
    // ma solo se rispettarlo non violerebbe la spaziatura minima appena imposta sopra.
    const capMax = new Date(anno, 10, 30);
    if (prossima > capMax) prossima = (minSucc > capMax) ? minSucc : capMax;
    rate.push({ n:i, data:prossima, importo:importoBase });
  }

  // Una sola grossa spesa a fine anno: la 2a rata cade a ridosso del rischio e la 3a, per la
  // distanza minima, finirebbe dopo la spesa; il ribilanciamento qui sotto caricherebbe allora
  // quasi tutto sulla 1a. Se c'è tempo, si distribuiscono le rate a distanza regolare tra la
  // prima data e l'ultimo giorno utile (stesso margine prima del rischio).
  const testGreedy = simula(rate);
  if (testGreedy.minBal < -0.005 && testGreedy.dataRottura && nRate > 1) {
    const ultimaUtile = new Date(testGreedy.dataRottura);
    ultimaUtile.setDate(ultimaUtile.getDate() - MARGINE_GIORNI);
    const capMax = new Date(anno, 10, 30);
    const fine = ultimaUtile > capMax ? capMax : ultimaUtile;
    const passo = Math.floor(Math.round((fine - dataRata1) / 86400000) / (nRate - 1));
    if (passo >= MIN_GIORNI_TRA_RATE) {
      const regolari = rate.map((r, i) => {
        const data = new Date(dataRata1);
        data.setDate(data.getDate() + passo * i);
        return { ...r, data };
      });
      if (simula(regolari).minBal > testGreedy.minBal) rate.splice(0, rate.length, ...regolari);
    }
  }

  // ── 8. Verifica finale + ribilanciamento: se anche con tutte le rate piazzate si rischia
  //       comunque di andare sotto zero (es. spesa enorme molto ravvicinata), rinforza la 1a
  //       rata e riduci le successive, così il totale complessivo resta invariato ──
  let esito = simula(rate);
  let tentativi = 0;
  while (esito.minBal < 0 && tentativi < 6 && nRate > 1) {
    const mancante = Math.round(-esito.minBal * 100) / 100;
    rate[0].importo = Math.round((rate[0].importo + mancante) * 100) / 100;
    const perAltre = mancante / (nRate - 1);
    for (let i = 1; i < nRate; i++) rate[i].importo = Math.max(0, Math.round((rate[i].importo - perAltre) * 100) / 100);
    esito = simula(rate);
    tentativi++;
  }

  // ── 9. Split per condomino di ciascuna rata, proporzionale alla propria quota totale,
  //       con correzione dell'arrotondamento così il totale della rata torna esatto ──
  // Competenza per periodo (subentri): una rata è di chi fa parte del condominio alla sua
  // data di scadenza (come per ogni spesa ordinaria: conta il giorno). Chi non c'è quel
  // giorno ha 0 (il record resta, con la nota "fuori competenza"); la sua quota di
  // competenza si distribuisce solo sulle rate del suo periodo. Senza subentri nessuno è
  // escluso e il calcolo è quello di sempre.
  const meseNomi = ['','Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic'];
  const dataDi = (r) => ymdLocale(r.data);
  const compRata = rate.map(r => idsDi(condominiAllaData(dataDi(r), edId)));
  const sommaPeriodo = {};   // id -> somma delle rate del suo periodo
  const nelPeriodo = {};     // id -> quante rate cadono nel suo periodo
  condominiAttivi.forEach(c => {
    sommaPeriodo[c.id] = 0; nelPeriodo[c.id] = 0;
    rate.forEach((r, i) => { if (compRata[i].has(c.id)) { sommaPeriodo[c.id] += r.importo; nelPeriodo[c.id]++; } });
  });
  const conEsclusi = condominiAttivi.some(c => nelPeriodo[c.id] < rate.length);
  // Quota che non è di nessun condomino attivo (di chi è già uscito, o senza intestatario): va
  // segnalata (D1) anche quando un altro subentro dell'anno esclude qualcuno da una rata.
  const quotaSenzaAttivi = totDaRaccogliere - condominiAttivi.reduce((a,c) => a + quotaCondomino[c.id], 0);
  const fattoreRate = totDaRaccogliere > 0 ? rate.reduce((a,r)=>a+r.importo,0) / totDaRaccogliere : 0;
  const rateFinali = rate.map((r, i) => {
    const pct = totDaRaccogliere > 0 ? r.importo / totDaRaccogliere : 0;
    const perCondo = condominiAttivi.map(c => {
      const dentro = compRata[i].has(c.id);
      if (nelPeriodo[c.id] === rate.length) {
        return { id:c.id, nome:c.nome, importo: Math.round(quotaCondomino[c.id] * pct * 100) / 100 };
      }
      const quotaOrd = quotaCondomino[c.id] - quotaDelibera[c.id];
      const parteOrd = dentro && sommaPeriodo[c.id] > 0 ? quotaOrd * r.importo / sommaPeriodo[c.id] : 0;
      return { id:c.id, nome:c.nome, fuoriCompetenza: !dentro && quotaDelibera[c.id] < 0.005,
        importo: Math.round((parteOrd + quotaDelibera[c.id] * pct) * 100) / 100 };
    });
    const sommaCondo = perCondo.reduce((a,c)=>a+c.importo,0);
    const scarto = Math.round((r.importo - sommaCondo) * 100) / 100;
    // Si corregge solo l'arrotondamento (al massimo 1 centesimo per condomino). Una differenza
    // maggiore è una quota non attribuita ai condomini attivi: non si carica su nessuno (D1).
    let nonAttribuito = 0;
    let importoTotale = r.importo;
    if (conEsclusi) {
      // Con le esclusioni per periodo il totale della rata è la somma delle quote di chi c'è,
      // più l'eventuale quota non attribuita (come nel caso senza esclusioni).
      if (Math.abs(quotaSenzaAttivi) > condominiAttivi.length * 0.01 + 0.0001) nonAttribuito = Math.round(quotaSenzaAttivi * pct * 100) / 100;
      importoTotale = Math.round((sommaCondo + nonAttribuito) * 100) / 100;
    } else if (perCondo.length && Math.abs(scarto) <= perCondo.length * 0.01 + 0.0001) {
      if (Math.abs(scarto) >= 0.01) perCondo[perCondo.length-1].importo = Math.round((perCondo[perCondo.length-1].importo + scarto) * 100) / 100;
    } else {
      nonAttribuito = scarto;
    }
    const nPartecipanti = Math.max(1, compRata[i].size);
    return {
      n: r.n,
      dataObj: r.data,
      data: ymdLocale(r.data),
      mese: meseNomi[r.data.getMonth()+1],
      importoTotale,
      importoPerCondo: Math.round((conEsclusi ? sommaCondo / nPartecipanti : importoTotale / nAttivi) * 100) / 100,
      perCondomino: perCondo,
      nonAttribuito,
    };
  });
  // Chi ha una quota ma nessuna rata nel proprio periodo: non si crea nulla, la quota
  // resta da regolare quando si inserisce la prossima rata.
  const senzaRataNelPeriodo = conEsclusi
    ? condominiAttivi.filter(c => nelPeriodo[c.id] === 0 && quotaCondomino[c.id] - quotaDelibera[c.id] >= 0.005)
        .map(c => ({ id:c.id, nome:c.nome, quota: Math.round((quotaCondomino[c.id] - quotaDelibera[c.id]) * 100) / 100 }))
    : [];
  if (conEsclusi) rate.forEach((r, i) => { r.importo = rateFinali[i].importoTotale - rateFinali[i].nonAttribuito; }); // il grafico segue quanto si incassa davvero
  // Rosso di cassa: tutto sulla prima rata, a chi ha l'arretrato. La parte di chi non è attivo
  // (o senza intestatario) segue la regola D1: segnalata, non addebitata ad altri.
  const debitoDi = debitoCassaPerCondomino(debitoPartenza, anno, nAttivi);
  if (debitoPartenza) {
    const prima = rateFinali[0];
    let attribuito = 0;
    prima.perCondomino.forEach(c => {
      c.debito = debitoDi.get(c.id) || 0;
      if (!c.debito) return;
      attribuito += c.debito;
      c.importo = Math.round((c.importo + c.debito) * 100) / 100;
      c.fuoriCompetenza = false; // l'arretrato è suo anche se a quella data non c'è più
    });
    const fuori = Math.round((debitoPartenza - attribuito) * 100) / 100;
    prima.debito = debitoPartenza;
    prima.nonAttribuito = Math.round((prima.nonAttribuito + fuori) * 100) / 100;
    prima.importoTotale = Math.round((prima.importoTotale + debitoPartenza) * 100) / 100;
    prima.importoPerCondo = Math.round((prima.importoPerCondo + (conEsclusi ? attribuito : debitoPartenza) / (conEsclusi ? Math.max(1, compRata[0].size) : nAttivi)) * 100) / 100;
    rate[0].importo += conEsclusi ? attribuito : debitoPartenza;
  }
  const totNonAttribuito = Math.round(rateFinali.reduce((a,r)=>a+r.nonAttribuito,0)*100)/100;
  const nonAttribuitoDettaglio = totNonAttribuito > 0.01
    ? quotaNonAttivi.map(x => ({ id:x.id, nome:x.nome, importo: Math.round((x.quota * fattoreRate + (debitoDi.get(x.id) || 0)) * 100) / 100 })).filter(x => x.importo >= 0.005)
    : [];

  // ── 10. Serie mensile del saldo cumulato (per il grafico) ──
  const meseNomiFull = ['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic'];
  const eventiFinali = [
    ...rate.map(r => ({ data:r.data, delta:r.importo })),
    ...uscite.map(u => ({ data:u.data, delta:-u.importo })),
  ].sort((a,b)=>a.data-b.data);
  const serieMensile = meseNomiFull.map((mese, m) => {
    const fine = new Date(anno, m+1, 0); // ultimo giorno del mese
    const bal = eventiFinali.filter(e=>e.data<=fine).reduce((a,e)=>a+e.delta, saldoPartenza);
    return { mese, saldo: Math.round(bal*100)/100 };
  });

  return {
    coperto: false,
    annoPassato: false,
    saldoPartenza,
    totDaRaccogliere,
    debitoPartenza,
    rate: rateFinali,
    nAttivi,
    margineGiorni: MARGINE_GIORNI,
    forzataOggi,
    dataRata1,
    saldoMinimoPrevisto: Math.round(esito.minBal*100)/100,
    ancoraInRottura: esito.minBal < -0.005,
    serieMensile,
    totNonAttribuito,
    nonAttribuitoDettaglio,
    senzaRataNelPeriodo,
    rateUscitiEsistenti: { n: rateUscitiEsistenti.length, importo: Math.round(rateUscitiEsistenti.reduce((a,e)=>a+importoNum(e.importo),0)*100)/100 },
  };
}

// ===========================
// PIANO RATE BOX
// ===========================
function renderPianoRateBox(annoSel, canEdit) {
  if (!canEdit || !annoSel || annoSel === 0) return '';
  const piano = calcolaPianoRate(annoSel);

  if (piano.annoPassato) return '';

  // Proposte già create in precedenza per quest'anno, ancora in sospeso (non validate) —
  // calcolato qui perché serve sia nel caso "coperto" (per offrire la pulizia) sia in quello normale.
  const edId0 = state.edificioAttivo;
  const proposteEsistenti0 = state.entrate.filter(e =>
    (!e.edificioId || e.edificioId === edId0) && e.previsionale && e.pianoRataAuto && e.pianoAnno === annoSel
  );

  if (piano.coperto) {
    const msg = piano.motivoCoperto === 'saldo_sufficiente'
      ? '✅ <strong>Anno ' + annoSel + ' coperto</strong> — ' + (annoSel > new Date().getFullYear() ? 'il saldo stimato a inizio anno' : 'il saldo di cassa attuale') + ' (' + fmt(piano.saldoPartenza) + ') copre già da solo le spese previsionali dell\'anno (' + fmt(piano.totDaRaccogliere) + '), restando sempre sopra zero (minimo previsto ' + fmt(piano.saldoMinimoPrevisto) + '). Nessuna nuova rata necessaria per ora.'
      : '✅ <strong>Anno ' + annoSel + ' coperto</strong> — nessuna spesa previsionale ancora da finanziare con nuove rate.';
    const inConferma0 = state.pianoRateConferma === annoSel;
    const pulizia = proposteEsistenti0.length
      ? (inConferma0
        ? '<div style="margin-top:.625rem;background:var(--purple-light);border:1px solid var(--purple-border);border-radius:var(--radius-sm);padding:.75rem 1rem">' +
          '<div style="font-size:12px;color:var(--purple-strong);margin-bottom:.625rem">Le ' + proposteEsistenti0.length + ' proposte create in precedenza per il ' + annoSel + ' non sono più necessarie: verranno rimosse (i versamenti già validati come reali non vengono toccati). Nessuna nuova rata verrà creata.</div>' +
          '<div style="display:flex;gap:.5rem;flex-wrap:wrap">' +
            '<button class="btn btn-primary btn-sm" id="btn-conferma-rate-piano">🗑️ Rimuovi le ' + proposteEsistenti0.length + ' proposte</button>' +
            '<button class="btn btn-secondary btn-sm" id="btn-annulla-rate-piano">✖️ Annulla</button>' +
          '</div></div>'
        : '<div style="margin-top:.625rem;font-size:12px">⚠️ Ci sono ancora ' + proposteEsistenti0.length + ' versamenti previsionali generati in precedenza, non più necessari. <button class="btn btn-secondary btn-sm" id="btn-crea-rate-piano">Rimuovili</button></div>')
      : '';
    return '<div class="alert alert-success" style="margin-bottom:1rem;font-size:13px">' + msg + pulizia + '</div>';
  }
  if (piano.rate.length === 0) return '';

  const proposteEsistenti = proposteEsistenti0;
  const btnLabel = proposteEsistenti.length
    ? '🔁 Aggiorna proposta (' + proposteEsistenti.length + ' in sospeso)'
    : '➕ Crea versamenti previsionali';
  const inConferma = state.pianoRateConferma === annoSel;
  const nNuovi = piano.rate.reduce((a,r)=>a+r.perCondomino.length, 0);

  const rateHtml = piano.rate.map(function(r) {
    const dettaglioRighe = r.perCondomino.map(c =>
      '<tr><td style="padding:2px 8px 2px 0">' + esc(c.nome) + (c.fuoriCompetenza ? ' <span style="color:var(--text2)">(non c\'è in quella data)</span>' : '') + '</td><td style="padding:2px 0;text-align:right;font-weight:600">' + fmt(c.importo) + (c.debito ? '<div style="font-weight:400;color:var(--text2)">di cui ' + fmt(c.debito) + ' di arretrato</div>' : '') + '</td></tr>'
    ).join('');
    return '<div style="flex:1;min-width:170px;background:var(--purple-light);border-radius:var(--radius-sm);padding:.875rem;border-left:3px solid var(--purple)">' +
      '<div style="font-weight:700;color:var(--purple);margin-bottom:2px;text-align:center">Rata ' + r.n + ' — ' + r.mese + '</div>' +
      '<div style="font-size:11px;color:var(--text2);margin-bottom:.5rem;text-align:center">' + r.data + '</div>' +
      '<div style="font-size:1.3rem;font-weight:800;color:var(--purple-strong);text-align:center">' + fmt(r.importoTotale) + '</div>' +
      '<div style="font-size:11px;color:var(--text2);text-align:center">totale &middot; media ' + fmt(r.importoPerCondo) + '/cond.</div>' +
      (r.debito ? '<div style="font-size:11px;color:var(--red);text-align:center;margin-top:2px">di cui ' + fmt(r.debito) + ' per la cassa in rosso</div>' : '') +
      '<details style="margin-top:.5rem"><summary style="cursor:pointer;font-size:11px;color:var(--accent)">Dettaglio per condomino</summary>' +
      '<table style="width:100%;font-size:11px;margin-top:4px">' + dettaglioRighe +
        (r.nonAttribuito > 0.005 ? '<tr><td style="padding:2px 8px 2px 0;color:var(--red)">Non attribuito</td><td style="padding:2px 0;text-align:right;font-weight:600;color:var(--red)">' + fmt(r.nonAttribuito) + '</td></tr>' : '') +
      '</table></details>' +
    '</div>';
  }).join('');

  const noteSenzaRata = (piano.senzaRataNelPeriodo || []).length
    ? '<div style="font-size:11px;color:var(--text2);margin-top:5px">ℹ️ Nessuna rata cade nel periodo di ' + piano.senzaRataNelPeriodo.map(x => esc(x.nome) + ' (quota ' + fmt(x.quota) + ')').join(', ') + ': il piano non ne aggiunge, la quota resta da regolare con la prossima rata o spesa.</div>'
    : '';
  const noteDebito = piano.debitoPartenza
    ? '<div class="alert alert-warning" style="margin-bottom:.5rem;font-size:12px">⚠️ <strong>La cassa parte in rosso di ' + fmt(piano.debitoPartenza) + '.</strong> L\'importo è aggiunto una volta sola, alla prima rata, a chi ha versato meno delle sue quote e in proporzione al suo arretrato. Chi è in regola non lo paga.</div>'
    : '';
  const noteOggi = piano.forzataOggi
    ? '<div style="font-size:11px;color:var(--text2);margin-top:5px">ℹ️ Il 1° gennaio ' + annoSel + ' è già passato: la prima rata è fissata su oggi (' + ymdLocale(piano.dataRata1) + ') invece che al 1° gennaio.</div>'
    : '';

  // Quota di chi non è più nel condominio (D1): resta sua, il piano non la addebita a nessun altro.
  const avvisoNonAttribuito = piano.totNonAttribuito > 0.01
    ? '<div class="alert alert-warning" style="margin-top:.75rem;font-size:12px">⚠️ <strong>Quota non attribuita: ' + fmt(piano.totNonAttribuito) + '</strong>' +
      (piano.nonAttribuitoDettaglio.length ? ' (' + piano.nonAttribuitoDettaglio.map(x => esc(x.nome) + ', uscito/a: ' + fmt(x.importo)).join('; ') + ')' : ' (senza intestatario: controlla la ripartizione delle spese)') +
      '. Resta a carico di chi era nel condominio alla data della spesa: le rate sono create solo per i condomini attuali e questa parte non viene addebitata a nessuno. Decidi tu come richiederla, fuori dal piano.</div>'
    : '';
  const avvisoRateUscito = piano.rateUscitiEsistenti.n > 0
    ? '<div class="alert alert-info" style="margin-top:.75rem;font-size:12px">ℹ️ Ci sono ' + piano.rateUscitiEsistenti.n + ' rate previste (' + fmt(piano.rateUscitiEsistenti.importo) + ') già a carico di condomini usciti: restano a loro e il ricalcolo non le toglie. Controllale nell\'elenco dei versamenti.</div>'
    : '';
  const avviso = avvisoNonAttribuito + avvisoRateUscito + (piano.ancoraInRottura
    ? '<div class="alert alert-warning" style="margin-top:.75rem;font-size:12px">⚠️ Anche con queste rate il modello prevede un saldo minimo di ' + fmt(piano.saldoMinimoPrevisto) + ' durante l\'anno: valuta di anticipare/rateizzare diversamente una spesa importante o di aumentare la prima rata.</div>'
    : '');

  // Pannello di conferma: sostituisce il vecchio window.confirm(). Resta visibile finché non si
  // clicca esplicitamente Conferma o Annulla, così c'è tutto il tempo di rivedere le rate sopra.
  const pannelloConferma = inConferma
    ? '<div style="margin-top:.875rem;background:var(--purple-light);border:1px solid var(--purple-border);border-radius:var(--radius-sm);padding:.875rem 1rem">' +
      '<div style="font-weight:700;color:var(--purple-strong);margin-bottom:4px">' + (proposteEsistenti.length ? '🔁 Confermi l\'aggiornamento?' : '➕ Confermi la creazione?') + '</div>' +
      '<div style="font-size:12px;color:var(--purple-strong);margin-bottom:.75rem">' +
        (proposteEsistenti.length
          ? 'Le <strong>' + proposteEsistenti.length + ' proposte</strong> già create (non ancora validate) per il ' + annoSel + ' verranno aggiornate agli importi/date mostrati sopra (senza cancellarle e ricrearle). Se qualche rata non serve più, verrà rimossa.'
          : 'Verranno creati <strong>' + nNuovi + ' versamenti</strong> previsionali per il ' + annoSel + ', come mostrato sopra.') +
        ' I versamenti già validati come reali non verranno mai toccati.' +
      '</div>' +
      '<div style="display:flex;gap:.5rem;flex-wrap:wrap">' +
        '<button class="btn btn-primary btn-sm" id="btn-conferma-rate-piano">✅ ' + (proposteEsistenti.length ? 'Conferma e aggiorna' : 'Conferma e crea ' + nNuovi + ' versamenti') + '</button>' +
        '<button class="btn btn-secondary btn-sm" id="btn-annulla-rate-piano">✖️ Annulla</button>' +
      '</div>' +
    '</div>'
    : '';

  return '<div class="card" style="margin-bottom:1rem;border-top:3px solid var(--purple)">' +
    '<div class="card-header" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.5rem">' +
    '<h3>📅 Piano rate suggerito ' + annoSel + '</h3>' +
    (inConferma
      ? '<span style="font-size:12px;color:var(--purple);font-weight:600">⏳ In attesa di conferma qui sotto…</span>'
      : '<button class="btn btn-secondary btn-sm" id="btn-crea-rate-piano">' + btnLabel + '</button>') +
    '</div>' +
    '<div style="padding:.75rem 1.25rem 1rem">' +
    '<div style="display:flex;gap:1.25rem;flex-wrap:wrap;margin-bottom:.75rem;font-size:13px;background:var(--surface2);padding:.625rem .875rem;border-radius:var(--radius-sm)">' +
    '<div>Saldo di partenza' + (annoSel > new Date().getFullYear() ? ' (stimato a inizio ' + annoSel + ')' : '') + ': <strong style="color:' + (piano.saldoPartenza>=0?'var(--green)':'var(--red)') + '">' + fmt(piano.saldoPartenza) + '</strong></div>' +
    '<div>Da raccogliere: <strong style="color:var(--purple)">' + fmt(piano.totDaRaccogliere + piano.debitoPartenza) + '</strong>' +
      (piano.debitoPartenza ? ' (spese ' + fmt(piano.totDaRaccogliere) + ' + rosso di cassa ' + fmt(piano.debitoPartenza) + ')' : '') + '</div>' +
    '<div>Margine di sicurezza: <strong>' + piano.margineGiorni + ' giorni</strong></div>' +
    '<div>Condomini: <strong>' + piano.nAttivi + '</strong></div>' +
    '<div>Saldo minimo previsto: <strong style="color:' + (piano.saldoMinimoPrevisto>=0?'var(--green)':'var(--red)') + '">' + fmt(piano.saldoMinimoPrevisto) + '</strong></div>' +
    '</div>' +
    noteDebito +
    noteOggi +
    noteSenzaRata +
    '<div style="display:flex;gap:.75rem;flex-wrap:wrap;margin-top:.5rem">' + rateHtml + '</div>' +
    renderMiniCashflowRateChart(piano, annoSel) +
    avviso +
    '<div style="font-size:11px;color:var(--text2);margin-top:.75rem">💡 Le date sono calcolate per non far mai scendere la cassa sotto zero, con almeno ' + piano.margineGiorni + ' giorni di margine prima di ogni criticità prevista. Ricalcolando, le proposte non ancora validate per questo anno vengono aggiornate (non cancellate e ricreate); i versamenti già validati come reali non vengono mai toccati.</div>' +
    pannelloConferma +
    '</div></div>';
}

// ===========================
// PIANO RATE — MINI GRAFICO CASSA
// ===========================
// Cassa prevista a fine mese lungo l'anno, con il segno R1, R2… sotto il mese
// di ciascuna rata proposta. Blu = cassa positiva, rosso = sotto zero.
function renderMiniCashflowRateChart(piano, anno) {
  if (!piano.serieMensile || !piano.serieMensile.length) return '';
  const POS = 'var(--g-entrate)', NEG = 'var(--g-negativo)';
  const giorno = (r) => r.dataObj.toLocaleDateString('it-IT', { day: 'numeric', month: 'long' });
  const rateDi = (m) => piano.rate.filter(r => r.dataObj.getMonth() === m);
  return '<div style="margin-top:.875rem">' + graficoBarre({
    classe: 'piatto',
    aria: 'Cassa prevista a fine mese nel ' + anno + ', con le rate proposte',
    legenda: [{ colore: POS, nome: 'Cassa positiva' }, { colore: NEG, nome: 'Cassa sotto zero' }, { segno: 'R1', nome: 'mese della rata' }],
    gruppi: piano.serieMensile.map((s, m) => {
      const rr = rateDi(m);
      const col = s.saldo >= 0 ? POS : NEG;
      return {
        etichetta: s.mese, segno: rr.map(r => 'R' + r.n).join(' '),
        colonne: [[{ valore: s.saldo, colore: col }]],
        tip: { titolo: s.mese + ' ' + anno, righe: [
          { colore: col, nome: 'Cassa a fine mese', valore: fmt(s.saldo) },
          ...rr.map(r => ({ nome: 'Rata ' + r.n + ' del ' + giorno(r), valore: '+' + fmt(r.importoTotale) }))] },
      };
    }),
    tabella: { intestazioni: ['Mese', 'Cassa a fine mese', 'Rate'],
      righe: piano.serieMensile.map((s, m) => [s.mese, fmt(s.saldo), rateDi(m).map(r => 'R' + r.n + ' ' + fmt(r.importoTotale)).join(', ') || '—']) },
  }) + '</div>';
}

// Filtri, versamenti, validazione delle rate e piano rate della pagina Entrate. Chiamata da bindPageActions() (azioni.js).
function bindAzioniEntrate() {
  // Entrate filters
  const se = document.getElementById('search-entrate');
  if (se) se.oninput = e => setState({searchQ: e.target.value});
  const bProm = document.getElementById('btn-email-promemoria');
  if (bProm) bProm.onclick = () => setState({ modal: { type: 'emailPromemoria', data: {} } });
  const bWaProm = document.getElementById('btn-wa-promemoria');
  if (bWaProm) bWaProm.onclick = () => apriWhatsApp('promemoria', {}, 'Promemoria rate');
  const bAddEntrata = document.getElementById('btn-add-entrata');
  if (bAddEntrata) bAddEntrata.onclick = () => setState({modal:{type:'entrata',data:null}});
  // Delete entrate
  // Piano rate: 1) "Avvia" mostra il pannello di conferma con le rate già calcolate sopra
  //             2) "Conferma" crea davvero i versamenti (sostituendo eventuali proposte precedenti)
  //             3) "Annulla" chiude il pannello senza scrivere nulla
  const bAvviaPiano = document.getElementById('btn-crea-rate-piano');
  if (bAvviaPiano) bAvviaPiano.onclick = () => {
    const annoSel = (anniSelezionati().length === 1 ? anniSelezionati()[0] : state.filterAnno) || new Date().getFullYear(); // anno del piano mostrato
    setState({ pianoRateConferma: annoSel });
  };
  const bAnnullaPiano = document.getElementById('btn-annulla-rate-piano');
  if (bAnnullaPiano) bAnnullaPiano.onclick = () => {
    setState({ pianoRateConferma: null });
  };
  const bConfermaPiano = document.getElementById('btn-conferma-rate-piano');
  if (bConfermaPiano) bConfermaPiano.onclick = async () => {
    const annoSel = (anniSelezionati().length === 1 ? anniSelezionati()[0] : state.filterAnno) || new Date().getFullYear(); // anno del piano mostrato
    const edId = getUserEdificio(state.user);

    // Il calcolo parte dallo stato del momento: per un anno passato si rifà DOPO la conferma
    // (CR-006), così un aggiornamento arrivato mentre la domanda era aperta non viene riscritto
    // con la copia vecchia.
    const costruisciPiano = () => {
    const piano   = calcolaPianoRate(annoSel);

    // Proposte pendenti (non validate) di QUESTO piano per l'anno selezionato: quando la
    // combinazione rata+condomino esiste ancora nel nuovo piano, il record viene AGGIORNATO
    // sul posto (stesso id) invece di essere cancellato e ricreato — così eventuali riferimenti
    // o note aggiunte a mano restano intatti. Viene rimosso solo ciò che non esiste più nel nuovo
    // piano (es. perché il numero di rate necessarie è cambiato).
    const vecchieProposte = state.entrate.filter(e =>
      (!e.edificioId || e.edificioId === edId) && e.previsionale && e.pianoRataAuto && e.pianoAnno === annoSel
    );
    const vecchieByKey = new Map(vecchieProposte.map(e => [e.pianoRataN + ':' + e.condominoId, e]));

    // Combinazioni rata+condomino GIÀ VALIDATE (pagamento reale arrivato): per queste non si crea
    // né si aggiorna nulla — restano un dato storico stabile anche se il piano ricalcolato cambia,
    // altrimenti rischieremmo di proporre di nuovo una rata già pagata.
    const validatiByKey = new Set(
      state.entrate
        .filter(e => (!e.edificioId || e.edificioId === edId) && !e.previsionale && e.pianoRataAuto && e.pianoAnno === annoSel)
        .map(e => e.pianoRataN + ':' + e.condominoId)
    );
    const usedKeys = new Set();
    const scrittiOra = new Set(); // rate previste appena aggiornate dal piano nuovo
    // Uscito = archiviato, oppure con la data di uscita già arrivata (subentro registrato in anticipo).
    const uscito = (cond) => !!cond && (!!cond.disabled || uscitaArrivata(cond));

    let entrate = [...state.entrate];
    let creati = 0, aggiornati = 0, saltati = 0;

    for (const r of piano.rate) {
      for (const c of r.perCondomino) {
        const key = r.n + ':' + c.id;
        // Rata ancora da pagare di chi è uscito, scaduta quando c'era: resta sua, com'era (D1).
        const giaSua = vecchieByKey.get(key), chi = state.condomini.find(x => x.id === c.id && x.edificioId === edId);
        if (giaSua && uscito(chi) && importoNum(giaSua.importo) > 0 && attivoAllaData(chi, giaSua.data)) { usedKeys.add(key); continue; }
        const descrizione = 'Piano rate ' + annoSel + ' - Rata ' + r.n + ' (' + r.mese + ')' + (c.debito ? ' — di cui ' + fmt(c.debito) + ' di arretrato' : '');
        if (c.fuoriCompetenza) {
          // Rata con scadenza in un giorno in cui non c'è (esce o non è ancora entrato): una proposta già creata
          // resta ma a 0, con la nota; se non esiste non se ne crea una a zero.
          usedKeys.add(key);
          if (validatiByKey.has(key)) { saltati++; continue; }
          const ex = vecchieByKey.get(key);
          if (ex && importoNum(ex.importo) !== 0) {
            entrate = entrate.map(e => e.id === ex.id ? { ...e, importo: '', importoPrevisto: '0', data: r.data, descrizione: descrizione + ' — fuori competenza', fuoriCompetenza: true } : e);
            aggiornati++;
          }
          continue;
        }
        if (!(c.importo > 0)) continue; // quota 0 (es. chi è entrato dopo la spesa): nessuna rata, e una proposta già creata si toglie
        usedKeys.add(key);
        if (validatiByKey.has(key)) { saltati++; continue; } // già pagata: non toccare, non duplicare
        const esistente = vecchieByKey.get(key);
        if (esistente) {
          // stesso id: aggiorno solo i valori che il ricalcolo può aver cambiato.
          // importoPrevisto tiene traccia dell'ultima proposta calcolata — utile da confrontare
          // con importo se in futuro viene validato con un importo diverso da quello proposto.
          entrate = entrate.map(e => e.id === esistente.id
            ? { ...e, importo: String(c.importo), importoPrevisto: String(c.importo), data: r.data, descrizione }
            : e);
          scrittiOra.add(esistente.id);
          aggiornati++;
        } else {
          entrate.push({
            id: newId() + creati + aggiornati, // offset per evitare collisioni quando si creano più record nello stesso istante
            condominoId: c.id,
            importo: String(c.importo),
            importoPrevisto: String(c.importo),
            data: r.data,
            descrizione,
            categoria: 'quote',
            edificioId: edId,
            previsionale: true,
            pianoRataAuto: true,
            pianoAnno: annoSel,
            pianoRataN: r.n,
          });
          creati++;
        }
      }
    }

    // Proposte pendenti che non fanno più parte del piano ricalcolato (rate/condomini cambiati):
    // queste sì vanno rimosse, non ha senso lasciarle in sospeso.
    // Quelle di condomini usciti (archiviati) restano a loro (D1) e non si rimuovono.
    // Chi è uscito (archiviato): le sue rate previste con scadenza dopo l'uscita non sono più sue,
    // vanno a 0 (il record resta). Quelle con scadenza quando c'era restano com'erano (D1).
    entrate = entrate.map(e => {
      if (!vecchieByKey.has(e.pianoRataN + ':' + e.condominoId) || vecchieByKey.get(e.pianoRataN + ':' + e.condominoId).id !== e.id) return e;
      const cond = state.condomini.find(x => x.id === e.condominoId && x.edificioId === edId);
      if (!uscito(cond) || scrittiOra.has(e.id) || importoNum(e.importo) === 0 || attivoAllaData(cond, e.data)) return e;
      aggiornati++;
      return { ...e, importo: '', importoPrevisto: '0', descrizione: String(e.descrizione || '').replace(/ — fuori competenza$/, '') + ' — fuori competenza', fuoriCompetenza: true };
    });
    const usciti = new Set(state.condomini.filter(c => c.edificioId === edId && uscito(c)).map(c => c.id));
    const daRimuovere = vecchieProposte.filter(e => !usedKeys.has(e.pianoRataN + ':' + e.condominoId) && !usciti.has(e.condominoId));
    if (daRimuovere.length) {
      const idsRimuovi = new Set(daRimuovere.map(e=>e.id));
      entrate = entrate.filter(e => !idsRimuovi.has(e.id));
    }
    return { entrate, creati, aggiornati, saltati, daRimuovere };
    };

    // Piano di un anno già passato (QA-CONS-029): nessun blocco, ma si conferma se qualcosa cambia.
    let esito = costruisciPiano();
    if (dataInAnnoPassato(annoSel + '-01-01') && (esito.creati || esito.aggiornati || esito.daRimuovere.length)) {
      if (!await confermaAnnoPassato()) return;
      esito = costruisciPiano();
    }
    const { entrate, creati, aggiornati, saltati, daRimuovere } = esito;
    save('cm_entrate', entrate);
    setState({ entrate, pianoRateConferma: null });

    const parti = [];
    if (creati) parti.push(creati + ' creati');
    if (aggiornati) parti.push(aggiornati + ' aggiornati');
    if (daRimuovere.length) parti.push(daRimuovere.length + ' rimossi perché non più necessari');
    if (saltati) parti.push(saltati + ' già pagati, lasciati invariati');
    avvisa(parti.length
      ? 'Piano rate ' + annoSel + ': ' + parti.join(', ') + '. Valida i versamenti quando arrivano i pagamenti.'
      : 'Nessuna modifica: il piano era già aggiornato.');
  };
  // Valida entrata previsionale → effettiva
  document.querySelectorAll('[data-valida-entrata]').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.validaEntrata);
      const e0 = state.entrate.find(e => e.id === id);
      if (!e0) return;
      const data = await chiediDataIncasso(e0);
      if (!data) return;
      const entrate = state.entrate.map(e => e.id===id ? {...e, previsionale:false, data} : e);
      save('cm_entrate', entrate);
      setState({entrate});
    };
  });
  // Modifica versamento
  document.querySelectorAll('[data-edit-entrata]').forEach(btn => {
    btn.onclick = () => {
      const id = parseInt(btn.dataset.editEntrata);
      const e  = state.entrate.find(x=>x.id===id);
      if (!e) return;
      setState({modal:{type:'entrata', data:e}});
    };
  });
  document.querySelectorAll('[data-del-entrata]').forEach(btn => {
    btn.onclick = async () => {
      const daEliminare = state.entrate.find(e=>e.id===parseInt(btn.dataset.delEntrata));
      if (!await chiedi('Eliminare questo versamento?' + (modificaAnnoPassato(daEliminare, null, CAMPI_ANNO_ENTRATA) ? '\n\n' + MSG_ANNO_PASSATO : ''))) return;
      const entrate = state.entrate.filter(e=>e.id!==parseInt(btn.dataset.delEntrata));
      save('cm_entrate', entrate);
      setState({entrate});
    };
  });
}

// Una rata prevista diventa cassa nel giorno in cui il pagamento è arrivato davvero, non in quello previsto:
// incassata a gennaio, una rata di dicembre finiva nell'anno vecchio e la cassa non coincideva con la banca.
// Restituisce la data, oppure null se si annulla.
async function chiediDataIncasso(e) {
  const oggi = ymdLocale(new Date());
  const chi = state.condomini.find(c => c.id === e.condominoId);
  const data = await chiediData((chi ? chi.nome + ', ' : '') + fmt(importoNum(e.importo)) + ', previsto per il ' + dataItaliana(e.data) + '.\nCon questa data il versamento entra nella cassa reale.',
    { titolo: 'Quando è arrivato il pagamento?', etichetta: 'Data del pagamento', conferma: 'Valida', valore: oggi, max: oggi });
  if (!data) return null;
  return dataInAnnoPassato(data) && !await confermaAnnoPassato() ? null : data;
}

// Scheda versamento: versamento effettivo o rate previsionali. Chiamata da bindModal() (schede.js).
function bindSchedaEntrate() {
  // Toggle effettivo/previsionale entrata
  const tabEff  = document.getElementById('tab-effettivo');
  const tabPrev = document.getElementById('tab-previsionale');
  if (tabEff && tabPrev) {
    const setPrev = (val) => {
      document.getElementById('m-previsionale').value = val ? '1' : '0';
      document.getElementById('prev-info').style.display      = val ? 'block' : 'none';
      document.getElementById('rate-section').style.display   = val ? 'block' : 'none';
      document.getElementById('singolo-section').style.display= val ? 'none'  : 'block';
      tabEff.className  = `btn ${!val?'btn-primary':'btn-secondary'} btn-sm`;
      tabPrev.className = `btn ${val?'btn-primary':'btn-secondary'} btn-sm`;
      tabEff.style.flex = tabPrev.style.flex = '1';
      const saveBtn = document.getElementById('modal-save');
      if (saveBtn) saveBtn.textContent = val ? '💾 Pianifica rate' : '💾 Registra';
    };
    tabEff.onclick  = () => setPrev(false);
    tabPrev.onclick = () => setPrev(true);
  }
  // Rata prevista aperta con la matita: si può correggere lasciandola prevista (l'altro pulsante la valida).
  const resta = document.getElementById('modal-salva-prevista');
  if (resta) resta.onclick = () => unClicAllaVolta(resta, async () => {
    const campo = document.getElementById('m-previsionale');
    campo.value = '1';
    try { await saveModal(); } finally { campo.value = '0'; }
  });
  // Toggle rate aggiuntive (R3, R4)
  [2,3,4].forEach(i => {
    const btn = document.getElementById(`rata-toggle-${i}`);
    if (!btn) return;
    btn.onclick = () => {
      const row = document.getElementById(`rata-row-${i}`);
      if (!row) return;
      const visible = row.style.display !== 'none';
      row.style.display = visible ? 'none' : 'flex';
      btn.textContent = visible ? '➕' : '➖';
      if (visible) {
        const di = document.getElementById(`rata-importo-${i}`);
        if (di) di.value = '';
      }
      aggiornaRateTotale();
    };
  });
  // Calcola totale rate in tempo reale
  function aggiornaRateTotale() {
    let tot = 0;
    [1,2,3,4].forEach(i => {
      const row = document.getElementById(`rata-row-${i}`);
      if (row && row.style.display !== 'none') {
        tot += parseFloat(document.getElementById(`rata-importo-${i}`)?.value||0);
      }
    });
    const el = document.getElementById('rate-totale-val');
    if (el) el.textContent = fmt(tot);
  }
  [1,2,3,4].forEach(i => {
    const inp = document.getElementById(`rata-importo-${i}`);
    if (inp) inp.addEventListener('input', aggiornaRateTotale);
  });
}

// Salvataggio della scheda versamento: modifica, rate previsionali o versamento effettivo. Chiamata da saveModal() (schede.js).
async function salvaSchedaEntrata(m) {
    const previsionale = document.getElementById('m-previsionale')?.value === '1';
    const errEl = document.getElementById('entrata-err');
    const showErr = (msg) => { if(errEl){errEl.textContent=msg;errEl.style.display='block';} else avvisa(msg); };

    if (m.data?.id) {
      // ── MODIFICA / VALIDAZIONE singola ──────────────────────────────────
      const condoId  = parseInt(document.getElementById('m-condo-s')?.value);
      const importo  = document.getElementById('m-importo-s')?.value;
      let data       = document.getElementById('m-data-s')?.value;
      const desc     = document.getElementById('m-desc-s')?.value?.trim();
      const cat      = document.getElementById('m-cat-s')?.value||'quote';
      if (!condoId || !importo || !data) { showErr('Compila tutti i campi obbligatori'); return; }
      // Un importo già salvato e lasciato com'è non blocca la modifica degli altri campi.
      if (!importoValido(importo) && String(m.data.importo ?? '') !== importo) { showErr(MSG_IMPORTO); return; }
      if (m.data.previsionale && !previsionale) {
        // Validazione: se la data è ancora quella prevista si chiede quando il pagamento è arrivato.
        if (data === m.data.data) {
          data = await chiediDataIncasso({ ...m.data, condominoId: condoId, importo });
          if (!data) return;
        } else if (data > ymdLocale(new Date())) { showErr('Un pagamento arrivato non può avere una data futura. Se deve ancora arrivare usa "Salva, resta prevista".'); return; }
        else if (dataInAnnoPassato(data) && !await confermaAnnoPassato()) return;
      }
      // Anno già passato (QA-CONS-029): nessun blocco, ma si conferma prima di salvare.
      const aggiornato = { ...m.data, condominoId:condoId, importo, data, previsionale: m.data.previsionale ? previsionale : false };
      if (aggiornato.previsionale === !!m.data.previsionale && modificaAnnoPassato(m.data, aggiornato, CAMPI_ANNO_ENTRATA) && !await confermaAnnoPassato()) return;
      const entrate = state.entrate.map(e => e.id===m.data.id
        ? {...e, condominoId:condoId, importo, data, descrizione:desc, categoria:cat, previsionale: m.data.previsionale ? previsionale : false}
        : e);
      save('cm_entrate', entrate);
      setState({entrate, modal:null});

    } else if (previsionale) {
      // ── INSERIMENTO RATE PREVISIONALI ────────────────────────────────────
      const condoId = parseInt(document.getElementById('m-condo')?.value);
      const desc    = document.getElementById('m-desc')?.value?.trim();
      const cat     = document.getElementById('m-cat')?.value||'quote';
      if (!condoId) { showErr('Seleziona il condomino'); return; }

      const rate = [];
      let rateNonValide = false;
      [1,2,3,4].forEach(i => {
        const row     = document.getElementById(`rata-row-${i}`);
        if (!row || row.style.display === 'none') return;
        const dataR   = document.getElementById(`rata-data-${i}`)?.value;
        const importoR= document.getElementById(`rata-importo-${i}`)?.value;
        if (dataR && importoR && !importoValido(importoR)) { rateNonValide = true; return; }
        if (dataR && importoR) {
          rate.push({ id:newId(), condominoId:condoId, importo:importoR, data:dataR,
            descrizione: desc ? `${desc} — Rata ${i}` : `Rata ${i}`,
            categoria:cat, edificioId:state.edificioAttivo, previsionale:true });
        }
      });
      if (rateNonValide) { showErr(MSG_IMPORTO); return; }
      if (rate.length === 0) { showErr('Inserisci almeno una rata con data e importo'); return; }
      if (rate.some(r => modificaAnnoPassato(null, r, CAMPI_ANNO_ENTRATA)) && !await confermaAnnoPassato()) return;
      const entrate = [...state.entrate, ...rate];
      save('cm_entrate', entrate);
      setState({entrate, modal:null});

    } else {
      // ── INSERIMENTO EFFETTIVO SINGOLO ────────────────────────────────────
      const condoId = parseInt(document.getElementById('m-condo-s')?.value);
      const importo = document.getElementById('m-importo-s')?.value;
      const data    = document.getElementById('m-data-s')?.value;
      const desc    = document.getElementById('m-desc-s')?.value?.trim();
      const cat     = document.getElementById('m-cat-s')?.value||'quote';
      if (!condoId || !importo || !data) { showErr('Compila tutti i campi obbligatori'); return; }
      if (!importoValido(importo)) { showErr(MSG_IMPORTO); return; }
      const item = { id:newId(), condominoId:condoId, importo, data, descrizione:desc, categoria:cat, edificioId:state.edificioAttivo, previsionale:false };
      if (modificaAnnoPassato(null, item, CAMPI_ANNO_ENTRATA) && !await confermaAnnoPassato()) return;
      const entrate = [...state.entrate, item];
      save('cm_entrate', entrate);
      setState({entrate, modal:null});
    }
}
