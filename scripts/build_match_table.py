#!/usr/bin/env python3
"""Build the production match table (schema 2).

    python3 scripts/build_match_table.py \
        --models-dev /path/to/api.json --snapshot-date YYYY-MM-DD \
        [--state /path/to/state.json | --state-url URL] \
        [--out tables/match-table.json]

Sources:
- generative-systems from terminology-mcp /api/state (file or URL);
- a models.dev api.json download (https://models.dev/api.json);
- data/makers.json, the originator census and crosswalk for this snapshot;
- data/overlay.json, data/credit.json and data/clients.json from this repo.

Standard library only. This is an interim builder: it moves into the shared
package when that exists. See the "Match table" section of docs/DESIGN.md.
"""
import argparse
import json
import pathlib
import sys
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_STATE_URL = "http://terminology-mcp.localdomain:8000/api/state?scheme=generative-systems"


def makers_from(doc, snapshot_date):
    as_of = doc.get("asOf")
    if as_of != snapshot_date:
        raise SystemExit(f"data/makers.json is the census for {as_of}; review it for snapshot {snapshot_date} and set asOf to that date")
    makers = doc.get("makers")
    crosswalk = doc.get("crosswalk")
    if not isinstance(makers, list) or not makers or any(not isinstance(m, str) for m in makers):
        raise SystemExit("data/makers.json: makers must list the originators in this snapshot")
    if len(makers) != len(set(makers)):
        raise SystemExit("data/makers.json: duplicate maker id")
    if not isinstance(crosswalk, list):
        raise SystemExit("data/makers.json: crosswalk must be a list")
    seen_providers, seen_makers = set(), set()
    rows = []
    for row in crosswalk:
        if not isinstance(row, dict):
            raise SystemExit(f"data/makers.json: crosswalk row {row!r} must be an object with provider and maker")
        provider, maker = row.get("provider"), row.get("maker")
        if not isinstance(provider, str) or not isinstance(maker, str):
            raise SystemExit(f"data/makers.json: crosswalk row {row} needs provider and maker strings")
        if maker not in makers:
            raise SystemExit(f"data/makers.json: crosswalk maker {maker!r} is not a maker")
        if provider in seen_providers or maker in seen_makers:
            raise SystemExit(f"data/makers.json: crosswalk repeats {provider!r} or {maker!r}")
        seen_providers.add(provider)
        seen_makers.add(maker)
        rows.append({"provider": provider, "maker": maker})
    return makers, rows


def load_json(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def load_state(args):
    if args.state:
        return load_json(args.state)
    with urllib.request.urlopen(args.state_url, timeout=30) as resp:
        return json.load(resp)


def build(state, models_dev, overlay, makers_doc, credit, snapshot_date, clients=None, previous=None):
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

    maker_ids, crosswalk = makers_from(makers_doc, snapshot_date)
    provider_labels = {p["slug"]: p["label"] for p in providers}
    # A maker may be a generative-systems provider with no models.dev catalog of its own. Microsoft is
    # that case here: MAI rows live under github-copilot and name Microsoft in canonical_model_id.
    missing = [m for m in maker_ids if m not in models_dev and m not in provider_labels]
    if missing:
        raise SystemExit(f"makers missing from models.dev and from generative-systems providers: {missing}")
    models = []
    for pid in sorted(models_dev):
        prov = models_dev[pid]
        for mid in sorted(prov.get("models", {})):
            row = prov["models"][mid]
            entry = {"id": f"{pid}/{mid}", "provider": pid, "name": row.get("name") or mid}
            canon = row.get("canonical_model_id")
            if isinstance(canon, str) and canon:
                entry["canonical"] = canon
            if pid in maker_ids:
                entry.update({"family": row.get("family"), "released": row.get("release_date"),
                              "status": row.get("status")})
            models.append(entry)
    # A maker's row outlives its listing, so older credits still resolve (as src/models.ts does for the live copy).
    listed = {m["id"] for m in models}
    for row in (previous or {}).get("models", []):
        lab = (row.get("canonical") or "").partition("/")[0]
        own = row["provider"] in maker_ids or (lab in maker_ids and lab not in models_dev)
        if own and row["id"] not in listed:
            kept = {k: v for k, v in row.items() if k != "retirement"}
            models.append({**kept, "delisted": row.get("delisted") or snapshot_date})

    def model_key(entry):
        if entry.get("model"):
            return "id:" + entry["model"].lower()
        if entry.get("localModel"):
            return "local-id:" + entry["localModel"]
        return "local:" + " ".join(entry["label"].split()).lower()

    retirements = {model_key(r): r for r in overlay.get("retirements", [])}
    by_id = {r["id"].lower(): r for r in models}
    for record in retirements.values():
        if record.get("model"):
            key = record["model"].lower()
            row = by_id.get(key) or record.get("snapshot")
            if row:
                row = {k: v for k, v in row.items() if k != "retirement"}
                if not record.get("undoneAt"):
                    row["retirement"] = {"recordedAt": record["recordedAt"], "effectiveOn": record.get("effectiveOn")}
                by_id[key] = row
    models = list(by_id.values())
    ids = {m["id"] for m in models}

    system_slugs = {s["slug"] for s in systems}
    # Picker offers come only from explicit model or system assignments.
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

    out_overlay = []
    model_aliases = []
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
        if e.get("localModel"):
            item["localModel"] = e["localModel"]
        record = retirements.get(model_key(e))
        retired = record if record and not record.get("undoneAt") else None
        if retired:
            item["retirement"] = {"recordedAt": retired["recordedAt"], "effectiveOn": retired.get("effectiveOn")}
        model_aliases.append(item)
        key = e["label"].strip().lower()
        served = [s for s in slug_order if (key in curated[s] if s in curated else s in e.get("systems", []))]
        if served and not retired:
            out_overlay.append({**item, "systems": served})

    return {
        "schema": 2,
        "generated": f"{snapshot_date}T00:00:00Z",
        "sources": {
            "generativeSystems": {"version": state["version"], "log": state["log"]},
            "modelsDev": {"snapshot": snapshot_date},
            "makerCensus": {"asOf": snapshot_date},
            "overlay": {"revision": overlay["revision"]},
        },
        "providers": providers,
        "systems": systems,
        "makers": [{"id": m, "label": models_dev[m]["name"] if m in models_dev else provider_labels[m]} for m in maker_ids],
        "crosswalk": crosswalk,
        "models": models,
        "overlay": out_overlay,
        "modelAliases": model_aliases,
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
    ap.add_argument("--previous", help="earlier match table whose dropped maker rows are kept (default: --out)")
    args = ap.parse_args()
    previous = pathlib.Path(args.previous or args.out)
    table = build(load_state(args), load_json(args.models_dev), load_json(ROOT / "data" / "overlay.json"),
                  load_json(ROOT / "data" / "makers.json"), load_json(ROOT / "data" / "credit.json"), args.snapshot_date,
                  load_json(ROOT / "data" / "clients.json"), load_json(previous) if previous.exists() else None)
    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(table, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    s = table["sources"]
    print(f"wrote {out}: {len(table['systems'])} systems, {len(table['providers'])} providers, "
          f"{len(table['makers'])} makers, {len(table['crosswalk'])} crosswalk rows, "
          f"{len(table['models'])} models, {len(table['overlay'])} overlay entries; "
          f"generative-systems v{s['generativeSystems']['version']}, models.dev {s['modelsDev']['snapshot']}, "
          f"overlay r{s['overlay']['revision']}", file=sys.stderr)


if __name__ == "__main__":
    main()
