"""Generate local Compose secrets once. Never replace existing database credentials."""
from pathlib import Path
import secrets

path = Path(__file__).resolve().parents[1] / ".env"
if not path.exists():
    path.touch(mode=0o600, exist_ok=False)
    path.write_text("".join(f"{key}={secrets.token_hex(24)}\n"
                            for key in ("UPLINK_PASSWORD", "GRAFANA_PASSWORD")))
print("Using local .env. Keep this file with the database volume.")
