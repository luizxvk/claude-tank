#!/usr/bin/env node
// Monitor de contexto do Claude Code: roda como hook (Stop / PostToolUse / UserPromptSubmit).
// - toast do Windows aos 65% e 80% de contexto, uma vez por limite em cada sessao
// - aos 65% manda uma instrucao pro Claude: parar, escrever handoff no Obsidian, seguir em chat novo
// - toast aos 75% do limite da sessao de 5 h / semana, e agenda outro pra quando o limite renovar
//
// Teste manual:  node context-alert.js --test
// Ver o %:       node context-alert.js --status <caminho-do-transcript.jsonl>

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const LIMITES = (process.env.CLAUDE_CTX_ALERTS || '65,80').split(',').map(Number).filter(Boolean);
const JANELA_FIXA = Number(process.env.CLAUDE_CTX_WINDOW) || 0; // 0 = automatico
// pasta de dados do Claude Code: a mesma pro CLI, app desktop e extensoes de IDE
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const ESTADO_DIR = path.join(os.tmpdir(), 'claude-context-alert');
// os hooks moram em ~/.claude/hooks; dentro do .exe (app.asar) ou MSIX (WindowsApps) aponta pra la' tambem
const BASE = /app\.asar|WindowsApps/i.test(__dirname) ? path.join(os.homedir(), '.claude', 'hooks') : __dirname;
const CONFIG = path.join(BASE, 'tanque-config.json');
const TOAST_PS1 = path.join(BASE, 'toast.ps1');

function lerConfig() {
  try {
    return {
      avisarClaude: true,
      tema: 'sistema',
      iniciarComWindows: false,
      fecharMinimiza: false,
      janela: 0,
      ...JSON.parse(fs.readFileSync(CONFIG, 'utf8')),
    };
  } catch {
    return { avisarClaude: true, tema: 'sistema', iniciarComWindows: false, fecharMinimiza: false, janela: 0 };
  }
}
function salvarConfig(c) {
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(c, null, 2));
}

function parseJanela(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 50000) return Math.round(v);
  if (typeof v !== 'string') return 0;
  const s = v.trim().toLowerCase();
  if (!s) return 0;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*([km])?$/);
  if (!m) return 0;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const mult = m[2] === 'm' ? 1000000 : m[2] === 'k' ? 1000 : 1;
  const res = Math.round(n * mult);
  return res >= 50000 ? res : 0;
}

function janelaDoSufixoModelo(modelo) {
  if (!modelo) return 0;
  const m = String(modelo).match(/\[(\d+(?:\.\d+)?[km])\]/i);
  return m ? parseJanela(m[1]) : 0;
}

function janelaDoClaudeSettings(cwd) {
  const candidatos = [];
  if (cwd) {
    candidatos.push(path.join(cwd, '.claude', 'settings.local.json'));
    candidatos.push(path.join(cwd, '.claude', 'settings.json'));
  }
  candidatos.push(path.join(CLAUDE_DIR, 'settings.local.json'));
  candidatos.push(path.join(CLAUDE_DIR, 'settings.json'));

  for (const arq of candidatos) {
    let j;
    try { j = JSON.parse(fs.readFileSync(arq, 'utf8')); } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    const env = (j.env && typeof j.env === 'object') ? j.env : {};
    for (const v of [
      env.CLAUDE_CTX_WINDOW,
      env.CLAUDE_CODE_MAX_CONTEXT,
      env.ANTHROPIC_MAX_CONTEXT,
      env.CLAUDE_CONTEXT_WINDOW,
      j.contextWindow,
      j.maxContextTokens,
      j.contextLimit,
    ]) {
      const p = parseJanela(v);
      if (p) return p;
    }
    for (const m of [env.ANTHROPIC_MODEL, j.model]) {
      const p = janelaDoSufixoModelo(m);
      if (p) return p;
    }
  }
  return 0;
}

