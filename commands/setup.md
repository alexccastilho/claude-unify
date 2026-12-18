---
description: Set up syncing on this computer / Configurar a sincronização neste computador
allowed-tools: Bash(node:*)
---

Set up claude-unify. Talk to the user in their language, in plain words: they may not be a programmer. The program is `node "${CLAUDE_PLUGIN_ROOT}/bin/unify.mjs"`, written as `unify` below. Add `--lang pt` for a Portuguese speaker, `--lang en` otherwise.

1. Run `unify detect`. If Node.js is missing, ask the user to install version 22 or newer from https://nodejs.org and stop. Ask which folder to use. Suggest the one marked as already used, if any. Recommend a personal cloud account, and a folder that is not shared with anyone.
2. Ask whether this is the first computer. Only then use `--first`. On the others, the cloud folder must already contain `ClaudeUnify`. If it does not, the cloud app is still downloading or the account is a different one: do not use `--first` to get around it.
3. On the first computer, explain that MCP passwords and `settings.env` are synced by default, readable by whoever can open that cloud account, and offer `--no-secrets`. Mention that an extra password exists (`--password`), and that the user must then run the setup in their own terminal. Never ask for the password in this conversation.
4. Ask whether anything should stay out (`--without plugins,mcp,settings,files,sessions`) and whether their projects live outside the home folder and the cloud folder (`--root name=folder`, with the same name on every computer).
5. Run `unify setup --folder "<folder>" <options> --preview` and summarize what would change, especially what would be replaced on this computer. The preview changes nothing. It also says how many days Claude Code keeps conversations. If the user wants older ones kept, offer `--keep-days 365`.
6. Ask for a clear yes. Then run the same command without `--preview`.
7. Report the result, the programs that are missing here and how to install them. Never install them without asking. Tell the user to restart Claude Code, and that sign-ins (Claude Code and MCP servers that use a browser) are done once on each computer.
