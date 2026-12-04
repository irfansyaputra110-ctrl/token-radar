// Token Launch Radar — the page's logic. Reads window.RADAR (written by main.ts from the same board
// that board.json carries, farm plans included, so page and board always agree), renders three views
// chosen by the location hash: the board (#/ with filter state in the query), a protocol's detail
// (#/p/<slug>) and the live-token calibration set (#/live). No fetch, no network: the file is the app.

'use strict';

const R = window.RADAR;
const rows = R.rows;
const bySlug = new Map(rows.map((r) => [r.slug, r]));
const $ = (id) => document.getElementById(id);

/* ---------------- formatting ---------------- */

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function fmtUsd(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n;
}

function fmtUsdFull(n) {
  return '$' + Math.round(n).toLocaleString('en-US');
}

function fmtPct(n) {
  if (n === null || n === undefined) return '<span class="cat">—</span>';
  const cls = n > 0 ? 'pos' : n < 0 ? 'neg' : '';
  return `<span class="${cls}">${n > 0 ? '+' : ''}${n.toFixed(1)}%</span>`;
}

function fmtAge(days) {
  if (days === null || days === undefined) return 'unknown';
  if (days >= 365) return Math.floor(days / 365) + 'y ' + (days % 365) + 'd';
  return days + 'd';
}

function fmtMult(n) {
  return n === null || n === undefined ? '—' : n.toFixed(2) + 'x';
}

/* ---------------- static sections ---------------- */

function renderHead() {
  $('model-chip').textContent = 'model ' + R.model_version;
  $('asof-chip').textContent = 'snapshot ' + R.as_of;
  $('source-line').textContent = R.source;
  const stats = [
    { v: R.universe_size, label: 'protocols in the snapshot' },
    { v: R.watchlist_size, label: 'watchlist protocols covered' },
    { v: R.board_size, label: 'pre-token protocols ranked', hot: true },
    { v: R.early_size, label: 'early finds below the $' + (R.floor_usd / 1e6) + 'M floor' },
    { v: R.tokenized_peers, label: 'tokenized peers calibrating the model' },
  ];
  $('stats').innerHTML = stats
    .map((s) => `<div class="stat${s.hot ? ' hot' : ''}"><b>${s.v}</b><span>${esc(s.label)}</span></div>`)
    .join('');
}

function renderMethod() {
  const m = R.model;
  $('method-text').innerHTML =
    `Tokens that already trade teach the model what a launch is worth: across <b>${R.tokenized_peers} tokenized protocols</b> ` +
    `the median market cap is <b>${R.global_multiple.toFixed(2)}x TVL</b>. Each category with at least ${m.min_category_peers} tokenized peers gets its own ` +
    `median multiple (winsorized to ${m.multiple_lo}–${m.multiple_hi}x, shrunk toward the global median); the rest use the global one. ` +
    `A pre-token protocol's implied value is <span class="fx">TVL × category multiple × growth × time tokenless</span> — growth scales the ` +
    `seven-day TVL change (clamped to ${m.growth_floor}%…+${m.growth_cap}%, weight ${m.growth_weight}), and time tokenless runs from ` +
    `${m.tokenless_floor} to ${(m.tokenless_floor + m.tokenless_range).toFixed(1)} over ${m.tokenless_days} days without a token: the longer a protocol has ` +
    `held real TVL without issuing, the more a launch is worth. Wrapped, staked, bridged and exchange products of tokens that already ` +
    `trade are excluded, as are versioned pools — they are not launches. No name is ever scored by hand.`;
  $('category-multiples').innerHTML = R.categories
    .slice(0, 14)
    .map((c) => `<span class="mult">${esc(c.category)} <b>${c.multiple.toFixed(2)}x</b> · ${c.peers} peers</span>`)
    .join('');
}

/* ---------------- board state ---------------- */