function usoDoTranscript(arquivo) {
  // le so o fim do arquivo: a ultima resposta da conversa principal tem o tamanho atual do contexto
  const fd = fs.openSync(arquivo, 'r');
  const tam = fs.fstatSync(fd).size;
  const ler = Math.min(tam, 2 * 1024 * 1024);
  const buf = Buffer.alloc(ler);
  fs.readSync(fd, buf, 0, ler, tam - ler);
  fs.closeSync(fd);

  const texto = buf.toString('utf8');
  const linhas = texto.split('\n');
  // ultima atividade de verdade (o mtime do arquivo nao serve: varios transcripts ganham o mesmo mtime)
  let ultimo = 0;
  for (let i = linhas.length - 1; i >= 0 && !ultimo; i--) {
    const m = linhas[i].match(/"timestamp":"([^"]+)"/);
    if (m) ultimo = Date.parse(m[1]) || 0;
  }
  const ep = texto.match(/"entrypoint":"([^"]+)"/);
  const entrypoint = ep ? ep[1] : '';
  const cwdMatch = texto.match(/"cwd":"((?:[^"\\]|\\.)+)"/);
  let cwd = '';
  if (cwdMatch) { try { cwd = JSON.parse(`"${cwdMatch[1]}"`); } catch {} }
  // compactacao automatica no trecho lido: ensina o tamanho real da janela
  for (const m of texto.matchAll(/"trigger":"auto","preTokens":(\d+)/g)) aprenderJanela(Number(m[1]));

  for (let i = linhas.length - 1; i >= 0; i--) {
    const l = linhas[i];
    if (!l.includes('"usage"') || !l.includes('"assistant"')) continue;
    let j;
    try { j = JSON.parse(l); } catch { continue; }
    if (j.type !== 'assistant' || j.isSidechain || !j.message || !j.message.usage) continue;
    const u = j.message.usage;
    const tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    if (!tokens) continue;
    const modelo = String(j.message.model || '');
    const janela = janelaDe(modelo, tokens, cwd);
    return { tokens, janela, pct: (tokens / janela) * 100, modelo, ultimo, entrypoint };
  }
  if (texto.includes('"type":"user"')) {
    return { tokens: 0, janela: janelaDe('', 0, cwd), pct: 0, modelo: '', ultimo: ultimo || fs.statSync(arquivo).mtimeMs, entrypoint };
  }
  return null;
}

// Janela util: respeita janela personalizada antes de qualquer heuristica.
// Ordem: CLAUDE_CTX_WINDOW > "janela" no tanque-config > sufixo explicito no modelo (ex: [1m]) >
// settings.json/settings.local.json do Claude Code > aprendido das compactacoes automaticas >
// 400k (Opus 5.x/Fable) / 200k (resto).
const ARQ_JANELA = path.join(ESTADO_DIR, 'janela.json');
function aprenderJanela(preTokens) {
  if (!(preTokens > 100000)) return;
  let j = {};
  try { j = JSON.parse(fs.readFileSync(ARQ_JANELA, 'utf8')); } catch {}
  if ((j.maxAuto || 0) >= preTokens) return;
  try { fs.mkdirSync(ESTADO_DIR, { recursive: true }); fs.writeFileSync(ARQ_JANELA, JSON.stringify({ maxAuto: preTokens })); } catch {}
}
function janelaDe(modelo, tokens, cwd = '') {
  if (JANELA_FIXA) return JANELA_FIXA;
  const cfg = parseJanela(lerConfig().janela);
  if (cfg) return cfg;
  const doModelo = janelaDoSufixoModelo(modelo);
  if (doModelo) return doModelo;
  const doSettings = janelaDoClaudeSettings(cwd);
  if (doSettings) return doSettings;
  let aprendida = 0;
  try { aprendida = JSON.parse(fs.readFileSync(ARQ_JANELA, 'utf8')).maxAuto || 0; } catch {}
  const grande = /opus-5|fable/i.test(modelo);
  let janela = !grande ? 200000 : aprendida ? Math.ceil(aprendida / 0.95 / 10000) * 10000 : 400000;
  if (tokens > janela) janela = 1000000; // passou da janela sem compactar: e' a de 1M mesmo
  return janela;
}

