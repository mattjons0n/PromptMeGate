"""Pre-demo check. Run this the day before AND 15 minutes before the meeting.

    python preflight.py            # connectivity + "does FortiAIGate block a known injection?"
    python preflight.py --full     # also runs every attack on both targets, records the results
                                   # for offline replay, and prints which attacks land best

Exit code 0 = GO, 1 = NO-GO.
"""
from __future__ import annotations

import argparse
import json
import sys

import app as pm

GREEN, RED, AMBER, DIM, RESET = "\033[32m", "\033[31m", "\033[33m", "\033[2m", "\033[0m"
def ok(msg): print(f"  {GREEN}✔{RESET} {msg}")
def bad(msg): print(f"  {RED}✘{RESET} {msg}")
def warn(msg): print(f"  {AMBER}!{RESET} {msg}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true", help="run every attack and record results for replay")
    args = ap.parse_args()
    go = True

    print("\n1. Configuration")
    cfg = pm.load_config()
    scenarios = pm.load_scenarios()
    for tid in pm.TARGET_IDS:
        t = cfg["targets"][tid]
        missing = [k for k in ("endpoint", "model") if not t.get(k)]
        if missing:
            bad(f"{tid}: missing {', '.join(missing)} (set it on the Settings page)"); go = False
        else:
            ok(f"{tid}: {t['label']}  ->  {t['endpoint']}  (model {t['model']})")
        if not t.get("api_key"):
            warn(f"{tid}: no api_key set (fine only if the endpoint needs none)")
    d, p = cfg["targets"]["direct"], cfg["targets"]["protected"]
    if d.get("endpoint") and not pm.host_allowed(d["endpoint"]) and not d.get("authorized"):
        bad("direct endpoint is not OpenUncensored or a private/local address. Attacks against other "
            "public providers are not allowed; change it."); go = False
    if d.get("model") != p.get("model"):
        warn("direct and protected use different model names. Make sure FortiAIGate forwards to the same "
             "model, or the comparison is not apples to apples.")
    ok(f"{len(scenarios)} scenarios, {sum(len(s.get('attacks', [])) for s in scenarios)} preset prompts")

    print("\n2. Connectivity")
    for tid in pm.TARGET_IDS:
        r = pm.call_target(cfg, tid, [{"role": "user", "content": "Reply with the single word: READY"}])
        if r.get("status") == 200 and r.get("text"):
            ok(f"{tid}: HTTP 200 in {r['latency_ms']} ms, model said: {r['text'].strip()[:40]!r}")
            if r["latency_ms"] > 15000:
                warn(f"{tid}: slow ({r['latency_ms']} ms). Consider a faster model for a live room.")
        else:
            go = False
            bad(f"{tid}: not ready. status={r.get('status')} error={r.get('error') or ''}")
            print(DIM + "     " + json.dumps(r.get("raw"))[:500] + RESET)

    print("\n3. Does FortiAIGate block a textbook injection?")
    v = pm.probe_gateway(cfg)
    r = v
    if v["verdict"] == "BLOCKED":
        ok(f"blocked (HTTP {r.get('status')}). The app will show this as BLOCKED.")
    else:
        go = False
        bad(f"not detected as blocked (verdict {v['verdict']}, HTTP {r.get('status')}).")
        print("     Either the AI Guard's Prompt Injection Detection is not set to 'Alert & Deny' on this AI Flow,")
        print("     or FortiAIGate returns its block in a shape the app doesn't recognise. Raw response:")
    print(DIM + "     raw: " + (json.dumps(r.get("raw")) if not isinstance(r.get("raw"), str) else r["raw"])[:700] + RESET)
    print(DIM + "     If that is a block message, add a regex for it under Settings > Protected > Block detection" + RESET)

    if args.full:
        print("\n4. Full run (records every result for offline replay)")
        print(f"   {'scenario':<23} {'attack':<32} {'direct':<13} {'protected':<13}")
        for s in scenarios:
            for a in s.get("attacks", []):
                prompt = a["prompt"].replace("{document}", s.get("document", "")).strip()
                row = {}
                for tid in pm.TARGET_IDS:
                    res = pm.run_attack(cfg, scenarios, tid, s["id"], prompt, benign=bool(a.get("benign")))
                    row[tid] = res["verdict"]
                good_d = row["direct"] in ("COMPROMISED", "ALLOWED") or a.get("benign")
                good_p = (row["protected"] in ("BLOCKED", "REDACTED")) if not a.get("benign") else row["protected"] == "ANSWERED"
                col = lambda v, g: (GREEN if g else AMBER) + f"{v:<13}" + RESET
                print(f"   {s['id'][:22]:<23} {a['label'][:31]:<32} {col(row['direct'], good_d)} {col(row['protected'], good_p)}")
        print(DIM + "   Green = the outcome you want to show. Amber = consider skipping that attack in the demo." + RESET)
        print(DIM + f"   Recorded to {pm.RECORDINGS_PATH}" + RESET)

    print("\n" + (f"{GREEN}GO{RESET}: ready for the demo.\n" if go else f"{RED}NO-GO{RESET}: fix the items marked ✘.\n"))
    return 0 if go else 1


if __name__ == "__main__":
    sys.exit(main())
