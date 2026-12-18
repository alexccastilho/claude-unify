# Security / Segurança / Seguridad

## English

- Trust boundary: the `ClaudeUnify` folder in your cloud. Anyone who can write to it can change hooks and MCP servers, which run commands on your computers. Do not share it.
- Without `--password`, the content is only as private as your cloud account. With it, content is encrypted with AES-256-GCM and a key derived with scrypt. File sizes, dates and machine names stay visible. The derived key is kept in `~/.claude-unify/config.json`, readable by your user.
- Names and paths that come from the cloud are validated and never write outside the Claude Code folders. The exception is a skill or file that you linked yourself: it is updated where the link points, with a backup.
- MCP servers are added with the `claude` command, so for a moment their passwords are visible to other programs on that computer that can list running commands.
- The program has no dependencies, contacts no server of its own and sends no telemetry. Claude Code itself downloads the plugins and marketplaces.

Report a vulnerability privately through **Security > Report a vulnerability** on GitHub. Do not open a public issue, and never attach files from your `ClaudeUnify` or `~/.claude` folders.

## Português

- Limite de confiança: a pasta `ClaudeUnify` na sua nuvem. Quem puder escrever nela pode mudar hooks e servidores MCP, que rodam comandos nos seus computadores. Não a compartilhe.
- Sem `--password`, o conteúdo é tão privado quanto a sua conta de nuvem. Com ela, o conteúdo é cifrado com AES-256-GCM e chave derivada com scrypt. Tamanhos, datas e nomes de máquina continuam visíveis. A chave derivada fica em `~/.claude-unify/config.json`, legível pelo seu usuário.
- Nomes e caminhos que vêm da nuvem são validados e nunca escrevem fora das pastas do Claude Code. A exceção é uma skill ou arquivo que você mesmo ligou por atalho: é atualizado no lugar real, com backup.
- Os servidores MCP são adicionados pelo comando `claude`. Por um instante, as senhas deles ficam visíveis a outros programas daquele computador que possam listar comandos em execução.
- O programa não tem dependências, não fala com servidor próprio e não envia telemetria. Quem baixa os plugins e marketplaces é o próprio Claude Code.

Avise sobre uma falha de forma privada em **Security > Report a vulnerability** no GitHub. Não abra um aviso público e nunca anexe arquivos das pastas `ClaudeUnify` ou `~/.claude`.

## Español

- Límite de confianza: la carpeta `ClaudeUnify` de tu nube. Quien pueda escribir en ella puede cambiar hooks y servidores MCP, que ejecutan comandos en tus ordenadores. No la compartas.
- Sin `--password`, el contenido es tan privado como tu cuenta en la nube. Con ella, se cifra con AES-256-GCM y una clave derivada con scrypt. Los tamaños, las fechas y los nombres de las máquinas siguen visibles. La clave derivada se guarda en `~/.claude-unify/config.json`, legible por tu usuario.
- Los nombres y rutas que vienen de la nube se validan y nunca escriben fuera de las carpetas de Claude Code. La excepción es una skill o archivo que tú mismo enlazaste: se actualiza en su lugar real, con copia de seguridad.
- Los servidores MCP se añaden con el comando `claude`. Por un instante, sus contraseñas son visibles para otros programas de ese ordenador que puedan listar los comandos en ejecución.
- El programa no tiene dependencias, no contacta con ningún servidor propio y no envía telemetría. Es Claude Code quien descarga los plugins y marketplaces.

Informa de una vulnerabilidad de forma privada en **Security > Report a vulnerability** en GitHub. No abras un aviso público y nunca adjuntes archivos de las carpetas `ClaudeUnify` o `~/.claude`.
