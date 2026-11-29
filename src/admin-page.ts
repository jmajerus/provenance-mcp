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
  section[hidden] { display: none; }
  h2 { font-size: 15px; margin: 18px 0 8px; }
  p.help { color: var(--muted); margin: 4px 0 12px; max-width: 70ch; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-weight: 600; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .03em; }
  td.mono, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
  .pill { display: inline-block; padding: 1px 7px; border-radius: 999px; background: var(--soft); font-size: 12px; }
  .pill.local { color: var(--warn); } .pill.unreviewed { color: var(--warn); } .pill.known, .pill.altLabel { color: var(--ok); }
  .pill.ignored, .pill.infrastructure { color: var(--muted); } .pill.newSystem { color: var(--accent); }
  form.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; padding: 12px; background: var(--soft); border-radius: 8px; }
  label { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--muted); }
  input, select, textarea { font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line);
    border-radius: 6px; padding: 5px 8px; }
  input[type=checkbox] { width: auto; }
  button.act { font: inherit; padding: 5px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg);
    color: var(--fg); cursor: pointer; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button.danger { color: var(--bad); }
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
  .seg button[aria-selected="true"] { background: var(--soft); color: var(--fg); font-weight: 600; }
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
  <p class="help">The model overlay: picker labels mapped to models.dev ids, or flagged local exceptions for models
  models.dev doesn't list yet. Edits take effect at once in the served match table. <span id="overlay-rev" class="muted"></span>
  <a href="/api/overlay/export">Export overlay.json</a></p>
  <div class="seg" role="tablist"><button type="button" data-view="by-model" aria-selected="true">By model</button><button type="button" data-view="by-system" aria-selected="false">By system</button></div>
  <div id="by-model">
  <form class="row" id="overlay-form">
    <input type="hidden" name="id">
    <label>Picker label <input name="label" required maxlength="100" size="22"></label>
    <label>models.dev id <input name="model" list="model-options" size="34" placeholder="provider/id" autocomplete="off"></label>
    <datalist id="model-options"></datalist>
    <label><span>Local exception</span><input type="checkbox" name="local"></label>
    <label>Only for systems <input name="systems" list="system-options" size="22" placeholder="blank: every open system"></label>
    <datalist id="system-options"></datalist>
    <label>Note <input name="note" maxlength="500" size="30"></label>
    <button class="act primary" type="submit" id="overlay-save">Add</button>
    <button class="act" type="button" id="overlay-cancel" hidden>Cancel</button>
  </form>
  <table><thead><tr><th>Label</th><th>Model</th><th>Offered to</th><th>Note</th><th></th></tr></thead><tbody id="overlay-rows"></tbody></table>
  </div>
  <div id="by-system" hidden>
  <p class="help">Choose which picker entries a system offers. An <b>open</b> system offers every general entry, plus
  the system-specific ones you tick (such as Composer for Cursor). A <b>curated</b> system offers exactly the ticked
  entries; entries added later aren't offered to it until you tick them.</p>
  <div class="bar">
    <label>System <select id="offer-system"></select></label>
    <label class="inline"><input type="radio" name="offer-mode" value="open"> Open</label>
    <label class="inline"><input type="radio" name="offer-mode" value="curated"> Curated</label>
    <button class="act" type="button" id="offer-suggest" hidden></button>
    <button class="act" type="button" id="offer-all" hidden>All</button>
    <button class="act" type="button" id="offer-none" hidden>None</button>
    <button class="act primary" type="button" id="offer-save">Save</button>
    <span class="muted" id="offer-status"></span>
  </div>
  <table><thead><tr><th></th><th>Label</th><th>Model</th><th>Scope</th></tr></thead><tbody id="offer-rows"></tbody></table>
  </div>
</section>

