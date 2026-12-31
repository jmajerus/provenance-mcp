import { PUBLIC_HOST } from './access.js';
import { currentBuild } from './builds.js';
import { N, type ClientFingerprint, type ModelAlias, type Table } from './rules/table.js';

/**
 * The public catalog at `/`. It renders the served match table: systems, model aliases and which
 * systems offer them, credit templates, and client identification rules. The page has no write
 * controls. A tunnel visitor does not get a link to the editor.
 */
export interface PublicPageOptions {
  showAdmin: boolean;
  /** Case-insensitive filter on a model's label, id, and the systems that offer it. */
  query?: string;
  modelView?: 'current' | 'retired' | 'all';
}

const esc = (s: unknown) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function httpUrl(uri: string): string | null {
  try {
    const url = new URL(uri);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch { return null; }
}

function linkText(uri: string): string {
  const qid = uri.match(/\/(Q\d+)$/);
  if (qid) return qid[1];
  try {
    const url = new URL(uri);
    const host = url.hostname.replace(/^www\./, '');
    const tail = url.pathname.replace(/\/$/, '').split('/').filter(Boolean).at(-1);
    return tail ? `${host}/${tail}` : host;
  } catch { return uri; }
}

function describeRule(rule: Pick<ClientFingerprint, 'nameEquals' | 'namePattern' | 'titleEquals' | 'metaKeys' | 'userAgentEquals' | 'redirectHosts'>): string[] {
  const parts: string[] = [];
  if (rule.redirectHosts?.length) parts.push(`redirect host ${rule.redirectHosts.join(' or ')}`);
  if (rule.nameEquals?.length) parts.push(`name is ${rule.nameEquals.join(' or ')}`);
  if (rule.namePattern) parts.push(`name matches /${rule.namePattern}/i`);
  if (rule.titleEquals?.length) parts.push(`title is ${rule.titleEquals.join(' or ')}`);
  if (rule.metaKeys?.length) parts.push(`metadata key ${rule.metaKeys.join(' or ')}`);
  if (rule.userAgentEquals?.length) parts.push(`user agent is ${rule.userAgentEquals.join(' or ')}`);
  return parts;
}

function sourceLines(sources: Record<string, unknown>): [string, string][] {
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
  const systems = obj(sources.generativeSystems);
  const models = obj(sources.modelsDev);
  const census = obj(sources.makerCensus);
  const overlay = obj(sources.overlay);
  const lines: [string, string][] = [];
  if (typeof models.snapshot === 'string') lines.push([models.followed ? 'models.dev, last synced' : 'models.dev snapshot', models.snapshot]);
  if (typeof census.asOf === 'string') lines.push(['Originator census', census.asOf]);
  if (typeof systems.version === 'number') lines.push(['generative-systems', `version ${systems.version}`]);
  if (typeof overlay.revision === 'number') lines.push(['Model overlay', `revision ${overlay.revision}`]);
  return lines;
}

/** Systems that currently offer each alias, keyed by normalised label. Retired offers are left out. */
function offersByLabel(table: Table): Map<string, string[]> {
  const labels = new Map(table.t.systems.map(s => [s.slug, s.label]));
  const offers = new Map<string, string[]>();
  for (const entry of table.t.overlay) {
    if (entry.retirement) continue;
    const key = N(entry.label);
    const names = offers.get(key) ?? [];
    for (const slug of entry.systems ?? []) {
      const name = labels.get(slug) ?? slug;
      if (!names.includes(name)) names.push(name);
    }
    offers.set(key, names);
  }
  return offers;
}

/** Who made a model: its models.dev maker or, for a local entry, the company whose systems offer it. */
function makerOfAlias(table: Table, alias: ModelAlias): { id: string; label: string } | null {
  if (alias.model) {
    const id = table.makerOf(table.modelsById.get(alias.model.toLowerCase()));
    return id ? { id, label: table.makers.get(id) ?? id } : null;
  }
  const slugs = table.t.overlay.filter(e => N(e.label) === N(alias.label)).flatMap(e => e.systems ?? []);
  const providers = new Set(slugs.flatMap(slug => table.systemsBySlug.get(slug)?.provider ?? []));
  if (providers.size !== 1) return null;
  const [provider] = providers;
  const id = table.makerForProvider(provider);
  return id ? { id, label: table.makers.get(id) ?? id } : { id: provider, label: table.providerLabels.get(provider) ?? provider };
}

/**
 * Makers in census order, then other companies, each with its newest release first. A local entry has no
 * release date: it sits with the model it is a variant of ("GLM 5.2 Highspeed" with "GLM 5.2"), and otherwise
 * leads its maker, since it is there because models.dev doesn't have it yet.
 */
function newestFirst(table: Table, aliases: readonly ModelAlias[]): ModelAlias[] {
  const makers = [...table.makers.keys()];
  const keyed = aliases.map(alias => {
    const maker = makerOfAlias(table, alias)?.id ?? null;
    const rank = maker === null ? makers.length + 1 : makers.includes(maker) ? makers.indexOf(maker) : makers.length;
    return { alias, maker, rank, released: alias.model ? table.modelsById.get(alias.model.toLowerCase())?.released ?? '' : '' };
  });
  const dated = keyed.filter(k => k.released);
  for (const k of keyed) {
    if (!k.alias.local) continue;
    const name = N(k.alias.label);
    const kin = dated.filter(d => d.maker === k.maker && (N(d.alias.label).startsWith(`${name} `) || name.startsWith(`${N(d.alias.label)} `)))
      .sort((a, b) => b.alias.label.length - a.alias.label.length)[0];
    k.released = kin?.released ?? (k.alias.retirement ? '' : '9999');
  }
  return keyed.sort((a, b) => a.rank - b.rank || (a.released === b.released ? 0 : a.released < b.released ? 1 : -1))
    .map(k => k.alias);
}

function catalogPath(view: PublicPageOptions['modelView'], query: string): string {
  const params = new URLSearchParams();
  if (view && view !== 'current') params.set('models', view);
  if (query) params.set('q', query);
  const search = params.toString();
  return `/${search ? `?${search}` : ''}`;
}

function catalogHref(view: PublicPageOptions['modelView'], query: string): string {
  return esc(`${catalogPath(view, query)}#models`);
}

export function publicPage(table: Table, options: PublicPageOptions): string {
  const query = (options.query ?? '').trim().slice(0, 200);
  const view = options.modelView === 'retired' || options.modelView === 'all' ? options.modelView : 'current';
  const needle = N(query);
  const offers = offersByLabel(table);
  const aliases = newestFirst(table, table.t.modelAliases ?? table.t.overlay);
  const currentCount = aliases.filter(a => !a.retirement).length;
  const retiredCount = aliases.length - currentCount;
  const shown = aliases.filter(alias => {
    const retired = !!alias.retirement;
    if (view === 'current' && retired) return false;
    if (view === 'retired' && !retired) return false;
    if (!needle) return true;
    const offered = offers.get(N(alias.label)) ?? [];
    return N(alias.label).includes(needle) || N(alias.model).includes(needle) || N(alias.localModel).includes(needle)
      || offered.some(name => N(name).includes(needle));
  });
  const systemLabel = (slug: string) => table.systemsBySlug.get(slug)?.label ?? slug;
  const deprecated = (alias: ModelAlias) => !!alias.model && table.modelsById.get(alias.model.toLowerCase())?.status === 'deprecated';
  const modelRows = shown.map(alias => {
    const offered = offers.get(N(alias.label)) ?? [];
    const maker = makerOfAlias(table, alias);
    const id = alias.model ?? (alias.localModel ? alias.localModel : null);
    const build = alias.model && !alias.retirement ? currentBuild(alias.label, table.modelsById.get(alias.model.toLowerCase())?.name) : null;
    const when = alias.retirement?.effectiveOn ?? alias.retirement?.recordedAt?.slice(0, 10) ?? '';
    return `<tr>
      <td><strong>${esc(alias.label)}</strong>${alias.local ? ' <span class="badge">Local</span>' : ''}${build ? `<div class="s">Build ${esc(build)}</div>` : ''}</td>
      <td><code>${esc(id ?? '—')}</code>${maker ? `<div class="s">${esc(maker.label)}</div>` : ''}</td>
      <td>${offered.length ? esc(offered.join(', ')) : '<span class="s">Credit alias only</span>'}</td>
      <td>${alias.retirement ? `<span class="badge warning">Retired${when ? ` ${esc(when)}` : ''}</span>` : deprecated(alias) ? '<span class="badge warning">Deprecated</span>' : '<span class="badge up">Current</span>'}</td>
    </tr>`;
  }).join('');
  const systemRows = table.t.systems.map(system => {
    const links = (system.links ?? []).flatMap(link => {
      const href = httpUrl(link.uri);
      return href ? [`<a href="${esc(href)}" rel="noreferrer">${esc(linkText(href))}</a>`] : [];
    }).join(', ');
    const provider = system.provider ? table.providerLabels.get(system.provider) ?? system.provider : '—';
    return `<tr>
      <td><strong>${esc(system.label)}</strong><div class="s"><code>${esc(system.slug)}</code>${system.altLabels.length ? ` · also ${esc(system.altLabels.join(', '))}` : ''}</div>${links ? `<div class="s">${links}</div>` : ''}</td>
      <td>${esc(provider)}</td>
      <td>${esc((system.sets ?? []).join(', '))}</td>
      <td><span class="badge ${system.status === 'active' ? 'up' : 'warning'}">${esc(system.status)}</span></td>
    </tr>`;
  }).join('');
  const rules = table.t.clients ?? [];
  const ruleRows = rules.map((rule, index) => `<tr>
    <td class="s">${index + 1}</td>
    <td><strong>${esc(systemLabel(rule.system))}</strong>${rule.creditAs ? `<div class="s">Credit as ${esc(systemLabel(rule.creditAs))}</div>` : ''}</td>
    <td>${describeRule(rule).map(part => `<div><code>${esc(part)}</code></div>`).join('') || '<span class="s">—</span>'}</td>
    <td class="s">${esc(rule.note ?? '')}</td>
  </tr>`).join('');
  const gateways = (table.t.infrastructure ?? []).map(item => `<tr>
    <td>${esc(item.label)}</td>
    <td>${describeRule(item).map(part => `<div><code>${esc(part)}</code></div>`).join('') || '<span class="s">—</span>'}</td>
  </tr>`).join('');
  const templates = Object.entries(table.t.credit.templates);
  const preferred = table.t.credit.preferred;
  const templateRows = [
    ...templates.filter(([name]) => name === preferred),
    ...templates.filter(([name]) => name !== preferred),
  ].map(([name, text]) => `<tr>
    <td><code>${esc(name)}</code>${name === preferred ? ' <span class="badge up">Preferred</span>' : ''}</td>
    <td>${esc(text)}</td>
  </tr>`).join('');
  const sources = sourceLines(table.t.sources).map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('');
  const viewLink = (id: NonNullable<PublicPageOptions['modelView']>, label: string) =>
    `<a href="${catalogHref(id, query)}"${view === id ? ' aria-current="page"' : ''}>${label}</a>`;
  const hiddenView = view === 'current' ? '' : `<input type="hidden" name="models" value="${esc(view)}">`;
  const matchNote = query
    ? `${shown.length === 1 ? '1 model matches' : `${shown.length} models match`} “${esc(query)}”.`
    : `${shown.length === 1 ? '1 model' : `${shown.length} models`}.`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Provenance</title>
<link rel="canonical" href="${esc(`https://${PUBLIC_HOST}${catalogPath(view, query)}`)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>
  :root { color-scheme: light dark; --bg: #f6f3ef; --panel: #fff; --text: #241816; --line: #e4d9d2; --mut: #6d584f;
    --link: #7a2c2a; --up: #21633e; --warn: #805500; }
  * { box-sizing: border-box; }
  body { font: 15px/1.6 system-ui, sans-serif; color: var(--text); background: var(--bg); max-width: 76rem; margin: auto; padding: 32px 24px; }
  a { color: var(--link); text-underline-offset: 3px; }
  h1 { font-size: 2.1rem; letter-spacing: -.03em; margin: 0; }
  h2 { font-size: 1.25rem; margin: 0 0 12px; }
  h3 { font-size: 1.05rem; margin: 22px 0 8px; }
  p { margin: 8px 0 16px; }
  header { margin-bottom: 24px; }
  nav { display: flex; flex-wrap: wrap; gap: 18px; margin-top: 10px; }
  nav a[aria-current="page"] { font-weight: 700; text-decoration-thickness: 3px; }
  section { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 24px; margin: 20px 0; scroll-margin-top: 20px; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
  .stat { padding: 18px; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; }
  .stat strong { display: block; font-size: 1.8rem; line-height: 1.3; }
  .s { color: var(--mut); font-size: .88rem; }
  .badge { display: inline-block; font-size: .78rem; font-weight: 600; border: 1px solid var(--line); border-radius: 5px; padding: 2px 7px; }
  .up { color: var(--up); } .warning { color: var(--warn); }
  .search { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; }
  .search label { flex: 1 1 220px; font-size: .88rem; font-weight: 600; }
  input, button { font: inherit; border: 1px solid var(--line); border-radius: 6px; padding: 9px 12px; }
  input { display: block; width: 100%; margin-top: 5px; color: var(--text); background: var(--panel); }
  button { background: var(--link); color: #fff; cursor: pointer; }
  .views { display: flex; flex-wrap: wrap; gap: 14px; margin: 0 0 12px; }
  .fields > div { display: grid; grid-template-columns: minmax(160px, 1fr) minmax(0, 3fr); gap: 14px; padding: 8px 0; border-bottom: 1px solid var(--line); }
  dt { font-weight: 600; } dd { margin: 0; }
  .table-wrap { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; text-align: left; }
  th, td { vertical-align: top; padding: 10px 14px 10px 0; border-bottom: 1px solid var(--line); }
  th { font-weight: 600; }
  code { font-size: .85rem; overflow-wrap: anywhere; }
  a:focus-visible, button:focus-visible, input:focus-visible { outline: 3px solid var(--link); outline-offset: 3px; }
  .skip { position: absolute; top: -100px; } .skip:focus { top: 8px; background: var(--panel); padding: 8px; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #1a1412; --panel: #261c19; --text: #f3ebe6; --line: #4a3832; --mut: #c4aea4; --link: #f0a8a2; --up: #8ed4a6; --warn: #e3c277; }
    button { color: #1a1412; }
  }
  @media (max-width: 700px) {
    body { padding: 20px 12px; } section { padding: 16px; }
    .stats { grid-template-columns: repeat(2, 1fr); }
    .search button { width: 100%; }
  }
</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header>
  <h1>Provenance</h1>
  <p>Systems, the model names they are credited under, and the credit lines authoring apps use. This page reads the catalog the service serves. It does not change it.</p>
  <nav aria-label="Catalog">
    <a href="/" aria-current="page">Catalog</a>
    <a href="#systems">Systems</a>
    <a href="#models">Models</a>
    <a href="#credit">Credit</a>
    <a href="#clients">Clients</a>
    ${options.showAdmin ? '<a href="/admin">Admin</a>' : ''}
  </nav>
</header>
<main id="main">
  <div class="stats">
    <div class="stat"><strong>${table.t.systems.length}</strong><span class="s">Generative systems</span></div>
    <div class="stat"><strong>${currentCount}</strong><span class="s">Current model names</span></div>
    <div class="stat"><strong>${retiredCount}</strong><span class="s">Retired model names</span></div>
    <div class="stat"><strong>${rules.length}</strong><span class="s">Client identification rules</span></div>
  </div>
  <section id="systems">
    <h2>Systems</h2>
    <p class="s">Generative systems from terminology-mcp. A system’s provider is the company that makes it.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>System</th><th>Provider</th><th>Collections</th><th>Status</th></tr></thead>
      <tbody>${systemRows || '<tr><td colspan="4">No systems in this catalog.</td></tr>'}</tbody>
    </table></div>
  </section>
  <section id="models">
    <h2>Models</h2>
    <p class="s">Names this service credits. A name with no system listed still matches a written credit. It is not offered in a picker. Retired names stay available for existing credits.</p>
    <nav class="views" aria-label="Model lifecycle">
      ${viewLink('current', 'Current')}
      ${viewLink('retired', 'Retired')}
      ${viewLink('all', 'All')}
    </nav>
    <form class="search" method="get" action="/#models">
      ${hiddenView}
      <label>Search models<input type="search" name="q" maxlength="200" value="${esc(query)}" placeholder="Label, model id, or system"></label>
      <button type="submit">Search</button>
      ${query ? `<a href="${catalogHref(view, '')}">Clear</a>` : ''}
    </form>
    <p class="s">${matchNote}</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Model</th><th>Offered by</th><th>Status</th></tr></thead>
      <tbody>${modelRows || `<tr><td colspan="4">${query ? 'No models match this search.' : 'No models in this view.'}</td></tr>`}</tbody>
    </table></div>
  </section>
  <section id="credit">
    <h2>Credit lines</h2>
    <p class="s">Templates the service fills in. <code>{hosts}</code> is the generative credit and <code>{author}</code> is the human credit. Lines are kept to ${esc(table.t.credit.maxLength)} characters.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Template</th><th>Line</th></tr></thead>
      <tbody>${templateRows || '<tr><td colspan="2">No credit templates.</td></tr>'}</tbody>
    </table></div>
  </section>
  <section id="clients">
    <h2>Client identification</h2>
    <p class="s">Rules are tried in order and the first match wins. A client whose name is a system’s own slug or label is recognised without a rule.</p>
    <div class="table-wrap"><table>
      <thead><tr><th></th><th>System</th><th>Matches</th><th>Note</th></tr></thead>
      <tbody>${ruleRows || '<tr><td colspan="4">No client rules in this catalog.</td></tr>'}</tbody>
    </table></div>
    ${gateways ? `<h3>Gateways</h3><p class="s">These names are infrastructure, not clients.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Matches</th></tr></thead>
      <tbody>${gateways}</tbody>
    </table></div>` : ''}
  </section>
  ${sources ? `<section id="sources"><h2>Where this catalog comes from</h2><dl class="fields">${sources}</dl></section>` : ''}
</main>
</body>
</html>`;
}