// Limites de uso da conta (sessao de 5 h e semana), lidos do mesmo endpoint do /usage.
// Cache de 60 s para nao bater na API a cada ferramenta.
const LIMITE_USO = Number(process.env.CLAUDE_USAGE_ALERT) || 75;
const CACHE_USO = path.join(ESTADO_DIR, 'uso.json');

async function usoDaConta(maxIdadeMs = 60000) {
  let cache = null;
  try {
    cache = JSON.parse(fs.readFileSync(CACHE_USO, 'utf8'));
    if (Date.now() - cache.em < maxIdadeMs) return cache.dados;
  } catch {}
  let j;
  try {
    const cred = JSON.parse(fs.readFileSync(path.join(CLAUDE_DIR, '.credentials.json'), 'utf8'));
    const r = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: { Authorization: 'Bearer ' + cred.claudeAiOauth.accessToken, 'anthropic-beta': 'oauth-2025-04-20' },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error('uso ' + r.status);
    j = await r.json();
  } catch (e) {
    // API recusou (429 etc.): fica com o ultimo valor bom em vez de sumir da tela
    if (cache) return cache.dados;
    throw e;
  }
  const dados = {
    sessao: j.five_hour && { pct: j.five_hour.utilization, renova: j.five_hour.resets_at },
    semana: j.seven_day && { pct: j.seven_day.utilization, renova: j.seven_day.resets_at },
  };
  fs.mkdirSync(ESTADO_DIR, { recursive: true });
  fs.writeFileSync(CACHE_USO, JSON.stringify({ em: Date.now(), dados }));
  return dados;
}

const NOMES = { sessao: 'sessão de 5 horas', semana: 'semana' };

async function avisarLimites() {
  const uso = await usoDaConta();
  const arq = path.join(ESTADO_DIR, 'uso-avisado.json');
  let avisado = {};
  try { avisado = JSON.parse(fs.readFileSync(arq, 'utf8')); } catch {}
  for (const k of ['sessao', 'semana']) {
    const u = uso[k];
    // o resets_at oscila (23:50:00 / 23:49:59.9) a cada chamada: arredonda para 10 min
    if (!u || !u.renova) continue;
    const renovaMs = Date.parse(u.renova);
    if (Number.isNaN(renovaMs)) continue;
    const janela = Math.round(renovaMs / 600000);
    if (u.pct < LIMITE_USO || avisado[k] === janela) continue;
    const d = new Date(Math.round(renovaMs / 60000) * 60000);
    const hora = `${String(d.getHours()).padStart(2, '0')}h${String(d.getMinutes()).padStart(2, '0')}`;
    const dia = d.toDateString() === new Date().toDateString() ? '' : d.toLocaleDateString('pt-BR', { weekday: 'long' }) + ' ';
    toast(`Claude: ${Math.round(u.pct)}% do limite da ${NOMES[k]}`, `Vai com calma. Renova ${dia}às ${hora}.`);
    agendarRenovacao(k, u.renova);
    avisado[k] = janela; // um aviso por janela de limite
  }
  fs.writeFileSync(arq, JSON.stringify(avisado));
}

// Tarefa agendada do Windows 1 min depois do reset, mesmo com tudo fechado: roda o renovou.js
// (aviso "limite renovou" e, se autorizado no app, retoma o chat atual).
function agendarRenovacao(k, renovaIso) {
  const ms = Date.parse(renovaIso);
  if (Number.isNaN(ms)) return;
  const quando = new Date(ms + 60000);
  const q = s => s.replace(/'/g, "''");
  const ps = `
$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${q(path.join(BASE, 'renovou.ps1'))}" -K ${k}'
$t = New-ScheduledTaskTrigger -Once -At ([datetime]::Parse('${quando.toISOString()}').ToLocalTime())
$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName 'Claude limite renovou - ${k}' -Action $a -Trigger $t -Settings $s -Force | Out-Null
`;
  // sincrono: solto em segundo plano o Register-ScheduledTask morria junto com o hook (roda 1x por janela)
  const enc = Buffer.from(ps, 'utf16le').toString('base64');
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], { windowsHide: true, timeout: 8000 });
}

