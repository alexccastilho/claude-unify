---
description: Pause or resume syncing on this computer / Pausar ou retomar a sincronização
argument-hint: "[resume]"
allowed-tools: Bash(node:*)
---

Argument: "$ARGUMENTS". If the user wants to resume, run `node "${CLAUDE_PLUGIN_ROOT}/bin/unify.mjs" resume`. Otherwise run the same program with `pause` and say that `/unify:pause resume` turns it back on. Answer in the user's language.
