/**
 * provenance-mcp admin page: the central editor for the model overlay, client identification rules and
 * sightings review, rules drafted from probes, and read-only views of stamps, follow status and credit templates. Plain HTML/JS against this service's JSON API; all
 * text is inserted with textContent.
 */
export const ADMIN_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>provenance-mcp admin</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>
  :root { color-scheme: light dark; --fg: #1d1d1f; --muted: #6b6b70; --line: #d9d9de; --bg: #fff; --soft: #f5f5f7;
    --accent: #2457c5; --warn: #a15c00; --bad: #b3261e; --ok: #1e7b34; }
  @media (prefers-color-scheme: dark) { :root { --fg: #ececf0; --muted: #a0a0a8; --line: #3a3a40; --bg: #18181b;
    --soft: #222227; --accent: #7aa2ff; --warn: #e0a040; --bad: #ff7a70; --ok: #6fcf86; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.45 system-ui, -apple-system, Segoe UI, sans-serif; color: var(--fg); background: var(--bg); }
  header { padding: 14px 20px 0; border-bottom: 1px solid var(--line); }
  h1 { margin: 0 0 10px; font-size: 18px; font-weight: 600; }
  h1 small { color: var(--muted); font-weight: 400; font-size: 13px; margin-left: 8px; }
  nav { display: flex; gap: 4px; }
  nav button { border: 0; background: none; padding: 8px 12px; font: inherit; color: var(--muted); cursor: pointer;
    border-bottom: 2px solid transparent; }
  nav button[aria-selected="true"] { color: var(--fg); border-bottom-color: var(--accent); }
  main { padding: 16px 20px 40px; }
  [hidden] { display: none !important; }
  .toolbar { display: flex; flex-wrap: wrap; align-items: end; gap: 8px 12px; margin: 0 0 12px; }
  .toolbar .end { margin-left: auto; }
  .workbench { display: grid; gap: 20px; align-items: start; }
  .workbench.editing { grid-template-columns: minmax(0, 1fr) minmax(270px, 340px); }
  .table-scroll { overflow-x: auto; min-width: 0; }
  .editor { position: sticky; top: 12px; max-height: calc(100vh - 24px); overflow: auto; border: 1px solid var(--line);
    border-radius: 8px; padding: 14px; background: var(--soft); }
  .editor h2 { margin: 0 0 12px; font-size: 16px; }
  .editor label { margin-bottom: 9px; }
  .editor input:not([type=checkbox]), .editor select, .editor textarea { width: 100%; min-width: 0; }
  .editor details { margin: 8px 0; }
  .editor details[open] > summary { margin-bottom: 8px; }
  summary { cursor: pointer; }
  tr.selected td { background: var(--soft); }
  .editor-error { color: var(--bad); }
  .review-panel { padding: 8px 12px; background: var(--soft); }
  .review-panel .bar { align-items: end; }
  .evidence { overflow-wrap: anywhere; margin: 0 0 12px; }
  #offer-toolbar { position: sticky; top: 0; z-index: 1; background: var(--bg); padding: 8px 0; }
  #offer-toolbar fieldset { display: flex; gap: 8px; border: 0; padding: 0; margin: 0; }
  @media (max-width: 760px) {
    nav { flex-wrap: wrap; }
    .workbench.editing { grid-template-columns: minmax(0, 1fr); }
    .editor { position: static; grid-row: 1; max-height: none; }
  }
  h2 { font-size: 15px; margin: 18px 0 8px; }
  p.help { color: var(--muted); margin: 4px 0 12px; max-width: 70ch; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-weight: 600; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .03em; }
  td.mono, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
  .pill { display: inline-block; padding: 1px 7px; border-radius: 999px; background: var(--soft); font-size: 12px; }
  .pill.local { color: var(--warn); } .pill.unreviewed { color: var(--warn); } .pill.known, .pill.altLabel { color: var(--ok); }
  .pill.ignored, .pill.infrastructure { color: var(--muted); } .pill.newSystem { color: var(--accent); }
  label { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--muted); }
  input, select, textarea { font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line);
    border-radius: 6px; padding: 5px 8px; }
  input[type=checkbox] { width: auto; }
  button.act { font: inherit; padding: 5px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg);
    color: var(--fg); cursor: pointer; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button.danger { color: var(--bad); }
  button:disabled { opacity: .6; cursor: default; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .bar { display: flex; gap: 8px; align-items: center; margin: 8px 0; flex-wrap: wrap; }
  .bar.tight { flex-wrap: nowrap; gap: 4px; margin: 0; }
  #toast { position: fixed; bottom: 16px; right: 16px; padding: 10px 14px; border-radius: 8px; background: var(--fg);
    color: var(--bg); opacity: 0; transition: opacity .2s; max-width: 50ch; }
  #toast.show { opacity: 1; } #toast.bad { background: var(--bad); color: #fff; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0; }
  dt { color: var(--muted); } dd { margin: 0; }
  .muted { color: var(--muted); }
  .seg { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; margin: 0 0 12px; }
  .seg button { border: 0; background: var(--bg); color: var(--muted); font: inherit; padding: 5px 14px; cursor: pointer; }
  .seg button[aria-pressed="true"] { background: var(--soft); color: var(--fg); font-weight: 600; }
  label.inline { flex-direction: row; align-items: center; gap: 5px; font-size: 14px; color: var(--fg); }
  tr.group td { background: var(--soft); font-weight: 600; font-size: 12px; color: var(--muted); }
  tr.off td:not(:first-child) { color: var(--muted); }
</style>
</head>
<body>
<header>
  <h1>provenance-mcp <small id="sources"></small></h1>
  <nav role="tablist">
    <button role="tab" data-tab="models" aria-selected="true">Models</button>
    <button role="tab" data-tab="sightings">Sightings</button>
    <button role="tab" data-tab="stamps">Stamps</button>
    <button role="tab" data-tab="probes">Probes</button>
    <button role="tab" data-tab="clients">Clients</button>
    <button role="tab" data-tab="status">Status</button>
  </nav>
</header>
<main>
<section id="models">
  <div class="seg" role="group" aria-label="Model view"><button type="button" data-view="by-model" aria-pressed="true">By model</button><button type="button" data-view="by-system" aria-pressed="false">By system</button></div>
  <div id="by-model">
    <div class="toolbar">
      <label>Search picker models <input id="overlay-search" type="search" placeholder="Label or model ID"></label>
      <button class="act primary" type="button" id="overlay-add">Add model</button>
      <span class="muted" id="overlay-rev"></span>
      <a class="end" href="/api/overlay/export">Export overlay.json</a>
    </div>
    <div class="workbench" id="overlay-workbench">
      <div class="table-scroll"><table><thead><tr><th>Label</th><th>Model</th><th>Offered to</th><th>Note</th><th>Actions</th></tr></thead><tbody id="overlay-rows"></tbody></table></div>
      <form class="editor" id="overlay-form" aria-labelledby="overlay-title" hidden>
        <h2 id="overlay-title">Add model</h2>
        <input type="hidden" name="id">
        <label>Picker label <input name="label" required maxlength="100"></label>
        <label class="inline"><input type="checkbox" name="local"> Local model without a models.dev ID</label>
        <label id="overlay-model-field">models.dev ID <input name="model" list="model-options" placeholder="Search by name or ID" autocomplete="off"></label>
        <datalist id="model-options"></datalist>
        <label>Specific systems <input name="systems" list="system-options" placeholder="Leave blank for general offers"></label>
        <label>Note <textarea name="note" maxlength="500" rows="2"></textarea></label>
        <p class="editor-error" id="overlay-error" role="alert" hidden></p>
        <div class="bar"><button class="act primary" type="submit" id="overlay-save">Add model</button>
          <button class="act" type="button" id="overlay-cancel">Cancel</button></div>
      </form>
    </div>
  </div>
  <div id="by-system" hidden>
    <div class="toolbar" id="offer-toolbar">
      <label>System <select id="offer-system"></select></label>
      <fieldset aria-label="Offer mode">
        <label class="inline"><input type="radio" name="offer-mode" value="open"> Open</label>
        <label class="inline"><input type="radio" name="offer-mode" value="curated"> Curated</label>
      </fieldset>
      <label id="offer-search-field" hidden>Search models <input id="offer-search" type="search" placeholder="Label or model ID"></label>
      <button class="act end" type="button" id="offer-suggest" hidden></button>
      <button class="act" type="button" id="offer-all" hidden>Select every model</button>
      <button class="act" type="button" id="offer-none" hidden>Clear selection</button>
      <button class="act primary" type="button" id="offer-save" disabled>Save changes</button>
      <span class="muted" id="offer-status" role="status"></span>
    </div>
    <p class="help" id="offer-mode-help"></p>
    <p class="editor-error" id="offer-error" role="alert" hidden></p>
    <div class="table-scroll"><table><thead><tr><th>Offer</th><th>Label</th><th>Model</th><th>Scope</th></tr></thead><tbody id="offer-rows"></tbody></table></div>
    <details id="offer-inherited">
      <summary id="offer-inherited-count">Inherited models</summary>
      <ul id="offer-inherited-list"></ul>
    </details>
  </div>
</section>

<section id="sightings" hidden>
  <div class="toolbar">
    <div class="seg" role="group" aria-label="Sightings view">
      <button type="button" id="sighting-pending" aria-pressed="true">Needs review</button>
      <button type="button" id="sighting-all" aria-pressed="false">All sightings</button>
    </div>
    <label id="sighting-filter-field" hidden>Status <select id="sighting-filter">
      <option value="">All statuses</option><option value="unreviewed">Unreviewed</option><option value="known">Known</option>
      <option value="infrastructure">Infrastructure</option><option value="newSystem">New system</option>
      <option value="altLabel">Linked to system</option><option value="ignored">Ignored</option></select></label>
    <button class="act end" id="sighting-reclassify">Reclassify</button>
  </div>
  <div class="table-scroll"><table><thead><tr><th>Client name</th><th>Versions / agents</th><th>Seen</th><th>Status</th><th>Actions</th></tr></thead><tbody id="sighting-rows"></tbody></table></div>
</section>

<section id="stamps" hidden>
  <p class="help">Audit rows from write servers' /api/stamp calls: which client, which tool, and the outcome. Never the user or the document.</p>
  <div class="bar"><label>App <input id="stamp-app" size="18" placeholder="all"></label>
    <label>Rows <select id="stamp-limit"><option>50</option><option selected>100</option><option>500</option></select></label>
    <button class="act" id="stamp-refresh">Refresh</button></div>
  <table><thead><tr><th>When</th><th>App / tool</th><th>Client</th><th>Model</th><th>Credit</th></tr></thead><tbody id="stamp-rows"></tbody></table>
</section>

<section id="probes" hidden>
  <p class="help">probe_mcp_client calibration records: how each client identifies itself. Connect a new client directly
  (not through the portal) and ask it to call the probe with a label. Each probe is paired with the initialize
  check-in from the same user agent, which carries the client's name. <b>Make rule</b> drafts a client rule from both.</p>
  <table><thead><tr><th>When</th><th>Label</th><th>Check-in</th><th>User agent</th><th>Meta keys</th><th>Access OAuth</th><th>Identifies as</th><th></th></tr></thead><tbody id="probe-rows"></tbody></table>
</section>

<section id="clients" hidden>
  <div class="toolbar">
    <label>Search rules <input id="client-search" type="search" placeholder="System or matcher"></label>
    <button class="act primary" type="button" id="client-add">Add rule</button>
    <span class="muted" id="clients-rev"></span>
    <a class="end" href="/api/clients/export">Export clients.json</a>
  </div>
  <p class="help">The first matching rule wins within each matching stage. User-agent matches are the fallback.</p>
  <div class="workbench" id="client-workbench">
    <div class="table-scroll"><table><thead><tr><th>Priority</th><th>System</th><th>Matches</th><th>Note</th><th>Actions</th></tr></thead><tbody id="client-rows"></tbody></table></div>
    <form class="editor" id="client-form" aria-labelledby="client-title" hidden>
      <h2 id="client-title">Add rule</h2>
      <input type="hidden" name="id">
      <div class="evidence" id="client-evidence" hidden></div>
      <label>System <select name="system" required></select></label>
      <label>Exact client names <input name="nameEquals" placeholder="Separate names with commas"></label>
      <details id="client-advanced"><summary>Advanced matchers and credit</summary>
        <label>Credit as <select name="creditAs"></select></label>
        <label>Name pattern (case-insensitive regex) <input name="namePattern"></label>
        <label>Titles <input name="titleEquals"></label>
        <label>Metadata keys <input name="metaKeys"></label>
        <label>Exact user agents <input name="userAgentEquals"></label>
        <label>Redirect hosts <input name="redirectHosts"></label>
      </details>
      <label>Note <textarea name="note" maxlength="500" rows="2"></textarea></label>
      <label>Rule placement <select name="position"></select></label>
      <p id="client-preview" role="status" hidden></p>
      <p class="editor-error" id="client-error" role="alert" hidden></p>
      <div class="bar"><button class="act primary" type="submit" id="client-save">Add rule</button>
        <button class="act" type="button" id="client-cancel">Cancel</button></div>
    </form>
  </div>
  <datalist id="system-options"></datalist>
  <h2>Infrastructure <span class="muted">(read-only; data/clients.json and deploy)</span></h2>
  <table><thead><tr><th>Gateway</th><th>Matches</th></tr></thead><tbody id="infra-rows"></tbody></table>
</section>

<section id="status" hidden>
  <h2>Following generative-systems</h2>
  <dl id="follow"></dl>
  <div class="bar"><button class="act" id="follow-tick">Follow now</button>
    <button class="act danger" id="follow-resolve" hidden>Accept held change</button></div>
  <h2>Systems</h2>
  <table><thead><tr><th>Slug</th><th>Label</th><th>Provider</th><th>Collections</th><th>Status</th></tr></thead><tbody id="system-rows"></tbody></table>
  <h2>Credit templates <span class="muted">(read-only; change data/credit.json and deploy)</span></h2>
  <dl id="templates"></dl>
</section>
</main>
<div id="toast" role="status"></div>
<script>
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const kid of kids) if (kid !== null && kid !== undefined) n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return n;
};
const toast = (msg, bad) => { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, bad ? 6000 : 2500); };
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || ('HTTP ' + res.status)), { details: body });
  return body;
}
const showError = (target, message = '') => { target.textContent = message; target.hidden = !message; };
const emptyRow = (columns, text) => el('tr', {}, el('td', { colspan: columns, class: 'muted', text }));
const includesText = (query, ...values) => values.some(v => String(v ?? '').toLowerCase().includes(query));
const when = iso => iso ? new Date(iso).toLocaleString() : '';
const pill = (text, cls) => el('span', { class: 'pill ' + (cls || text), text });
let systems = [];
let providers = [];
let systemLabels = new Map();
const systemLabel = slug => systemLabels.get(slug) || slug;