function boardState() {
  const hash = location.hash.replace(/^#\/?/, '');
  const q = new URLSearchParams(hash.startsWith('?') ? hash.slice(1) : '');
  return {
    q: q.get('q') || '',
    category: q.get('category') || '',
    chain: q.get('chain') || '',
    min: Number(q.get('min') || 0),
    sort: q.get('sort') || 'rank',
    wl: q.get('wl') === '1',
  };
}

function boardHash(st) {
  const q = new URLSearchParams();
  if (st.q) q.set('q', st.q);
  if (st.category) q.set('category', st.category);
  if (st.chain) q.set('chain', st.chain);
  if (st.min) q.set('min', String(st.min));
  if (st.sort && st.sort !== 'rank') q.set('sort', st.sort);
  if (st.wl) q.set('wl', '1');
  const s = q.toString();
  return '#/' + (s ? '?' + s : '');
}

function fillControls(st) {
  const catSel = $('f-category');
  if (catSel.options.length === 0) {
    const cats = [...new Set(rows.map((r) => r.category).filter(Boolean))].sort();
    catSel.innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
    const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
    $('f-chain').innerHTML = '<option value="">All chains</option>' + chains.map((c) => `<option>${esc(c)}</option>`).join('');
  }
  $('f-q').value = st.q;
  catSel.value = st.category;
  $('f-chain').value = st.chain;
  $('f-min').value = String(st.min);
  $('f-sort').value = st.sort;
  $('f-wl').checked = st.wl;
}

function filteredRows(st) {
  let out = rows.filter((r) => {
    if (st.wl && !r.on_watchlist) return false;
    if (st.category && r.category !== st.category) return false;
    if (st.chain && !r.chains.includes(st.chain)) return false;
    if (st.min && r.implied_value_usd < st.min) return false;
    if (st.q) {
      const needle = st.q.toLowerCase();
      if (!r.name.toLowerCase().includes(needle) && !r.slug.toLowerCase().includes(needle)) return false;
    }
    return true;
  });
  const byRank = (a, b) => a.rank - b.rank;
  const sorters = {
    rank: byRank,
    tvl: (a, b) => b.tvl_usd - a.tvl_usd || byRank(a, b),
    change: (a, b) => (b.change_7d ?? -Infinity) - (a.change_7d ?? -Infinity) || byRank(a, b),
    age: (a, b) => (b.age_days ?? -1) - (a.age_days ?? -1) || byRank(a, b),
    name: (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || byRank(a, b),
  };
  return out.sort(sorters[st.sort] || byRank);
}

function renderBoard() {
  const st = boardState();
  fillControls(st);
  const list = filteredRows(st);
  $('row-count').textContent = list.length + ' of ' + rows.length + ' protocols';
  $('board-empty').hidden = list.length > 0;
  $('board-body').innerHTML = list
    .map(
      (r) => `<tr class="clickable${r.rank <= 3 ? ' top' : ''}" data-slug="${esc(r.slug)}">
        <td class="num rank">${r.rank}</td>
        <td><span class="dot ${r.on_watchlist ? 'dot-wl' : 'dot-early'}"></span><span class="pname">${esc(r.name)}</span><br><span class="pslug">${esc(r.slug)}</span></td>
        <td class="cat">${esc(r.category ?? '—')}</td>
        <td class="chains">${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ' +' + (r.chains.length - 3) : ''}</td>
        <td class="num">${fmtUsd(r.tvl_usd)}</td>
        <td class="num">${fmtPct(r.change_7d)}</td>
        <td class="num">${fmtAge(r.age_days)}</td>
        <td class="num">${fmtMult(r.model.category_multiple)}</td>
        <td class="num implied">${fmtUsd(r.implied_value_usd)}</td>
      </tr>`,
    )
    .join('');
  for (const tr of $('board-body').querySelectorAll('tr.clickable')) {
    tr.addEventListener('click', () => {
      location.hash = '#/p/' + tr.dataset.slug;
    });
  }
}

/* ---------------- detail view ---------------- */

function renderDetail(slug) {
  const r = bySlug.get(slug);
  const el = $('view-detail');
  if (!r) {
    el.innerHTML = `<p><a class="back" href="#/">← Back to the board</a></p><div class="panel"><p>No protocol with the slug <b>${esc(slug)}</b> is on the board.</p></div>`;
    return;
  }
  const m = r.model;
  const peersNote =
    m.category_peers >= R.model.min_category_peers
      ? `median of ${m.category_peers} tokenized ${esc(r.category ?? 'uncategorized')} protocols, shrunk toward the global median`
      : `the global median — ${esc(r.category ?? 'Uncategorized')} has ${m.category_peers} tokenized peer${m.category_peers === 1 ? '' : 's'} with a market cap, below the ${R.model.min_category_peers}-peer minimum`;
  el.innerHTML = `
    <p><a class="back" href="#/">← Back to the board</a></p>
    <div class="detail-head">
      <div>
        <h2><span class="dot ${r.on_watchlist ? 'dot-wl' : 'dot-early'}"></span>${esc(r.name)}</h2>
        <p class="sub">Rank #${r.rank} of ${rows.length} · ${esc(r.category ?? 'Uncategorized')} · ${r.on_watchlist ? 'on the watchlist' : 'early find, below the floor'} · tracked since ${esc(r.listed_at ?? 'an unknown date')}</p>
      </div>
      <div class="implied-big"><b>${fmtUsdFull(r.implied_value_usd)}</b><span>implied launch value</span></div>
    </div>
    <div class="detail-grid">
      <div class="panel">
        <h3>The protocol</h3>
        <dl class="kv">
          <dt>TVL</dt><dd>${fmtUsdFull(r.tvl_usd)}</dd>
          <dt>TVL change, 7d</dt><dd>${r.change_7d === null ? '—' : r.change_7d.toFixed(2) + '%'}</dd>
          <dt>Chains</dt><dd>${esc(r.chains.join(', ') || '—')}</dd>
          <dt>Time tokenless</dt><dd>${r.age_days === null ? 'unknown' : r.age_days + ' days'}</dd>
          <dt>Token</dt><dd>none yet — that is the point</dd>
        </dl>
      </div>
      <div class="panel">
        <h3>How the model gets there</h3>
        <p class="formula">
          TVL <b>${fmtUsdFull(r.tvl_usd)}</b><br>
          × category multiple <b>${m.category_multiple.toFixed(4)}x</b> — ${peersNote}<br>
          × growth <b>${m.growth_multiplier.toFixed(4)}x</b> — seven-day TVL change of ${m.growth_pct.toFixed(1)}%, clamped and weighted<br>
          × time tokenless <b>${m.tokenless_multiplier.toFixed(4)}x</b> — ${r.age_days === null ? 'age unknown, ' + R.model.unknown_age_days + ' days assumed' : r.age_days + ' days with no token'}<br>
          = implied value <span class="res">${fmtUsdFull(r.implied_value_usd)}</span>
        </p>
      </div>
    </div>
    <div class="panel farm">
      <h3>Farm plan — ${esc(r.name)}</h3>
      <ol>${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    </div>`;
}

/* ---------------- live view ---------------- */

function renderLive() {
  $('live-body').innerHTML = R.live
    .map(
      (p, i) => `<tr>
        <td class="num rank">${i + 1}</td>
        <td><span class="pname">${esc(p.name)}</span> <span class="pslug">${esc(p.slug)}</span></td>
        <td class="cat">${esc(p.category ?? '—')}</td>
        <td class="num">${fmtUsd(p.tvl_usd)}</td>
        <td class="num">${fmtUsd(p.mcap_usd)}</td>
        <td class="num">${fmtMult(p.multiple)}</td>
        <td class="num">${fmtPct(p.change_7d)}</td>
      </tr>`,
    )
    .join('');
}

/* ---------------- routing & wiring ---------------- */

function render() {
  const hash = location.hash || '#/';
  const isLive = hash.startsWith('#/live');
  const detailMatch = hash.match(/^#\/p\/(.+)$/);
  $('view-board').hidden = isLive || detailMatch !== null;
  $('view-live').hidden = !isLive;
  $('view-detail').hidden = detailMatch === null;
  document.body.classList.toggle('detail-view', detailMatch !== null);
  $('tab-board').classList.toggle('on', !isLive);
  $('tab-live').classList.toggle('on', isLive);
  if (isLive) renderLive();
  else if (detailMatch) renderDetail(decodeURIComponent(detailMatch[1]));
  else renderBoard();
  window.scrollTo(0, 0);
}

function currentStateFromControls() {
  return {
    q: $('f-q').value.trim(),
    category: $('f-category').value,
    chain: $('f-chain').value,
    min: Number($('f-min').value),
    sort: $('f-sort').value,
    wl: $('f-wl').checked,
  };
}

for (const id of ['f-q', 'f-category', 'f-chain', 'f-min', 'f-sort', 'f-wl']) {
  $(id).addEventListener('change', () => {
    location.hash = boardHash(currentStateFromControls());
  });
}
$('f-q').addEventListener('input', () => {
  const st = currentStateFromControls();
  history.replaceState(null, '', boardHash(st));
  renderBoard();
});
for (const th of document.querySelectorAll('#board thead th[data-sort]')) {
  th.addEventListener('click', () => {
    const st = boardState();
    st.sort = th.dataset.sort;
    location.hash = boardHash(st);
  });
}

window.addEventListener('hashchange', render);
renderHead();
renderMethod();
render();
