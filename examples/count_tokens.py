# /// script
# requires-python = ">=3.10"
# dependencies = ["tiktoken==0.12.0"]
# ///
"""Count only the game JSON seen by each seat. Run with uv run examples/count_tokens.py."""
import json
from pathlib import Path
import subprocess

import tiktoken

fixture = Path(__file__).with_name("context-sample.mjs")
events = json.loads(subprocess.check_output(["node", str(fixture)]))
encoding = tiktoken.get_encoding("o200k_base")
for seat in ("A", "B", "both"):
    rows = [row for row in events if seat == "both" or row["slot"] == seat]
    full = sum(len(encoding.encode(row["full"])) for row in rows)
    compact = sum(len(encoding.encode(row["compact"])) for row in rows)
    print(f"{seat}: {len(rows)} events | full {full:,} | compact {compact:,} | saved {1 - compact/full:.1%}")