// Tabs
const loaders = {};
async function openTab(tab) {
  for (const o of document.querySelectorAll('nav button')) o.setAttribute('aria-selected', String(o.dataset.tab === tab));
  for (const s of document.querySelectorAll('main section')) s.hidden = s.id !== tab;
  try { await loaders[tab]?.(); return true; }
  catch (err) { toast(err.message, true); return false; }
}
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => { openTab(b.dataset.tab); });

async function loadSystems() {
  const r = await api('/api/systems');
  systems = r.systems;
  providers = r.providers;
  systemLabels = new Map(systems.map(x => [x.slug, x.label]));
  makers = new Map((r.makers || []).map(m => [m.id, m.label]));
  const s = r.sources || {};
  $('#sources').textContent = 'generative-systems v' + (s.generativeSystems?.version ?? '?') + ' · models.dev ' +
    (s.modelsDev?.snapshot ?? '?') + ' · overlay r' + (s.overlay?.revision ?? '?') + (s.clients ? ' · clients r' + s.clients.revision : '');
  $('#system-options').replaceChildren(...systems.map(x => el('option', { value: x.slug, text: x.label })));
  return r;
}

// Models
const form = $('#overlay-form');
let modelEntries = [];
let modelTrigger = null;

function closeModelEditor() {
  form.hidden = true;
  $('#overlay-workbench').classList.remove('editing');
  if (modelTrigger?.isConnected) modelTrigger.focus();
  else $('#overlay-add').focus();
}
function showModelEditor(entry, trigger) {
  form.reset();
  modelTrigger = trigger;
  form.id.value = entry?.id ?? '';
  form.label.value = entry?.label ?? '';
  form.model.value = entry?.model ?? '';
  form.local.checked = !!entry?.local;
  form.systems.value = entry?.systems.join(', ') ?? '';
  form.note.value = entry?.note ?? '';
  $('#overlay-title').textContent = entry ? 'Edit ' + entry.label : 'Add model';
  $('#overlay-save').textContent = entry ? 'Save changes' : 'Add model';
  showError($('#overlay-error'));
  syncLocalModel();
  form.hidden = false;
  $('#overlay-workbench').classList.add('editing');
  for (const row of $('#overlay-rows').rows) row.classList.toggle('selected', row.dataset.id === form.id.value);
  form.label.focus();
}
$('#overlay-add').addEventListener('click', e => showModelEditor(null, e.currentTarget));
$('#overlay-cancel').addEventListener('click', () => { closeModelEditor(); clearModelSelection(); });
function clearModelSelection() { $('#overlay-rows .selected')?.classList.remove('selected'); }

