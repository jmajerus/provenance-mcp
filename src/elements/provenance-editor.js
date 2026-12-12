// <provenance-editor>: the provenance editor any app can show (DESIGN.md, "Editor element").
//
// It draws the view POST /api/edit returns, and posts what the person changed as one form field: the
// JSON `fields` /api/edit takes. On Save the app sends those fields, with the provenance it has stored
// and its own options (the signed-in name above all), to /api/edit, and stores the result. The browser
// never decides who "you" is, and the provenance it carries is only for the preview.
//
//   <provenance-editor name="provenanceEdit" endpoint="/admin/provenance/edit"
//                      provenance='{"collaboration":"ai","contributors":["Claude"]}'></provenance-editor>
//
// `endpoint` is the app's own route, which adds the app's options and forwards {provenance, fields} to
// /api/edit, returning its answer as it is: the element calls it with no fields for the first view
// (unless a `view` attribute already carries one), then on every change for the live preview. The
// preview updates only the read-only lines; the controls stay as drawn.
//
// Form-associated: it posts under its `name` in its form (or the form its `form` attribute names), and
// only once the person has changed something: an untouched editor posts nothing, so saving the rest of a
// form never needs the service. An edit the preview found refused marks the element invalid, so the form
// can't be sent with it.
//
// When the service doesn't answer, nothing is blocked: with no first view the element shows
// `unavailable-message` and its "unavailable" slot (the app's read-only byline, say) and posts nothing;
// a preview that gets no answer says so and leaves the form valid.
//
// Remove: every agent row, and every person credited other than you, has a button that marks it for removal
// (and undoes that). A marked row's controls are disabled and its key is posted in `remove`. You are taken
// off by choosing a part that names no contributor (None, Reviewed it), not by a button.
//
// "use last": on submit it remembers, per drafting client, the model, reasoning, switch and family member
// set on each row, in this browser. A row whose fields are blank and agree with that memory gets a button
// that fills them; nothing is filled until it's clicked.
//
// Slots: "intro" above the rows, "notes" below them. No imports: this file is served as it is.

export const TAG = 'provenance-editor';
export const STORAGE_KEY = 'provenance-editor.lastUsed';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export const STYLE = `
  :host { display: block; font: inherit; color: inherit; }
  [hidden] { display: none !important; }
  .label { color: #888; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; }
  .fact { color: #333; margin: 4px 0; }
  .fact.error { color: #991b1b; }
  .field { margin: 10px 0; }
  .row { margin: 8px 0; }
  .pair { display: inline-block; white-space: nowrap; margin: 2px 0; }
  .host { display: inline-block; min-width: 5.5em; font-weight: 600; }
  select, input[type="text"] { font: inherit; padding: 6px 8px; border: 1px solid #ddd; border-radius: 4px; margin: 0 8px; }
  input[type="checkbox"] { margin: 0 4px 0 8px; vertical-align: middle; }
  .meta { color: #666; font-size: 0.9em; }
  button.use-last { padding: 3px 10px; border-radius: 999px; border: 1px solid #93c5fd; background: #eff6ff; color: #1d4ed8;
    font-size: 0.9em; cursor: pointer; }
  button.remove { padding: 3px 10px; margin-left: 8px; border-radius: 4px; border: 1px solid #ddd; background: none; color: #666;
    font-size: 0.9em; cursor: pointer; }
  [data-removed] .host, [data-removed] .person { text-decoration: line-through; color: #999; }
`;

/** The read-only lines: the provenance as recorded and the byline derived from it, or why an edit is refused. */
export function renderFacts(view, { preview = false, error = '', note = '' } = {}) {
  const unsaved = preview ? ' (preview, unsaved)' : '';
  return `<div class="facts" part="facts" data-facts>${[
    view?.summary ? `<p class="fact"><span class="label">current${unsaved}:</span> ${escapeHtml(view.summary)}</p>` : '',
    view?.creditLine ? `<p class="fact"><span class="label">byline (derived${preview ? '; preview, unsaved' : ''}):</span> ${escapeHtml(view.creditLine)}</p>` : '',
    error ? `<p class="fact error" role="alert"><span class="label">not saved as asked:</span> ${escapeHtml(error)}</p>` : '',
    note ? `<p class="fact meta" role="status">${escapeHtml(note)}</p>` : '',
  ].join('')}</div>`;
}