function toast(titulo, texto) {
  if (process.env.TANQUE_SEM_TOAST) return; // testes
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
    '-File', TOAST_PS1, '-Titulo', titulo, '-Texto', texto], {
    detached: true, stdio: 'ignore', windowsHide: true,
  }).unref();
}

function instrucaoHandoff(r, cwd) {
  const hoje = new Date().toISOString().slice(0, 10);
  // vault do Obsidian vem do tanque-config.json ("vault"); sem vault, o handoff fica no projeto
  const vault = lerConfig().vault;
  const onde = vault
    ? [`2. Escreva o handoff no Obsidian: ${vault}/projetos/<projeto>/sessoes/${hoje}-handoff-<tema>.md`,
       '   (projeto = pasta do vault pelo que foi trabalhado; sem projeto claro use projetos/geral/sessoes/).']
    : [`2. Escreva o handoff em ${cwd || '<pasta do projeto>'}/docs/handoff/${hoje}-<tema>.md.`];
  return [
    `[Tanque do Claude] O contexto deste chat chegou a ${r.pct.toFixed(0)}% (${Math.round(r.tokens / 1000)}k de ${r.janela / 1000}k tokens).`,
    'Regra do usuario: aos 65% este chat PARA e o trabalho continua num chat novo.',
    'Agora, antes de qualquer outra coisa:',
    '1. Termine so o passo atomico em andamento (nao comece nada novo; nao deixe arquivo pela metade).',
    ...onde,
    '   Conteudo: o que foi feito, arquivos tocados, o que esta pela metade, pendencias em ordem de prioridade,',
    '   decisoes e regras novas do usuario, e o primeiro passo exato do proximo chat.',
    '3. Atualize as pendencias do projeto e a memoria (MEMORY.md) apontando pro handoff.',
    '4. Diga ao usuario, curto: "Contexto em X%. Handoff em <caminho>. Abra um chat novo e peca pra ler esse handoff."',
    `(cwd: ${cwd || '?'})`,
  ].join('\n');
}

