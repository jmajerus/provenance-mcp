# provenance-mcp

Shared AI provenance for the authoring apps (Concept Clusters, iasp-build,
iasp-mcp). It holds:

- the shared design, in [docs/DESIGN.md](docs/DESIGN.md);
- the conformance fixtures, in [conformance/](conformance/);
- the match table, in [tables/match-table.json](tables/match-table.json);
- a small LAN service.

The "-mcp" suffix is about *watching* MCP traffic, not offering tools.
Write servers that agents connect to directly call `POST /api/stamp` from
their own tool handlers. Agents never call a provenance tool, and read-only
applications don't stamp.

## The service

| Route | Purpose |
|---|---|
| `POST /mcp` | MCP, stateless. One read-only tool, `probe_mcp_client`, for calibrating client identification. Every `initialize` is recorded as a silent check-in. |
| `GET /api/health` | Liveness, plus the match table's `sources`. The only route open without Access. |
| `GET /api/match-table` | The current match table (schema 1). |
| `GET /api/sightings` | The unknown-client queue, for review. |
| `POST /api/stamp` | The stamping service for write servers: frame + provenance + `creditWorthy` → identified client, updated provenance, credit line. See docs/DESIGN.md, "Stamping service". |
| `GET /api/stamps` | Recent stamp audit rows (`?app=` to filter). |
| `POST /api/sightings` | Forwarded sightings from write servers: `{name, title?, version?, userAgent?}`. |
| `GET /api/probes` | Recent probe records. |

LAN peers are admitted directly. Requests that come through Cloudflare need an
Access assertion, using the same guard as terminology-mcp.

Only what a client says about itself is stored: name, title, version, user
agent, and request metadata keys. Nothing about the user or session is stored.

```sh
npm install
npm test
npm run dev        # PORT=8010, HOST=127.0.0.1 by default
```

Environment variables:

- `PORT`, `HOST`;
- `PROVENANCE_DB`, the SQLite path;
- `PROVENANCE_MATCH_TABLE`, which defaults to the committed table;
- `PROVENANCE_LAN_HOSTS`;
- `ACCESS_TEAM_DOMAIN`.

## Match table

Regenerate it with [scripts/build_match_table.py](scripts/build_match_table.py)
from terminology-mcp's `/api/state`, a models.dev `api.json`,
[data/overlay.json](data/overlay.json), [data/credit.json](data/credit.json) and [data/clients.json](data/clients.json).
