"""Optional host-side agent-core adapter. Never expose this to the repair agent.

Requires the pinned openjiuwen dependency and Node.js; no model call is made.
The declared tool is suitable for the independent review/sealing role only.
"""
import json
import subprocess
from pathlib import Path

from openjiuwen.core.foundation.tool import tool


@tool
def evaluate_repair_acceptance(evidence_json: str) -> str:
    """Evaluate host-produced public/held-out evidence JSON after repair stops."""
    if not isinstance(evidence_json, str) or len(evidence_json.encode('utf-8')) > 1_048_576:
        return json.dumps({'passed': False, 'reasons': ['INVALID_INPUT']})
    try:
        result = subprocess.run(
            ['node', str(Path(__file__).with_name('cli.mjs'))],
            input=evidence_json, capture_output=True, encoding='utf-8',
            timeout=10, check=False,
        )
        value = json.loads(result.stdout)
        if result.returncode not in (0, 1, 2) or not isinstance(value, dict):
            raise ValueError('invalid gate response')
        return json.dumps(value, ensure_ascii=False)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return json.dumps({'passed': False, 'reasons': ['TOOL_EXECUTION_FAILED']})
