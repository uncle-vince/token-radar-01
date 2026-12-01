// Launch Radar dashboard. Renders window.RADAR (written by main.ts beside
// this page) with no network: a sortable, filterable board of pre-token
// protocols, a tokened-comparables view that shows where the model's
// multiples come from, and a detail panel per protocol.
// State can be deep-linked through the URL hash, e.g.
//   #chain=Base   #slug=gauntlet   #view=peers&category=Lending
'use strict';

const R = window.RADAR;
const $ = (id) => document.getElementById(id);

const state = {
  view: 'board', q: '', chain: '', category: '', band: '', watchOnly: false,
  sortKey: 'rank', sortDir: 1, slug: '',
};
(function readHash() {
  const h = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (h.get('view') === 'peers') state.view = 'peers';
  state.q = h.get('q') || '';
  state.chain = h.get('chain') || '';
  state.category = h.get('category') || '';
  state.band = h.get('band') || '';
  state.watchOnly = h.get('watch') === '1';
  state.slug = h.get('slug') || '';
})();

function fmtMoney(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
  return '$' + n;
}
function fmtChange(c) {
  if (c === null || c === undefined) return '<span class="flat">n/a</span>';
  const cls = c > 0.05 ? 'up' : c < -0.05 ? 'down' : 'flat';
  return `<span class="${cls}">${c > 0 ? '+' : ''}${c.toFixed(1)}%</span>`;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function bandOf(v) {
  if (v >= 1e9) return 'b1';
  if (v >= 250e6) return 'b2';
  if (v >= 50e6) return 'b3';
  return 'b4';
}

function renderStats() {
  const s = R.stats;
  $('stats').innerHTML = [
    [s.board_rows, 'board rows'],
    [s.watchlist + ' / ' + s.watchlist, 'watchlist covered'],
    [s.pre_token_universe, 'pre-token universe'],
    [s.tokened_peers, 'tokened peers'],
    [fmtMoney(s.board_tvl), 'board TVL'],
  ].map(([b, label]) => `<div class="stat"><b>${b}</b><span>${label}</span></div>`).join('');
  $('modelStrip').innerHTML =
    `<b>The model, in one line:</b> implied value = TVL × <code>category multiple</code> × <code>7d momentum</code> × ` +
    `<code>years with no token</code> × <code>chain breadth</code>. Category multiples are medians of market cap / TVL among the ` +
    `snapshot's own tokened protocols (global median ${s.global_multiple}×), snapshot dated ${esc(R.as_of)}. ` +
    `Every watchlist protocol is on the board; the rest are early finds the watchlist rule left out or that sit below its ${fmtMoney(R.floor_usd)} floor. Wrapped, staked and bridged products and exchange reserve pages are excluded at every size: they record no token, but they are not launches.`;
}

function fillFilters() {
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  const cats = [...new Set(R.rows.map((r) => r.category || 'Uncategorised'))].sort();
  $('chainSel').innerHTML = '<option value="">All chains</option>' + chains.map((c) => `<option ${c === state.chain ? 'selected' : ''}>${esc(c)}</option>`).join('');
  $('catSel').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option ${c === state.category ? 'selected' : ''}>${esc(c)}</option>`).join('');
  $('q').value = state.q;
  $('bandSel').value = state.band;
  $('watchOnly').checked = state.watchOnly;
}

function visibleRows() {
  const q = state.q.trim().toLowerCase();
  let rows = R.rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
    (!state.chain || r.chains.includes(state.chain)) &&
    (!state.category || (r.category || 'Uncategorised') === state.category) &&
    (!state.band || bandOf(r.implied_value_usd) === state.band) &&
    (!state.watchOnly || r.watchlist));
  const key = state.sortKey, dir = state.sortDir;
  const val = (r) => key === 'name' ? r.name.toLowerCase()
    : key === 'change' ? (r.change_7d ?? -999)
    : key === 'years' ? (r.model.years ?? -1)
    : r[{ rank: 'rank', value: 'implied_value_usd', tvl: 'tvl_usd' }[key]];
  rows = [...rows].sort((a, b) => {
    const va = val(a), vb = val(b);
    const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return cmp * dir || a.rank - b.rank;
  });
  return rows;
}

const BOARD_COLS = [
  ['rank', '#', 'num'], ['name', 'Protocol', ''], ['value', 'Implied value', 'num'],
  ['tvl', 'TVL', 'num'], ['change', '7d TVL', 'num'], ['years', 'Yrs no token', 'num'],
];
function renderBoard() {
  $('boardHead').innerHTML = '<tr>' + BOARD_COLS.map(([k, label, cls]) => {
    const arrow = state.sortKey === k ? ` <span class="arrow">${state.sortDir === 1 ? '▲' : '▼'}</span>` : '';
    return `<th class="${cls}" data-key="${k}">${label}${arrow}</th>`;
  }).join('') + '<th>Category</th><th>Chains</th></tr>';
  const rows = visibleRows();
  const maxV = Math.max(...R.rows.map((r) => r.implied_value_usd));
  $('boardBody').innerHTML = rows.map((r) => `<tr data-slug="${esc(r.slug)}" class="${r.rank <= 3 ? 'top3' : ''}">
    <td class="num rank">${r.rank}</td>
    <td><span class="pname">${esc(r.name)}</span>${r.watchlist ? '<span class="badge">watchlist</span>' : '<span class="badge early">early find</span>'}<br><span class="slug">${esc(r.slug)}</span></td>
    <td class="num"><span class="value">${fmtMoney(r.implied_value_usd)}</span><div class="bar"><i style="width:${Math.max(2, Math.round(100 * r.implied_value_usd / maxV))}%"></i></div></td>
    <td class="num">${fmtMoney(r.tvl_usd)}</td>
    <td class="num">${fmtChange(r.change_7d)}</td>
    <td class="num">${r.model.years === null ? 'n/a' : r.model.years.toFixed(1)}</td>
    <td>${esc(r.category || 'Uncategorised')}</td>
    <td>${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ' +' + (r.chains.length - 3) : ''}</td>
  </tr>`).join('');
  $('rowCount').textContent = rows.length + ' of ' + R.rows.length + ' protocols';
  bindRows();
}

function renderPeers() {
  $('boardHead').innerHTML = '<tr><th>Tokened protocol</th><th class="num">Market cap</th><th class="num">TVL</th><th class="num">MCap / TVL</th><th class="num">7d TVL</th><th>Category</th><th>Symbol</th></tr>';
  const q = state.q.trim().toLowerCase();
  const peers = R.peers.filter((p) =>
    (!q || p.name.toLowerCase().includes(q) || p.slug.includes(q)) &&
    (!state.chain || p.chains.includes(state.chain)) &&
    (!state.category || (p.category || 'Uncategorised') === state.category));
  $('boardBody').innerHTML = peers.map((p) => `<tr data-peer="${esc(p.slug)}">
    <td><span class="pname">${esc(p.name)}</span><br><span class="slug">${esc(p.slug)}</span></td>
    <td class="num">${fmtMoney(p.mcap_usd)}</td>
    <td class="num">${fmtMoney(p.tvl_usd)}</td>
    <td class="num">${p.multiple === null ? 'n/a' : p.multiple.toFixed(2) + '×'}</td>
    <td class="num">${fmtChange(p.change_7d)}</td>
    <td>${esc(p.category || 'Uncategorised')}</td>
    <td>${esc(p.symbol || '')}</td></tr>`).join('');
  $('rowCount').textContent = peers.length + ' tokened comparables — these calibrate the model, they are not farm targets';
  bindRows();
}

function render() {
  $('tabBoard').classList.toggle('active', state.view === 'board');
  $('tabPeers').classList.toggle('active', state.view === 'peers');
  if (state.view === 'board') renderBoard(); else renderPeers();
}

function bindRows() {
  document.querySelectorAll('#boardBody tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      if (tr.dataset.slug) openDetail(tr.dataset.slug);
    });
  });
  document.querySelectorAll('#boardHead th[data-key]').forEach((th) => {
    th.addEventListener('click', () => {
      const k = th.dataset.key;
      if (state.sortKey === k) state.sortDir *= -1;
      else { state.sortKey = k; state.sortDir = k === 'name' ? 1 : -1; if (k === 'rank') state.sortDir = 1; }
      render();
    });
  });
}

function openDetail(slug) {
  const r = R.rows.find((x) => x.slug === slug);
  if (!r) return;
  const m = r.model;
  const cat = R.categories.find((c) => c.category === (r.category || 'Uncategorised'));
  $('detail').innerHTML = `
    <button class="close" id="closeDetail" type="button">Close ✕</button>
    <h2>${esc(r.name)}</h2>
    <div class="slug">${esc(r.slug)} · rank #${r.rank} · ${r.watchlist ? 'on the snapshot watchlist' : 'early find below the watchlist floor'} · records no token</div>
    <h3>Figures from the snapshot</h3>
    <div class="figs">
      <div class="fig"><b>${fmtMoney(r.implied_value_usd)}</b><span>Implied value</span></div>
      <div class="fig"><b>${fmtMoney(r.tvl_usd)}</b><span>TVL</span></div>
      <div class="fig"><b>${r.change_7d === null ? 'n/a' : r.change_7d.toFixed(1) + '%'}</b><span>TVL change, 7d</span></div>
      <div class="fig"><b>${m.years === null ? 'n/a' : m.years.toFixed(1) + ' yrs'}</b><span>Tracked, no token</span></div>
      <div class="fig"><b>${esc(r.category || 'Uncategorised')}</b><span>Category</span></div>
      <div class="fig"><b>${esc(r.chains.join(', '))}</b><span>Chains</span></div>
    </div>
    <h3>How this value is derived — the function valueOf in main.ts</h3>
    <div class="mrow"><span>TVL (snapshot figure)</span><b>${fmtMoney(r.tvl_usd)}</b></div>
    <div class="mrow"><span>Category multiple — median MCap/TVL of ${cat ? cat.peers : m.peers} tokened ${esc(r.category || '')} peers, shrunk to the global median</span><b>× ${m.multiple.toFixed(3)}</b></div>
    <div class="mrow"><span>Momentum — 7d change ${r.change_7d === null ? 'unreported, treated as flat' : r.change_7d.toFixed(1) + '%'}, clamped, scaled 1.5×</span><b>× ${m.momentum.toFixed(3)}</b></div>
    <div class="mrow"><span>Longevity — ${m.years === null ? 'listing date unreported, neutral factor' : m.years.toFixed(1) + ' years running with no token'}</span><b>× ${m.age.toFixed(3)}</b></div>
    <div class="mrow"><span>Breadth — ${r.chains.length} chain${r.chains.length === 1 ? '' : 's'} at +2% each beyond the first</span><b>× ${m.breadth.toFixed(3)}</b></div>
    <div class="mrow mtotal"><span>Implied value if it launched at this record</span><b>${fmtMoney(r.implied_value_usd)}</b></div>
    <h3>Farm plan — concrete steps, costs and time</h3>
    <ol class="steps">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
  $('detail').classList.remove('hidden');
  $('closeDetail').addEventListener('click', () => $('detail').classList.add('hidden'));
}

function wire() {
  $('q').addEventListener('input', (e) => { state.q = e.target.value; render(); });
  $('chainSel').addEventListener('change', (e) => { state.chain = e.target.value; render(); });
  $('catSel').addEventListener('change', (e) => { state.category = e.target.value; render(); });
  $('bandSel').addEventListener('change', (e) => { state.band = e.target.value; render(); });
  $('watchOnly').addEventListener('change', (e) => { state.watchOnly = e.target.checked; render(); });
  $('tabBoard').addEventListener('click', () => { state.view = 'board'; render(); });
  $('tabPeers').addEventListener('click', () => { state.view = 'peers'; render(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('detail').classList.add('hidden'); });
}

renderStats();
fillFilters();
wire();
render();
if (state.slug) openDetail(state.slug);
