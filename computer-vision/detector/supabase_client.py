"""Send camera sightings to the community map (Supabase) from the laptop.

Uses the same project and publishable key as the app: read from the repo's ``.env.local``
(``EXPO_PUBLIC_SUPABASE_URL`` / ``EXPO_PUBLIC_SUPABASE_ANON_KEY``), or from
``SUPABASE_URL`` / ``SUPABASE_ANON_KEY`` in the environment. It calls the same public
``report_sighting`` RPC the app's ``SupabaseObstacleMap.reportSighting`` calls, with the
same arguments, so merging and the quality rules live in one place (the database).
"""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = REPO_ROOT / ".env.local"
TIMEOUT_S = 10.0

# Direct connection, like the viewer: a machine-wide proxy must not swallow requests.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


@dataclass(frozen=True)
class SupabaseConfig:
    url: str
    key: str


class RejectedSighting(Exception):
    """The map refused the report (bad GPS accuracy, low confidence, clock, invalid)."""

    def __init__(self, reason: str, detail: str) -> None:
        super().__init__(f"rejected: {reason}")
        self.reason = reason
        self.detail = detail


def _read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return values
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        values[name.strip()] = value.strip().strip('"').strip("'")
    return values


def load_config(env: Mapping[str, str] = os.environ, env_file: Path = ENV_FILE) -> SupabaseConfig | None:
    """The map's URL and publishable key, or None when not configured."""
    file_values = _read_env_file(env_file)

    def pick(*names: str) -> str:
        for name in names:
            value = (env.get(name) or file_values.get(name) or "").strip()
            if value:
                return value
        return ""

    url = pick("SUPABASE_URL", "EXPO_PUBLIC_SUPABASE_URL")
    key = pick("SUPABASE_ANON_KEY", "EXPO_PUBLIC_SUPABASE_ANON_KEY")
    if not url or not key or "your-project-ref" in url or key == "your-anon-key":
        return None
    if key.startswith("sb_secret_"):
        raise ValueError("Use the publishable (anon) key, never the secret key.")
    return SupabaseConfig(url=url.rstrip("/"), key=key)


def rpc_args(report: Mapping) -> dict:
    """``report_sighting`` arguments for a report shaped like the app's ObstacleSighting.
    Mirrors ``SupabaseObstacleMap.reportSighting`` in src/lib/obstacle-map/supabase.ts."""
    return {
        "p_kind": report["kind"],
        "p_label": report["label"],
        "p_lat": report["location"]["lat"],
        "p_lng": report["location"]["lng"],
        "p_accuracy_m": report["accuracyM"],
        "p_confidence": report["confidence"],
        "p_seen_at": report["seenAt"],
        "p_device_id": report["deviceId"],
        "p_source": report["source"],
        "p_side": report.get("side"),
        "p_place": report.get("place"),
    }


def _headers(key: str) -> dict[str, str]:
    headers = {"apikey": key, "Content-Type": "application/json"}
    if key.startswith("eyJ"):  # A legacy anon key is a JWT and also goes in Authorization.
        headers["Authorization"] = f"Bearer {key}"
    return headers


def call_rpc(config: SupabaseConfig, fn: str, args: Mapping, opener=_OPENER, timeout: float = TIMEOUT_S):
    """POST one public RPC; returns its decoded JSON result."""
    request = urllib.request.Request(
        f"{config.url}/rest/v1/rpc/{fn}",
        data=json.dumps(dict(args)).encode("utf-8"),
        headers=_headers(config.key),
        method="POST",
    )
    try:
        with opener.open(request, timeout=timeout) as response:
            body = response.read()
    except urllib.error.HTTPError as exc:
        text = exc.read().decode("utf-8", errors="replace")
        match = re.search(r"rejected: (\w+)", text)
        if match:
            raise RejectedSighting(match.group(1), text) from None
        raise RuntimeError(f"{fn} failed: HTTP {exc.code} {text[:200]}") from None
    return json.loads(body) if body else None


def report_sighting(config: SupabaseConfig, report: Mapping, opener=_OPENER) -> dict:
    """Upload one sighting. Returns ``{"obstacleId": ..., "merged": bool}``."""
    return call_rpc(config, "report_sighting", rpc_args(report), opener=opener)
