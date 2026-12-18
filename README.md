# claude-unify

**The same Claude Code on all your computers.** Plugins, MCP servers, skills, agents, settings, instructions, memory, typed history and conversations, kept equal through a cloud folder you already have: Google Drive, OneDrive, Dropbox or iCloud.

[Português](#português) · [English](#english)

---

## Português

Você continua em casa a conversa que começou no trabalho. Instala um plugin em um computador e ele aparece no outro. Não existe servidor do claude-unify nem conta nova: seus dados passam só pela sua própria pasta de nuvem, e cada pessoa tem a sua configuração.

### O que é preciso

- Claude Code e [Node.js](https://nodejs.org) 22 ou mais novo.
- O aplicativo do Google Drive, OneDrive, Dropbox ou iCloud instalado, com a **mesma conta** em todos os computadores.

### Instalar

Dentro do Claude Code, em cada computador:

```
/plugin marketplace add OWNER/claude-unify
/plugin install unify@claude-unify
/unify:setup
```

O `setup` procura a pasta de nuvem, pergunta o que você quer sincronizar, mostra uma prévia e só age depois do seu sim. No segundo computador, espere a nuvem terminar de baixar antes de rodar.

### No dia a dia

Não há nada a fazer. As mudanças costumam chegar em menos de um minuto depois que a nuvem entrega os arquivos. Plugins, MCP e configurações novos valem ao reiniciar o Claude Code.

| Comando | Para quê |
|---|---|
| `/unify:status` | ver se está tudo certo e quais programas faltam aqui |
| `/unify:pause` | pausar neste computador (`/unify:pause resume` retoma) |
| `/unify:uninstall` | desligar neste computador, sem apagar dados |

### O que vai e o que não vai

| Vai | Não vai |
|---|---|
| plugins e marketplaces | o login do Claude Code: entre uma vez em cada computador |
| servidores MCP do usuário | o login de MCP feito pelo navegador |
| skills, agentes, comandos, regras, hooks e scripts de `~/.claude` | programas externos: o `status` lista os que faltam, sem instalar |
| `settings.json` e o `CLAUDE.md` global | os arquivos dos seus projetos |
| conversas, memória e histórico digitado | |

Para abrir em outro computador uma conversa de um projeto, a pasta do projeto precisa existir lá. Projetos na pasta do usuário ou na nuvem são reconhecidos mesmo com caminhos diferentes. Para os demais, use `--root nome=pasta` no setup, com o mesmo nome em todos.

### Limites que você precisa conhecer

- **Quem abre a sua conta de nuvem lê tudo isso.** Conversas e, por padrão, senhas de MCP ficam legíveis na pasta `ClaudeUnify`. Quem puder alterar essa pasta também pode fazer comandos rodarem nos seus computadores, porque hooks e MCP são comandos. **Nunca compartilhe essa pasta** e use verificação em duas etapas na conta.
- `--no-secrets`, no primeiro computador, deixa `env` e `headers` dos MCP e o `settings.env` fora da nuvem. Senhas escritas direto no comando ou no endereço de um MCP continuam indo.
- `--password`, no primeiro computador e em um terminal seu, protege o conteúdo com uma senha extra. Use `--password` também nos outros: assim o setup recusa a pasta se alguém tiver tirado a proteção. Se você perder a senha, a cópia da nuvem não pode ser lida.
- **Uma conversa por vez em um lugar.** Se a mesma conversa for continuada em dois computadores ao mesmo tempo, fica a mais longa e a outra vai para `~/.claude-unify/backups`.
- O Claude Code apaga conversas com mais de 30 dias. Para guardar mais, use `--keep-days 365` no setup.
- Apagar uma conversa ou memória em um computador apaga nos outros, com cópia em `~/.claude-unify/backups` por 30 dias. Se a conversa apagada for a mais antiga de todas, ela volta, porque o programa não a distingue da limpeza por idade do Claude Code. O histórico digitado só soma linhas: apagar uma em um computador não apaga nos outros.
- Skills e pastas com mais de 64 MB ficam de fora, com aviso. Atalhos que apontam para fora da skill não são enviados.
- O Claude Code dentro do navegador (claude.ai/code) não usa esta pasta.

Antes de mudar ou apagar algo, o programa guarda uma cópia em `~/.claude-unify/backups`. As cópias ficam por 30 dias. Se 5 ou mais itens, e mais da metade do total, sumirem de um computador de uma vez (ou tudo, a partir de 3), ele para e pede confirmação antes de repassar a remoção.

---

## English

Continue at home the conversation you started at work. Install a plugin on one computer and it shows up on the other. There is no claude-unify server and no new account: your data only goes through your own cloud folder, and each person keeps their own configuration.

### Requirements

- Claude Code and [Node.js](https://nodejs.org) 22 or newer.
- The Google Drive, OneDrive, Dropbox or iCloud app, signed in to the **same account** on every computer.

### Install

Inside Claude Code, on each computer:

```
/plugin marketplace add OWNER/claude-unify
/plugin install unify@claude-unify
/unify:setup
```

`setup` finds the cloud folder, asks what you want to sync, shows a preview and only acts after your yes. On the second computer, let the cloud app finish downloading first.

### Day to day

Nothing to do. Changes usually arrive in less than a minute after the cloud delivers the files. New plugins, MCP servers and settings load when Claude Code restarts.

| Command | What for |
|---|---|
| `/unify:status` | see whether all is fine and which programs are missing here |
| `/unify:pause` | pause on this computer (`/unify:pause resume` turns it back on) |
| `/unify:uninstall` | turn it off on this computer, keeping the data |

### What is synced

| Synced | Not synced |
|---|---|
| plugins and marketplaces | the Claude Code sign-in: do it once per computer |
| user MCP servers | MCP sign-ins made in the browser |
| skills, agents, commands, rules, hooks and scripts in `~/.claude` | external programs: `status` lists the missing ones, without installing |
| `settings.json` and the global `CLAUDE.md` | the files of your projects |
| conversations, memory and typed history | |

To open a project's conversation on another computer, the project folder must exist there. Projects in the home folder or in the cloud folder are recognized even under different paths. For the others, use `--root name=folder` in setup, with the same name everywhere.

### Limits you should know

- **Whoever opens your cloud account can read all of this.** Conversations and, by default, MCP passwords are readable in the `ClaudeUnify` folder. Whoever can change that folder can also make commands run on your computers, because hooks and MCP servers are commands. **Never share that folder**, and turn on two-step verification for the account.
- `--no-secrets`, on the first computer, keeps MCP `env` and `headers` and `settings.env` out of the cloud. Passwords written directly in an MCP command or address still go.
- `--password`, on the first computer and in a terminal of your own, protects the content with an extra password. Use `--password` on the others too: setup then refuses the folder if someone removed the protection. If you lose the password, the cloud copy cannot be read.
- **One conversation, one place at a time.** If the same conversation is continued on two computers at once, the longer one stays and the other goes to `~/.claude-unify/backups`.
- Claude Code deletes conversations older than 30 days. To keep them longer, use `--keep-days 365` in setup.
- Deleting a conversation or a memory on one computer deletes it on the others, with a copy in `~/.claude-unify/backups` for 30 days. If the deleted conversation is the oldest of all, it comes back, because the program cannot tell it from Claude Code's own cleaning by age. Typed history only adds lines: deleting one on a computer does not delete it on the others.
- Skills and folders over 64 MB stay out, with a notice. Links that point outside the skill are not sent.
- Claude Code in the browser (claude.ai/code) does not use this folder.

Before changing or deleting anything, the program keeps a copy in `~/.claude-unify/backups`. Copies are kept for 30 days. If 5 or more items, and more than half of the total, disappear from a computer at once (or everything, from 3 up), it stops and asks for confirmation before passing the removal on.

### Development

No dependencies. `npm test` runs everything on fake machines in a temporary folder and never touches your `~/.claude`. `node bin/unify.mjs help` lists all the options.

## License

[MIT](LICENSE). Not affiliated with Anthropic.
