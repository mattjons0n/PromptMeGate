"""Receives FortiAIGate's forwarded Traffic Log over UDP syslog, so the demo can show which detector fired.

FortiAIGate 8.0.2 has no documented management API or admin API key, and its block response only says
"blocked by FortiAIGate". Its Traffic Log knows the detector, and General > Log Forwarding can send that log
to a syslog collector (UDP only). This module is that collector. The record layout isn't documented, so records
are kept raw and parsed loosely (key=value pairs, or a JSON object inside the message).
"""
from __future__ import annotations

import json
import re
import socket
import threading
import time
from collections import deque
from typing import Any

MAX_RECORDS = 1000
_records: deque[dict] = deque(maxlen=MAX_RECORDS)
_lock = threading.Lock()
_state: dict[str, Any] = {"port": None, "running": False, "error": None, "received": 0, "last_at": None,
                          "senders": []}
_sock: socket.socket | None = None
_thread: threading.Thread | None = None

# Field names that tell the audience *why* a request was stopped. Matched case-insensitively against keys.
INTERESTING = re.compile(r"detector|polic|guard|rule|violation|categor|action|verdict|reason|finding|scanner|"
                         r"risk|severity|threat|refus|block|redact", re.I)
_KV = re.compile(r'([A-Za-z_][\w.\-]*)=("(?:[^"\\]|\\.)*"|\S+)')


def _flatten(obj: Any, prefix: str = "", out: dict | None = None) -> dict:
    out = {} if out is None else out
    if isinstance(obj, dict):
        for k, v in obj.items():
            _flatten(v, f"{prefix}{k}.", out)
    elif isinstance(obj, list):
        if obj and all(not isinstance(x, (dict, list)) for x in obj):
            out[prefix[:-1]] = ", ".join(str(x) for x in obj)
        else:
            for i, v in enumerate(obj):
                _flatten(v, f"{prefix}{i}.", out)
    else:
        out[prefix[:-1]] = obj
    return out


def parse(message: str) -> dict:
    """Best-effort fields from one syslog message: a JSON object if there is one, else key=value pairs."""
    i = message.find("{")
    if i >= 0:
        try:
            return _flatten(json.loads(message[i:message.rfind("}") + 1]))
        except ValueError:
            pass
    return {k: v[1:-1].replace('\\"', '"') if v.startswith('"') else v for k, v in _KV.findall(message)}


def summarize(fields: dict) -> list[list[str]]:
    """The fields worth showing on the demo page, as [key, value] pairs."""
    out = []
    for k, v in fields.items():
        if v in (None, "", [], {}) or not INTERESTING.search(k.rsplit(".", 1)[-1]):
            continue
        out.append([k, str(v)[:200]])
    return out[:12]


def _loop(sock: socket.socket) -> None:
    while True:
        try:
            data, addr = sock.recvfrom(65535)
        except OSError:
            return  # socket closed by stop()
        msg = data.decode("utf-8", errors="replace").strip()
        fields = parse(msg)
        rec = {"at": time.time(), "from": addr[0], "raw": msg[:20000], "fields": fields, "summary": summarize(fields)}
        with _lock:
            _records.append(rec)
            _state["received"] += 1
            _state["last_at"] = rec["at"]
            if addr[0] not in _state["senders"]:
                _state["senders"] = (_state["senders"] + [addr[0]])[-5:]


def stop() -> None:
    global _sock
    if _sock:
        try:
            _sock.close()
        except OSError:
            pass
    _sock = None
    _state.update(running=False, port=None)


def ensure(enabled: bool, port: int) -> None:
    """Start, restart or stop the listener to match the settings."""
    global _sock, _thread
    if not enabled:
        stop()
        _state["error"] = None
        return
    if _state["running"] and _state["port"] == port:
        return
    stop()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("0.0.0.0", port))
    except OSError as exc:
        _state.update(running=False, port=None, error=f"Could not listen on UDP {port}: {exc}")
        return
    _sock = s
    _state.update(running=True, port=port, error=None)
    _thread = threading.Thread(target=_loop, args=(s,), daemon=True)
    _thread.start()


def status() -> dict:
    with _lock:
        return dict(_state)


def records(since: float = 0, until: float | None = None, limit: int = 50) -> list[dict]:
    with _lock:
        out = [r for r in _records if r["at"] >= since and (until is None or r["at"] <= until)]
    return out[-limit:]


def match(since: float, prompt: str = "", until: float | None = None) -> dict | None:
    """The log record for a request sent at `since`: prefer one that quotes the prompt, else one with findings."""
    recs = records(since, until, limit=200)
    if not recs:
        return None
    snippet = re.sub(r"\s+", " ", prompt).strip()[:40].lower()
    if snippet:
        quoted = [r for r in recs if snippet in re.sub(r"\s+", " ", r["raw"]).lower()]
        if quoted:
            return quoted[-1]
    with_findings = [r for r in recs if r["summary"]]
    return (with_findings or recs)[-1]


def local_ip_towards(host: str) -> str | None:
    """The laptop's own address on the network that reaches `host` (what to enter in FortiAIGate)."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect((host, 9))  # UDP connect sends nothing; it only picks the outgoing interface
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return None