let searchTimer;
form.model.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = form.model.value.trim();
  $('#model-options').replaceChildren();
  if (q.length < 2) return;
  searchTimer = setTimeout(async () => {
    try {
      const r = await api('/api/models?q=' + encodeURIComponent(q));
      if (form.model.value.trim() !== q) return;
      $('#model-options').replaceChildren(...r.models.map(m => el('option', { value: m.id, text: m.name + (m.maker ? '' : ' (reseller)') })));
    } catch (err) {
      if (form.model.value.trim() === q) showError($('#overlay-error'), err.message);
    }
  }, 200);
});
function syncLocalModel() {
  form.model.disabled = form.local.checked;
  form.model.required = !form.local.checked;
  $('#overlay-model-field').hidden = form.local.checked;
}
form.local.addEventListener('change', syncLocalModel);
form.addEventListener('submit', async e => {
  e.preventDefault();
  const body = { label: form.label.value, model: form.local.checked ? null : form.model.value || null, local: form.local.checked,
    systems: form.systems.value.split(',').map(x => x.trim()).filter(Boolean), note: form.note.value || null };
  const save = $('#overlay-save');
  showError($('#overlay-error'));
  save.disabled = true;
  try {
    const id = form.id.value;
    await api(id ? '/api/overlay/' + id : '/api/overlay', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
    toast(id ? 'Model saved' : 'Model added');
    await loadModels();
    closeModelEditor();
    clearModelSelection();
    loadSystems().catch(err => toast(err.message, true));
  } catch (err) { showError($('#overlay-error'), err.message); }
  finally { save.disabled = false; }
});
function offeredText(to) {
  if (!to) return el('span', { class: 'muted', text: 'Every system' });
  if (!to.length) return pill('No pickers', 'local');
  const missing = systems.map(x => x.slug).filter(x => !to.includes(x));
  return missing.length && missing.length < to.length
    ? el('span', { text: 'Every system except ' + missing.map(systemLabel).join(', ') })
    : el('span', { text: to.map(systemLabel).join(', ') });
}
function renderModels() {
  const q = $('#overlay-search').value.trim().toLowerCase();
  const entries = modelEntries.filter(e => includesText(q, e.label, e.model));
  const rows = entries.map(e => el('tr', { 'data-id': e.id, class: !form.hidden && form.id.value === String(e.id) ? 'selected' : '' },
    el('td', { text: e.label }),
    el('td', {}, e.local ? pill('Local model', 'local') : el('span', { class: 'mono', text: e.model })),
    el('td', {}, offeredText(e.offeredTo)),
    el('td', { class: 'muted', text: e.note || '' }),
    el('td', {}, el('div', { class: 'bar tight' },
      el('button', { class: 'act', text: 'Edit', 'aria-label': 'Edit ' + e.label, onclick: event => showModelEditor(e, event.currentTarget) }),
      el('button', { class: 'act danger', text: 'Delete', 'aria-label': 'Delete ' + e.label, onclick: async () => {
        if (!confirm('Delete "' + e.label + '"?')) return;
        try {
          await api('/api/overlay/' + e.id, { method: 'DELETE' });
          if (!form.hidden && form.id.value === String(e.id)) closeModelEditor();
          toast('Model deleted');
          await loadModels();
          await loadSystems();
        } catch (err) { toast(err.message, true); }
      } })))));
  $('#overlay-rows').replaceChildren(...(rows.length ? rows : [emptyRow(5, 'No matching models.')]));
}
$('#overlay-search').addEventListener('input', renderModels);
async function loadModels() {
  const r = await api('/api/overlay');
  modelEntries = r.entries;
  $('#overlay-rev').textContent = r.entries.length + ' models';
  renderModels();
}
loaders.models = () => (offerView ? (offerState?.dirty ? null : loadOffers()) : loadModels());

// Models: by system
let offerView = false;
let offerState = null;
let offerLoad = 0;
for (const b of document.querySelectorAll('.seg [data-view]')) b.addEventListener('click', () => {
  const nextView = b.dataset.view === 'by-system';
  if (nextView === offerView) return;
  if (!nextView && offerState?.dirty && !confirm('Discard unsaved picker changes?')) return;
  if (!nextView && offerState) offerState.dirty = false;
  offerView = nextView;
  for (const o of document.querySelectorAll('.seg [data-view]')) o.setAttribute('aria-pressed', String(o === b));
  $('#by-model').hidden = offerView; $('#by-system').hidden = !offerView;
  loaders.models()?.catch(err => toast(err.message, true));
});
let makers = new Map();
const firstWord = l => l.trim().split(/\\s+/)[0].toLowerCase();
/** Group by maker; a local exception joins the maker of a listed model whose label starts with the same word. */
function makerGroups(entries) {
  const byWord = new Map();
  for (const e of entries) if (e.model && !byWord.has(firstWord(e.label))) byWord.set(firstWord(e.label), e.model.split('/')[0]);
  const groups = new Map();
  for (const e of entries) {
    const id = e.model ? e.model.split('/')[0] : byWord.get(firstWord(e.label));
    const g = id ? (makers.get(id) || id) : 'Other local exceptions';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(e);
  }
  const other = groups.get('Other local exceptions');
  if (other) { groups.delete('Other local exceptions'); groups.set('Other local exceptions', other); }
  return groups;
}
function offerMode() { return document.querySelector('input[name=offer-mode]:checked')?.value || 'open'; }
function updateOfferStatus() {
  const st = offerState;
  const curated = offerMode() === 'curated';
  const count = st.entries.filter(e => (!curated && !e.systems.length) || st.ticked.has(e.id)).length;
  $('#offer-status').textContent = count + ' of ' + st.entries.length + ' offered' + (st.dirty ? ' · Unsaved changes' : '');
  $('#offer-save').disabled = !st.dirty || st.saving;
}
function renderOffers() {
  const st = offerState;
  const curated = offerMode() === 'curated';
  const sys = st.info.system;
  $('#offer-suggest').hidden = !curated || !st.info.suggested?.length;
  $('#offer-suggest').textContent = 'Suggest ' + (sys.makerLabel || sys.provider || '') + ' models';
  $('#offer-all').hidden = !curated;
  $('#offer-none').hidden = !curated;
  $('#offer-search-field').hidden = !curated;
  $('#offer-mode-help').textContent = curated
    ? 'Only selected models appear in this picker. New models need to be selected here.'
    : 'General models are inherited. Choose any additional system-specific models below.';
  const inherited = st.entries.filter(e => !e.systems.length);
  $('#offer-inherited').hidden = curated || !inherited.length;
  $('#offer-inherited-count').textContent = inherited.length + ' inherited models';
  $('#offer-inherited-list').replaceChildren(...inherited.map(e => el('li', { text: e.label })));
  updateOfferStatus();
  const q = $('#offer-search').value.trim().toLowerCase();
  const entries = curated ? st.entries.filter(e => includesText(q, e.label, e.model)) : st.entries.filter(e => e.systems.length);
  const rows = [];
  for (const [maker, list] of makerGroups(entries)) {
    rows.push(el('tr', { class: 'group' }, el('td', { colspan: 4, text: maker + ' (' + list.length + ')' })));
    for (const e of list) {
      const box = el('input', { type: 'checkbox', 'aria-label': 'Offer ' + e.label });
      box.checked = st.ticked.has(e.id);
      const row = el('tr', { class: box.checked ? '' : 'off' }, el('td', {}, box), el('td', { text: e.label }),
        el('td', { class: 'mono', text: e.local ? 'Local model' : e.model }),
        el('td', { class: 'muted', text: e.systems.length ? e.systems.map(systemLabel).join(', ') : 'General' }));
      box.addEventListener('change', () => {
        if (box.checked) st.ticked.add(e.id); else st.ticked.delete(e.id);
        row.classList.toggle('off', !box.checked);
        st.dirty = true;
        updateOfferStatus();
      });
      rows.push(row);
    }
  }
  $('#offer-rows').replaceChildren(...(rows.length ? rows : [emptyRow(4, curated ? 'No matching models.' : 'No system-specific models.')]));
}
async function loadOffers(slug) {
  const request = ++offerLoad;
  const select = $('#offer-system');
  const current = slug || select.value || systems[0]?.slug;
  if (!current) return;
  const switching = offerState?.info.system.slug !== current;
  const modes = [...document.querySelectorAll('input[name=offer-mode]')];
  select.disabled = true;
  for (const mode of modes) mode.disabled = true;
  $('#offer-save').disabled = true;
  try {
    const [ov, info] = await Promise.all([api('/api/overlay'), api('/api/offers/' + encodeURIComponent(current))]);
    if (request !== offerLoad) return;
    select.replaceChildren(...systems.map(x => el('option', { value: x.slug, text: x.label + (ov.curated[x.slug] ? ' (curated)' : '') })));
    select.value = current;
    offerState = { info, entries: ov.entries, ticked: new Set(info.offered), dirty: false };
    if (switching) { $('#offer-search').value = ''; $('#offer-inherited').open = false; }
    for (const mode of modes) mode.checked = mode.value === info.mode;
    showError($('#offer-error'));
    renderOffers();
  } catch (err) {
    if (request !== offerLoad) return;
    if (offerState) { select.value = offerState.info.system.slug; updateOfferStatus(); }
    showError($('#offer-error'), err.message);
  } finally {
    if (request === offerLoad) {
      select.disabled = false;
      for (const mode of modes) mode.disabled = !offerState;
    }
  }
}
$('#offer-system').addEventListener('change', e => {
  if (offerState?.dirty && !confirm('Discard unsaved picker changes?')) { e.target.value = offerState.info.system.slug; return; }
  loadOffers(e.target.value);
});
for (const r of document.querySelectorAll('input[name=offer-mode]')) r.addEventListener('change', () => {
  // Starting an explicit list from an open picker includes its inherited models.
  if (offerMode() === 'curated' && offerState.info.mode === 'open' && !offerState.startedCuration) {
    for (const e of offerState.entries) if (!e.systems.length) offerState.ticked.add(e.id);
    offerState.startedCuration = true;
  }
  offerState.dirty = true;
  renderOffers();
});
$('#offer-search').addEventListener('input', renderOffers);
function chooseOffers(ids) {
  offerState.ticked = new Set(ids);
  offerState.dirty = true;
  renderOffers();
}
$('#offer-suggest').addEventListener('click', () => chooseOffers(offerState.info.suggested));
$('#offer-all').addEventListener('click', () => chooseOffers(offerState.entries.map(e => e.id)));
$('#offer-none').addEventListener('click', () => chooseOffers([]));
$('#offer-save').addEventListener('click', async () => {
  const st = offerState;
  const slug = st.info.system.slug;
  st.saving = true;
  $('#by-system').inert = true;
  updateOfferStatus();
  showError($('#offer-error'));
  try {
    await api('/api/offers/' + encodeURIComponent(slug), { method: 'PUT', body: JSON.stringify({ mode: offerMode(), entries: [...st.ticked] }) });
    toast('Saved offers for ' + st.info.system.label);
    st.dirty = false;
    await loadOffers(slug);
    loadSystems().catch(err => toast(err.message, true));
  } catch (err) { showError($('#offer-error'), err.message); }
  finally { st.saving = false; $('#by-system').inert = false; if (offerState) updateOfferStatus(); }
});

// Sightings
const statusLabels = { unreviewed: 'Unreviewed', known: 'Known', infrastructure: 'Infrastructure',
  newSystem: 'New system', altLabel: 'Linked to system', ignored: 'Ignored' };
let showAllSightings = false;
let sightings = [];
let activeReview = null;
const needsReview = s => s.status === 'unreviewed' || (s.status === 'newSystem' && !s.proposal?.ok);
function openSightingsView(all) {
  showAllSightings = all;
  activeReview = null;
  $('#sighting-pending').setAttribute('aria-pressed', String(!all));
  $('#sighting-all').setAttribute('aria-pressed', String(all));
  $('#sighting-filter-field').hidden = !all;
  renderSightings();
}
$('#sighting-pending').addEventListener('click', () => openSightingsView(false));
$('#sighting-all').addEventListener('click', () => openSightingsView(true));
$('#sighting-filter').addEventListener('change', () => { activeReview = null; renderSightings(); });
$('#sighting-reclassify').addEventListener('click', async () => {
  try {
    const r = await api('/api/sightings/reclassify', { method: 'POST', body: '{}' });
    toast(r.changed + ' reclassified');
    await loadSightings();
  } catch (err) { toast(err.message, true); }
});
const labelled = (text, input) => el('label', {}, text, input);
const optionsFor = (items, placeholder) => [
  el('option', { value: '', text: placeholder }),
  ...items.map(x => el('option', { value: x.slug, text: x.label })),
];
function reviewControls(s) {
  const choice = el('select', { required: '' },
    el('option', { value: '', text: 'Choose a decision' }),
    el('option', { value: 'altLabel', text: 'Link to existing system' }),
    el('option', { value: 'newSystem', text: 'Propose new system' }),
    el('option', { value: 'ignored', text: 'Ignore' }),
    ...(!s.automatic ? [el('option', { value: 'unreviewed', text: 'Return to review queue' })] : []));
  choice.value = s.automatic ? '' : s.status;
  const system = el('select', {}, ...optionsFor(systems, 'Choose a system'));
  system.value = s.system || '';
  const systemField = labelled('System', system);
  const label = el('input', { maxlength: 100, value: s.titles[0] || s.names[0] || '' });
  const provider = el('select', {}, ...optionsFor(providers, 'Choose a provider'));
  const slug = el('input', { maxlength: 64, placeholder: 'Optional' });
  const proposalFields = el('div', { class: 'bar' },
    labelled('System label', label), labelled('Provider', provider), labelled('Client slug', slug));
  const note = el('input', { maxlength: 500, value: !s.automatic ? s.note || '' : '' });
  const save = el('button', { class: 'act primary', type: 'submit' });
  const later = el('button', { class: 'act', type: 'button', text: 'Save for later' });
  const cancel = el('button', { class: 'act', type: 'button', text: 'Cancel' });
  const error = el('p', { class: 'editor-error', role: 'alert', hidden: '' });
  const form = el('form', { class: 'review-panel' },
    el('div', { class: 'bar' }, labelled('Decision', choice), systemField, labelled('Note', note)),
    proposalFields, error, el('div', { class: 'bar' }, save, later, cancel));
  function syncChoice() {
    const action = choice.value;
    systemField.hidden = action !== 'altLabel';
    system.required = action === 'altLabel';
    proposalFields.hidden = action !== 'newSystem';
    label.required = provider.required = action === 'newSystem';
    later.hidden = action !== 'newSystem';
    save.textContent = ({ newSystem: 'Submit proposal', altLabel: 'Link system', ignored: 'Ignore sighting', unreviewed: 'Return to review queue' })[action] || 'Save decision';
    save.disabled = !action;
  }
  choice.addEventListener('change', syncChoice);
  cancel.addEventListener('click', () => {
    activeReview = null;
    renderSightings();
    document.getElementById('review-' + s.key)?.focus();
  });
  async function submitReview(propose) {
    const status = choice.value;
    const path = '/api/sightings/' + encodeURIComponent(s.key);
    showError(error);
    save.disabled = later.disabled = cancel.disabled = true;
    const decision = { status, note: note.value || null, ...(status === 'altLabel' ? { system: system.value } : {}) };
    const proposal = { label: label.value, provider: provider.value, slug: slug.value || undefined };
    try {
      await api(path + '/review', { method: 'POST', body: JSON.stringify(decision) });
      if (propose) {
        const r = await api(path + '/propose', { method: 'POST', body: JSON.stringify(proposal) });
        toast('Proposed as ' + (r.sighting?.proposal?.term?.label || proposal.label));
        loadSystems().catch(err => toast(err.message, true));
      } else toast('Review saved');
      activeReview = null;
      await loadSightings();
      (document.getElementById('review-' + s.key) || $('#sighting-pending')).focus();
    } catch (err) { showError(error, err.message); }
    finally { save.disabled = later.disabled = cancel.disabled = false; }
  }
  form.addEventListener('submit', e => { e.preventDefault(); submitReview(choice.value === 'newSystem'); });
  later.addEventListener('click', () => submitReview(false));
  syncChoice();
  return { form, choice };
}
function renderSightings(focusReview = false) {
  const status = $('#sighting-filter').value;
  $('#sighting-pending').textContent = 'Needs review (' + sightings.filter(needsReview).length + ')';
  const visible = sightings.filter(s => showAllSightings ? !status || s.status === status : needsReview(s));
  let focus = null;
  const rows = visible.flatMap(s => {
    const open = activeReview === s.key;
    const action = el('button', { class: 'act', id: 'review-' + s.key,
      'aria-expanded': String(open), text: needsReview(s) ? 'Review' : 'View review',
      onclick: () => { activeReview = open ? null : s.key; renderSightings(!open); } });
    const row = el('tr', { class: open ? 'selected' : '' },
      el('td', {}, el('div', { class: 'mono', text: s.names.join(', ') }), s.titles.length ? el('div', { class: 'muted', text: s.titles.join(', ') }) : null),
      el('td', { class: 'mono' }, el('div', { text: s.versions.slice(-3).join(', ') }), el('div', { class: 'muted', text: s.userAgents.slice(-2).join(', ') })),
      el('td', {}, el('div', { text: s.count + '× · ' + s.sources.join(', ') }), el('div', { class: 'muted', text: when(s.lastSeen) })),
      el('td', {}, pill(statusLabels[s.status], s.status), s.system ? el('div', { text: systemLabel(s.system) }) : null,
        s.note ? el('div', { class: 'muted', text: s.note }) : null,
        s.proposal ? el('div', { class: 'muted', text: s.proposal.ok ? 'Proposed: ' + (s.proposal.term?.label || '') : 'Proposal failed: ' + (s.proposal.error || s.proposal.status) }) : null),
      el('td', {}, action));
    if (!open) return [row];
    const review = reviewControls(s);
    focus = review.choice;
    return [row, el('tr', {}, el('td', { colspan: 5 }, review.form))];
  });
  $('#sighting-rows').replaceChildren(...(rows.length ? rows : [emptyRow(5, showAllSightings ? 'No matching sightings.' : 'No sightings need review.')]));
  if (focusReview) focus?.focus();
}
async function loadSightings() {
  const r = await api('/api/sightings');
  sightings = r.sightings;
  renderSightings();
}
loaders.sightings = loadSightings;

// Stamps
$('#stamp-refresh').addEventListener('click', () => loadStamps());
async function loadStamps() {
  const app = $('#stamp-app').value.trim();
  const r = await api('/api/stamps?limit=' + $('#stamp-limit').value + (app ? '&app=' + encodeURIComponent(app) : ''));
  $('#stamp-rows').replaceChildren(...r.stamps.map(s => el('tr', {},
    el('td', { text: when(s.capturedAt) }),
    el('td', {}, el('div', { text: s.app }), el('div', { class: 'mono muted', text: s.tool || '' })),
    el('td', {}, s.client.unidentified ? pill('unidentified', 'unreviewed') : el('span', { class: 'mono', text: s.client.system }),
      el('div', { class: 'muted', text: [s.client.via, s.client.clientName].filter(Boolean).join(' · ') })),
    el('td', { class: 'mono', text: [s.client.model, s.client.reasoning].filter(Boolean).join(' · ') }),
    el('td', {}, s.creditWorthy ? (s.changed ? pill('credited', 'known') : pill('no change', 'ignored')) : pill('not credit-worthy', 'ignored'),
      s.collaboration ? el('div', { class: 'muted', text: s.collaboration }) : null))));
}
loaders.stamps = loadStamps;

// Probes
async function loadProbes() {
  const r = await api('/api/probes');
  $('#probe-rows').replaceChildren(...r.probes.map(p => {
    const oauth = p.access?.claims?.oauth?.fields;
    const sg = p.suggestion || {};
    const pair = (sg.checkIns || [])[0];
    const checkIn = p.client.name
      ? el('span', { class: 'mono', text: [p.client.name, p.client.title, p.client.version].filter(Boolean).join(' · ') })
      : pair ? el('div', {}, el('span', { class: 'mono', text: [pair.name, pair.version].filter(Boolean).join(' · ') }),
          el('div', { class: 'muted', text: 'initialize, ' + when(pair.at) + ((sg.checkIns.length > 1) ? ' (+' + (sg.checkIns.length - 1) + ' more)' : '') }))
      : el('span', { class: 'muted', text: '—' });
    const ident = sg.infrastructure ? pill('infrastructure')
      : sg.identifiesAs?.system ? el('div', {}, el('span', { class: 'mono', text: sg.identifiesAs.system }), el('div', { class: 'muted', text: sg.identifiesAs.via }))
      : pill('unidentified', 'unreviewed');
    const make = sg.draft ? el('button', { class: 'act', text: 'Make rule', onclick: () => {
      openTab('clients').then(loaded => { if (loaded) fillClientForm(sg.draft, null, p); });
    } }) : null;
    return el('tr', {},
      el('td', { text: when(p.capturedAt) }), el('td', { text: p.label || '' }), el('td', {}, checkIn),
      el('td', { class: 'mono', text: p.userAgent || '' }), el('td', { class: 'mono', text: p.metaKeys.join(', ') }),
      el('td', { class: 'mono', text: oauth ? (oauth.client_redirect_uri || oauth.client_id || '') : '—' }),
      el('td', {}, ident), el('td', {}, make));
  }));
}
loaders.probes = loadProbes;

// Clients
const cform = $('#client-form');
const LISTS = ['nameEquals', 'titleEquals', 'metaKeys', 'userAgentEquals', 'redirectHosts'];
const splitList = v => v.split(',').map(x => x.trim()).filter(Boolean);
let clientEntries = [];
let clientTrigger = null;
let draftProbe = null;
let previewTimer;
let previewRequest = 0;

function closeClientEditor() {
  clearTimeout(previewTimer);
  previewRequest += 1;
  draftProbe = null;
  cform.hidden = true;
  $('#client-workbench').classList.remove('editing');
  $('#client-rows .selected')?.classList.remove('selected');
  if (clientTrigger?.isConnected) clientTrigger.focus();
  else $('#client-add').focus();
}
$('#client-add').addEventListener('click', e => fillClientForm({}, null, null, e.currentTarget));
$('#client-cancel').addEventListener('click', closeClientEditor);
function setPlacement(excludeId, value) {
  const others = clientEntries.filter(e => e.id !== excludeId);
  cform.position.replaceChildren(...others.map((e, index) => el('option', {
    value: index, text: 'Before rule ' + (e.position + 1) + ' · ' + systemLabel(e.rule.system),
  })), el('option', { value: others.length, text: 'At the end' }));
  cform.position.value = String(Math.min(value ?? others.length, others.length));
}
function setClientSystems() {
  const system = cform.system.value, creditAs = cform.creditAs.value;
  const choose = (select, value, placeholder) => {
    select.replaceChildren(...optionsFor(systems, placeholder));
    if (value && !systemLabels.has(value)) select.append(el('option', { value, text: value + ' (unavailable)' }));
    select.value = value;
  };
  choose(cform.system, system, 'Choose a system');
  choose(cform.creditAs, creditAs, 'Same system');
}
function showProbeEvidence(probe) {
  const evidence = $('#client-evidence');
  evidence.hidden = !probe;
  if (!probe) { evidence.replaceChildren(); return; }
  const checkIn = probe.suggestion?.checkIns?.[0];
  const client = [probe.client.name ?? checkIn?.name, probe.client.title ?? checkIn?.title, probe.client.version ?? checkIn?.version].filter(Boolean);
  const oauth = probe.access?.claims?.oauth?.fields;
  let redirectHost;
  try { redirectHost = new URL(oauth?.client_redirect_uri).hostname; } catch {}
  const facts = [
    ['Captured', when(probe.capturedAt)], ['Client', client.join(' · ')], ['User agent', probe.userAgent],
    ['Metadata keys', probe.metaKeys.join(', ')], ['Redirect host', redirectHost],
  ];
  evidence.replaceChildren(el('strong', { text: probe.label ? 'Probe · ' + probe.label : 'Probe evidence' }),
    el('dl', {}, ...facts.filter(([, value]) => value).flatMap(([label, value]) => [
      el('dt', { text: label }), el('dd', { text: value }),
    ])));
}
function fillClientForm(rule, entry, probe = null, trigger = null) {
  cform.reset();
  setClientSystems();
  clientTrigger = trigger;
  draftProbe = probe;
  cform.id.value = entry?.id ?? '';
  if (rule.system && !systemLabels.has(rule.system)) cform.system.append(el('option', { value: rule.system, text: rule.system + ' (unavailable)' }));
  if (rule.creditAs && !systemLabels.has(rule.creditAs)) cform.creditAs.append(el('option', { value: rule.creditAs, text: rule.creditAs + ' (unavailable)' }));
  cform.system.value = rule.system || ''; cform.creditAs.value = rule.creditAs || '';
  for (const f of LISTS) cform[f].value = (rule[f] || []).join(', ');
  cform.namePattern.value = rule.namePattern || ''; cform.note.value = rule.note || '';
  $('#client-advanced').open = !!(rule.creditAs || rule.namePattern || LISTS.slice(1).some(f => rule[f]?.length));
  setPlacement(entry?.id, entry?.position);
  $('#client-title').textContent = entry ? 'Edit rule ' + (entry.position + 1) + ' · ' + systemLabel(rule.system) : (probe ? 'Draft rule from probe' : 'Add rule');
  $('#client-save').textContent = entry ? 'Save changes' : 'Add rule';
  showError($('#client-error'));
  showProbeEvidence(probe);
  cform.hidden = false;
  $('#client-workbench').classList.add('editing');
  for (const row of $('#client-rows').rows) row.classList.toggle('selected', row.dataset.id === cform.id.value);
  (rule.system && !probe ? cform.nameEquals : cform.system).focus();
  queuePreview();
}
function readClientForm() {
  const body = { system: cform.system.value.trim(), creditAs: cform.creditAs.value.trim() || null,
    namePattern: cform.namePattern.value.trim() || null, note: cform.note.value.trim() || null };
  for (const f of LISTS) body[f] = splitList(cform[f].value);
  if (cform.position.value) body.position = Number(cform.position.value);
  return body;
}
function queuePreview() {
  clearTimeout(previewTimer);
  const request = ++previewRequest;
  const output = $('#client-preview');
  output.hidden = !draftProbe;
  if (!draftProbe) return;
  const currentMatch = draftProbe.suggestion?.identifiesAs?.system;
  const preface = 'Current match: ' + (currentMatch ? systemLabel(currentMatch) : 'Unidentified') + '. ';
  const body = readClientForm();
  if (!body.system) { output.textContent = preface + 'Choose a system to preview the draft.'; return; }
  output.textContent = preface + 'Checking draft…';
  previewTimer = setTimeout(async () => {
    try {
      const r = await api('/api/clients/preview', { method: 'POST', body: JSON.stringify({ ...body, probeId: draftProbe.id }) });
      if (request !== previewRequest) return;
      const viaLabels = { redirectUri: 'redirect host', clientInfo: 'client name or title', metaKeys: 'metadata',
        userAgent: 'user agent', reviewedName: 'reviewed sighting', systemName: 'system name' };
      function result(match) {
        if (!match.system) return 'Unidentified';
        const winner = match.winner
          ? (match.winner.draft ? 'draft at position ' : 'rule ') + match.winner.position + ' · '
          : '';
        const matched = match.matched !== match.system ? ' (matched ' + systemLabel(match.matched) + ')' : '';
        return systemLabel(match.system) + matched + ' via ' + winner + (viaLabels[match.via] || match.via);
      }
      output.replaceChildren(el('strong', { text: 'Current match' }), document.createTextNode(' · ' + result(r.current)),
        el('br'), el('strong', { text: 'With this draft' }), document.createTextNode(' · ' + result(r.proposed)));
    } catch (err) {
      if (request === previewRequest) output.textContent = preface + 'Preview unavailable. ' + err.message;
    }
  }, 250);
}
cform.addEventListener('input', queuePreview);
cform.addEventListener('submit', async e => {
  e.preventDefault();
  const save = $('#client-save');
  showError($('#client-error'));
  save.disabled = true;
  try {
    const id = cform.id.value;
    const r = await api(id ? '/api/clients/' + id : '/api/clients', { method: id ? 'PUT' : 'POST', body: JSON.stringify(readClientForm()) });
    toast((id ? 'Rule saved' : 'Rule added') + (r.reclassified ? ' · ' + r.reclassified + ' sightings reclassified' : ''));
    await loadClients();
    closeClientEditor();
    loadSystems().catch(err => toast(err.message, true));
  } catch (err) { showError($('#client-error'), err.message); }
  finally { save.disabled = false; }
});
const describeRule = r => {
  const parts = [];
  if (r.redirectHosts) parts.push('redirect host ' + r.redirectHosts.join(' | '));
  if (r.nameEquals) parts.push('name = ' + r.nameEquals.join(' | '));
  if (r.namePattern) parts.push('name ~ /' + r.namePattern + '/i');
  if (r.titleEquals) parts.push('title = ' + r.titleEquals.join(' | '));
  if (r.metaKeys) parts.push('meta key ' + r.metaKeys.join(' | '));
  if (r.userAgentEquals) parts.push('user agent = ' + r.userAgentEquals.join(' | '));
  return parts;
};
async function moveRule(entry, position) {
  try { await api('/api/clients/' + entry.id, { method: 'PUT', body: JSON.stringify({ moveOnly: true, position }) }); loadClients(); }
  catch (err) { toast(err.message, true); }
}
function renderClients() {
  const last = clientEntries.length - 1;
  const q = $('#client-search').value.trim().toLowerCase();
  const entries = clientEntries.filter(e => includesText(q, e.rule.system, systemLabel(e.rule.system),
    e.rule.creditAs ? systemLabel(e.rule.creditAs) : '', e.rule.note, ...describeRule(e.rule)));
  const rows = entries.map(e => el('tr', { 'data-id': e.id, class: !cform.hidden && cform.id.value === String(e.id) ? 'selected' : '' },
    el('td', { class: 'muted', text: e.position + 1 }),
    el('td', {}, el('span', { text: systemLabel(e.rule.system) }), e.rule.creditAs ? el('div', { class: 'muted', text: 'Credit as ' + systemLabel(e.rule.creditAs) }) : null),
    el('td', { class: 'mono' }, ...describeRule(e.rule).map(t => el('div', { text: t }))),
    el('td', { class: 'muted', text: e.rule.note || '' }),
    el('td', {}, el('div', { class: 'bar tight' },
      el('button', { class: 'act', text: '↑', 'aria-label': 'Move rule ' + (e.position + 1) + ' up', disabled: e.position === 0 ? '' : null, onclick: () => moveRule(e, e.position - 1) }),
      el('button', { class: 'act', text: '↓', 'aria-label': 'Move rule ' + (e.position + 1) + ' down', disabled: e.position === last ? '' : null, onclick: () => moveRule(e, e.position + 1) }),
      el('button', { class: 'act', text: 'Edit', 'aria-label': 'Edit rule ' + (e.position + 1), onclick: event => fillClientForm(e.rule, e, null, event.currentTarget) }),
      el('button', { class: 'act danger', text: 'Delete', 'aria-label': 'Delete rule ' + (e.position + 1), onclick: async () => {
        if (!confirm('Delete rule ' + (e.position + 1) + ' (' + e.rule.system + ')?')) return;
        try {
          await api('/api/clients/' + e.id, { method: 'DELETE' });
          if (!cform.hidden && cform.id.value === String(e.id)) closeClientEditor();
          toast('Rule deleted');
          await loadClients();
        } catch (err) { toast(err.message, true); }
      } })))));
  $('#client-rows').replaceChildren(...(rows.length ? rows : [emptyRow(5, 'No matching rules.')]));
}
$('#client-search').addEventListener('input', renderClients);
async function loadClients() {
  const r = await api('/api/clients');
  clientEntries = r.entries;
  $('#clients-rev').textContent = r.seeded ? r.entries.length + ' rules' : 'Restart the service to seed client rules.';
  $('#client-add').disabled = !r.seeded;
  renderClients();
  if (!cform.hidden) {
    setClientSystems();
    setPlacement(Number(cform.id.value) || undefined, Number(cform.position.value));
    if (draftProbe) queuePreview();
  }
  $('#infra-rows').replaceChildren(...r.infrastructure.map(i => el('tr', {}, el('td', { text: i.label }),
    el('td', { class: 'mono' }, ...describeRule(i).map(t => el('div', { text: t }))))));
}
loaders.clients = loadClients;

// Status
$('#follow-tick').addEventListener('click', async () => {
  try {
    const status = await api('/api/follow/tick', { method: 'POST', body: '{}' });
    toast(status.blocked ? 'Terminology update on hold' : status.lastError ? 'Terminology update could not complete' : 'Terminology checked', !!status.lastError);
    await loadStatus();
  } catch (err) { toast(err.message, true); }
});
$('#follow-resolve').addEventListener('click', async () => {
  const button = $('#follow-resolve');
  if (button.dataset.hold !== 'unoffered-models' && !confirm('Accept the current terminology state?')) return;
  const resolve = (body = {}) => api('/api/follow/resolve', { method: 'POST', body: JSON.stringify(body) });
  button.disabled = true;
  try {
    let repaired = false;
    try { await resolve(); }
    catch (err) {
      const offerRecovery = err.details?.offerRecovery;
      if (!offerRecovery) throw err;
      const models = offerRecovery.labels.join(', ');
      if (!confirm('Accept terminology version ' + offerRecovery.version + '? These models will be temporarily removed from the served match table: '
        + models + '. To restore them, open Models → By model and assign them to a current system.')) return;
      await resolve({ offerRecovery });
      repaired = true;
    }
    toast(repaired ? 'Terminology accepted. Reassign the hidden models in Models → By model.' : 'Hold cleared');
    await loadStatus();
  } catch (err) { toast(err.message, true); }
  finally { button.disabled = false; }
});
async function loadStatus() {
  const [f, sys, tpl] = await Promise.all([api('/api/follow').catch(e => ({ lastError: e.message })), loadSystems(), api('/api/credit-templates')]);
  const rows = [['Cursor', (f.through ?? '—') + (f.log ? ' (log ' + f.log.slice(0, 8) + '…)' : '')], ['Last tick', when(f.lastTick) || '—'],
    ['Last error', f.lastError || 'none'], ['Hold', f.blocked ? f.blocked.code + ' at ' + f.blocked.at + ': ' + f.blocked.reason : 'none']];
  $('#follow').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
  const resolve = $('#follow-resolve');
  resolve.hidden = !f.blocked;
  resolve.dataset.hold = f.blocked?.code || '';
  resolve.textContent = f.blocked?.code === 'unoffered-models' ? 'Repair picker offers' : 'Accept held change';
  $('#system-rows').replaceChildren(...sys.systems.map(x => el('tr', {}, el('td', { class: 'mono', text: x.slug }), el('td', { text: x.label }),
    el('td', { class: 'mono', text: x.provider || '' }), el('td', { text: (x.sets || []).join(', ') }), el('td', {}, pill(x.status, x.status === 'active' ? 'known' : 'unreviewed')))));
  $('#templates').replaceChildren(...Object.entries(tpl.templates).flatMap(([k, v]) => [el('dt', { class: 'mono', text: k + (k === tpl.preferred ? ' (preferred)' : '') }), el('dd', { text: v })]),
    el('dt', { text: 'maxLength' }), el('dd', { text: tpl.maxLength }));
}
loaders.status = loadStatus;

loadSystems().then(loadModels).catch(err => toast(err.message, true));
</script>
</body>
</html>
`;
