#!/usr/bin/env python3
"""Build the production match table (schema 1) from its four sources.

    python3 scripts/build_match_table.py \
        --models-dev /path/to/api.json --snapshot-date YYYY-MM-DD \
        [--state /path/to/state.json | --state-url URL] \
        [--out tables/match-table.json]

Sources:
- generative-systems from terminology-mcp /api/state (file or URL);
- a models.dev api.json download (https://models.dev/api.json);
- data/overlay.json, data/credit.json and data/clients.json from this repo.

Standard library only. This is an interim builder: it moves into the shared
package when that exists. See docs/DESIGN.md, "Match table, schema 1".
"""
import argparse
import json
import pathlib
import sys
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
MAKERS = ["anthropic", "openai", "google", "xai", "meta", "zai", "moonshotai", "deepseek"]
DEFAULT_STATE_URL = "http://terminology-mcp.localdomain:8000/api/state?scheme=generative-systems"


def load_json(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def load_state(args):
    if args.state:
        return load_json(args.state)
    with urllib.request.urlopen(args.state_url, timeout=30) as resp:
        return json.load(resp)


def build(state, models_dev, overlay, credit, snapshot_date, clients=None):
    terms = [t for t in state["terms"] if t.get("scheme") == "generative-systems"]
    if not terms:
        raise SystemExit("no generative-systems terms in state")
    by_id = {t["id"]: t for t in terms}
    providers = sorted(
        ({"slug": t["slug"], "label": t["label"], "altLabels": t.get("altLabels", []), "status": t["status"]}
         for t in terms if t["depth"] == 0),
        key=lambda p: p["slug"])
    # Explicit concept sets (kinds such as chat-assistants, agent-harnesses): informational, per product.
    sets_by_term = {}
    for st in state.get("sets", []):
        if st.get("scheme") != "generative-systems":
            continue
        for member in st.get("members") or []:
            sets_by_term.setdefault(member, []).append(st["slug"])
    systems = []
    for t in terms:
        if t["depth"] != 1:
            continue
        parent = by_id[t["broader"][0]]["slug"] if t["broader"] else None
        systems.append({"slug": t["slug"], "label": t["label"], "altLabels": t["altLabels"],
                        "status": t["status"], "provider": parent, "links": t["links"],
                        "sets": sorted(sets_by_term.get(t["id"], []))})
    systems.sort(key=lambda s: s["slug"])

    missing = [m for m in MAKERS if m not in models_dev]
    if missing:
        raise SystemExit(f"makers missing from models.dev: {missing}")
    models = []
    for pid in sorted(models_dev):
        prov = models_dev[pid]
        for mid in sorted(prov.get("models", {})):
            row = prov["models"][mid]
            entry = {"id": f"{pid}/{mid}", "provider": pid, "name": row.get("name") or mid}
            if pid in MAKERS:
                entry.update({"family": row.get("family"), "released": row.get("release_date"),
                              "status": row.get("status")})
            models.append(entry)
    ids = {m["id"] for m in models}

    system_slugs = {s["slug"] for s in systems}
    # Curated systems offer exactly their listed entries; open ones offer general entries and those naming
    # them. Each entry's served systems are derived from that, as in src/offers.ts.
    curated = {k: {label.strip().lower() for label in v} for k, v in overlay.get("curated", {}).items()}
    unknown_curated = set(curated) - system_slugs
    if unknown_curated:
        raise SystemExit(f"overlay curated: unknown systems {sorted(unknown_curated)}")
    entry_labels = {e["label"].strip().lower() for e in overlay["entries"]}
    for system, labels in sorted(curated.items()):
        stale = sorted(labels - entry_labels)
        if stale:
            raise SystemExit(f"overlay curated {system}: unknown labels {stale}")
    slug_order = [s["slug"] for s in systems]

    def served_systems(e):
        own = e.get("systems", [])
        key = e["label"].strip().lower()
        to = [s for s in slug_order if (key in curated[s] if s in curated else (not own or s in own))]
        if not to:
            raise SystemExit(f"overlay {e['label']!r}: no system offers it")
        return [] if not own and len(to) == len(slug_order) else to

    out_overlay = []
    for e in overlay["entries"]:
        if e.get("model") and e["model"] not in ids:
            raise SystemExit(f"overlay {e['label']!r}: {e['model']} not in models.dev")
        if not e.get("model") and not e.get("local"):
            raise SystemExit(f"overlay {e['label']!r}: no model and not local")
        unknown = set(e.get("systems", [])) - system_slugs
        if unknown:
            raise SystemExit(f"overlay {e['label']!r}: unknown systems {sorted(unknown)}")
        item = {"label": e["label"], "model": e.get("model")}
        if e.get("local"):
            item["local"] = True
        served = served_systems(e)
        if served:
            item["systems"] = served
        out_overlay.append(item)

    return {
        "schema": 1,
        "generated": f"{snapshot_date}T00:00:00Z",
        "sources": {
            "generativeSystems": {"version": state["version"], "log": state["log"]},
            "modelsDev": {"snapshot": snapshot_date},
            "overlay": {"revision": overlay["revision"]},
        },
        "providers": providers,
        "systems": systems,
        "makers": [{"id": m, "label": models_dev[m]["name"]} for m in MAKERS],
        "models": models,
        "overlay": out_overlay,
        "credit": {k: credit[k] for k in ("templates", "preferred", "maxLength")},
        **({"clients": check_clients(clients["clients"], system_slugs)} if clients else {}),
        **({"infrastructure": [{k: v for k, v in r.items() if k != "note"} for r in clients.get("infrastructure", [])]}
           if clients else {}),
    }


def check_clients(rules, system_slugs):
    import re
    out = []
    for r in rules:
        for key in ("system", "creditAs"):
            if key in r and r[key] not in system_slugs:
                raise SystemExit(f"client rule {r}: unknown system {r[key]!r}")
        if "namePattern" in r:
            re.compile(r["namePattern"])
        out.append({k: v for k, v in r.items() if k != "note"})
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--models-dev", required=True)
    ap.add_argument("--snapshot-date", required=True)
    ap.add_argument("--state")
    ap.add_argument("--state-url", default=DEFAULT_STATE_URL)
    ap.add_argument("--out", default=str(ROOT / "tables" / "match-table.json"))
    args = ap.parse_args()
    table = build(load_state(args), load_json(args.models_dev), load_json(ROOT / "data" / "overlay.json"),
                  load_json(ROOT / "data" / "credit.json"), args.snapshot_date,
                  load_json(ROOT / "data" / "clients.json"))
    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(table, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    s = table["sources"]
    print(f"wrote {out}: {len(table['systems'])} systems, {len(table['providers'])} providers, "
          f"{len(table['models'])} models, {len(table['overlay'])} overlay entries; "
          f"generative-systems v{s['generativeSystems']['version']}, models.dev {s['modelsDev']['snapshot']}, "
          f"overlay r{s['overlay']['revision']}", file=sys.stderr)


if __name__ == "__main__":
    main()
