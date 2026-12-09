// Backend local ultra-leve pro Tanque do Claude (WebView2 nativo, sem Electron).
// Sobe em 127.0.0.1:<porta-aleatoria> e imprime "PORT=<n>" no stdout pro host C#.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const {
  CLAUDE_DIR, ESTADO_DIR, sessaoAtual, selecionarSessaoAtiva, usoDoCopilot, usoDoCopilotConta,
  usoDoTranscript, usoDaConta, lerConfig, salvarConfig, agendarRenovacao, LIMITES, LIMITE_USO,
} = require('../context-alert.js');

const RAIZ = path.join(__dirname, '..');
const PROJETOS = path.join(CLAUDE_DIR, 'projects');
const COPILOT_HOME = process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot');
const COPILOT_SESSIONS = path.join(COPILOT_HOME, 'session-state');
const RECENTE_MS = 6 * 60 * 60 * 1000;

try { require('./instalar.js').instalar(RAIZ); } catch {}

function nomeDaOrigem(e) {
  if (!e) return '';
  if (e === 'cli' || e === 'sdk-cli') return 'Terminal';
  if (e === 'claude-vscode') return 'VS Code';
  if (e === 'claude-desktop') return 'App';
  if (/jetbrains/i.test(e)) return 'JetBrains';
  return e.replace(/^claude-/, '');
}

const cacheResumo = new Map();
function resumoDoChat(arq, mtime) {
  const c = cacheResumo.get(arq);
  if (c && c.mtime === mtime) return c;
  let origem = '', titulo = '', tituloIa = '', primeira = '', total = 0, cwd = '';
  const vistos = new Set(), skills = new Set();
  let obsidian = false, graphifyUsado = false;
  for (const l of fs.readFileSync(arq, 'utf8').split('\n')) {
    if (!origem) { const e = l.match(/"entrypoint":"([^"]+)"/); if (e) origem = e[1]; }
    if (!cwd && l.includes('"cwd"')) { try { cwd = JSON.parse(l).cwd || ''; } catch {} }
    if (l.includes('"custom-title"')) { try { titulo = JSON.parse(l).customTitle || titulo; } catch {} continue; }
    if (l.includes('"ai-title"')) { try { tituloIa = JSON.parse(l).aiTitle || tituloIa; } catch {} continue; }
    const cmd = l.match(/<command-name>\/?([\w:-]+)<\/command-name>/);
    if (cmd) skills.add(cmd[1]);
    if (!primeira && l.includes('"type":"user"')) {
      try {
        const j = JSON.parse(l);
        const t = typeof j.message.content === 'string' ? j.message.content
          : (j.message.content.find(b => b.type === 'text') || {}).text;
        if (t && !t.startsWith('<')) primeira = t.slice(0, 60);
      } catch {}
      continue;
    }
    if (!l.includes('"usage"')) continue;
    try {
      const m = JSON.parse(l).message;
      if (!m || !m.usage) continue;
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (b.type !== 'tool_use') continue;
        if (b.name === 'Skill' && b.input && b.input.skill) skills.add(b.input.skill);
        const entrada = JSON.stringify(b.input || '');
        if (/ObsidianBrain|obsidian/i.test(entrada)) obsidian = true;
        if (/graphify (query|path|explain|update)/.test(entrada)) graphifyUsado = true;
      }
      if (vistos.has(m.id)) continue;
      vistos.add(m.id);
      const u = m.usage;
      total += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
    } catch {}
  }
  const graphify = !!cwd && fs.existsSync(path.join(cwd, 'graphify-out', 'graph.json'));
  const r = {
    mtime, assunto: titulo || tituloIa || primeira || 'Chat sem título', total, cwd, onde: nomeDaOrigem(origem),
    skills: [...skills], obsidian, graphify, graphifyUsado,
  };
  cacheResumo.set(arq, r);
  return r;
}