function main(entrada) {
  const arg = process.argv[2];
  if (arg === '--test') {
    toast('Claude Code: contexto em 65%', 'Teste do monitor. Hora de fechar este chat e abrir um novo.');
    return null;
  }
  if (arg === '--status') {
    const r = usoDoTranscript(process.argv[3]);
    console.log(r ? `${r.pct.toFixed(1)}% (${r.tokens} / ${r.janela}) ${r.modelo}` : 'sem dados');
    return null;
  }

  let dados = {};
  try { dados = JSON.parse(entrada || '{}'); } catch { return null; }
  // Claude Code manda snake_case; os hooks do Copilot (VS Code / CLI) mandam camelCase
  const copilot = ehCopilot();
  const ev = dados.hook_event_name || dados.hookEventName || EVENTO_ARG;
  let transcript = dados.transcript_path || dados.transcriptPath;
  // o PostToolUse do Copilot nao manda o transcript: usa o ultimo visto nessa sessao
  if (!transcript && copilot) transcript = (lerCopilot()[dados.session_id || dados.sessionId] || {}).transcript;
  if (!transcript || !fs.existsSync(transcript)) return null;
  if (copilot && /^(PreCompact|preCompact)$/.test(ev || '')) marcarCompactacao(transcript);

  const sessao = dados.session_id || dados.sessionId || path.basename(transcript).replace(/\.jsonl?$/, '');
  const r = copilot ? usoDoCopilot(transcript) : usoDoTranscript(transcript);
  // execucao automatica (claude -p / SDK) nao e' o chat que o usuario esta olhando
  if (!/^sdk/.test((r && r.entrypoint) || '')) {
    marcarAtual({ origem: copilot ? 'copilot' : 'claude', sessionId: sessao, transcript, cwd: dados.cwd || '', evento: ev });
  }
  if (!r) return null;

  const estadoArq = path.join(ESTADO_DIR, sessao + '.json');
  let estado = { avisados: [], handoff: false, parou: false };
  try {
    const e = JSON.parse(fs.readFileSync(estadoArq, 'utf8'));
    estado = Array.isArray(e) ? { avisados: e, handoff: false } : { ...estado, ...e };
  } catch {}

  // depois de um /compact o % cai: libera os avisos acima do valor atual
  estado.avisados = estado.avisados.filter(l => l <= r.pct);
  if (r.pct < LIMITES[0]) { estado.handoff = false; estado.parou = false; }

  const novo = LIMITES.filter(l => r.pct >= l && !estado.avisados.includes(l)).pop();
  if (novo !== undefined) {
    const projeto = path.basename(dados.cwd || '');
    toast(
      `${copilot ? 'Copilot' : 'Claude Code'}: contexto em ${Math.round(r.pct)}%`,
      `${projeto ? projeto + ' - ' : ''}${Math.round(r.tokens / 1000)}k de ${r.janela / 1000}k tokens. Feche este chat e comece um novo.`
    );
    estado.avisados.push(...LIMITES.filter(l => r.pct >= l && !estado.avisados.includes(l)));
  }

  // instrucao pra IA depois de passar dos 65%: aviso no primeiro evento (contexto extra) e,
  // no fim da resposta, um Stop bloqueado: ela nao encerra sem fazer o handoff.
  let saida = null;
  if (r.pct >= LIMITES[0] && lerConfig().avisarClaude) {
    const texto = instrucaoHandoff(r, dados.cwd);
    const parado = dados.stop_hook_active || dados.stopHookActive;
    if (/^(Stop|agentStop)$/.test(ev || '')) {
      if (!estado.parou && !parado) {
        saida = { decision: 'block', reason: texto };
        // Copilot: o harness novo le no topo; o antigo (Local) le dentro do hookSpecificOutput
        if (copilot) saida.hookSpecificOutput = { hookEventName: 'Stop', decision: 'block', reason: texto };
        estado.parou = true; estado.handoff = true;
      }
    } else if (!estado.handoff && /^(PostToolUse|UserPromptSubmit|postToolUse|userPromptSubmitted)$/.test(ev || '')) {
      saida = { hookSpecificOutput: { hookEventName: ev, additionalContext: texto } };
      if (copilot) saida.additionalContext = texto;
      estado.handoff = true;
    }
  }

  fs.mkdirSync(ESTADO_DIR, { recursive: true });
  fs.writeFileSync(estadoArq, JSON.stringify(estado));
  return saida;
}

// Sessao ativa = a escolhida manualmente no app ou a ultima que mandou evento de hook.
const ARQ_ATUAL = path.join(ESTADO_DIR, 'atual.json');
const TRAVA_MANUAL_MS = 30 * 60 * 1000;
function marcarAtual(info) {
  try {
    fs.mkdirSync(ESTADO_DIR, { recursive: true });
    if (info.origem === 'copilot' && info.sessionId) { // o app lista as sessoes do Copilot por aqui
      const arq = path.join(ESTADO_DIR, 'copilot.json');
      let l = {};
      try { l = JSON.parse(fs.readFileSync(arq, 'utf8')); } catch {}
      l[info.sessionId] = { ...info, em: Date.now() };
      for (const [k, v] of Object.entries(l)) if (Date.now() - v.em > 24 * 3600e3) delete l[k];
      fs.writeFileSync(arq, JSON.stringify(l));
    }
    const anterior = sessaoAtual();
    const ehPromptUsuario = /^(UserPromptSubmit|userPromptSubmitted)$/i.test(info.evento || '');
    const travadaManual = anterior && anterior.manual && anterior.sessionId !== info.sessionId
      && (Date.now() - (anterior.em || 0) < TRAVA_MANUAL_MS);
    if (!info.manual && travadaManual && !ehPromptUsuario) {
      return;
    }
    const manterManual = !!(info.manual || (anterior && anterior.manual && anterior.sessionId === info.sessionId && !ehPromptUsuario));
    fs.writeFileSync(ARQ_ATUAL, JSON.stringify({ ...info, manual: manterManual, em: Date.now() }));
  } catch {}
}
function selecionarSessaoAtiva({ origem, sessionId, transcript, cwd }) {
  if (!sessionId || !origem) return null;
  const info = {
    origem: origem === 'copilot' ? 'copilot' : 'claude',
    sessionId: String(sessionId),
    transcript: transcript || '',
    cwd: cwd || '',
    evento: 'Manual',
    manual: true,
  };
  marcarAtual(info);
  return sessaoAtual();
}
function sessaoAtual() {
  try { return JSON.parse(fs.readFileSync(ARQ_ATUAL, 'utf8')); } catch { return null; }
}

