// Primeiro uso do .exe: copia os hooks pra ~/.claude/hooks e registra no ~/.claude/settings.json
// (Claude Code) e em ~/.copilot/hooks/tanque-do-claude.json (GitHub Copilot no VS Code e no CLI).
// Rodando do codigo: `node monitor-app/instalar.js` so registra os hooks (Claude + Copilot).

const fs = require('fs');
const os = require('os');
const path = require('path');

const ARQUIVOS = ['context-alert.js', 'clawd.js', 'toast.ps1', 'renovou.js', 'renovou.ps1'];
const EVENTOS = ['Stop', 'PostToolUse', 'UserPromptSubmit'];
// nomes em PascalCase: o Copilot manda os campos no formato do Claude (session_id, transcript_path)
const EVENTOS_COPILOT = ['Stop', 'PostToolUse', 'UserPromptSubmit', 'PreCompact'];

function registrarCopilot(destino) {
  const copilotHome = process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot');
  const pasta = path.join(copilotHome, 'hooks');
  fs.mkdirSync(pasta, { recursive: true });
  const script = path.join(destino, 'context-alert.js').replace(/\\/g, '/');
  const hooks = {};
  for (const ev of EVENTOS_COPILOT) {
    hooks[ev] = [{ type: 'command', command: `node "${script}" --copilot --evento=${ev}`, timeoutSec: 10 }];
  }
  const arq = path.join(pasta, 'tanque-do-claude.json');
  const novo = JSON.stringify({ version: 1, hooks }, null, 2);
  let antigo = '';
  try { antigo = fs.readFileSync(arq, 'utf8'); } catch {}
  if (antigo !== novo) fs.writeFileSync(arq, novo);

  // Espelha ~/.claude/skills em ~/.copilot/skills (junction) para o Copilot carregar as skills do Claude
  try {
    const claudeSkills = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'skills');
    const copilotSkills = path.join(copilotHome, 'skills');
    if (fs.existsSync(claudeSkills) && !fs.existsSync(copilotSkills)) {
      fs.symlinkSync(claudeSkills, copilotSkills, 'junction');
    }
  } catch {}

  return antigo !== novo;
}

function instalar(origem, { copiar = true } = {}) {
  const claude = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const destino = path.join(claude, 'hooks');
  fs.mkdirSync(destino, { recursive: true });
  if (copiar) for (const f of ARQUIVOS) fs.writeFileSync(path.join(destino, f), fs.readFileSync(path.join(origem, f)));

  const arqSettings = path.join(claude, 'settings.json');
  let s = {};
  try { s = JSON.parse(fs.readFileSync(arqSettings, 'utf8')); } catch {}
  const comando = `node "${path.join(destino, 'context-alert.js').replace(/\\/g, '/')}"`;
  s.hooks = s.hooks || {};
  let mudou = false;
  for (const ev of EVENTOS) {
    s.hooks[ev] = s.hooks[ev] || [];
    const ja = s.hooks[ev].some(g => (g.hooks || []).some(h => String(h.command || '').includes('context-alert.js')));
    if (!ja) { s.hooks[ev].push({ hooks: [{ type: 'command', command: comando, timeout: 10 }] }); mudou = true; }
  }
  if (mudou) fs.writeFileSync(arqSettings, JSON.stringify(s, null, 2));
  let copilot = false;
  try { copilot = registrarCopilot(destino); } catch {}
  return { destino, registrouHooks: mudou, registrouCopilot: copilot };
}

module.exports = { instalar };

if (require.main === module) console.log(instalar(path.join(__dirname, '..'), { copiar: process.argv.includes('--copiar') }));