function options(choices, current, blank) {
  const lower = String(current ?? '').trim().toLowerCase();
  const known = choices.some(c => c.value.toLowerCase() === lower);
  return [
    `<option value="">${escapeHtml(blank)}</option>`,
    // Case-insensitive, so a stored model differing only by case lands on its option.
    ...choices.map(c => `<option value="${escapeHtml(c.value)}"${lower && c.value.toLowerCase() === lower ? ' selected' : ''}>${escapeHtml(c.label)}</option>`),
    // A model the picker doesn't offer (newer than the offers, or reported by a client) stays visible.
    ...(lower && !known ? [`<option value="${escapeHtml(current)}" selected>${escapeHtml(current)} (not in list)</option>`] : []),
  ].join('');
}
const modelChoices = models => (models ?? []).map(m => ({ value: m, label: m }));
const allModels = view => [...new Set((view.systems ?? []).flatMap(s => s.models ?? []))];

/** The family a row's memory is kept under: its family root, else its system. */
export const memoryKey = row => row.family?.[0]?.slug ?? row.system?.slug ?? '';

function memberControl(row, i) {
  const family = row.family ?? [];
  if (family.length < 2) return '';
  const id = `member-${i}`;
  if (family.length === 2) {
    const other = family[1];
    return `<span class="pair"><label class="label" for="${id}"><input type="checkbox" id="${id}" data-field="system" value="${escapeHtml(other.slug)}" data-root="${escapeHtml(family[0].slug)}"${row.system?.slug === other.slug ? ' checked' : ''}> ${escapeHtml(other.label)}</label></span>`;
  }
  return `<span class="pair"><label class="label" for="${id}">client</label><select id="${id}" data-field="system">${
    family.map(m => `<option value="${escapeHtml(m.slug)}"${m.slug === row.system?.slug ? ' selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}</select></span>`;
}

function rowHtml(view, row, i) {
  const host = row.unnamed
    ? `<span class="pair"><label class="label" for="identify-${i}">drafting client</label><select id="identify-${i}" data-field="identify">${
      options((view.systems ?? []).map(s => ({ value: s.slug, label: s.label })), '', `${row.name} (not identified)`)}</select></span>`
    : `<span class="host">${escapeHtml(row.system?.label ?? row.name)}</span>`;
  // An agent no table knows keeps its name: only reasoning and switch apply.
  const model = row.system || row.unnamed
    ? `<span class="pair"><label class="label" for="model-${i}">model</label><select id="model-${i}" data-field="model">${
      options(modelChoices(row.unnamed ? allModels(view) : row.models), row.model, '(unspecified)')}</select></span>` : '';
  return `<div class="row" part="row" data-row data-key="${escapeHtml(row.key)}" data-memory="${escapeHtml(memoryKey(row))}">
    ${host}${model}
    <span class="pair"><label class="label" for="reasoning-${i}">reasoning</label><select id="reasoning-${i}" data-field="reasoning">${options(view.reasoning ?? [], row.reasoning, '(not set)')}</select></span>
    <span class="pair"><label class="label" for="switch-${i}">switch</label><select id="switch-${i}" data-field="switch">${options(view.switches ?? [], row.switch, '(not set)')}</select></span>
    ${memberControl(row, i)}<button type="button" class="use-last" data-use-last hidden></button>${removeButton(row.unnamed ? row.name : row.system?.label ?? row.name)}
  </div>`;
}

const removeButton = name => `<button type="button" class="remove" data-remove aria-label="Remove ${escapeHtml(name)}">remove</button>`;

/** A person credited other than you: a name and a remove button, nothing to edit. */
function personHtml(person) {
  return `<div class="row" part="row person" data-person data-key="${escapeHtml(person.key)}">
    <span class="host person">${escapeHtml(person.name)}</span><span class="meta">${person.you ? 'person (you)' : 'person'}</span>${removeButton(person.name)}
  </div>`;
}

function addRowHtml(view) {
  // While an agent is unnamed, naming it is the one way to credit an agent: an add row beside it would
  // offer naming the known agent and inventing a second one as the same gesture.
  if ((view.rows ?? []).some(r => r.unnamed)) return '';
  return `<div class="row" part="row add" data-row data-add>
    <span class="pair"><label class="label" for="add-system">add drafting client</label><select id="add-system" data-field="add">${
      options((view.systems ?? []).map(s => ({ value: s.slug, label: s.label })), '', '(choose a drafting client)')}</select></span>
    <span class="pair"><label class="label" for="add-model">model</label><select id="add-model" data-field="model">${options([], '', '(unspecified)')}</select></span>
    <button type="button" class="use-last" data-use-last hidden></button>
  </div>`;
}

export const UNAVAILABLE = "The provenance service didn't answer, so provenance can't be edited right now.";
export const NO_PREVIEW = "No preview: the provenance service didn't answer. This change is saved only if it answers when you save.";

/** What the element shows when it has no view: the app's message, its fallback, then its notes, as in the editor. */
export function renderUnavailable(message = UNAVAILABLE) {
  return `<style>${STYLE}</style>
  <slot name="intro"></slot>
  <p class="fact meta" role="status" data-unavailable>${escapeHtml(message)}</p>
  <slot name="unavailable"></slot>
  <slot name="notes"></slot>`;
}

/** The whole editor for a view. `noNameMessage` explains, in the app's words, why no one can be credited as you. */
export function renderEditor(view, { noNameMessage = 'No name to credit you by.' } = {}) {
  const parts = [
    // Unset: no mode yet, or a saved mode that credits someone other than you. Choosing it changes nothing.
    ...(view.part ? [] : [{ value: '', label: view.summary ? '(unchanged: credits someone else)' : '(not set)' }]),
    ...(view.parts ?? []),
  ];
  return `<style>${STYLE}</style>
  <slot name="intro"></slot>
  ${renderFacts(view)}
  <div class="rows">${(view.rows ?? []).map((row, i) => rowHtml(view, row, i)).join('')}${
    (view.people ?? []).map(personHtml).join('')}${addRowHtml(view)}</div>
  <slot name="notes"></slot>
  <div class="field">
    <span class="pair"><label class="label" for="part">your part</label><select id="part" data-field="part">${
      parts.map(p => `<option value="${escapeHtml(p.value)}"${p.value === view.part ? ' selected' : ''}>${escapeHtml(p.label)}</option>`).join('')}</select></span>
    ${view.you ? `<span class="pair"><span class="label">credited as:</span> ${escapeHtml(view.you)}</span>`
      : `<span class="meta">${escapeHtml(noNameMessage)}</span>`}
  </div>
  <div class="field" data-reviewer${view.part === 'reviewed' ? ' hidden' : ''}>
    <label class="label" for="reviewed-by">reviewed by</label>
    <input type="text" id="reviewed-by" data-field="reviewedBy" value="${escapeHtml(view.reviewedBy ?? '')}" placeholder="someone other than you"
      maxlength="${escapeHtml(view.reviewedByMax ?? 80)}" autocomplete="name" size="32">
  </div>`;
}

/** What the controls under `root` ask for: the `fields` /api/edit takes. */
export function collectFields(root) {
  const value = (scope, field) => scope.querySelector(`[data-field="${field}"]`);
  const fields = {};
  const part = value(root, 'part')?.value;
  if (part) fields.part = part;
  const rows = [];
  const remove = [];
  for (const row of root.querySelectorAll('[data-person][data-removed]')) remove.push(row.dataset.key);
  for (const row of root.querySelectorAll('[data-row]:not([data-add])')) {
    if (row.hasAttribute('data-removed')) { remove.push(row.dataset.key); continue; }
    const edit = { key: row.dataset.key };
    for (const field of ['model', 'reasoning', 'switch']) {
      const control = value(row, field);
      if (control) edit[field] = control.value;
    }
    const member = value(row, 'system');
    if (member) edit.system = member.type === 'checkbox' ? (member.checked ? member.value : member.dataset.root) : member.value;
    const identify = value(row, 'identify');
    if (identify?.value) fields.identify = { system: identify.value, model: edit.model ?? '' };
    rows.push(edit);
  }
  if (rows.length) fields.rows = rows;
  if (remove.length) fields.remove = remove;
  const add = root.querySelector('[data-row][data-add]');
  const addSystem = add && value(add, 'add')?.value;
  if (addSystem) fields.add = { system: addSystem, model: value(add, 'model')?.value ?? '' };
  const reviewer = root.querySelector('[data-reviewer]');
  if (reviewer && !reviewer.hidden) fields.reviewedBy = value(reviewer, 'reviewedBy')?.value ?? '';
  return fields;
}

// --- "use last" -------------------------------------------------------------------------------------

function readMemory(key) {
  try { const m = JSON.parse(globalThis.localStorage?.getItem(key) || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; }
}
function writeMemory(key, memory) {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(memory)); } catch { /* no storage: no memory */ }
}
/**
 * A row's memory key: its own (family root, else system), or for the unnamed and add rows, the family root
 * of the client chosen on them.
 */
