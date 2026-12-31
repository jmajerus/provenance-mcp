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
  .offer-layout { display: grid; grid-template-columns: minmax(200px, 260px) minmax(0, 1fr); gap: 24px; align-items: start; }
  .offer-navigator { position: sticky; top: 8px; display: flex; flex-direction: column; max-height: calc(100vh - 16px); min-height: 0; }
  .offer-navigator label { margin-bottom: 8px; }
  .offer-navigator ul { list-style: none; overflow-y: auto; margin: 0; padding: 3px; }
  .offer-navigator li + li { margin-top: 2px; }
  .offer-system { width: 100%; border: 0; border-inline-start: 3px solid transparent; border-radius: 4px;
    background: var(--bg); color: var(--fg); font: inherit; text-align: start; padding: 6px 8px; cursor: pointer; }
  .offer-system:hover, .offer-system[aria-current="true"] { background: var(--soft); }
  .offer-system[aria-current="true"] { border-inline-start-color: var(--accent); }
  .offer-system strong { display: block; font-weight: 600; }
  .offer-system small { color: var(--muted); }
  #offer-sidebar-count { margin: 0 0 6px; font-size: 12px; }
  #offer-toolbar { position: sticky; top: 0; z-index: 1; background: var(--bg); padding: 8px 0; }
  #offer-toolbar h2 { margin: 0; font-size: 17px; }
  #offer-toolbar .toolbar { margin: 8px 0 0; }
  #offer-bulk { position: relative; padding: 5px 0; }
  #offer-bulk .bar { position: absolute; min-width: max-content; padding: 8px; background: var(--bg);
    border: 1px solid var(--line); border-radius: 6px; }
  .picker-options { display: grid; gap: 8px; }
  .picker-option { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  .picker-option-head, .picker-model { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .picker-option-head .bar, .picker-model .bar { margin: 0 0 0 auto; }
  .picker-option-head small, .picker-model small { display: block; }
  .picker-option details { margin-top: 8px; }
  .picker-models { list-style: none; padding: 0; margin: 6px 0 0; }
  .picker-model { padding: 6px 0; border-top: 1px solid var(--line); }
  .picker-model button[aria-pressed="true"] { background: var(--soft); border-color: var(--accent); }
  dialog { color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 10px; padding: 18px; width: min(440px, 90vw); }
  dialog::backdrop { background: #0006; }
  dialog h2 { margin-top: 0; }
  dialog label { margin-top: 10px; }
  #offer-change-summary { margin: 8px 0 12px; padding: 8px 12px; background: var(--soft); border-radius: 6px; }
  @media (max-width: 760px) {
    nav { flex-wrap: wrap; }
    .workbench.editing { grid-template-columns: minmax(0, 1fr); }
    .editor { position: static; grid-row: 1; max-height: none; }
    .offer-layout { grid-template-columns: minmax(0, 1fr); gap: 8px; }
    .offer-navigator { position: static; max-height: none; }
    .offer-navigator ul { max-height: 13rem; }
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
  #toast { pointer-events: none; z-index: 2; }
  #toast.show { opacity: 1; pointer-events: auto; } #toast.bad { background: var(--bad); color: #fff; }
  #toast button { margin-inline-start: 10px; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0; }
  dt { color: var(--muted); } dd { margin: 0; }
  .muted { color: var(--muted); }
  .seg { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; margin: 0 0 12px; }
  .seg button { border: 0; background: var(--bg); color: var(--muted); font: inherit; padding: 5px 14px; cursor: pointer; }
  .seg button[aria-pressed="true"] { background: var(--soft); color: var(--fg); font-weight: 600; }
  label.inline { flex-direction: row; align-items: center; gap: 5px; font-size: 14px; color: var(--fg); }
</style>
</head>
<body>
<header>
  <h1>provenance-mcp <small id="sources"></small></h1>
  <nav role="tablist">
    <button role="tab" data-tab="models" aria-selected="true">Models</button>
    <button role="tab" data-tab="sightings">Sightings</button>
    <button role="tab" data-tab="stamps">Stamps</button>
    <button role="tab" data-tab="selections">Selections</button>
    <button role="tab" data-tab="probes">Probes</button>
    <button role="tab" data-tab="clients">Clients</button>
    <button role="tab" data-tab="status">Status</button>
  </nav>
</header>
<main>
<section id="models">
  <div class="seg" role="group" aria-label="Model view">
    <button type="button" data-view="by-system" aria-pressed="true">By system</button>
    <button type="button" data-view="by-model" aria-pressed="false">By model</button>
  </div>
  <div id="by-model" hidden>
    <div class="toolbar">
      <label>Search models <input id="overlay-search" type="search" placeholder="Label or model ID"></label>
      <div class="seg" role="group" aria-label="Model lifecycle">
        <button type="button" data-model-status="current" aria-pressed="true">Current</button>
        <button type="button" data-model-status="retired" aria-pressed="false">Retired</button>
      </div>
      <button class="act primary" type="button" id="overlay-add">Add model</button>
      <span class="muted" id="overlay-rev"></span>
      <a class="end" href="/api/overlay/export">Export overlay.json</a>
    </div>
    <div class="workbench" id="overlay-workbench">
      <div class="table-scroll"><table><thead><tr><th>Label</th><th>Model</th><th id="overlay-offer-heading">Offered to</th><th>Note</th><th>Actions</th></tr></thead><tbody id="overlay-rows"></tbody></table></div>
      <form class="editor" id="overlay-form" aria-labelledby="overlay-title" hidden>
        <h2 id="overlay-title">Add model</h2>
        <input type="hidden" name="id">
        <label>Picker label <input name="label" required maxlength="100"></label>
        <label class="inline"><input type="checkbox" name="local"> Local model without a models.dev ID</label>
        <label id="overlay-model-field">models.dev ID <input name="model" list="model-options" placeholder="Search by name or ID" autocomplete="off"></label>
        <datalist id="model-options"></datalist>
        <label>Available in systems <input name="systems" list="system-options" placeholder="Leave blank for credit matching only"></label>
        <label>Note <textarea name="note" maxlength="500" rows="2"></textarea></label>
        <p class="editor-error" id="overlay-error" role="alert" hidden></p>
        <div class="bar"><button class="act primary" type="submit" id="overlay-save">Add model</button>
          <button class="act" type="button" id="overlay-cancel">Cancel</button></div>
      </form>
    </div>
  </div>
  <div id="by-system" class="offer-layout">
    <aside class="offer-navigator" aria-label="Systems">
      <label>Find a system <input id="offer-system-search" type="search" placeholder="Name or provider"></label>
      <p class="muted" id="offer-sidebar-count" role="status"></p>
      <ul id="offer-system-list" aria-label="Systems and their saved offers"></ul>
    </aside>
    <div id="offer-editor" role="region" aria-labelledby="offer-title">
      <div id="offer-toolbar">
        <h2 id="offer-title" tabindex="-1">Picker offers</h2>
        <div class="toolbar" id="offer-actions" hidden>
          <button class="act" type="button" id="offer-mode">Edit offer list</button>
          <label id="offer-search-field" hidden>Search all models <input id="offer-search" type="search" placeholder="Vendor, label, or model ID"></label>
          <button class="act" type="button" id="offer-catalog-toggle" aria-controls="offer-options" hidden>Show other vendors</button>
          <button class="act" type="button" id="offer-import" hidden>Import list</button>
          <input id="offer-import-file" type="file" accept=".txt,.csv,.md,text/plain" hidden>
          <button class="act" type="button" id="offer-suggest" hidden></button>
          <button class="act primary" type="button" id="offer-apply-suggestions" hidden disabled>Apply changes to draft</button>
          <button class="act" type="button" id="offer-close-suggestions" hidden>Cancel review</button>
          <details id="offer-bulk" hidden>
            <summary>More actions</summary>
            <div class="bar">
              <button class="act" type="button" id="offer-all">Include every model</button>
              <button class="act" type="button" id="offer-none">Clear custom list</button>
            </div>
          </details>
          <button class="act primary" type="button" id="offer-save" disabled>Save changes</button>
          <button class="act" type="button" id="offer-discard" hidden>Discard changes</button>
          <span class="muted" id="offer-status" role="status"></span>
        </div>
      </div>
      <p class="editor-error" id="offer-error" role="alert" hidden></p>
      <div id="offer-content" hidden>
        <p class="help" id="offer-mode-help"></p>
        <div id="offer-change-summary" role="status" hidden></div>
        <label id="offer-removed-on-field" hidden>Effective removal date (optional)
          <input id="offer-removed-on" type="date">
        </label>
        <div class="picker-options" id="offer-options"></div>
        <div class="picker-option" id="offer-suggestions" aria-labelledby="offer-suggestions-title" hidden>
          <h3 id="offer-suggestions-title" tabindex="-1"></h3>
          <p class="help">Include the models this system offers. Deselect any it no longer offers.</p>
          <div id="offer-review-current" hidden>
            <h4 id="offer-current-models-title">Current offers</h4>
            <ul class="picker-models" id="offer-current-models" aria-labelledby="offer-current-models-title"></ul>
          </div>
          <div id="offer-review-new" hidden>
            <h4 id="offer-new-models-title"></h4>
            <button class="act" type="button" id="offer-select-suggestions">Select all new suggestions</button>
            <ul class="picker-models" id="offer-suggested-models" aria-labelledby="offer-new-models-title"></ul>
          </div>
        </div>
        <details id="offer-history" hidden>
          <summary>Offer removal history</summary>
          <ul class="picker-models" id="offer-removal-history"></ul>
        </details>
      </div>
    </div>
  </div>
    <dialog id="retirement-dialog" aria-labelledby="retirement-title">
      <form id="retirement-form">
        <h2 id="retirement-title">Retire model</h2>
        <p class="help">Retirement removes this model from every picker. Existing credits can still resolve it.</p>
        <label>Effective date (optional) <input name="effectiveOn" type="date"></label>
        <label>Retirement note (optional) <textarea name="note" maxlength="500" rows="2"></textarea></label>
        <p class="editor-error" id="retirement-error" role="alert" hidden></p>
        <div class="bar">
          <button class="act primary" type="submit" id="retirement-save">Retire model</button>
          <button class="act" type="button" id="retirement-cancel">Cancel</button>
        </div>
      </form>
    </dialog>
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

<section id="selections" hidden>
  <p class="help">Models people chose in the provenance editor, in any app that uses it, by month (UTC). The same choice on the
  same credit counts once a day. A choice counts even if it wasn't saved, and models that agents report themselves are
  under Stamps. Never the user or the document.</p>
  <div class="bar"><button class="act" id="selection-refresh">Refresh</button></div>
  <div class="table-scroll"><table><thead><tr id="selection-head"></tr></thead><tbody id="selection-rows"></tbody></table></div>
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
  <h2>Syncing models.dev</h2>
  <dl id="model-sync"></dl>
  <div class="bar"><button class="act" id="model-sync-now">Sync now</button>
    <button class="act danger" id="model-sync-force" hidden>Accept this download anyway</button></div>
  <h3>Needs a decision</h3>
  <table><thead><tr><th>Name</th><th>Model</th><th>What changed</th><th>Actions</th></tr></thead><tbody id="model-attention"></tbody></table>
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
function toast(msg, bad, action) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.t);
  if (action) t.append(el('button', { type: 'button', class: 'act', text: action.label, onclick: action.run }));
  toast.t = setTimeout(() => { t.className = ''; t.replaceChildren(); }, action ? 20_000 : bad ? 6000 : 2500);
}
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || ('HTTP ' + res.status));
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
let modelStatus = 'current';
let retirementEntry;
let retirementFromSystem = false;

function closeModelEditor() {
  form.hidden = true;
  $('#overlay-workbench').classList.remove('editing');
  if (modelTrigger?.isConnected && !modelTrigger.hidden) modelTrigger.focus();
  else if (modelStatus === 'retired') $('[data-model-status=retired]').focus();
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
  if (!to.length) return el('span', { class: 'muted', text: 'No recorded offers' });
  const missing = systems.map(x => x.slug).filter(x => !to.includes(x));
  return missing.length && missing.length < to.length
    ? el('span', { text: 'Every system except ' + missing.map(systemLabel).join(', ') })
    : el('span', { text: to.map(systemLabel).join(', ') });
}
function showModelStatus(status) {
  modelStatus = status;
  for (const button of document.querySelectorAll('[data-model-status]')) {
    button.setAttribute('aria-pressed', String(button.dataset.modelStatus === status));
  }
  $('#overlay-offer-heading').textContent = status === 'retired' ? 'Retirement' : 'Offered to';
  $('#overlay-add').hidden = status === 'retired';
  renderModels();
}
for (const button of document.querySelectorAll('[data-model-status]')) {
  button.addEventListener('click', () => showModelStatus(button.dataset.modelStatus));
}
const retirementDialog = $('#retirement-dialog');
const retirementForm = $('#retirement-form');
function sameCatalogModel(first, second) {
  if (first.model) return first.model.toLowerCase() === second.model?.toLowerCase();
  if (first.localModel) return !second.model && first.localModel === second.localModel;
  return first.id === second.id;
}
function showRetirement(entry, fromSystem = false) {
  const editing = !form.hidden && modelEntries.find(model => model.id === Number(form.id.value));
  if (editing && sameCatalogModel(entry, editing) && !confirm('Retiring this model will discard its open edit. Continue?')) return;
  retirementEntry = entry;
  retirementFromSystem = fromSystem;
  const action = entry.retirement ? 'Edit retirement' : 'Retire model';
  $('#retirement-title').textContent = action + ' · ' + entry.label;
  $('#retirement-save').textContent = entry.retirement ? 'Save retirement' : 'Retire model';
  retirementForm.effectiveOn.value = entry.retirement?.effectiveOn ?? '';
  retirementForm.note.value = entry.retirement?.note ?? '';
  showError($('#retirement-error'));
  retirementDialog.showModal();
}
function retirementButton(entry, fromSystem) {
  return el('button', { type: 'button', class: 'act danger', text: 'Retire', 'aria-label': 'Retire ' + entry.label,
    onclick: () => showRetirement(entry, fromSystem) });
}
function applyRetirement(entry, retirement) {
  const identity = { ...retirement, id: entry.id };
  const matches = candidate => sameCatalogModel(identity, candidate);
  const editing = !form.hidden && modelEntries.find(model => model.id === Number(form.id.value));
  if (editing && matches(editing)) closeModelEditor();
  const archive = candidate => matches(candidate) ? { ...candidate, retirement, offeredTo: [] } : candidate;
  modelEntries = modelEntries.map(archive);
  if (offerCatalog) offerCatalog.entries = offerCatalog.entries.map(archive);
  if (!offerState) return;
  const st = offerState;
  const wasReviewing = st.reviewingSuggestions;
  const affected = new Set(st.entries.filter(matches).map(e => e.id));
  const draft = [...affected].filter(id => st.saved.has(id) !== st.ticked.has(id)).map(id => [id, st.ticked.has(id)]);
  const review = st.reviewingSuggestions
    ? [...affected].filter(id => st.ticked.has(id) !== st.reviewOffers.has(id)).map(id => [id, st.reviewOffers.has(id)]) : [];
  st.entries = st.entries.filter(e => !affected.has(e.id));
  st.info.offered = st.info.offered.filter(id => !affected.has(id));
  if (st.info.suggested) st.info.suggested = st.info.suggested.filter(id => !affected.has(id));
  for (const id of affected) {
    st.saved.delete(id);
    st.ticked.delete(id);
    st.reviewOffers?.delete(id);
  }
  if (!st.saved.size && !st.ticked.size && !st.info.suggested?.length) st.reviewingSuggestions = false;
  return { state: st, draft, review, closedReview: wasReviewing && !st.reviewingSuggestions };
}
async function undoRetirement(entry, retirement, checkpoint) {
  try {
    const current = '/api/overlay/' + entry.id + '/retire?version=' + encodeURIComponent(retirement.version ?? retirement.recordedAt);
    await api(current, { method: 'DELETE' });
    if (offerView && offerState) {
      await loadOffers(offerState.info.system.slug, { preserveDraft: true, checkpoint });
      if (!$('#models').hidden) {
        $(offerState?.reviewingSuggestions ? '#offer-suggestions-title' : '#offer-title').focus({ preventScroll: true });
      }
    } else {
      await loadModels();
      offerState = null;
      if (!$('#by-model').hidden && !$('#models').hidden) $('[data-model-status=' + modelStatus + ']').focus();
    }
    toast('Retirement undone');
    loadSystems().catch(err => toast(err.message, true));
  } catch (err) { toast(err.message, true); }
}
const retirementCancel = $('#retirement-cancel');
retirementCancel.addEventListener('click', () => retirementDialog.close());
retirementDialog.addEventListener('cancel', event => {
  if ($('#retirement-save').disabled) event.preventDefault();
});
retirementForm.addEventListener('submit', async event => {
  event.preventDefault();
  const save = $('#retirement-save');
  save.disabled = retirementCancel.disabled = true;
  showError($('#retirement-error'));
  try {
    const entry = retirementEntry;
    const { retirement } = await api('/api/overlay/' + entry.id + '/retire', { method: 'POST',
      body: JSON.stringify({ effectiveOn: retirementForm.effectiveOn.value || null, note: retirementForm.note.value || null }) });
    const checkpoint = applyRetirement(entry, retirement);
    retirementDialog.close();
    if (retirementFromSystem) {
      renderOfferSystems();
      renderOffers();
      $(offerState.reviewingSuggestions ? '#offer-suggestions-title' : '#offer-title').focus({ preventScroll: true });
    } else {
      showModelStatus('retired');
      $('[data-model-status=retired]').focus();
    }
    toast('Retirement saved', false, entry.retirement ? null : { label: 'Undo', run: event => {
      event.currentTarget.disabled = true;
      undoRetirement(entry, retirement, checkpoint);
    } });
    loadSystems().catch(err => toast(err.message, true));
  } catch (err) { showError($('#retirement-error'), err.message); }
  finally { save.disabled = retirementCancel.disabled = false; }
});
function renderModels() {
  const q = $('#overlay-search').value.trim().toLowerCase();
  const entries = modelEntries.filter(e => !!e.retirement === (modelStatus === 'retired') && includesText(q, e.label, e.model));
  const rows = entries.map(e => el('tr', { 'data-id': e.id, class: !form.hidden && form.id.value === String(e.id) ? 'selected' : '' },
    el('td', { text: e.label }),
    el('td', {}, e.local ? pill('Local model', 'local') : el('span', { class: 'mono', text: e.model }),
      ...(e.build ? [el('div', {}, el('small', { class: 'muted', text: 'Build ' + e.build }))] : [])),
    el('td', {}, e.retirement ? el('div', {}, el('div', { text: e.retirement.effectiveOn || 'Effective date unknown' }),
      el('small', { class: 'muted', text: 'Recorded ' + when(e.retirement.recordedAt) })) : offeredText(e.offeredTo)),
    el('td', { class: 'muted', text: e.retirement?.note || e.note || '' }),
    el('td', {}, e.retirement ? el('div', { class: 'bar' },
      el('button', { class: 'act', text: 'Edit retirement', onclick: () => showRetirement(e) }),
      el('button', { class: 'act', text: 'Undo retirement', 'aria-label': 'Undo retirement for ' + e.label, onclick: event => {
        const button = event.currentTarget;
        button.disabled = true;
        undoRetirement(e, e.retirement).finally(() => { button.disabled = false; });
      } }))
      : el('div', { class: 'bar' },
      el('button', { class: 'act', text: 'Edit', 'aria-label': 'Edit ' + e.label, onclick: event => showModelEditor(e, event.currentTarget) }),
      el('button', { class: 'act', text: 'Retire', 'aria-label': 'Retire ' + e.label, onclick: () => showRetirement(e) }),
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
loaders.models = () => (offerView ? (hasPendingOffers() ? null : loadOffers()) : loadModels());

// Models: by system
let offerView = true;
let offerState = null;
let offerCatalog = null;
let offerLoad = 0;
function hasPendingOffers() {
  return offerState?.dirty || (offerState?.reviewingSuggestions && !sameOffers(offerState.reviewOffers, offerState.ticked));
}
for (const b of document.querySelectorAll('.seg [data-view]')) b.addEventListener('click', () => {
  const nextView = b.dataset.view === 'by-system';
  if (nextView === offerView) return;
  if (!nextView && hasPendingOffers() && !confirm('Discard unsaved picker changes?')) return;
  if (!nextView && offerState) {
    offerState.dirty = false;
    offerState.reviewingSuggestions = false;
  }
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
    const id = e.maker || (e.model ? e.model.split('/')[0] : byWord.get(firstWord(e.label)));
    const g = id ? (makers.get(id) || id) : 'Other local exceptions';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(e);
  }
  const other = groups.get('Other local exceptions');
  if (other) { groups.delete('Other local exceptions'); groups.set('Other local exceptions', other); }
  return groups;
}
function sameOffers(first, second) {
  return first.size === second.size && [...first].every(id => second.has(id));
}
function renderOfferDelta(st, selection) {
  const add = st.entries.filter(e => selection.has(e.id) && !st.saved.has(e.id));
  const remove = st.entries.filter(e => st.saved.has(e.id) && !selection.has(e.id));
  const output = $('#offer-change-summary');
  const row = (label, entries) => el('div', {}, el('strong', { text: label }), ' ' + entries.map(e => e.label).join(', '));
  output.replaceChildren(...(add.length ? [row('Add', add)] : []), ...(remove.length ? [row('Remove', remove)] : []));
  output.hidden = !add.length && !remove.length;
  $('#offer-removed-on-field').hidden = !!st.reviewingSuggestions || !remove.length;
  if (!st.reviewingSuggestions && !remove.length) $('#offer-removed-on').value = '';
}
function updateOfferStatus() {
  const st = offerState;
  const offered = st.ticked;
  const changed = !sameOffers(offered, st.saved);
  const confirming = st.mode === 'curated' && st.info.mode === 'open' && !changed;
  st.dirty = changed || (st.mode === 'open' && st.info.mode === 'curated');
  const count = offered.size + (offered.size === 1 ? ' model' : ' models');
  $('#offer-status').textContent = st.dirty ? 'Unsaved changes' : offered.size && !confirming ? count + ' offered' : '';
  const discard = $('#offer-discard');
  discard.hidden = st.reviewingSuggestions || (!st.dirty && !confirming);
  discard.textContent = confirming ? 'Cancel' : 'Discard changes';
  const save = $('#offer-save');
  save.hidden = !!st.reviewingSuggestions;
  save.textContent = st.mode === 'curated' && !offered.size && (confirming || st.dirty) ? 'Confirm no offers'
    : confirming ? 'Confirm offer list' : 'Save changes';
  save.disabled = (!st.dirty && !confirming) || st.saving;
  let help = '';
  if (st.mode === 'open') {
    if (st.dirty) {
      help = offered.size ? 'Saving replaces the confirmed list with the recorded models below.'
        : 'Saving clears the confirmed list. Availability will be unknown.';
    } else if (!offered.size) help = 'Availability unknown. Add the models you can verify this system offers.';
  } else if (!offered.size) {
    help = st.dirty || confirming ? 'Choose models, or confirm no offers if you’ve verified the system offers none.'
      : 'This system has a confirmed empty offer list.';
  } else if (st.dirty) {
    help = count + ' in the draft.';
  }
  $('#offer-mode-help').textContent = help;
  $('#offer-mode-help').hidden = st.reviewingSuggestions || !help;
  if (!st.reviewingSuggestions) renderOfferDelta(st, offered);
}
function setOffered(id, offered) {
  if (offered) offerState.ticked.add(id); else offerState.ticked.delete(id);
}
function pickerModelRow(entry, ...actions) {
  const name = el('div', {}, el('strong', { text: entry.label }),
    entry.model ? el('small', { class: 'muted mono', text: entry.model }) : null);
  return el('li', { class: 'picker-model' }, name, el('div', { class: 'bar' }, ...actions, retirementButton(entry, true)));
}
function pickerModels(entries, changed) {
  const items = entries.map(e => {
    const button = el('button', { type: 'button', class: 'act', 'data-offer-model': e.id });
    function sync() {
      const included = offerState.ticked.has(e.id);
      button.textContent = included ? 'Remove' : 'Include';
      button.setAttribute('aria-label', button.textContent + ' ' + e.label);
    }
    button.addEventListener('click', () => {
      setOffered(e.id, !offerState.ticked.has(e.id));
      changed(button);
    });
    return { row: pickerModelRow(e, button), sync };
  });
  const sync = () => items.forEach(item => item.sync());
  sync();
  return { list: el('ul', { class: 'picker-models' }, ...items.map(item => item.row)), sync };
}
function renderRecordedOffers(st) {
  const entries = st.entries.filter(e => st.ticked.has(e.id));
  if (!entries.length) return [];
  return [el('ul', { class: 'picker-models' }, ...entries.map(e => pickerModelRow(e)))];
}
function renderOfferVendor(maker, entries, visible, openDetails, scoped) {
  const st = offerState;
  const summary = el('small', { class: 'muted' });
  const toggle = el('button', { type: 'button', class: 'act' });
  toggle.hidden = scoped;
  const models = pickerModels(visible, () => { sync(); updateOfferStatus(); });
  const details = el('details', {}, el('summary', { text: 'Choose individual models' }), models.list);
  details.open = openDetails || st.expandedVendors.has(maker);
  if (!openDetails) details.addEventListener('toggle', () => {
    if (details.open) st.expandedVendors.add(maker); else st.expandedVendors.delete(maker);
  });
  let all = false;
  function sync() {
    const selected = entries.filter(e => st.ticked.has(e.id)).length;
    all = selected === entries.length;
    summary.textContent = scoped ? selected + ' included'
      : selected === 0 ? 'None included · ' + entries.length + ' available'
      : all ? 'All ' + entries.length + ' included' : selected + ' of ' + entries.length + ' included';
    toggle.textContent = all ? 'Remove all' : 'Include all';
    toggle.setAttribute('aria-label', toggle.textContent + ' ' + maker + ' models');
    models.sync();
  }
  toggle.addEventListener('click', () => {
    const include = !all;
    for (const e of entries) setOffered(e.id, include);
    refreshVendorOffers(toggle, maker);
  });
  sync();
  toggle.dataset.vendorGroup = maker;
  return el('div', { class: 'picker-option' }, el('div', { class: 'picker-option-head' },
    el('div', {}, el('strong', { text: maker }), summary), el('div', { class: 'bar' }, toggle)), details);
}
function refreshVendorOffers(button, maker) {
  const focus = document.activeElement === button;
  renderOffers();
  if (focus) [...document.querySelectorAll('[data-vendor-group]')].find(b => b.dataset.vendorGroup === maker)?.focus({ preventScroll: true });
}
function renderCustomOffers(st) {
  const q = $('#offer-search').value.trim().toLowerCase();
  const showCatalog = q || st.showOtherVendors;
  const nativeMaker = st.info.system.makerLabel;
  const catalogToggle = $('#offer-catalog-toggle');
  const groups = [];
  let hasOtherModels = false;
  for (const [maker, list] of makerGroups(st.entries)) {
    const assigned = maker === nativeMaker ? list : list.filter(e => st.saved.has(e.id) || st.ticked.has(e.id));
    if (assigned.length < list.length) hasOtherModels = true;
    const entries = showCatalog ? list : assigned;
    const byVendor = includesText(q, maker);
    const visible = byVendor ? entries : entries.filter(e => includesText(q, e.label, e.model));
    if (visible.length) groups.push(renderOfferVendor(maker, entries, visible, !byVendor, entries.length < list.length));
  }
  catalogToggle.hidden = !!q || !hasOtherModels;
  catalogToggle.textContent = st.showOtherVendors
    ? (nativeMaker ? 'Hide other vendors' : 'Show recorded and selected models')
    : (nativeMaker ? 'Show other vendors' : 'Browse all models');
  if (!groups.length) {
    const message = showCatalog ? 'No matching models.' : 'Browse all models to add an offer.';
    return [el('p', { class: 'muted', text: message })];
  }
  return groups;
}
function renderUnmatchedCard(names) {
  const count = names.length + (names.length === 1 ? ' name' : ' names');
  const rows = names.map(name => el('li', { class: 'picker-model' }, el('div', {}, el('strong', { text: name }))));
  return el('div', { class: 'picker-option' },
    el('div', { class: 'picker-option-head' }, el('div', {}, el('strong', { text: 'Unmatched' }), el('small', { class: 'muted', text: count }))),
    el('ul', { class: 'picker-models' }, ...rows));
}
function updateReviewSelection() {
  const st = offerState;
  const buttons = [...document.querySelectorAll('#offer-suggestions button[data-model-id]')];
  for (const button of buttons) {
    const selected = st.reviewOffers.has(Number(button.dataset.modelId));
    button.textContent = selected ? 'Included' : 'Include';
    button.setAttribute('aria-pressed', String(selected));
  }
  const suggestions = [...$('#offer-suggested-models').querySelectorAll('[data-model-id]')];
  const all = suggestions.every(button => st.reviewOffers.has(Number(button.dataset.modelId)));
  $('#offer-select-suggestions').textContent = all ? 'Clear new suggestions' : 'Select all new suggestions';
  $('#offer-apply-suggestions').disabled = sameOffers(st.reviewOffers, st.ticked);
  renderOfferDelta(st, st.reviewOffers);
}
function renderOfferReview(st) {
  const suggested = new Set(st.info.suggested);
  const current = e => st.saved.has(e.id) || st.ticked.has(e.id);
  const existing = st.entries.filter(current);
  const suggestions = st.entries.filter(e => suggested.has(e.id) && !current(e));
  const maker = st.info.system.makerLabel;
  $('#offer-suggestions-title').textContent = existing.length ? 'Review offer list' : (maker ? maker + ' suggestions' : 'Suggested models');
  $('#offer-current-models-title').textContent = sameOffers(st.saved, st.ticked) ? 'Current offers' : 'Current and draft offers';
  $('#offer-new-models-title').textContent = existing.length && maker ? maker + ' suggestions' : 'New suggestions';
  const row = e => {
    const action = el('button', { type: 'button', class: 'act', 'data-model-id': e.id, 'aria-label': 'Include ' + e.label,
      onclick: () => {
        if (st.reviewOffers.has(e.id)) st.reviewOffers.delete(e.id);
        else st.reviewOffers.add(e.id);
        updateReviewSelection();
      } });
    return pickerModelRow(e, action);
  };
  $('#offer-review-current').hidden = !existing.length;
  $('#offer-review-new').hidden = !suggestions.length;
  $('#offer-current-models').replaceChildren(...existing.map(row));
  $('#offer-suggested-models').replaceChildren(...suggestions.map(row));
  updateReviewSelection();
}
function renderOffers() {
  const st = offerState;
  const custom = st.mode === 'curated';
  const sys = st.info.system;
  const mode = $('#offer-mode');
  const reviewing = st.reviewingSuggestions;
  mode.hidden = reviewing || st.mode !== st.info.mode;
  mode.textContent = !custom ? 'Edit offer list'
    : st.entries.some(e => e.systems.includes(sys.slug)) ? 'Use model assignments' : 'Clear confirmed list';
  const hasOffers = st.saved.size || st.ticked.size;
  $('#offer-suggest').hidden = reviewing || (!hasOffers && !st.info.suggested?.length);
  $('#offer-suggest').textContent = hasOffers ? 'Review offer list'
    : sys.makerLabel ? 'Review ' + sys.makerLabel + ' suggestions' : 'Review suggested models';
  $('#offer-apply-suggestions').hidden = $('#offer-close-suggestions').hidden = !reviewing;
  $('#offer-search-field').hidden = reviewing || !custom;
  $('#offer-import').hidden = reviewing || !custom;
  $('#offer-catalog-toggle').hidden = true;
  $('#offer-bulk').hidden = reviewing || !custom;
  $('#offer-options').hidden = !!reviewing;
  $('#offer-suggestions').hidden = !reviewing;
  if (reviewing) {
    renderOfferReview(st);
  } else if (custom) {
    const q = $('#offer-search').value.trim().toLowerCase();
    const missed = (st.importUnmatched ?? []).filter(name => !q || includesText(q, name, 'unmatched'));
    const nodes = renderCustomOffers(st);
    if (missed.length && nodes.length === 1 && nodes[0].tagName === 'P') nodes.length = 0;
    if (missed.length) nodes.push(renderUnmatchedCard(missed));
    $('#offer-options').replaceChildren(...nodes);
  } else {
    $('#offer-options').replaceChildren(...renderRecordedOffers(st));
  }
  updateOfferStatus();
}
function renderOfferSystems() {
  const list = $('#offer-system-list');
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.system : null;
  const current = offerState?.info.system.slug;
  const query = $('#offer-system-search').value.trim().toLowerCase();
  const providerNames = new Map(providers.map(p => [p.slug, p.label]));
  const shown = systems.map(system => {
    const curated = offerCatalog && Object.hasOwn(offerCatalog.curated, system.slug);
    const mode = curated ? 'Confirmed list' : 'Recorded offers';
    return { system, mode };
  }).filter(({ system, mode }) => includesText(query, system.label, system.slug, system.provider, providerNames.get(system.provider), mode))
    .sort((a, b) => a.system.label.localeCompare(b.system.label));
  $('#offer-sidebar-count').textContent = shown.length === systems.length
    ? systems.length + ' systems' : shown.length + ' of ' + systems.length + ' systems';
  const buttons = shown.map(({ system, mode }) => {
    const count = offerCatalog?.entries.filter(e => e.offeredTo.includes(system.slug)).length;
    return el('button', {
      type: 'button', class: 'offer-system', 'data-system': system.slug, 'aria-controls': 'offer-editor',
      'aria-current': system.slug === current ? 'true' : null,
      onclick: () => {
        if (system.slug === offerState?.info.system.slug) return;
        if (hasPendingOffers() && !confirm('Discard unsaved picker changes?')) return;
        loadOffers(system.slug);
      },
    }, el('strong', { text: system.label }), count === undefined ? null : el('small', { text: !count && mode === 'Recorded offers' ? 'Availability unknown' : mode + ' · ' + count + ' offered' }));
  });
  list.replaceChildren(...(buttons.length ? buttons.map(button => el('li', {}, button))
    : [el('li', { class: 'muted', text: systems.length ? 'No matching systems.' : 'No systems available.' })]));
  if (focused) buttons.find(button => button.dataset.system === focused)?.focus({ preventScroll: true });
}
$('#offer-system-search').addEventListener('input', renderOfferSystems);
function rebaseOfferSelection(entries, before, after, base, undoEdits) {
  const restored = new Map(undoEdits);
  return new Set(entries.filter(({ id }) => {
    if (restored.has(id)) return restored.get(id);
    const selected = after.has(id);
    return selected !== before.has(id) ? selected : base.has(id);
  }).map(e => e.id));
}
async function loadOffers(slug, { preserveDraft = false, checkpoint } = {}) {
  const request = ++offerLoad;
  const editor = $('#offer-editor');
  editor.setAttribute('aria-busy', 'true');
  $('#offer-actions').inert = $('#offer-content').inert = true;
  $('#offer-save').disabled = true;
  showError($('#offer-error'));
  try {
    if (!systems.length) await loadSystems();
    if (request !== offerLoad) return;
    const requested = slug || offerState?.info.system.slug;
    const current = systems.find(s => s.slug === requested)?.slug || systems[0]?.slug;
    if (!current) {
      offerState = null;
      renderOfferSystems();
      $('#offer-title').textContent = 'Picker offers';
      $('#offer-actions').hidden = $('#offer-content').hidden = true;
      $('#offer-removed-on').value = '';
      return;
    }
    const catalog = api('/api/overlay').then(ov => {
      if (request !== offerLoad) return;
      offerCatalog = ov;
      renderOfferSystems();
    });
    const [, info] = await Promise.all([catalog, api('/api/offers/' + encodeURIComponent(current))]);
    if (request !== offerLoad) return;
    const switching = offerState?.info.system.slug !== current;
    const prior = preserveDraft && !switching ? offerState : null;
    const restored = prior && checkpoint?.state === prior ? checkpoint : null;
    const entries = offerCatalog.entries.filter(e => !e.retirement);
    const saved = new Set(info.offered);
    const mode = prior && prior.mode !== prior.info.mode ? prior.mode : info.mode;
    const base = mode === 'open' && info.mode === 'curated'
      ? new Set(entries.filter(e => e.systems.includes(current)).map(e => e.id)) : saved;
    const ticked = prior ? rebaseOfferSelection(entries, prior.saved, prior.ticked, base, restored?.draft) : new Set(saved);
    const reviewingSuggestions = prior?.reviewingSuggestions || restored?.closedReview;
    const reviewOffers = reviewingSuggestions
      ? rebaseOfferSelection(entries, prior.ticked, prior.reviewOffers, ticked, restored?.review) : undefined;
    offerState = { info, mode, entries, saved, ticked, reviewingSuggestions, reviewOffers,
      dirty: false, expandedVendors: prior?.expandedVendors ?? new Set(), showOtherVendors: !switching && offerState.showOtherVendors };
    if (switching) { $('#offer-search').value = ''; $('#offer-bulk').open = false; }
    if (!prior) {
      $('#offer-removed-on').value = '';
      $('#offer-history').open = false;
    }
    $('#offer-history').hidden = !info.removals.length;
    $('#offer-removal-history').replaceChildren(...info.removals.map(e => el('li', { class: 'picker-model' },
      el('div', {}, el('strong', { text: e.label }),
        el('small', { class: 'muted', text: 'Recorded ' + when(e.recordedAt) + (e.effectiveOn ? ' · Effective ' + e.effectiveOn : '') })))));
    $('#offer-title').textContent = info.system.label + ' picker';
    $('#offer-actions').hidden = $('#offer-content').hidden = false;
    renderOfferSystems();
    renderOffers();
  } catch (err) {
    if (request !== offerLoad) return;
    if (offerState) updateOfferStatus();
    showError($('#offer-error'), err.message);
  } finally {
    if (request === offerLoad) {
      editor.removeAttribute('aria-busy');
      $('#offer-actions').inert = $('#offer-content').inert = false;
    }
  }
}
$('#offer-import').addEventListener('click', () => $('#offer-import-file').click());
$('#offer-import-file').addEventListener('change', async () => {
  const input = $('#offer-import-file');
  const file = input.files && input.files[0];
  input.value = '';
  if (!file || !offerState) return;
  if (file.size > 100000) { showError($('#offer-error'), 'That file is too large.'); return; }
  showError($('#offer-error'));
  try {
    const result = await api('/api/offers/match', { method: 'POST', body: JSON.stringify({ text: await file.text() }) });
    const st = offerState;
    const ids = new Set(st.ticked);
    let added = 0;
    for (const hit of result.matched) if (!ids.has(hit.id)) { ids.add(hit.id); added += 1; }
    st.importUnmatched = result.unmatched;
    chooseOffers([...ids]);
    const matched = result.matched.length;
    const missed = result.unmatched.length;
    const detail = missed ? ' ' + missed + ' unmatched.' : '';
    toast((matched
      ? 'Matched ' + matched + (matched === 1 ? ' name' : ' names') + (added ? '. ' + added + ' added to the draft.' : '. Already in the draft.')
      : 'No names matched.') + detail);
    ($('#offer-save').disabled ? $('#offer-import') : $('#offer-save')).focus();
  } catch (err) { showError($('#offer-error'), err.message); }
});
$('#offer-mode').addEventListener('click', () => {
  const st = offerState;
  if (st.mode === 'curated') {
    st.ticked = new Set(st.entries.filter(e => e.systems.includes(st.info.system.slug)).map(e => e.id));
    st.mode = 'open';
    st.importUnmatched = [];
  } else {
    st.mode = 'curated';
  }
  renderOffers();
  $('#offer-discard').focus();
});
$('#offer-discard').addEventListener('click', () => {
  const st = offerState;
  st.mode = st.info.mode;
  st.ticked = new Set(st.saved);
  st.importUnmatched = [];
  renderOffers();
  $('#offer-mode').focus();
});
$('#offer-search').addEventListener('input', renderOffers);
$('#offer-catalog-toggle').addEventListener('click', () => {
  offerState.showOtherVendors = !offerState.showOtherVendors;
  renderOffers();
});
function chooseOffers(ids) {
  offerState.mode = 'curated';
  offerState.ticked = new Set(ids);
  renderOffers();
}
$('#offer-suggest').addEventListener('click', () => {
  offerState.reviewingSuggestions = true;
  offerState.reviewOffers = new Set(offerState.ticked);
  renderOffers();
  $('#offer-suggestions-title').focus();
});
$('#offer-close-suggestions').addEventListener('click', () => {
  offerState.reviewingSuggestions = false;
  renderOffers();
  $('#offer-suggest').focus();
});
$('#offer-select-suggestions').addEventListener('click', () => {
  const st = offerState;
  const ids = [...$('#offer-suggested-models').querySelectorAll('[data-model-id]')].map(button => Number(button.dataset.modelId));
  const all = ids.every(id => st.reviewOffers.has(id));
  for (const id of ids) {
    if (all) st.reviewOffers.delete(id); else st.reviewOffers.add(id);
  }
  updateReviewSelection();
});
$('#offer-apply-suggestions').addEventListener('click', () => {
  const st = offerState;
  st.reviewingSuggestions = false;
  chooseOffers(st.reviewOffers);
  ($('#offer-save').disabled ? $('#offer-search') : $('#offer-save')).focus();
});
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
    const saved = await api('/api/offers/' + encodeURIComponent(slug), { method: 'PUT', body: JSON.stringify({
      mode: st.mode, entries: [...st.ticked], removedOn: $('#offer-removed-on').value || null,
    }) });
    st.info = saved;
    st.saved = new Set(saved.offered);
    st.ticked = new Set(saved.offered);
    renderOffers();
    toast('Saved offers for ' + st.info.system.label);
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
    el('td', {}, s.historicalCorrection ? pill('Historical correction', 'known')
      : s.creditWorthy ? (s.changed ? pill('credited', 'known') : pill('no change', 'ignored')) : pill('not credit-worthy', 'ignored'),
      s.historicalCorrection ? el('div', { class: 'muted', text: s.historicalCorrection.occurredOn + ' · ' + s.historicalCorrection.reason }) : null,
      s.warnings?.includes('retiredModel') ? el('div', {}, pill('Retired model reported', 'unreviewed')) : null,
      s.collaboration ? el('div', { class: 'muted', text: s.collaboration }) : null))));
}
loaders.stamps = loadStamps;

// Selections
$('#selection-refresh').addEventListener('click', () => loadSelections());
async function loadSelections() {
  const r = await api('/api/selections');
  const months = r.months.slice(-12).reverse();
  $('#selection-head').replaceChildren(...['Model', 'Chosen for', 'Total', ...months].map(text => el('th', { text })));
  $('#selection-rows').replaceChildren(...(r.models.length ? r.models.map(m => el('tr', {},
    el('td', {}, el('div', { text: m.label }), m.model ? el('div', { class: 'mono muted', text: m.model }) : null),
    el('td', { text: Object.entries(m.systems).sort((a, b) => b[1] - a[1]).map(([slug, n]) => systemLabel(slug) + ' ' + n).join(', ') }),
    el('td', { text: String(m.total) }),
    ...months.map(month => el('td', { text: String(m.months[month] || '–') })))) : [emptyRow(3, 'No models chosen yet.')]));
}
loaders.selections = loadSelections;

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
      el('td', { text: when(p.capturedAt) }),
      el('td', {}, p.label || '', p.via ? el('div', { class: 'muted', text: (p.transport || 'http') + ', relayed by ' + p.via }) : null),
      el('td', {}, checkIn),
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
    ['Captured', when(probe.capturedAt)], ['Relayed', probe.via ? (probe.transport || 'http') + ' via ' + probe.via : null],
    ['Client', client.join(' · ')], ['User agent', probe.userAgent],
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
  if (!confirm('Accept the current terminology state?')) return;
  try {
    await api('/api/follow/resolve', { method: 'POST', body: '{}' });
    toast('Hold cleared');
    await loadStatus();
  } catch (err) { toast(err.message, true); }
});
function renderModelSync(s) {
  const added = (s.added || []).slice(0, 10).map(a => a.label + ' (' + new Date(a.at).toLocaleDateString() + ')').join(', ');
  const rows = [['Last synced', when(s.lastSuccess) || 'never'], ['Last attempt', when(s.lastAttempt) || '—'],
    ['Last error', s.lastError || 'none'], ['Recently added', added || 'none']];
  $('#model-sync').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
  $('#model-sync-force').hidden = !/Nothing was changed/.test(s.lastError || '');
  renderAttention(s.attention || []);
}
function renderAttention(items) {
  const rows = items.map(item => el('tr', {}, el('td', { text: item.label }), el('td', { class: 'mono', text: item.model || '' }),
    el('td', { text: item.detail }), el('td', {}, el('div', { class: 'bar' },
      ...(['delisted', 'match', 'renamed'].includes(item.kind) ? [el('button', { class: 'act', text: 'Find in Models', 'aria-label': 'Find ' + item.label + ' in Models', onclick: async () => {
        $('#overlay-search').value = item.label;
        if (await openTab('models')) $('[data-view=by-model]').click();
      } })] : []),
      el('button', { class: 'act', text: 'Dismiss', 'aria-label': 'Dismiss ' + item.label, onclick: async event => {
        event.currentTarget.disabled = true;
        try { renderAttention((await api('/api/models/dismiss', { method: 'POST', body: JSON.stringify({ key: item.key }) })).attention); }
        catch (err) { toast(err.message, true); await loadStatus(); }
      } })))));
  $('#model-attention').replaceChildren(...(rows.length ? rows : [emptyRow(4, 'Nothing to decide.')]));
}
async function syncModels(force) {
  const buttons = [$('#model-sync-now'), $('#model-sync-force')];
  for (const b of buttons) b.disabled = true;
  try {
    const s = await api('/api/models/sync', { method: 'POST', body: JSON.stringify({ force }) });
    toast(s.lastError ? 'models.dev sync failed' : 'models.dev synced', !!s.lastError);
    await loadStatus();
  } catch (err) { toast(err.message, true); }
  finally { for (const b of buttons) b.disabled = false; }
}
$('#model-sync-now').addEventListener('click', () => syncModels(false));
$('#model-sync-force').addEventListener('click', () => {
  if (confirm('Use the current models.dev list even though it looks incomplete?')) syncModels(true);
});
async function loadStatus() {
  const [f, sys, tpl, sync] = await Promise.all([api('/api/follow').catch(e => ({ lastError: e.message })), loadSystems(), api('/api/credit-templates'),
    api('/api/models/sync').catch(e => ({ lastError: e.message }))]);
  renderModelSync(sync);
  const rows = [['Cursor', (f.through ?? '—') + (f.log ? ' (log ' + f.log.slice(0, 8) + '…)' : '')], ['Last tick', when(f.lastTick) || '—'],
    ['Last error', f.lastError || 'none'], ['Hold', f.blocked ? f.blocked.code + ' at ' + f.blocked.at + ': ' + f.blocked.reason : 'none']];
  $('#follow').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
  $('#follow-resolve').hidden = !f.blocked;
  $('#system-rows').replaceChildren(...sys.systems.map(x => el('tr', {}, el('td', { class: 'mono', text: x.slug }), el('td', { text: x.label }),
    el('td', { class: 'mono', text: x.provider || '' }), el('td', { text: (x.sets || []).join(', ') }), el('td', {}, pill(x.status, x.status === 'active' ? 'known' : 'unreviewed')))));
  $('#templates').replaceChildren(...Object.entries(tpl.templates).flatMap(([k, v]) => [el('dt', { class: 'mono', text: k + (k === tpl.preferred ? ' (preferred)' : '') }), el('dd', { text: v })]),
    el('dt', { text: 'maxLength' }), el('dd', { text: tpl.maxLength }));
}
loaders.status = loadStatus;

loadSystems().then(() => loaders.models()).catch(err => toast(err.message, true));
</script>
</body>
</html>
`;
