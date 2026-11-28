import { fileURLToPath } from 'node:url';
import { requestAccessConfig } from './access.js';
import { createApp } from './server.js';
import { Store } from './store.js';

const env = process.env;
const port = Number(env.PORT ?? 8010);
const host = env.HOST ?? '127.0.0.1';
const lanHosts = (env.PROVENANCE_LAN_HOSTS ?? 'provenance-mcp.localdomain').split(',').map(s => s.trim()).filter(Boolean);
const store = new Store(env.PROVENANCE_DB ?? 'provenance.sqlite');
const matchTablePath = env.PROVENANCE_MATCH_TABLE
  ?? fileURLToPath(new URL('../tables/match-table.json', import.meta.url));

const server = createApp({ store, access: requestAccessConfig(env, lanHosts), matchTablePath, terminologyUrl: env.TERMINOLOGY_URL });
server.listen(port, host, () => console.log(JSON.stringify({ message: 'provenance-mcp listening', host, port })));

const shutdown = () => server.close(() => { store.close(); process.exit(0); });
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