<section id="sightings" hidden>
  <p class="help">Client names seen at connect, in probes and in unidentified stamps. Review unknown ones:
  another name for an existing system (altLabel), a new system to propose, or ignore.</p>
  <div class="bar"><label>Status <select id="sighting-filter">
    <option value="">all</option><option>unreviewed</option><option>known</option><option>infrastructure</option>
    <option>newSystem</option><option>altLabel</option><option>ignored</option></select></label>
    <button class="act" id="sighting-reclassify">Reclassify</button></div>
  <table><thead><tr><th>Name</th><th>Versions / agents</th><th>Seen</th><th>Status</th><th>Review</th></tr></thead><tbody id="sighting-rows"></tbody></table>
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
  <p class="help">Client identification rules, in priority order: the first rule that matches a call wins. A client
  whose name is a system's slug or label (e.g. <span class="mono">opencode</span>) needs no rule. Put rules for
  specific extensions above an editor's generic rule (e.g. above Copilot's Visual Studio Code rule). Edits take
  effect at once and reclassify sightings. <span id="clients-rev" class="muted"></span>
  <a href="/api/clients/export">Export clients.json</a></p>
  <form class="row" id="client-form">
    <input type="hidden" name="id">
    <label>System <input name="system" list="system-options" size="16" required placeholder="slug"></label>
    <label>Credit as <input name="creditAs" list="system-options" size="12" placeholder="(same)"></label>
    <label>Client names (exact) <input name="nameEquals" size="22" placeholder="comma-separated"></label>
    <label>Name pattern (regex, i) <input name="namePattern" size="18"></label>
    <label>Titles <input name="titleEquals" size="14"></label>
    <label>Meta keys (any) <input name="metaKeys" size="24"></label>
    <label>User agents (exact) <input name="userAgentEquals" size="16"></label>
    <label>Redirect hosts <input name="redirectHosts" size="16"></label>
    <label>Note <input name="note" maxlength="500" size="30"></label>
    <label>Position <input name="position" type="number" min="1" size="4" placeholder="end"></label>
    <button class="act primary" type="submit" id="client-save">Add</button>
    <button class="act" type="button" id="client-cancel" hidden>Cancel</button>
  </form>
  <p class="muted" id="client-context"></p>
  <table><thead><tr><th>#</th><th>System</th><th>Matches</th><th>Note</th><th></th></tr></thead><tbody id="client-rows"></tbody></table>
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
  if (!res.ok) throw new Error(body.error || ('HTTP ' + res.status));
  return body;
}
const when = iso => iso ? new Date(iso).toLocaleString() : '';
const pill = (text, cls) => el('span', { class: 'pill ' + (cls || text), text });
let systems = [];

// Tabs
const loaders = {};
async function openTab(tab) {
  for (const o of document.querySelectorAll('nav button')) o.setAttribute('aria-selected', String(o.dataset.tab === tab));
  for (const s of document.querySelectorAll('main section')) s.hidden = s.id !== tab;
  await loaders[tab]?.();
}
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => { openTab(b.dataset.tab); });

async function loadSystems() {
  const r = await api('/api/systems');
  systems = r.systems;
  makers = new Map((r.makers || []).map(m => [m.id, m.label]));
  const s = r.sources || {};
  $('#sources').textContent = 'generative-systems v' + (s.generativeSystems?.version ?? '?') + ' · models.dev ' +
    (s.modelsDev?.snapshot ?? '?') + ' · overlay r' + (s.overlay?.revision ?? '?') + (s.clients ? ' · clients r' + s.clients.revision : '');
  $('#system-options').replaceChildren(...systems.map(x => el('option', { value: x.slug, text: x.label })));
  return r;
}