function rowMemoryKey(row, view) {
  if (row.dataset.memory) return row.dataset.memory;
  const chosen = row.querySelector('[data-field="identify"], [data-field="add"]')?.value;
  return chosen ? (view?.systems ?? []).find(s => s.slug === chosen)?.family ?? chosen : '';
}
const findOption = (select, v) => [...select.options].find(o => o.value.toLowerCase() === String(v).toLowerCase());

/** Mark a row for removal, or undo that: its controls are disabled while it is marked. */
export function toggleRemoved(row) {
  const removed = !row.hasAttribute('data-removed');
  row.toggleAttribute('data-removed', removed);
  for (const control of row.querySelectorAll('select, input')) control.disabled = removed;
  const button = row.querySelector('[data-remove]');
  button.textContent = removed ? 'undo remove' : 'remove';
  button.setAttribute('aria-pressed', String(removed));
  return removed;
}

/** What one click would fill on a row, or null when memory adds nothing or contradicts a value set. */
export function useLastPlan(row, remembered) {
  if (!remembered || row.hasAttribute('data-removed')) return null;
  const fills = [];
  for (const field of ['model', 'reasoning', 'switch']) {
    const select = row.querySelector(`[data-field="${field}"]`);
    const v = remembered[field];
    if (!select || !v) continue;
    if (select.value) {
      if (select.value.toLowerCase() !== String(v).toLowerCase()) return null;
      continue;
    }
    const option = findOption(select, v);
    if (option) fills.push({ label: option.textContent.trim(), apply: () => { select.value = option.value; } });
  }
  const member = row.querySelector('[data-field="system"]');
  if (member && remembered.system) {
    const current = member.type === 'checkbox' ? (member.checked ? member.value : member.dataset.root) : member.value;
    if (current !== remembered.system) {
      // Only a row still on its family root takes the remembered member; a member already chosen stands.
      const atRoot = member.type === 'checkbox' ? !member.checked : member.selectedIndex === 0;
      if (!atRoot) return null;
      const label = member.type === 'checkbox' ? member.parentElement.textContent.trim() : findOption(member, remembered.system)?.textContent.trim();
      if (member.type === 'checkbox' && remembered.system === member.value) fills.push({ label, apply: () => { member.checked = true; } });
      else if (member.type !== 'checkbox' && findOption(member, remembered.system)) fills.push({ label, apply: () => { member.value = remembered.system; } });
    }
  }
  return fills.length ? fills : null;
}

