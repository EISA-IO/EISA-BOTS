"""Eisa Bots tools for Hermes: RTK and Caveman, for cloud models only.

Installed into every Hermes home by Eisa Bots (src/main/hermes.js); edits made
here are overwritten on the next Hermes start.

One Hermes gateway serves every chat and every bot, and a chat picks its model
when it opens, so "is this a local model?" can only be answered per session.
Hermes' own ways in decide per home: SOUL.md (where the Caveman rule used to
be) and the plugin list (where RTK's rtk-rewrite plugin was). This plugin takes
over both and looks at the model of each turn:

  cloud model   the Caveman rule rides along with the user's message, and
                terminal commands are rewritten through `rtk rewrite`.
  local model   neither: a model served by Eisa's own Ollama runs plain.

A model is local when Eisa's Ollama panel lists it (data/ollama/eisa-ollama.json),
under its own name or as the larger-context copy Eisa makes for agents
("<name>-ctx<N>"). Everything fails open towards "do nothing".
"""

import json
import math
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

CAVEMAN = (
    "# Caveman Mode\n\n"
    "Respond terse like smart caveman. Keep all technical substance, code, commands, API names, errors, "
    "security warnings, and irreversible-action warnings precise. Drop filler, pleasantries, hedging, and "
    "repetition. Use normal technical English for code, commits, diffs, legal/security risk, or when terse "
    "fragments could confuse. Resume terse mode after the risky/precise part. Stop only when user says "
    '"stop caveman" or "normal mode".'
)

ACCEPTED_REWRITE_RETURN_CODES = {0, 3}
DEFAULT_REWRITE_TIMEOUT = 5
_AGENT_COPY = re.compile(r"-ctx\d+$")

# Sessions whose current turn runs on a local model. A session can change model
# between turns, so every turn sets or clears its entry.
_local_sessions = set()
_models_cache = (None, frozenset())  # (mtime of the list, names in it)


def register(ctx):
    ctx.register_hook("pre_llm_call", _pre_llm_call)
    ctx.register_hook("pre_tool_call", _pre_tool_call)


def _models_file():
    """data/ollama/eisa-ollama.json, found from this file: the plugin sits in
    data/eisa-hermes/plugins/eisa-tools or data/eisa-hermes/profiles/<bot>/plugins/eisa-tools."""
    for parent in Path(__file__).resolve().parents:
        if parent.name == "eisa-hermes":
            return parent.parent / "ollama" / "eisa-ollama.json"
    return None


def _local_models():
    global _models_cache
    file = _models_file()
    try:
        mtime = file.stat().st_mtime
        if _models_cache[0] != mtime:
            listed = json.loads(file.read_text(encoding="utf-8")).get("models", [])
            _models_cache = (mtime, frozenset(str(m.get("name", "")) for m in listed if isinstance(m, dict)))
    except Exception:
        _models_cache = (None, frozenset())
    return _models_cache[1]


def is_local(model):
    """Whether a model name is one Eisa's Ollama serves."""
    name = str(model or "")
    if not name:
        return False
    names = _local_models()
    return name in names or _AGENT_COPY.sub("", name) in names


def _pre_llm_call(session_id=None, model=None, **_kwargs):
    """Once per turn, before the model is called."""
    try:
        if is_local(model):
            _local_sessions.add(session_id)
            return None
        _local_sessions.discard(session_id)
        return {"context": CAVEMAN}
    except Exception as e:
        _warn(str(e))
        return None


def _rewrite_timeout():
    try:
        timeout = float(os.environ.get("RTK_HERMES_TIMEOUT", DEFAULT_REWRITE_TIMEOUT))
    except ValueError:
        return DEFAULT_REWRITE_TIMEOUT
    return timeout if math.isfinite(timeout) and timeout > 0 else DEFAULT_REWRITE_TIMEOUT


def _pre_tool_call(tool_name=None, args=None, session_id=None, **_kwargs):
    """RTK's own Hermes hook (rtk-rewrite), skipped for sessions on a local model.

    The rewritten command is written into the shared payload, as RTK's plugin
    does, so other plugins' directives are left alone.
    """
    try:
        if tool_name != "terminal" or not isinstance(args, dict) or session_id in _local_sessions:
            return
        command = args.get("command")
        if not isinstance(command, str) or not command.strip() or shutil.which("rtk") is None:
            return
        result = subprocess.run(
            ["rtk", "rewrite", "--", command],
            shell=False, stdin=subprocess.DEVNULL, timeout=_rewrite_timeout(), capture_output=True, text=True,
        )
        if result.returncode not in ACCEPTED_REWRITE_RETURN_CODES:
            return
        rewritten = result.stdout.strip()
        if rewritten and rewritten != command:
            args["command"] = rewritten
    except Exception as e:
        _warn(str(e))


def _warn(message):
    print(f"eisa-tools: hermes plugin warning: {message}", file=sys.stderr)