function ritmoDaSessao(sessao) {
  if (!sessao) return null;
  const renova = Date.parse(sessao.renova);
  if (Number.isNaN(renova)) return { nivel: 'leve' };
  const inicio = renova - 5 * 3600e3;
  const passou = Date.now() - inicio;
  if (passou < 10 * 60e3 || sessao.pct < 5) return { nivel: 'leve' };
  const projetado = sessao.pct * (5 * 3600e3 / passou);
  const acaba = inicio + passou * (100 / sessao.pct);
  return { nivel: projetado >= 100 ? 'avancado' : projetado >= 60 ? 'moderado' : 'leve', acaba, projetado: Math.round(projetado) };
}

function tituloCopilot(arq) {
  try {
    const t = fs.readFileSync(arq, 'utf8').slice(0, 200000);
    const m = t.match(/"(?:customTitle|title)"\s*:\s*"([^"]{3,80})"/) || t.match(/"(?:prompt|text|message)"\s*:\s*"([^"<]{3,60})/);
    return m ? m[1] : '';
  } catch { return ''; }
}

const cacheCopilot = new Map();
function resumoCopilot(arq, mtime) {
  const c = cacheCopilot.get(arq);
  if (c && c.mtime === mtime) return c;
  let assunto = '', total = 0, obsidian = false, graphifyUsado = false;
  const vistos = new Set(), skills = new Set();
  try {
    for (const l of fs.readFileSync(arq, 'utf8').split('\n')) {
      if (!assunto && l.includes('"user.message"')) {
        try {
          const j = JSON.parse(l);
          const t = (j.data && (j.data.content || j.data.transformedContent)) || '';
          if (t && !t.startsWith('<')) assunto = t.replace(/\s+/g, ' ').trim().slice(0, 60);
        } catch {}
      }
      if (l.includes('"tool.execution_start"')) {
        try {
          const j = JSON.parse(l);
          if (j.type === 'tool.execution_start' && j.data) {
            const name = j.data.toolName || '';
            const args = j.data.arguments || {};
            if (name === 'skill') {
              const sk = args.skill || (args.uri && String(args.uri).replace(/^skill:\/\/|\/SKILL\.md$/gi, ''));
              if (sk) skills.add(String(sk));
            }
            const rawArgs = JSON.stringify(args);
            const mSkill = rawArgs.match(/[\\\/]+skills[\\\/]+([^\\\/"]+)[\\\/]+SKILL\.md/i);
            if (mSkill) skills.add(mSkill[1]);
            if (/ObsidianBrain|obsidian/i.test(rawArgs)) obsidian = true;
            if (/graphify (query|path|explain|update)/.test(rawArgs)) graphifyUsado = true;
          }
        } catch {}
      }
      if (l.includes('"session.usage_record"')) {
        try {
          const j = JSON.parse(l);
          const u = j.data && j.data.usage;
          if (!u) continue;
          const uid = (u.accounting && u.accounting.usageId) || j.id;
          if (uid && vistos.has(uid)) continue;
          if (uid) vistos.add(uid);
          total += (Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0);
        } catch {}
      }
    }
  } catch {}
  if (!assunto) assunto = tituloCopilot(arq);
  const r = { mtime, assunto, total, skills: [...skills], obsidian, graphifyUsado };
  cacheCopilot.set(arq, r);
  return r;
}

function lerWorkspaceCopilot(pasta) {
  const arq = path.join(pasta, 'workspace.yaml');
  let cwd = '', nome = '';
  try {
    const txt = fs.readFileSync(arq, 'utf8');
    const mCwd = txt.match(/^cwd:\s*(.+)$/m);
    if (mCwd) cwd = mCwd[1].trim().replace(/^["']|["']$/g, '');
    const mNome = txt.match(/^name:\s*(.+)$/m);
    if (mNome) {
      let n = mNome[1].trim();
      if (n.startsWith('"') && n.endsWith('"')) {
        try { n = JSON.parse(n); } catch { n = n.slice(1, -1); }
      }
      nome = n.replace(/\s+/g, ' ').trim().slice(0, 60);
    }
  } catch {}
  return { cwd, nome };
}

function sessaoCopilotAberta(pasta) {
  try {
    return fs.readdirSync(pasta).some(f => /^inuse\.\d+\.lock$/i.test(f));
  } catch { return false; }
}

function sessoesCopilot() {
  const mapa = new Map();
  let l = {};
  try { l = JSON.parse(fs.readFileSync(path.join(ESTADO_DIR, 'copilot.json'), 'utf8')); } catch {}
  for (const [id, v] of Object.entries(l)) {
    if (!v || !v.transcript || !fs.existsSync(v.transcript)) continue;
    const pasta = path.dirname(v.transcript);
    const aberta = sessaoCopilotAberta(pasta);
    if (!aberta && Date.now() - v.em > RECENTE_MS) continue;
    mapa.set(id, { id, transcript: v.transcript, cwd: v.cwd || '', em: v.em || 0, aberta, nomeWs: '' });
  }
  if (fs.existsSync(COPILOT_SESSIONS)) {
    for (const ent of fs.readdirSync(COPILOT_SESSIONS, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const pasta = path.join(COPILOT_SESSIONS, ent.name);
      const transcript = path.join(pasta, 'events.jsonl');
      if (!fs.existsSync(transcript)) continue;
      const mtimeArq = fs.statSync(transcript).mtimeMs;
      const aberta = sessaoCopilotAberta(pasta);
      if (!aberta && Date.now() - mtimeArq > RECENTE_MS) continue;
      const ws = lerWorkspaceCopilot(pasta);
      const prev = mapa.get(ent.name);
      mapa.set(ent.name, {
        id: ent.name,
        transcript,
        cwd: (prev && prev.cwd) || ws.cwd || '',
        em: Math.max((prev && prev.em) || 0, mtimeArq),
        aberta: aberta || !!(prev && prev.aberta),
        nomeWs: ws.nome || '',
      });
    }
  }
  const r = [];
  for (const v of mapa.values()) {
    const u = usoDoCopilot(v.transcript);
    if (!u) continue;
    const mtimeArq = fs.statSync(v.transcript).mtimeMs;
    const res = resumoCopilot(v.transcript, mtimeArq);
    const projeto = path.basename(v.cwd || '') || 'Copilot';
    r.push({
      origem: 'copilot', id: v.id.slice(0, 8), sessionId: v.id, arquivo: v.transcript, projeto, ...u,
      aberta: !!v.aberta,
      mtime: u.ultimo || v.em, assunto: res.assunto || v.nomeWs || `Copilot em ${projeto}`, total: res.total || u.tokens, cwd: v.cwd || '', onde: 'Copilot',
      skills: res.skills, obsidian: res.obsidian,
      graphify: !!v.cwd && fs.existsSync(path.join(v.cwd, 'graphify-out', 'graph.json')), graphifyUsado: res.graphifyUsado,
    });
  }
  return r;
}

function sessoes() {
  const claude = [];
  if (fs.existsSync(PROJETOS)) {
    for (const proj of fs.readdirSync(PROJETOS, { withFileTypes: true })) {
      if (!proj.isDirectory()) continue;
      const dir = path.join(PROJETOS, proj.name);
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const arq = path.join(dir, f);
        const mtime = fs.statSync(arq).mtimeMs;
        if (Date.now() - mtime > RECENTE_MS) continue;
        const r = usoDoTranscript(arq);
        if (!r) continue;
        const nome = proj.name.replace(/^[a-zA-Z]--/, '').split('-').filter(Boolean).pop() || proj.name;
        const ultimo = r.ultimo || mtime;
        claude.push({
          origem: 'claude', id: f.slice(0, 8), sessionId: f.slice(0, -6), arquivo: arq, projeto: nome,
          aberta: Date.now() - ultimo < 20 * 60 * 1000,
          ...r, ...resumoDoChat(arq, mtime), mtime: ultimo,
        });
      }
    }
  }
  claude.sort((a, b) => b.mtime - a.mtime);
  const copilot = sessoesCopilot().sort((a, b) => (b.aberta ? 1 : 0) - (a.aberta ? 1 : 0) || b.mtime - a.mtime);
  const lista = [...claude.slice(0, 12), ...copilot.slice(0, 12)];
  lista.sort((a, b) => b.mtime - a.mtime);
  const atual = sessaoAtual();
  if (atual && Date.now() - atual.em < RECENTE_MS) {
    const i = lista.findIndex(s => s.sessionId === atual.sessionId);
    if (i > 0) lista.unshift(lista.splice(i, 1)[0]);
  }
  if (lista[0]) lista[0].atual = true;
  return lista;
}

let agendadoPara = null;
function seguirChatAtual(cfg, atual, uso) {
  if (atual && (!cfg.continuar || cfg.continuar.sessionId !== atual.sessionId || cfg.continuar.assunto !== atual.assunto)) {
    cfg = { ...cfg, continuar: { sessionId: atual.sessionId, assunto: atual.assunto, cwd: atual.cwd, transcript: atual.arquivo } };
    salvarConfig(cfg);
  }
  const renova = uso && uso.sessao && uso.sessao.renova;
  const renovaMs = Date.parse(renova);
  if (renova && !Number.isNaN(renovaMs) && agendadoPara !== Math.round(renovaMs / 600000)) {
    agendadoPara = Math.round(renovaMs / 600000);
    agendarRenovacao('sessao', renova);
  }
  return cfg;
}

const SHIM = `<script>
window.tanque = {
  dados: async () => {
    const r = await fetch('/api/dados');
    const d = await r.json();
    if (window.chrome && window.chrome.webview) {
      window.chrome.webview.postMessage({ type: 'sync', config: d.config, title: document.title });
    }
    return d;
  },
  config: async (mudanca) => {
    const r = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mudanca),
    });
    const c = await r.json();
    if (window.chrome && window.chrome.webview) {
      window.chrome.webview.postMessage({ type: 'config', config: c });
    }
    return c;
  },
  ativar: async (sessao) => {
    const r = await fetch('/api/ativar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sessao),
    });
    return r.json();
  },
};
</script>`;

const server = http.createServer(async (req, res) => {
  const url = (req.url || '/').split('?')[0];
  try {
    if (url === '/' || url === '/context-monitor.html') {
      const html = fs.readFileSync(path.join(RAIZ, 'context-monitor.html'), 'utf8')
        .replace('<script src="clawd.js"></script>', SHIM + '\n<script src="clawd.js"></script>');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
    if (url === '/clawd.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(path.join(RAIZ, 'clawd.js')));
      return;
    }
    if (url === '/monitor-app/clawd.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(fs.readFileSync(path.join(RAIZ, 'monitor-app', 'clawd.png')));
      return;
    }
    if (url === '/api/dados') {
      const corpo = { limites: LIMITES, limiteUso: LIMITE_USO, sessoes: [], uso: null, usoCopilot: null, config: lerConfig() };
      try { corpo.sessoes = sessoes(); } catch {}
      try { corpo.uso = await usoDaConta(); } catch {}
      try { corpo.usoCopilot = usoDoCopilotConta(); } catch {}
      corpo.ritmo = ritmoDaSessao(corpo.uso && corpo.uso.sessao);
      const claudeAtual = corpo.sessoes.find(s => s.origem === 'claude');
      if (corpo.config.retomar) corpo.config = seguirChatAtual(corpo.config, claudeAtual, corpo.uso);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(corpo));
      return;
    }
    if (url === '/api/config' && req.method === 'POST') {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        const mudanca = JSON.parse(body || '{}');
        const c = { ...lerConfig(), ...mudanca };
        if (mudanca.retomar === false) c.continuar = null;
        salvarConfig(c);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(c));
      });
      return;
    }
    if (url === '/api/ativar' && req.method === 'POST') {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', async () => {
        const s = JSON.parse(body || '{}');
        const atual = selecionarSessaoAtiva({
          origem: s.origem,
          sessionId: s.sessionId,
          transcript: s.arquivo || s.transcript || '',
          cwd: s.cwd || '',
        });
        const cfg = lerConfig();
        if (s.origem === 'claude' && cfg.retomar) {
          let uso = null;
          try { uso = await usoDaConta(); } catch {}
          seguirChatAtual(cfg, {
            sessionId: s.sessionId,
            assunto: s.assunto || 'Chat sem título',
            cwd: s.cwd || '',
            arquivo: s.arquivo || s.transcript || '',
          }, uso);
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: !!atual, atual }));
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(String(e && e.message || e));
  }
});

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  process.stdout.write(`PORT=${port}\n`);
});
