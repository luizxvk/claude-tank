# Tanque do Claude (claude-tank)

Monitor do contexto e dos limites de uso do Claude Code no Windows. Funciona com o Claude Code em qualquer lugar: terminal (CLI), app desktop e extensões de IDE (VS Code, Cursor, Windsurf), porque todos gravam na mesma pasta `~/.claude`. O Clawd boia num tanque que enche conforme o contexto do chat cresce: feliz com pouco contexto, de cara fechada no meio e sufocado perto do limite.

![Clawd no tanque](monitor-app/clawd.png)

## O que faz

- **Origem do chat:** uma pill mostra se o chat roda no Terminal, no App, no VS Code ou no GitHub Copilot.
- **Contexto do chat atual** em %, com tokens reais no contexto e o total gasto no chat. O chat atual é o último que mandou evento de hook (onde você está agora), não o arquivo mexido por último.
- **GitHub Copilot completo** (VS Code e CLI):
  - **Logo oficial do Copilot animada** (boia, pisca, olha pros lados, sua em alerta e treme no perigo) e paleta visual roxo/azul aplicada automaticamente nos banners, dicas e toggles quando o chat ativo é do Copilot.
  - **Tokens e janela reais** lidos diretamente de `session.usage_record` (`inputTokens` / `maxPromptTokens`) no `events.jsonl`.
  - **Créditos Copilot Business** em tempo real via `gh api /copilot_internal/user` (mostra créditos gastos, total do plano, restantes e data de renovação no lugar dos medidores do Claude).
  - **Skills, Obsidian e Graphify** detectados automaticamente nas chamadas de ferramentas do Copilot.
  - **Dicas próprias do Copilot** focadas em economizar créditos e melhorar o fluxo.
- **Limites da conta (Claude):** sessão de 5 horas e semana, com o horário em que cada um renova e cálculo de ritmo (leve, moderado ou avançado).
- **Configurações no app:**
  - **Aparência:** `Auto`, `Claro` ou `Escuro` (sincroniza também a barra de título do Windows).
  - **Avisar Claude / Copilot de contexto alto** (aos 65%, com handoff).
  - **Iniciar com o Windows** (`openAtLogin`).
  - **Fechar minimiza pra bandeja** (mantém o ícone animado perto do relógio com menu *Abrir / Sair*).
- **Avisos do Windows,** mesmo com o app fechado:
  - contexto em 65% e 80%;
  - sessão ou semana em 75%;
  - limite renovado.
- **Retomar o chat atual quando o limite renovar** (opcional, Claude Code): 1 minuto depois do reset, roda `claude --resume <chat> -p ...` em modo `auto`.
- **Ícone animado** na barra de tarefas e na bandeja do sistema, com o mesmo humor do Clawd.

## Instalar