// --- the element ------------------------------------------------------------------------------------

const Base = globalThis.HTMLElement ?? class {};

export class ProvenanceEditor extends Base {
  static formAssociated = true;
  static observedAttributes = ['provenance', 'view'];

  constructor() {
    super();
    this.internals = this.attachInternals();
    this.attachShadow({ mode: 'open' });
    this.sequence = 0;
    this.timer = null;
    this.view = null;
  }

  get storageKey() { return this.getAttribute('storage-key') || STORAGE_KEY; }
  get saved() {
    try { return JSON.parse(this.getAttribute('provenance') || 'null'); } catch { return null; }
  }

  connectedCallback() {
    if (this.listening) return;
    this.listening = true;
    const root = this.shadowRoot;
    root.addEventListener('change', event => {
      if (event.target.matches('[data-field="part"]')) {
        root.querySelector('[data-reviewer]').hidden = event.target.value === 'reviewed';
      }
      if (event.target.matches('[data-field="add"]')) this.offerModels(event.target.closest('[data-row]'), event.target.value);
      // Naming the unnamed agent, or moving a row to another family member, narrows its model to that
      // client's offers.
      if (event.target.matches('[data-field="identify"]')) this.offerModels(event.target.closest('[data-row]'), event.target.value);
      if (event.target.matches('[data-field="system"]')) {
        const member = event.target;
        this.offerModels(member.closest('[data-row]'), member.type === 'checkbox' ? (member.checked ? member.value : member.dataset.root) : member.value);
      }
      this.changed(100);
    });
    root.addEventListener('input', event => { if (event.target.type === 'text') this.changed(400); });
    root.addEventListener('click', event => {
      const remove = event.target.closest('[data-remove]');
      if (remove) {
        toggleRemoved(remove.closest('[data-row], [data-person]'));
        this.changed(0);
        return;
      }
      const button = event.target.closest('[data-use-last]');
      if (!button) return;
      const row = button.closest('[data-row]');
      for (const fill of useLastPlan(row, readMemory(this.storageKey)[rowMemoryKey(row, this.view)]) ?? []) fill.apply();
      this.changed(0);
    });
    this.internals.setFormValue(null);
    this.start();
  }