// ---- GitHub Copilot (VS Code e CLI) ----
// Registrado em ~/.copilot/hooks/tanque-do-claude.json com "--copilot" no comando.
// Le o ultimo evento "session.usage_record" do events.jsonl (inputTokens + maxPromptTokens reais).
// Fallback para estimativa por tamanho apenas se o transcript ainda nao tiver usage_record.
const EVENTO_ARG = (process.argv.find(a => a.startsWith('--evento=')) || '').slice(9);
function ehCopilot() { return process.argv.includes('--copilot'); }
function lerCopilot() {
  try { return JSON.parse(fs.readFileSync(path.join(ESTADO_DIR, 'copilot.json'), 'utf8')); } catch { return {}; }
}
const ARQ_COMPACT = path.join(ESTADO_DIR, 'copilot-compactacao.json');
function marcarCompactacao(transcript) {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(ARQ_COMPACT, 'utf8')); } catch {}
  c[transcript] = fs.statSync(transcript).size;
  try { fs.mkdirSync(ESTADO_DIR, { recursive: true }); fs.writeFileSync(ARQ_COMPACT, JSON.stringify(c)); } catch {}
}
function usoDoCopilot(transcript) {
  const fd = fs.openSync(transcript, 'r');
  const st = fs.fstatSync(fd);
  const ler = Math.min(st.size, 2 * 1024 * 1024);
  const buf = Buffer.alloc(ler);
  fs.readSync(fd, buf, 0, ler, st.size - ler);
  fs.closeSync(fd);

  const texto = buf.toString('utf8');
  const linhas = texto.split('\n');
  let ultimo = 0;
  for (let i = linhas.length - 1; i >= 0 && !ultimo; i--) {
    const m = linhas[i].match(/"timestamp":"([^"]+)"/);
    if (m) ultimo = Date.parse(m[1]) || 0;
  }

  let fallbackUsage = null;
  for (let i = linhas.length - 1; i >= 0; i--) {
    const l = linhas[i];
    if (!l.includes('"session.usage_record"')) continue;
    let j;
    try { j = JSON.parse(l); } catch { continue; }
    if (j.type !== 'session.usage_record' || !j.data || !j.data.usage) continue;
    const u = j.data.usage;
    let tokens = Number(u.inputTokens) || 0;
    if (!tokens && u.copilotUsage && Array.isArray(u.copilotUsage.tokenDetails)) {
      tokens = u.copilotUsage.tokenDetails
        .filter(d => d.tokenType === 'input' || d.tokenType === 'cache_read' || d.tokenType === 'cache_write')
        .reduce((s, d) => s + (Number(d.tokenCount) || 0), 0);
    }
    if (!tokens) continue;
    const cfgJanela = Number(lerConfig().janelaCopilot) || 0;
    const maxPrompt = Number(u.maxPromptTokens) || 0;
    let janela = cfgJanela || maxPrompt || 128000;
    if (maxPrompt && tokens > janela) janela = maxPrompt;
    const res = {
      tokens,
      janela,
      pct: (tokens / janela) * 100,
      modelo: String(u.model || u.modelDisplayName || 'copilot'),
      ultimo: Date.parse(j.timestamp) || ultimo || st.mtimeMs,
      estimado: false,
    };
    if (u.interactionType === 'conversation-agent') return res;
    if (!fallbackUsage) fallbackUsage = res;
  }
  if (fallbackUsage) return fallbackUsage;

  // Chat novo do Copilot (ainda sem resposta / usage_record): mostra 0% imediatamente
  if (texto.includes('"session.start"')) {
    const janela = Number(lerConfig().janelaCopilot) || 128000;
    return { tokens: 0, janela, pct: 0, modelo: 'copilot', ultimo: ultimo || st.mtimeMs, estimado: false };
  }
  let base = 0;
  try { base = JSON.parse(fs.readFileSync(ARQ_COMPACT, 'utf8'))[transcript] || 0; } catch {}
  if (st.size < base) base = 0;
  const tokens = Math.round((st.size - base) / 4);
  if (!tokens) return null;
  const janela = Number(lerConfig().janelaCopilot) || 128000;
  return { tokens, janela, pct: (tokens / janela) * 100, modelo: 'copilot', ultimo: ultimo || st.mtimeMs, estimado: true };
}