Precisa do **Node.js** no PATH, porque os hooks rodam com `node`. Para exibir créditos do Copilot Business, precisa do [GitHub CLI (`gh`)](https://cli.github.com) autenticado.

### Instalador nativo do Windows (`.appinstaller` / MSIX via Cloudflare R2) — recomendado

1. Na 1ª vez no PC, baixe e instale o certificado público `FokusStudios.cer` em **Máquina Local → Autoridades de Certificação Raiz Confiáveis**.
2. Abra `TanqueDoClaude.appinstaller` (hospedado no Cloudflare R2) e clique em **Instalar** no Instalador de Aplicativo do Windows.
3. Atualizações futuras são baixadas automaticamente ao abrir o app.

### Portátil (`.exe`) ou local pelo código

- Portátil: baixe `TanqueDoClaude-x.y.z.exe` em [Releases](https://github.com/luizxvk/claude-tank/releases) e abra.
- Pelo código (instalação local sem `.exe` portátil):

```sh
git clone https://github.com/luizxvk/claude-tank.git
cd claude-tank
npm install
npm run install-app
```

No primeiro uso (ou via `node monitor-app/instalar.js --copiar`), os hooks são copiados pra `~/.claude/hooks` e registrados em `~/.claude/settings.json` (Claude Code) e `~/.copilot/hooks/tanque-do-claude.json` (Copilot).

## Configuração

O arquivo `~/.claude/hooks/tanque-config.json` é criado pelo app e não vai pro git.

| Chave | O que faz |
| - | - |
| `avisarClaude` | Liga o aviso pro Claude/Copilot aos 65% (padrão `true`). |
| `tema` | Aparência do app: `'sistema'`, `'claro'` ou `'escuro'` (padrão `'sistema'`). |
| `iniciarComWindows` | Abre o Tanque do Claude automaticamente ao iniciar o Windows (padrão `false`). |
| `fecharMinimiza` | Ao clicar no `X`, minimiza pra bandeja do sistema em vez de encerrar (padrão `false`). |
| `vault` | Pasta do vault do Obsidian pros handoffs (`<vault>/projetos/<projeto>/sessoes/`). Sem ela, o handoff vai pra `<projeto>/docs/handoff/`. |
| `retomar` | Liga a retomada automática do chat atual quando o limite renova (Claude Code). |
| `janela` | Força a janela de contexto do Claude (ex.: `1000000`). |
| `janelaCopilot` | Sobrescreve a janela do Copilot (padrão: lê `maxPromptTokens` real do `events.jsonl`, fallback `128000`). |

Variáveis de ambiente opcionais:

| Variável | Padrão | O que muda |
| - | - | - |
| `CLAUDE_CTX_ALERTS` | `65,80` | Limites de contexto que disparam aviso. |
| `CLAUDE_USAGE_ALERT` | `75` | % da sessão ou da semana que dispara aviso. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Pasta de dados do Claude Code, se você usa outra. |
| `CLAUDE_CTX_WINDOW` | automático | Força o tamanho da janela de contexto. No automático, o Opus 5.x e o Fable usam o ponto onde o Claude Code compacta sozinho (aprendido das compactações automáticas; 400k até a primeira), e os outros usam 200k. |

## Como funciona

- **Contexto (Claude):** vem do `usage` da última resposta no transcript da sessão (`~/.claude/projects/**.jsonl`).
- **Contexto (Copilot):** vem do último `session.usage_record` (`inputTokens` e `maxPromptTokens`) no `events.jsonl` da sessão.
- **Limites (Claude):** vêm do mesmo endpoint que o `/usage` usa, lido com o token local do Claude Code.
- **Créditos (Copilot Business):** vêm de `gh api /copilot_internal/user` (`quota_snapshots.premium_interactions`), com cache de 60 s.
- **Aviso de renovação:** tarefa agendada do Windows chamada `Claude limite renovou - <sessao|semana>`.

## Como publicar novas versões

1. Suba a `version` no `package.json` (ex.: `1.3.0` → `1.3.1`).
2. Para publicar o `.appx` assinado + `TanqueDoClaude.appinstaller` no Cloudflare R2 (auto-update):
   ```sh
   npm run publish-r2
   ```
3. Para instalar/atualizar só localmente na máquina:
   ```sh
   npm run install-app
   ```
4. Para gerar o `.exe` portátil (Releases do GitHub):
   ```sh
   npm run dist
   ```

## Desenvolvimento

```sh
npm start                  # abre o app
npm run icone              # regera clawd.ico / clawd.png a partir do desenho
npm run install-app        # compila e instala localmente em AppData\Local\Programs\TanqueDoClaude
npm run publish-r2         # compila .appx assinado, gera .appinstaller e publica no Cloudflare R2
npm run dist               # gera dist/TanqueDoClaude-<versão>.exe
node context-alert.js --test           # dispara um aviso de teste
node renovou.js sessao --seco          # mostra o que a retomada faria, sem rodar o Claude
```

Para conferir a tela sem abrir janela: `electron monitor-app/shot.js saida.png [82]`. O número opcional força um % de contexto.

O Clawd é o mascote do Claude, da Anthropic. Este é um projeto pessoal, sem vínculo com a Anthropic.
