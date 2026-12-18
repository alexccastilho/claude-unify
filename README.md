# claude-unify

**The same Claude Code on all your computers.** Plugins, MCP servers, skills, agents, settings, instructions, memory, typed history and conversations, kept equal through a cloud folder you already have: Google Drive, OneDrive, Dropbox or iCloud.

**Instalar / Install / Instalar:** [Português](#português) · [English](#english) · [Español](#español)

---

## Português

Você continua em casa a conversa que começou no trabalho. Instala um plugin em um computador e ele aparece no outro. Não existe servidor do claude-unify nem conta nova: seus dados passam só pela sua própria pasta de nuvem, e cada pessoa tem a sua configuração.

### O que é preciso

- Claude Code e [Node.js](https://nodejs.org) 22 ou mais novo.
- O aplicativo do Google Drive, OneDrive, Dropbox ou iCloud instalado, com a **mesma conta** em todos os computadores.

### Instalar

**No primeiro computador:**

1. Instale o [Node.js](https://nodejs.org) (versão LTS) e confira se o aplicativo da sua nuvem está aberto e conectado.
2. Abra o Claude Code e envie estes três comandos, um de cada vez:

```
/plugin marketplace add alexccastilho/claude-unify
```

```
/plugin install unify@claude-unify
```

```
/unify:setup
```

3. Responda às perguntas do `setup`. Ele procura a pasta de nuvem, pergunta o que você quer sincronizar, mostra uma prévia e só age depois do seu sim.
4. Feche e abra o Claude Code.

**Em cada um dos outros computadores:** entre na mesma conta de nuvem, espere ela terminar de baixar os arquivos e repita os passos acima.

Para conferir, rode `/unify:status`. Se `/unify:setup` não aparecer logo depois da instalação, feche e abra o Claude Code.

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

**On the first computer:**

1. Install [Node.js](https://nodejs.org) (LTS version) and check that your cloud app is open and signed in.
2. Open Claude Code and send these three commands, one at a time:

```
/plugin marketplace add alexccastilho/claude-unify
```

```
/plugin install unify@claude-unify
```

```
/unify:setup
```

3. Answer the questions from `setup`. It finds the cloud folder, asks what you want to sync, shows a preview and only acts after your yes.
4. Close and reopen Claude Code.

**On each of the other computers:** sign in to the same cloud account, let it finish downloading the files and repeat the steps above.

To check, run `/unify:status`. If `/unify:setup` does not show up right after installing, close and reopen Claude Code.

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

---

## Español

Sigues en casa la conversación que empezaste en el trabajo. Instalas un plugin en un ordenador y aparece en el otro. No hay servidor de claude-unify ni cuenta nueva: tus datos solo pasan por tu propia carpeta en la nube, y cada persona tiene su configuración.

### Requisitos

- Claude Code y [Node.js](https://nodejs.org) 22 o más reciente.
- La aplicación de Google Drive, OneDrive, Dropbox o iCloud instalada, con la **misma cuenta** en todos los ordenadores.

### Instalar

**En el primer ordenador:**

1. Instala [Node.js](https://nodejs.org) (versión LTS) y comprueba que la aplicación de tu nube esté abierta y conectada.
2. Abre Claude Code y envía estos tres comandos, uno por uno:

```
/plugin marketplace add alexccastilho/claude-unify
```

```
/plugin install unify@claude-unify
```

```
/unify:setup
```

3. Responde a las preguntas de `setup`. Busca la carpeta de la nube, pregunta qué quieres sincronizar, muestra una vista previa y solo actúa después de tu sí.
4. Cierra y vuelve a abrir Claude Code.

**En cada uno de los demás ordenadores:** entra en la misma cuenta de la nube, espera a que termine de descargar los archivos y repite los pasos anteriores.

Para comprobarlo, ejecuta `/unify:status`. Si `/unify:setup` no aparece justo después de instalar, cierra y vuelve a abrir Claude Code.

Claude te habla en español durante la instalación. Los avisos propios del programa salen en inglés o en portugués.

### En el día a día

No hay que hacer nada. Los cambios suelen llegar en menos de un minuto después de que la nube entrega los archivos. Los plugins, MCP y ajustes nuevos se cargan al reiniciar Claude Code.

| Comando | Para qué |
|---|---|
| `/unify:status` | ver si todo está bien y qué programas faltan aquí |
| `/unify:pause` | pausar en este ordenador (`/unify:pause resume` lo reanuda) |
| `/unify:uninstall` | desactivarlo en este ordenador, sin borrar datos |

### Qué se sincroniza

| Se sincroniza | No se sincroniza |
|---|---|
| plugins y marketplaces | el inicio de sesión de Claude Code: hazlo una vez en cada ordenador |
| servidores MCP del usuario | los inicios de sesión de MCP hechos en el navegador |
| skills, agentes, comandos, reglas, hooks y scripts de `~/.claude` | programas externos: `status` muestra los que faltan, sin instalarlos |
| `settings.json` y el `CLAUDE.md` global | los archivos de tus proyectos |
| conversaciones, memoria e historial escrito | |

Para abrir en otro ordenador una conversación de un proyecto, la carpeta del proyecto debe existir allí. Los proyectos en la carpeta del usuario o en la nube se reconocen aunque las rutas sean diferentes. Para los demás, usa `--root nombre=carpeta` en el setup, con el mismo nombre en todos.

### Límites que debes conocer

- **Quien abra tu cuenta en la nube puede leer todo esto.** Las conversaciones y, por defecto, las contraseñas de MCP son legibles en la carpeta `ClaudeUnify`. Quien pueda modificar esa carpeta también puede hacer que se ejecuten comandos en tus ordenadores, porque los hooks y los MCP son comandos. **Nunca compartas esa carpeta** y activa la verificación en dos pasos en la cuenta.
- `--no-secrets`, en el primer ordenador, deja `env` y `headers` de los MCP y `settings.env` fuera de la nube. Las contraseñas escritas directamente en el comando o en la dirección de un MCP sí se envían.
- `--password`, en el primer ordenador y en una terminal tuya, protege el contenido con una contraseña adicional. Usa `--password` también en los demás: así el setup rechaza la carpeta si alguien quitó la protección. Si pierdes la contraseña, la copia de la nube no se puede leer.
- **Una conversación, en un solo lugar a la vez.** Si continúas la misma conversación en dos ordenadores al mismo tiempo, se queda la más larga y la otra va a `~/.claude-unify/backups`.
- Claude Code borra las conversaciones de más de 30 días. Para conservarlas más tiempo, usa `--keep-days 365` en el setup.
- Borrar una conversación o memoria en un ordenador la borra en los demás, con una copia en `~/.claude-unify/backups` durante 30 días. Si la conversación borrada es la más antigua de todas, vuelve, porque el programa no la distingue de la limpieza por antigüedad de Claude Code. El historial escrito solo suma líneas: borrar una en un ordenador no la borra en los demás.
- Las skills y carpetas de más de 64 MB quedan fuera, con un aviso. Los enlaces que apuntan fuera de la skill no se envían.
- Claude Code en el navegador (claude.ai/code) no usa esta carpeta.

Antes de cambiar o borrar algo, el programa guarda una copia en `~/.claude-unify/backups`. Las copias se conservan 30 días. Si 5 o más elementos, y más de la mitad del total, desaparecen de un ordenador a la vez (o todo, a partir de 3), se detiene y pide confirmación antes de transmitir el borrado.

---

## Development

No dependencies. `npm test` runs everything on fake machines in a temporary folder and never touches your `~/.claude`. `node bin/unify.mjs help` lists all the options.

## License

[MIT](LICENSE). Not affiliated with Anthropic.
