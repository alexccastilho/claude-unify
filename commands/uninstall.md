---
description: Turn syncing off on this computer / Desligar a sincronização neste computador
allowed-tools: Bash(node:*)
---

Explain that this stops syncing on this computer only, and deletes neither local data nor the cloud folder. After a clear yes, run `node "${CLAUDE_PLUGIN_ROOT}/bin/unify.mjs" uninstall`. Then tell the user to remove the plugin with `/plugin`. If they also want to erase the cloud copy, they delete the `ClaudeUnify` folder themselves, after turning off every computer. Answer in the user's language.