// Uso da conta GitHub Copilot (plano Business/Enterprise): le creditos gastos via `gh api /copilot_internal/user`.
// Cache de 60 s para nao chamar o gh a cada 5 s.
const CACHE_COPILOT_USO = path.join(ESTADO_DIR, 'uso-copilot.json');
function usoDoCopilotConta(maxIdadeMs = 60000) {
  let cache = null;
  try {
    cache = JSON.parse(fs.readFileSync(CACHE_COPILOT_USO, 'utf8'));
    if (Date.now() - cache.em < maxIdadeMs) return cache.dados;
  } catch {}
  try {
    const res = spawnSync('gh', ['api', '/copilot_internal/user'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
    });
    if (res.status !== 0 || !res.stdout) throw new Error(res.stderr || 'gh falhou');
    const j = JSON.parse(res.stdout);
    const p = j.quota_snapshots && j.quota_snapshots.premium_interactions;
    if (!p) throw new Error('sem premium_interactions');
    const total = Number(p.entitlement) || 0;
    const gastos = Number(p.credits_used) || 0;
    const restantes = Number(p.remaining ?? p.quota_remaining) || Math.max(0, total - gastos);
    const pct = total > 0 ? (gastos / total) * 100 : (typeof p.percent_remaining === 'number' ? 100 - p.percent_remaining : 0);
    const dados = {
      plano: j.copilot_plan || 'business',
      gastos,
      total,
      restantes,
      pct,
      renova: j.quota_reset_date_utc || j.quota_reset_date || null,
    };
    fs.mkdirSync(ESTADO_DIR, { recursive: true });
    fs.writeFileSync(CACHE_COPILOT_USO, JSON.stringify({ em: Date.now(), dados }));
    return dados;
  } catch (e) {
    if (cache) return cache.dados;
    return null;
  }
}

module.exports = { CLAUDE_DIR, ESTADO_DIR, sessaoAtual, marcarAtual, selecionarSessaoAtiva, janelaDe, parseJanela, ehCopilot, usoDoCopilot, usoDoCopilotConta, usoDoTranscript, usoDaConta, avisarLimites, agendarRenovacao, toast, lerConfig, salvarConfig, LIMITES, LIMITE_USO };

let entrada = '';
if (require.main !== module) {
  // importado pelo app (monitor-app/main.js)
} else if (process.stdin.isTTY || /^--(test|status)$/.test(process.argv[2] || '')) {
  main('');
} else {
  process.stdin.on('data', c => (entrada += c));
  process.stdin.on('end', async () => {
    let saida = null;
    try { saida = main(entrada); } catch {}
    try { await avisarLimites(); } catch {}
    if (saida) process.stdout.write(JSON.stringify(saida));
  });
}
