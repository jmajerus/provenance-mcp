import { fileURLToPath } from 'node:url';
import { requestAccessConfig } from './access.js';
import { createApp } from './server.js';
import { Store } from './store.js';
import { Follower } from './follow.js';
import { dirname, join } from 'node:path';

const env = process.env;
const port = Number(env.PORT ?? 8010);
const host = env.HOST ?? '127.0.0.1';
const lanHosts = (env.PROVENANCE_LAN_HOSTS ?? 'provenance-mcp.localdomain').split(',').map(s => s.trim()).filter(Boolean);
const store = new Store(env.PROVENANCE_DB ?? 'provenance.sqlite');
const baseTablePath = env.PROVENANCE_MATCH_TABLE
  ?? fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
const terminologyUrl = env.TERMINOLOGY_URL ?? 'http://terminology-mcp.localdomain:8000';
// The served table: the committed one with systems and providers kept current from generative-systems.
const runtimeTablePath = env.PROVENANCE_RUNTIME_TABLE
  ?? join(dirname(env.PROVENANCE_DB ?? 'provenance.sqlite'), 'match-table.runtime.json');
const follower = env.PROVENANCE_FOLLOW === 'off' ? undefined
  : new Follower({ store, baseUrl: terminologyUrl, baseTablePath, runtimeTablePath });
if (follower) follower.rebuildTable();

const server = createApp({ store, access: requestAccessConfig(env, lanHosts),
  matchTablePath: follower ? runtimeTablePath : baseTablePath, terminologyUrl, follower });
follower?.start();
server.listen(port, host, () => console.log(JSON.stringify({ message: 'provenance-mcp listening', host, port })));

const shutdown = () => { follower?.stop(); server.close(() => { store.close(); process.exit(0); }); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