// Models
const form = $('#overlay-form');
function resetForm() { form.reset(); form.id.value = ''; $('#overlay-save').textContent = 'Add'; $('#overlay-cancel').hidden = true; }
$('#overlay-cancel').addEventListener('click', resetForm);
let searchTimer;
form.model.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = form.model.value.trim();
  if (q.length < 2) return;
  searchTimer = setTimeout(async () => {
    const r = await api('/api/models?q=' + encodeURIComponent(q));
    $('#model-options').replaceChildren(...r.models.map(m => el('option', { value: m.id, text: m.name + (m.maker ? '' : ' (reseller)') })));
  }, 200);
});
form.local.addEventListener('change', () => { form.model.disabled = form.local.checked; if (form.local.checked) form.model.value = ''; });
form.addEventListener('submit', async e => {
  e.preventDefault();
  const body = { label: form.label.value, model: form.local.checked ? null : form.model.value || null, local: form.local.checked,
    systems: form.systems.value.split(',').map(x => x.trim()).filter(Boolean), note: form.note.value || null };
  try {
    const id = form.id.value;
    await api(id ? '/api/overlay/' + id : '/api/overlay', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
    toast(id ? 'Saved' : 'Added'); resetForm(); loadModels(); loadSystems();
  } catch (err) { toast(err.message, true); }
});
/** "every system", the list, or "every system except …" when that is shorter. */
function offeredText(to) {
  if (!to) return el('span', { class: 'muted', text: 'every system' });
  const missing = systems.map(x => x.slug).filter(x => !to.includes(x));
  return missing.length < to.length
    ? el('span', {}, el('span', { class: 'muted', text: 'every system except ' }), el('span', { class: 'mono', text: missing.join(', ') }))
    : el('span', { class: 'mono', text: to.join(', ') });
}
async function loadModels() {
  const r = await api('/api/overlay');
  $('#overlay-rev').textContent = 'Revision ' + r.revision + ', ' + r.entries.length + ' entries.';
  $('#overlay-rows').replaceChildren(...r.entries.map(e => el('tr', {},
    el('td', { text: e.label }),
    el('td', {}, e.local ? pill('local exception', 'local') : el('span', { class: 'mono', text: e.model })),
    el('td', {}, offeredText(e.offeredTo),
      e.systems.length ? el('div', { class: 'muted', text: 'only for ' + e.systems.join(', ') }) : null),
    el('td', { class: 'muted', text: e.note || '' }),
    el('td', {},
      el('button', { class: 'act', text: 'Edit', onclick: () => {
        form.id.value = e.id; form.label.value = e.label; form.model.value = e.model || ''; form.local.checked = e.local;
        form.model.disabled = e.local; form.systems.value = e.systems.join(', '); form.note.value = e.note || '';
        $('#overlay-save').textContent = 'Save'; $('#overlay-cancel').hidden = false; form.label.focus();
      } }), ' ',
      el('button', { class: 'act danger', text: 'Delete', onclick: async () => {
        if (!confirm('Delete "' + e.label + '"?')) return;
        try { await api('/api/overlay/' + e.id, { method: 'DELETE' }); toast('Deleted'); loadModels(); loadSystems(); }
        catch (err) { toast(err.message, true); }
      } })))));
}
loaders.models = () => (offerView ? loadOffers() : loadModels());

// Models: by system
let offerView = false;
let offerState = null;
for (const b of document.querySelectorAll('.seg button')) b.addEventListener('click', async () => {
  if (offerState?.dirty && !confirm('Discard unsaved changes?')) return;
  offerView = b.dataset.view === 'by-system';
  for (const o of document.querySelectorAll('.seg button')) o.setAttribute('aria-selected', String(o === b));
  $('#by-model').hidden = offerView; $('#by-system').hidden = !offerView;
  loaders.models();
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
function renderOffers() {
  const st = offerState; const curated = offerMode() === 'curated';
  const sys = st.info.system;
  $('#offer-suggest').hidden = !curated || !st.info.suggested;
  $('#offer-suggest').textContent = 'Suggest: ' + (sys.makerLabel || sys.provider || '') + ' models';
  $('#offer-all').hidden = !curated; $('#offer-none').hidden = !curated;
  const offeredNow = st.entries.filter(e => (!curated && !e.systems.length) || st.ticked.has(e.id)).length;
  $('#offer-status').textContent = offeredNow + ' of ' + st.entries.length + ' offered' + (st.dirty ? ' · unsaved changes' : '');
  const groups = makerGroups(st.entries);
  const rows = [];
  for (const [g, list] of groups) {
    rows.push(el('tr', { class: 'group' }, el('td', {}), el('td', { colspan: 3, text: g + ' (' + list.length + ')' })));
    for (const e of list) {
      const general = !e.systems.length;
      const locked = !curated && general;
      const on = locked || st.ticked.has(e.id);
      const box = el('input', { type: 'checkbox', 'aria-label': e.label });
      box.checked = on; box.disabled = locked;
      if (locked) box.title = 'Open systems offer every general entry. Switch to curated to choose.';
      box.addEventListener('change', () => { if (box.checked) st.ticked.add(e.id); else st.ticked.delete(e.id); st.dirty = true; renderOffers(); });
      rows.push(el('tr', { class: on ? '' : 'off' }, el('td', {}, box), el('td', { text: e.label }),
        el('td', { class: 'mono', text: e.local ? '(local)' : e.model }),
        el('td', { class: 'muted', text: general ? 'general' : 'only for ' + e.systems.join(', ') })));
    }
  }
  $('#offer-rows').replaceChildren(...rows);
}
async function loadOffers(slug) {
  const ov = await api('/api/overlay');
  const select = $('#offer-system');
  const current = slug || select.value || (systems[0] && systems[0].slug);
  select.replaceChildren(...systems.map(x => el('option', { value: x.slug, text: x.label + (ov.curated[x.slug] ? ' (curated)' : '') })));
  if (!current) return;
  select.value = current;
  const info = await api('/api/offers/' + encodeURIComponent(current));
  offerState = { info, entries: ov.entries, ticked: new Set(info.offered), dirty: false };
  for (const r of document.querySelectorAll('input[name=offer-mode]')) r.checked = r.value === info.mode;
  renderOffers();
}
$('#offer-system').addEventListener('change', e => {
  if (offerState?.dirty && !confirm('Discard unsaved changes?')) { e.target.value = offerState.info.system.slug; return; }
  loadOffers(e.target.value);
});
for (const r of document.querySelectorAll('input[name=offer-mode]')) r.addEventListener('change', () => {
  // Switching to curated starts from what the system offers now: untick what it shouldn't.
  if (offerMode() === 'curated') for (const e of offerState.entries) if (!e.systems.length) offerState.ticked.add(e.id);
  offerState.dirty = true; renderOffers();
});
$('#offer-suggest').addEventListener('click', () => { offerState.ticked = new Set(offerState.info.suggested); offerState.dirty = true; renderOffers(); });
$('#offer-all').addEventListener('click', () => { offerState.ticked = new Set(offerState.entries.map(e => e.id)); offerState.dirty = true; renderOffers(); });
$('#offer-none').addEventListener('click', () => { offerState.ticked = new Set(); offerState.dirty = true; renderOffers(); });
$('#offer-save').addEventListener('click', async () => {
  const slug = offerState.info.system.slug;
  try {
    await api('/api/offers/' + encodeURIComponent(slug), { method: 'PUT', body: JSON.stringify({ mode: offerMode(), entries: [...offerState.ticked] }) });
    toast('Saved ' + offerState.info.system.label); offerState.dirty = false; loadOffers(slug); loadSystems();
  } catch (err) { toast(err.message, true); }
});

// Sightings
$('#sighting-filter').addEventListener('change', () => loadSightings());
$('#sighting-reclassify').addEventListener('click', async () => {
  const r = await api('/api/sightings/reclassify', { method: 'POST', body: '{}' }); toast(r.changed + ' reclassified'); loadSightings();
});
function reviewControls(s) {
  const status = el('select', {}, ...['unreviewed', 'altLabel', 'newSystem', 'ignored'].map(v => el('option', { value: v, text: v })));
  status.value = ['unreviewed', 'altLabel', 'newSystem', 'ignored'].includes(s.status) ? s.status : 'unreviewed';
  const system = el('select', {}, el('option', { value: '', text: '— system —' }), ...systems.map(x => el('option', { value: x.slug, text: x.label })));
  system.value = s.system || '';
  const note = el('input', { size: 16, placeholder: 'note', value: s.note || '' });
  const save = el('button', { class: 'act', text: 'Save', onclick: async () => {
    const body = { status: status.value, note: note.value || null, ...(status.value === 'altLabel' ? { system: system.value } : {}) };
    try { await api('/api/sightings/' + encodeURIComponent(s.key) + '/review', { method: 'POST', body: JSON.stringify(body) });
      toast('Reviewed'); loadSightings(); } catch (err) { toast(err.message, true); }
  } });
  const box = el('div', { class: 'bar' }, status, system, note, save);
  if (s.status === 'newSystem') {
    const label = el('input', { size: 14, placeholder: 'label' }); const provider = el('input', { size: 10, placeholder: 'provider slug' });
    const slug = el('input', { size: 12, placeholder: 'slug (client id)' });
    box.append(label, provider, slug, el('button', { class: 'act primary', text: 'Propose', onclick: async () => {
      try { const r = await api('/api/sightings/' + encodeURIComponent(s.key) + '/propose', { method: 'POST',
        body: JSON.stringify({ label: label.value, provider: provider.value, slug: slug.value || undefined }) });
        toast('Proposed as ' + (r.sighting?.proposal?.term?.slug || '?')); loadSightings(); loadSystems(); } catch (err) { toast(err.message, true); }
    } }));
  }
  if (s.proposal) box.append(el('span', { class: 'muted', text: s.proposal.ok ? 'proposed: ' + (s.proposal.term?.slug || '') : 'refused: ' + (s.proposal.error || s.proposal.status) }));
  return box;
}
async function loadSightings() {
  const f = $('#sighting-filter').value;
  const r = await api('/api/sightings' + (f ? '?status=' + f : ''));
  $('#sighting-rows').replaceChildren(...r.sightings.map(s => el('tr', {},
    el('td', {}, el('div', { class: 'mono', text: s.names.join(', ') }), s.titles.length ? el('div', { class: 'muted', text: s.titles.join(', ') }) : null),
    el('td', { class: 'mono' }, el('div', { text: s.versions.slice(-3).join(', ') }), el('div', { class: 'muted', text: s.userAgents.slice(-2).join(', ') })),
    el('td', {}, el('div', { text: s.count + '× · ' + s.sources.join(', ') }), el('div', { class: 'muted', text: when(s.lastSeen) })),
    el('td', {}, pill(s.status), s.system ? el('div', { class: 'mono', text: s.system }) : null, s.note && s.automatic ? el('div', { class: 'muted', text: s.note }) : null),
    el('td', {}, reviewControls(s)))));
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
      openTab('clients').then(() => fillClientForm(sg.draft, null,
        'Drafted from probe ' + (p.label ? '"' + p.label + '" ' : '') + 'of ' + when(p.capturedAt) +
        (sg.identifiesAs?.system ? '. Already identified as ' + sg.identifiesAs.system + ' via ' + sg.identifiesAs.via + '.' : '.')));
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
function resetClientForm() { cform.reset(); cform.id.value = ''; $('#client-save').textContent = 'Add'; $('#client-cancel').hidden = true; $('#client-context').textContent = ''; }
$('#client-cancel').addEventListener('click', resetClientForm);
function fillClientForm(rule, entry, context) {
  resetClientForm();
  cform.system.value = rule.system || ''; cform.creditAs.value = rule.creditAs || '';
  for (const f of LISTS) cform[f].value = (rule[f] || []).join(', ');
  cform.namePattern.value = rule.namePattern || ''; cform.note.value = rule.note || '';
  if (entry) { cform.id.value = entry.id; cform.position.value = entry.position + 1; $('#client-save').textContent = 'Save'; }
  $('#client-cancel').hidden = false;
  $('#client-context').textContent = context || '';
  (rule.system ? cform.nameEquals : cform.system).focus();
}
cform.addEventListener('submit', async e => {
  e.preventDefault();
  const body = { system: cform.system.value.trim(), creditAs: cform.creditAs.value.trim() || null,
    namePattern: cform.namePattern.value.trim() || null, note: cform.note.value.trim() || null };
  for (const f of LISTS) body[f] = splitList(cform[f].value);
  if (cform.position.value) body.position = Math.max(0, Number(cform.position.value) - 1);
  try {
    const id = cform.id.value;
    const r = await api(id ? '/api/clients/' + id : '/api/clients', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
    toast((id ? 'Saved' : 'Added') + (r.reclassified ? '; ' + r.reclassified + ' sighting(s) reclassified' : ''));
    resetClientForm(); loadClients();
  } catch (err) { toast(err.message, true); }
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
async function loadClients() {
  const r = await api('/api/clients');
  $('#clients-rev').textContent = r.seeded ? 'Revision ' + r.revision + ', ' + r.entries.length + ' rules.' : 'Not seeded yet: restart the service.';
  const last = r.entries.length - 1;
  $('#client-rows').replaceChildren(...r.entries.map(e => el('tr', {},
    el('td', { class: 'muted', text: e.position + 1 }),
    el('td', {}, el('span', { class: 'mono', text: e.rule.system }), e.rule.creditAs ? el('div', { class: 'muted', text: 'credit as ' + e.rule.creditAs }) : null),
    el('td', { class: 'mono' }, ...describeRule(e.rule).map(t => el('div', { text: t }))),
    el('td', { class: 'muted', text: e.rule.note || '' }),
    el('td', {}, el('div', { class: 'bar tight' },
      el('button', { class: 'act', text: '↑', title: 'Move up', disabled: e.position === 0 ? '' : null, onclick: () => moveRule(e, e.position - 1) }),
      el('button', { class: 'act', text: '↓', title: 'Move down', disabled: e.position === last ? '' : null, onclick: () => moveRule(e, e.position + 1) }),
      el('button', { class: 'act', text: 'Edit', onclick: () => fillClientForm(e.rule, e, 'Editing rule ' + (e.position + 1) + '.') }),
      el('button', { class: 'act danger', text: 'Delete', onclick: async () => {
        if (!confirm('Delete rule ' + (e.position + 1) + ' (' + e.rule.system + ')?')) return;
        try { await api('/api/clients/' + e.id, { method: 'DELETE' }); toast('Deleted'); loadClients(); } catch (err) { toast(err.message, true); }
      } }))))));
  $('#infra-rows').replaceChildren(...r.infrastructure.map(i => el('tr', {}, el('td', { text: i.label }),
    el('td', { class: 'mono' }, ...describeRule(i).map(t => el('div', { text: t }))))));
}
loaders.clients = loadClients;

// Status
$('#follow-tick').addEventListener('click', async () => { try { await api('/api/follow/tick', { method: 'POST', body: '{}' }); toast('Followed'); loadStatus(); } catch (err) { toast(err.message, true); } });
$('#follow-resolve').addEventListener('click', async () => {
  if (!confirm('Accept the held change and take the scheme as it is now?')) return;
  try { await api('/api/follow/resolve', { method: 'POST', body: '{}' }); toast('Hold cleared'); loadStatus(); } catch (err) { toast(err.message, true); }
});
async function loadStatus() {
  const [f, sys, tpl] = await Promise.all([api('/api/follow').catch(e => ({ lastError: e.message })), loadSystems(), api('/api/credit-templates')]);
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

loadSystems().then(loadModels).catch(err => toast(err.message, true));
</script>
</body>
</html>
`;