  attributeChangedCallback() {
    if (!this.listening) return;
    // New provenance or view: a preview for the old one must not land on it.
    this.retire();
    this.start();
  }

  /** Drop any pending or in-flight preview and the refusal it set. */
  retire() {
    this.sequence++;
    clearTimeout(this.timer);
    this.internals.setValidity({});
  }

  formAssociatedCallback(form) {
    this.remember ??= () => this.rememberRows();
    this.boundForm?.removeEventListener('submit', this.remember);
    this.boundForm = form;
    form?.addEventListener('submit', this.remember);
  }

  formResetCallback() {
    this.retire();
    if (this.view) this.draw(this.view);
  }

  async start() {
    const given = this.getAttribute('view');
    if (given) {
      try { return this.draw(JSON.parse(given)); } catch { /* fetch it instead */ }
    }
    const mine = this.sequence;
    const answer = await this.ask({});
    if (mine !== this.sequence) return;
    if (answer?.view) this.draw(answer.view);
    else this.unavailable();
  }

  /** No view: say so, show the app's fallback, post nothing. */
  unavailable() {
    this.view = null;
    this.touched = false;
    this.internals.setFormValue(null);
    this.internals.setValidity({});
    this.shadowRoot.innerHTML = renderUnavailable(this.getAttribute('unavailable-message') || undefined);
  }

  draw(view) {
    this.view = view;
    this.touched = false;
    this.shadowRoot.innerHTML = renderEditor(view, { noNameMessage: this.getAttribute('no-name-message') || undefined });
    this.sync();
  }

  /** The app's endpoint: {provenance, fields} in, /api/edit's answer out; null when there is no answer to use. */
  async ask(fields) {
    const endpoint = this.getAttribute('endpoint');
    if (!endpoint) return null;
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provenance: this.saved, fields }) });
      // Only /api/edit's own answers count: a refusal is 422. A proxy's 502
      // or 503 in the same shape is an outage, not a refusal.
      if (!response.ok && response.status !== 422) return null;
      return await response.json();
    } catch {
      return null;
    }
  }

  changed(ms) {
    // A preview already in flight is for fields that no longer stand.
    this.sequence++;
    this.touched = true;
    this.sync();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.preview(), ms);
  }

  async preview() {
    const mine = this.sequence;
    const answer = await this.ask(collectFields(this.shadowRoot));
    if (mine !== this.sequence) return;
    const facts = this.shadowRoot.querySelector('[data-facts]');
    if (!facts) return;
    const error = answer?.error?.message ?? '';
    // No answer is not a refusal: say so and leave the form free to send.
    facts.outerHTML = error ? renderFacts(this.view, { error })
      : answer?.view ? renderFacts(answer.view, { preview: !!answer.changed })
      : renderFacts(this.view, { note: NO_PREVIEW });
    const anchor = this.shadowRoot.querySelector('[data-field="part"]');
    if (error) this.internals.setValidity({ customError: true }, error, anchor);
    else this.internals.setValidity({});
  }

  /** Keep the form value (nothing until touched) and the "use last" buttons in step with the controls. */
  sync() {
    this.internals.setFormValue(this.touched ? JSON.stringify(collectFields(this.shadowRoot)) : null);
    const memory = readMemory(this.storageKey);
    for (const row of this.shadowRoot.querySelectorAll('[data-row]')) {
      const button = row.querySelector('[data-use-last]');
      const fills = useLastPlan(row, memory[rowMemoryKey(row, this.view)]);
      button.hidden = !fills;
      if (fills) button.textContent = `use last: ${fills.map(f => f.label).join(' · ')}`;
    }
  }

  /** A row's model choices for a chosen client: its offers (every client's when none is chosen). */
  offerModels(row, slug) {
    const select = row?.querySelector('[data-field="model"]');
    if (!select || !this.view) return;
    const models = slug ? (this.view.systems ?? []).find(s => s.slug === slug)?.models ?? [] : allModels(this.view);
    // A choice the client doesn't offer is cleared rather than credited to it.
    const keep = models.find(m => m.toLowerCase() === select.value.toLowerCase()) ?? '';
    select.innerHTML = options(modelChoices(models), keep, '(unspecified)');
  }

  /** On submit: every row with something set is remembered under its drafting client. */
  rememberRows() {
    const memory = readMemory(this.storageKey);
    for (const row of this.shadowRoot.querySelectorAll('[data-row]')) {
      const key = rowMemoryKey(row, this.view);
      if (!key || row.hasAttribute('data-removed')) continue;
      const values = {};
      for (const field of ['model', 'reasoning', 'switch']) {
        const control = row.querySelector(`[data-field="${field}"]`);
        if (control) values[field] = control.value;
      }
      const member = row.querySelector('[data-field="system"]');
      if (member) values.system = member.type === 'checkbox' ? (member.checked ? member.value : member.dataset.root) : member.value;
      const onRoot = !member || values.system === (member.dataset.root ?? member.options?.[0]?.value);
      if (!['model', 'reasoning', 'switch'].some(f => values[f]) && onRoot) continue;
      memory[key] = { ...memory[key], ...values };
    }
    writeMemory(this.storageKey, memory);
  }
}

if (globalThis.customElements && !globalThis.customElements.get(TAG)) globalThis.customElements.define(TAG, ProvenanceEditor);
