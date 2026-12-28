import { isPackId, providerKey } from './core/forge-config.mjs';
import './core/env.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STUDY_ROOT, ensureDir } from './core/store.mjs';
import { seedIfEmpty } from './core/seed.mjs';
import { getActiveContext, setActiveContext } from './core/active-context.mjs';
import { getPromptProfile, savePromptProfile, resetPromptProfile } from './core/prompt-profile.mjs';
import {
  listCourses,
  getManifest,
  listNavFiles,
  readNavFile,
  searchUnits,
  getUnit,
  resolveAssetPath,
  listKbQaRequests,
  addKbQaRequest,
  updateKbQaRequest,
} from './core/kb.mjs';
import {
  getFullLedger,
  addCut,
  updateCut,
  addSuspension,
  updateSuspension,
  addScope,
  updateScope,
  listArtifacts,
  readArtifact,
  saveArtifact,
  addNote,
  updateNote,
  deleteCut,
  deleteSuspension,
  deleteScope,
  deleteNote,
  deleteArtifact,
  addRelation,
  addPinned,
} from './core/ledger.mjs';
import { DshRelayClient, buildHarnessEnvelope } from './core/harness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(__dirname, 'ui');

const HOST = process.env.STUDY_HOST || '127.0.0.1';
const PORT = Number(process.env.STUDY_PORT || 3741);
const DEFAULT_LLM_BASE = process.env.STUDY_LLM_BASE || 'https://api.siliconflow.cn/v1';
const DEFAULT_LLM_MODEL = process.env.STUDY_LLM_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash';

function isLocalBaseUrl(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(String(url || '').trim());
}

function sameOrigin(a, b) {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return String(a || '').trim() === String(b || '').trim();
  }
}

function resolveDirectLlm(body = {}) {
  const baseUrl = String(body.baseUrl || DEFAULT_LLM_BASE).trim().replace(/\/+$/, '');
  const model = String(body.model || DEFAULT_LLM_MODEL).trim();
  // Local loopback endpoints (Ollama / LM Studio) never carry cloud API keys
  if (isLocalBaseUrl(baseUrl)) {
    return { apiKey: 'local', baseUrl, model };
  }
  const explicitKey = String(body.apiKey || '').trim();
  if (explicitKey) {
    return { apiKey: explicitKey, baseUrl, model };
  }
  // Only fall back to server env key when baseUrl matches the default provider origin
  const envKey = sameOrigin(baseUrl, DEFAULT_LLM_BASE)
    ? String(process.env.STUDY_LLM_KEY || providerKey(baseUrl)).trim()
    : '';
  return { apiKey: envKey, baseUrl, model };
}

seedIfEmpty();

const sseClients = new Set();

// Watch STUDY_ROOT/ledger with per-course debounce so simultaneous multi-course writes never drop SSE updates
const ledgerWatchDir = ensureDir(path.join(STUDY_ROOT, 'ledger'));
const watchTimers = new Map();
try {
  fs.watch(ledgerWatchDir, { recursive: true }, (_eventType, filename) => {
    if (!filename) return;
    const normalized = String(filename).replace(/\\/g, '/');
    if (normalized.endsWith('.tmp') || normalized.endsWith('.lock')) return;
    const courseId = normalized.split('/')[0];
    if (!courseId) return;
    clearTimeout(watchTimers.get(courseId));
    watchTimers.set(
      courseId,
      setTimeout(() => {
        watchTimers.delete(courseId);
        broadcast('ledger:update', { courseId, kind: 'external-sync', file: normalized });
      }, 120)
    );
  });
} catch {
  // recursive fs.watch fallback ignored if platform restricts
}
function broadcast(eventName, payload) {
  const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(chunk);
    } catch {
      sseClients.delete(res);
    }
  }
}

setInterval(() => {
  for (const res of sseClients) {
    try { res.write(': keepalive\n\n'); } catch { sseClients.delete(res); }
  }
}, 30000).unref();

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const MAX_BODY_BYTES = 10 * 1024 * 1024;

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw Object.assign(new Error('Request body too large'), { status: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function serveFile(res, filePath) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(res);
}

let cachedPythonBin = null;
function resolvePythonBin() {
  if (process.env.STUDY_PYTHON) return process.env.STUDY_PYTHON;
  if (cachedPythonBin) return cachedPythonBin;
  const candidates = process.platform === 'win32' ? [
    'python', 'py', 'python3', 'python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10',
    ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Python', 'bin', 'python.exe')] : []),
  ] : ['python3', 'python'];
  for (const bin of candidates) {
    try {
      const r = spawnSync(bin, ['-c', 'import pymupdf'], { stdio: 'ignore', timeout: 4000 });
      if (r.status === 0) {
        cachedPythonBin = bin;
        return bin;
      }
    } catch { /* try next */ }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

const forgeJob = {
  status: 'idle', // idle | running | done | error
  stage: '',
  courseId: '',
  startedAt: null,
  finishedAt: null,
  logs: [],
  report: null,
  error: null,
};

function runSubprocess(cmd, args, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: __dirname,
      env: { ...process.env, STUDY_ROOT, PYTHONIOENCODING: 'utf-8', ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const pushLine = (chunk) => {
      const text = chunk.toString('utf8');
      out += text;
      for (const ln of text.split(/\r?\n/)) {
        if (ln.trim()) {
          forgeJob.logs.push(ln.trim());
          if (forgeJob.logs.length > 200) forgeJob.logs.shift();
        }
      }
    };
    child.stdout.on('data', pushLine);
    child.stderr.on('data', pushLine);
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} exited with code ${code}`))));
  });
}

const dsh = new DshRelayClient();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { error: 'Malformed URL encoding' });
    }
    const method = req.method || 'GET';

    // --- SSE Live Updates ---
    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, studyRoot: STUDY_ROOT })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      res.on('error', () => sseClients.delete(res));
      return;
    }

    // --- Health ---
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, studyRoot: STUDY_ROOT, host: HOST, port: server.address().port });
    }

    // --- KB Routes ---
    if (method === 'GET' && pathname === '/api/courses') {
      return sendJson(res, 200, { courses: listCourses() });
    }

    let m;
    if (method === 'GET' && (m = pathname.match(/^\/api\/courses\/([^/]+)\/manifest$/))) {
      const courseId = m[1];
      return sendJson(res, 200, {
        manifest: getManifest(courseId),
        navFiles: listNavFiles(courseId),
      });
    }

    if (method === 'GET' && (m = pathname.match(/^\/api\/courses\/([^/]+)\/nav\/([^/]+)$/))) {
      const doc = readNavFile(m[1], m[2]);
      if (!doc) return sendJson(res, 404, { error: 'Nav file not found' });
      return sendJson(res, 200, doc);
    }

    if (method === 'GET' && (m = pathname.match(/^\/api\/courses\/([^/]+)\/units$/))) {
      const courseId = m[1];
      const unitId = url.searchParams.get('id');
      if (unitId) {
        const u = getUnit(courseId, unitId);
        return u ? sendJson(res, 200, { unit: u }) : sendJson(res, 404, { error: 'Unit not found' });
      }
      const results = searchUnits(courseId, {
        q: url.searchParams.get('q') || '',
        chapter: url.searchParams.get('chapter') || '',
        type: url.searchParams.get('type') || '',
        limit: Number(url.searchParams.get('limit') || 12),
      });
      return sendJson(res, 200, { units: results });
    }

    if (method === 'GET' && (m = pathname.match(/^\/api\/courses\/([^/]+)\/assets\/([^/]+)$/))) {
      const assetPath = resolveAssetPath(m[1], m[2]);
      if (!assetPath) return sendJson(res, 404, { error: 'Asset not found' });
      return serveFile(res, assetPath);
    }

    if (method === 'GET' && (m = pathname.match(/^\/api\/kb\/([^/]+)\/qa-requests$/))) {
      return sendJson(res, 200, { requests: listKbQaRequests(decodeURIComponent(m[1])) });
    }

    if (method === 'POST' && (m = pathname.match(/^\/api\/kb\/([^/]+)\/qa-requests$/))) {
      const item = addKbQaRequest(decodeURIComponent(m[1]), await readBody(req));
      return sendJson(res, 201, { item });
    }

    if (method === 'PATCH' && (m = pathname.match(/^\/api\/kb\/([^/]+)\/qa-requests\/([^/]+)$/))) {
      const item = updateKbQaRequest(decodeURIComponent(m[1]), decodeURIComponent(m[2]), await readBody(req));
      if (!item) return sendJson(res, 404, { error: 'QA request not found' });
      return sendJson(res, 200, { item });
    }

    // --- Epistemic Ledger Routes ---
    if (method === 'GET' && (m = pathname.match(/^\/api\/ledger\/([^/]+)$/))) {
      return sendJson(res, 200, getFullLedger(m[1]));
    }

    if (method === 'POST' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/cuts$/))) {
      const item = addCut(m[1], await readBody(req));
      broadcast('ledger:update', { courseId: m[1], kind: 'cuts', item });
      return sendJson(res, 201, { item });
    }

    if (method === 'PATCH' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/cuts\/([^/]+)$/))) {
      const item = updateCut(decodeURIComponent(m[1]), decodeURIComponent(m[2]), await readBody(req));
      if (!item) return sendJson(res, 404, { error: 'Cut not found' });
      broadcast('ledger:update', { courseId: decodeURIComponent(m[1]), kind: 'cuts', item });
      return sendJson(res, 200, { item });
    }

    if (method === 'POST' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/suspensions$/))) {
      const item = addSuspension(decodeURIComponent(m[1]), await readBody(req));
      broadcast('ledger:update', { courseId: decodeURIComponent(m[1]), kind: 'suspensions', item });
      return sendJson(res, 201, { item });
    }

    if (method === 'PATCH' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/suspensions\/([^/]+)$/))) {
      const item = updateSuspension(decodeURIComponent(m[1]), decodeURIComponent(m[2]), await readBody(req));
      if (!item) return sendJson(res, 404, { error: 'Suspension not found' });
      broadcast('ledger:update', { courseId: decodeURIComponent(m[1]), kind: 'suspensions', item });
      return sendJson(res, 200, { item });
    }

    if (method === 'POST' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/scopes$/))) {
      const item = addScope(decodeURIComponent(m[1]), await readBody(req));
      broadcast('ledger:update', { courseId: decodeURIComponent(m[1]), kind: 'scopes', item });
      return sendJson(res, 201, { item });
    }

    if (method === 'PATCH' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/scopes\/([^/]+)$/))) {
      const item = updateScope(decodeURIComponent(m[1]), decodeURIComponent(m[2]), await readBody(req));
      if (!item) return sendJson(res, 404, { error: 'Scope not found' });
      broadcast('ledger:update', { courseId: decodeURIComponent(m[1]), kind: 'scopes', item });
      return sendJson(res, 200, { item });
    }

    if (method === 'GET' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/artifacts$/))) {
      return sendJson(res, 200, { artifacts: listArtifacts(decodeURIComponent(m[1])) });
    }

    if (method === 'GET' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/artifacts\/([^/]+)$/))) {
      const art = readArtifact(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
      if (!art) return sendJson(res, 404, { error: 'Artifact not found' });
      return sendJson(res, 200, { artifact: art });
    }

    if (method === 'POST' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/artifacts$/))) {
      const art = saveArtifact(decodeURIComponent(m[1]), await readBody(req));
      broadcast('ledger:update', { courseId: decodeURIComponent(m[1]), kind: 'artifacts', item: art });
      return sendJson(res, 201, { artifact: art });
    }

    if (method === 'POST' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/notes$/))) {
      const item = addNote(decodeURIComponent(m[1]), await readBody(req));
      broadcast('ledger:update', { courseId: decodeURIComponent(m[1]), kind: 'notes', item });
      return sendJson(res, 201, { item });
    }

    if (method === 'PATCH' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/notes\/([^/]+)$/))) {
      const item = updateNote(decodeURIComponent(m[1]), decodeURIComponent(m[2]), await readBody(req));
      if (!item) return sendJson(res, 404, { error: 'Note not found' });
      broadcast('ledger:update', { courseId: decodeURIComponent(m[1]), kind: 'notes', item });
      return sendJson(res, 200, { item });
    }

    if (method === 'DELETE' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/(cuts|suspensions|scopes|notes|artifacts)\/([^/]+)$/))) {
      const course = decodeURIComponent(m[1]);
      const kind = m[2];
      const target = decodeURIComponent(m[3]);
      const deleter = { cuts: deleteCut, suspensions: deleteSuspension, scopes: deleteScope, notes: deleteNote, artifacts: deleteArtifact }[kind];
      const removed = deleter ? deleter(course, target) : null;
      if (!removed) return sendJson(res, 404, { error: `${kind} item not found` });
      broadcast('ledger:update', { courseId: course, kind, deleted: target });
      return sendJson(res, 200, { ok: true, deleted: removed });
    }

    if (method === 'POST' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/relations$/))) {
      const item = addRelation(m[1], await readBody(req));
      broadcast('ledger:update', { courseId: m[1], kind: 'relations', item });
      return sendJson(res, 201, { item });
    }

    if (method === 'POST' && (m = pathname.match(/^\/api\/ledger\/([^/]+)\/pinned$/))) {
      const item = addPinned(m[1], await readBody(req));
      broadcast('ledger:update', { courseId: m[1], kind: 'pinned', item });
      return sendJson(res, 201, { item });
    }

    // --- Shared Active Reading Context (for zero-copy MCP handoff) ---
    if (method === 'GET' && pathname === '/api/active-context') {
      return sendJson(res, 200, { activeContext: getActiveContext() });
    }

    if (method === 'POST' && pathname === '/api/active-context') {
      const activeContext = setActiveContext(await readBody(req));
      return sendJson(res, 200, { activeContext });
    }

    // --- Editable AI Prompt Profile (shared by Web Direct API & MCP) ---
    if (method === 'GET' && pathname === '/api/prompt-profile') {
      return sendJson(res, 200, { profile: getPromptProfile() });
    }

    if (method === 'POST' && pathname === '/api/prompt-profile') {
      const profile = savePromptProfile(await readBody(req));
      return sendJson(res, 200, { profile });
    }

    if (method === 'POST' && pathname === '/api/prompt-profile/reset') {
      const profile = resetPromptProfile();
      return sendJson(res, 200, { profile });
    }

    // --- AI Harness Relay Routes ---
    if (method === 'GET' && pathname === '/api/harness/status') {
      try {
        const info = await dsh.ping();
        const sessions = await dsh.listSessions();
        return sendJson(res, 200, { mode: 'dsh-relay', connected: true, base: info.base, sessions });
      } catch (err) {
        return sendJson(res, 200, {
          mode: 'dsh-relay',
          connected: false,
          base: dsh.base,
          error: err.message,
          sessions: [],
        });
      }
    }

    if (method === 'GET' && pathname === '/api/harness/history') {
      const sessionId = url.searchParams.get('sessionId') || '';
      const since = Number(url.searchParams.get('since') || 0);
      if (!sessionId) return sendJson(res, 400, { error: 'sessionId required' });
      const data = await dsh.history(sessionId, since);
      return sendJson(res, 200, data);
    }

    if (method === 'POST' && pathname === '/api/harness/envelope') {
      const body = await readBody(req);
      const text = buildHarnessEnvelope(body);
      return sendJson(res, 200, { text });
    }

    if (method === 'POST' && pathname === '/api/harness/send') {
      const body = await readBody(req);
      const envelope = buildHarnessEnvelope(body);
      if (!body.sessionId) {
        return sendJson(res, 400, { error: 'sessionId required for DSH relay', envelope });
      }
      await dsh.prompt(body.sessionId, envelope, body.mode || 'queue');
      return sendJson(res, 200, { ok: true, envelope });
    }

    // --- Direct OpenAI-Compatible AI Chat (works standalone without DSH) ---
    if (method === 'GET' && pathname === '/api/chat/config') {
      const cfg = resolveDirectLlm();
      return sendJson(res, 200, {
        directConfigured: Boolean(cfg.apiKey),
        defaultBase: cfg.baseUrl,
        defaultModel: cfg.model,
      });
    }

    if (method === 'POST' && pathname === '/api/chat/direct') {
      const body = await readBody(req);
      const { apiKey, baseUrl, model } = resolveDirectLlm(body);
      if (!apiKey) {
        return sendJson(res, 400, {
          error: '未配置直连 API Key：请在 study-v4/.env 设置 SILICONFLOW_API_KEY，或在网页右上角「AI 配置」中填写。',
        });
      }
      const courseId = String(body.courseId || '').trim();
      const userPrompt = String(body.userPrompt || '').trim();
      if (!userPrompt) return sendJson(res, 400, { error: 'userPrompt required' });

      const queryText = [body.quote || '', userPrompt].join(' ').trim();
      const citedUnits = courseId ? searchUnits(courseId, { q: queryText, limit: 4 }) : [];
      const excerpts = citedUnits
        .map((u) => `[${u.md_anchor || u.unit_id}] ${u.title}\n${String(u.body || u.summary || '').slice(0, 650)}`)
        .join('\n\n');

      let ledgerSummary = '';
      if (courseId) {
        try {
          const lg = getFullLedger(courseId);
          const openSusp = (lg.suspensions || []).filter((s) => s.status !== 'resolved').slice(0, 4);
          const cuts = (lg.cuts || []).slice(0, 4);
          const scopes = (lg.scopes || []).slice(0, 4);
          const arts = (lg.artifacts || []).slice(0, 4);
          const parts = [];
          if (cuts.length) parts.push('已有概念切分: ' + cuts.map((c) => `[${c.id}] ${c.title}`).join('；'));
          if (openSusp.length) parts.push('待解决疑问: ' + openSusp.map((s) => `[${s.id}] ${s.question}`).join('；'));
          if (scopes.length) parts.push('已有适用边界: ' + scopes.map((s) => `[${s.id}] ${s.claim}`).join('；'));
          if (arts.length) parts.push('已有产物: ' + arts.map((a) => `[${a.id}] ${a.title}`).join('；'));
          ledgerSummary = parts.join('\n');
        } catch {}
      }

      const modeInstructions = {
        probe: '当前模式【追问与拆解】：由浅入深拆解核心定义、前置依赖与直观几何/代数意义，并在结尾给出一道检验理解的短问。',
        'stress-test': '当前模式【反例压力测试】：重点检验命题边界条件，构造具体反例说明去掉某个前提为何会失效。',
        recut: '当前模式【换一种切法】：跳出教材默认叙述顺序，给出另一种等价或更直观的认知视角与对照。',
        verify: '当前模式【推导与判题核验】：逐行检查学生的推理步骤，区分“思路正确但笔误”与“前置概念缺失”，指出具体出错步。',
        'kb-qa': '当前模式【教材内容质检与修订申请】：学生怀疑当前教材段落存在解析错误（公式识别错漏、重复页眉混入、跨页断句、误裁废图或逻辑切分不合理）。请先明确指出问题所在，再给出可直接替换进教材 Markdown 的修订稿（标准 LaTeX 公式），不要敷衍。',
        free: '当前模式【自由对话】：不受固定教学套路限制，按学生要求自由讨论、发散、总结、举例子或记随手提醒。',
      };
      const modeHint = modeInstructions[body.action] || modeInstructions.probe;
      const promptProfile = getPromptProfile();
      const baseSysPrompt = String(body.customPrompt || promptProfile.system_prompt || '').trim();
      const cardGuide = promptProfile.card_guidance ? `\n卡片沉淀质量要求：${promptProfile.card_guidance}` : '';

      const sysPrompt =
        baseSysPrompt +
        '\n\n' +
        modeHint +
        cardGuide +
        '\n\n自动卡片沉淀协议：当学生明确要求「沉淀/记录/记成卡片/存到右侧」或本轮讨论形成了清晰的概念切分、悬置疑问、边界条件或反例推导时，请在回复最末尾附加一个 ```study-ledger 代码块，内容为合法 JSON 数组（最多 3 条），每项格式为：\n' +
        '   - {"kind":"cut","title":"标题","axis":"切分主轴","parts":["维度1","维度2"],"rationale":"动机","anchors":["p22"]}\n' +
        '   - {"kind":"suspension","question":"悬置问题","tension":"直觉冲突","anchors":["p21"]}\n' +
        '   - {"kind":"scope","claim":"命题","valid_domain":"成立前提","failure_modes":["失效情形"],"counterexamples":["反例"],"anchors":["p22"]}\n' +
        '   - {"kind":"artifact","title":"产物标题","artifact_kind":"derivation|counterexample|note","body":"含LaTeX公式的Markdown正文","anchors":["p22"]}\n' +
        '   - {"kind":"note","tag":"提醒|错题|灵感|待办|随手记","title":"简短标题","body":"自由小记正文","anchors":["p22"]}\n' +
        '   - 可选关联现有卡片：{"kind":"relation","from_id":"$last","to_id":"已有卡片ID","relation":"supports|resolves|refutes|derived_from|supersedes","note":"关联说明"}\n' +
        '   （普通追问不需要强制沉淀，仅在学生要求或确有高价值结论时输出该代码块。）';

      const userContent = [
        `课程: ${courseId || '未指定'} | 文档: ${body.navFile || '未指定'} | 锚点: ${body.anchor || '无'}`,
        ledgerSummary ? `学生当前学习记录:\n${ledgerSummary}` : '',
        body.quote ? `学生划词原文:\n"""\n${body.quote}\n"""` : '',
        excerpts ? `检索到的教材原文片段:\n${excerpts}` : '（未检索到匹配片段，请明确提示）',
        `学生当前问题:\n${userPrompt}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const historyMsgs = Array.isArray(body.history)
        ? body.history
            .slice(-6)
            .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string')
            .map((h) => ({ role: h.role, content: h.text.slice(0, 1200) }))
        : [];

      const llmRes = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: [
            { role: 'system', content: sysPrompt },
            ...historyMsgs,
            { role: 'user', content: userContent },
          ],
        }),
      });
      if (!llmRes.ok) {
        const errTxt = await llmRes.text().catch(() => '');
        return sendJson(res, 502, { error: `上游模型返回 HTTP ${llmRes.status}: ${errTxt.slice(0, 200)}` });
      }
      const llmJson = await llmRes.json();
      const rawReply = llmJson.choices?.[0]?.message?.content || '';
      const recorded = [];
      let cleanReply = rawReply;
      const defaultAnchors = body.anchor ? [body.anchor] : citedUnits.slice(0, 1).map((u) => u.md_anchor).filter(Boolean);

      if (courseId && rawReply) {
        const blockRe = /```study-ledger\s*([\s\S]*?)```/gi;
        let match;
        let lastCreatedId = null;
        while ((match = blockRe.exec(rawReply)) !== null) {
          try {
            const parsed = JSON.parse(match[1].trim());
            const actions = Array.isArray(parsed) ? parsed : [parsed];
            for (const act of actions.slice(0, 5)) {
              if (!act || typeof act !== 'object') continue;
              const k = String(act.kind || '').toLowerCase();
              const anchors = act.anchors && act.anchors.length ? act.anchors : defaultAnchors;
              if (k === 'cut') {
                const item = addCut(courseId, { ...act, anchors });
                lastCreatedId = item.id;
                recorded.push({ tab: 'cuts', id: item.id, title: item.title });
                broadcast('ledger:update', { courseId, kind: 'cuts', item });
              } else if (k === 'suspension') {
                const item = addSuspension(courseId, { ...act, anchors });
                lastCreatedId = item.id;
                recorded.push({ tab: 'suspensions', id: item.id, title: item.question });
                broadcast('ledger:update', { courseId, kind: 'suspensions', item });
              } else if (k === 'scope') {
                const item = addScope(courseId, { ...act, anchors, author: 'ai', verified: false });
                lastCreatedId = item.id;
                recorded.push({ tab: 'scopes', id: item.id, title: item.claim });
                broadcast('ledger:update', { courseId, kind: 'scopes', item });
              } else if (k === 'artifact') {
                const item = saveArtifact(courseId, {
                  title: act.title || 'AI 沉淀产物',
                  kind: act.artifact_kind || act.type || 'note',
                  body: act.body || '',
                  anchors,
                  author: 'ai',
                  verified: false,
                });
                lastCreatedId = item.id;
                recorded.push({ tab: 'artifacts', id: item.id, title: item.title });
                broadcast('ledger:update', { courseId, kind: 'artifacts', item });
              } else if (k === 'note') {
                const item = addNote(courseId, {
                  tag: act.tag || '随手记',
                  title: act.title || '',
                  body: act.body || act.content || '',
                  anchors,
                  author: 'ai',
                });
                lastCreatedId = item.id;
                recorded.push({ tab: 'notes', id: item.id, title: item.title || `[${item.tag}]` });
                broadcast('ledger:update', { courseId, kind: 'notes', item });
              } else if (k === 'relation') {
                const fromId = act.from_id === '$last' ? lastCreatedId : act.from_id;
                const toId = act.to_id === '$last' ? lastCreatedId : act.to_id;
                if (fromId && toId && fromId !== toId) {
                  const rel = addRelation(courseId, {
                    from_id: fromId,
                    to_id: toId,
                    relation: act.relation || 'relates',
                    note: act.note || '',
                  });
                  broadcast('ledger:update', { courseId, kind: 'relations', item: rel });
                }
              }
            }
          } catch {
            // Ignore malformed JSON block without failing the chat reply
          }
        }
        cleanReply = rawReply.replace(blockRe, '').trim();
      }

      let qaRequest = null;
      if (courseId && body.action === 'kb-qa') {
        try {
          qaRequest = addKbQaRequest(courseId, {
            nav_file: body.navFile || '',
            anchor: body.anchor || '',
            quote: body.quote || '',
            issue_desc: userPrompt,
            proposed_fix: cleanReply || rawReply,
          });
        } catch {}
      }

      return sendJson(res, 200, {
        ok: true,
        reply: cleanReply || rawReply,
        model,
        citedUnits: citedUnits.map((u) => ({ unit_id: u.unit_id, title: u.title, anchor: u.md_anchor })),
        recorded,
        ...(qaRequest ? { qaRequest } : {}),
      });
    }

    // --- Save Raw Uploaded Photo to Local Uploads + Sync to MCP Active Context ---
    if (method === 'POST' && pathname === '/api/uploads/image') {
      const body = await readBody(req);
      const imageDataUrl = String(body.imageDataUrl || '').trim();
      const mImg = imageDataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif|bmp);base64,(.+)$/i);
      if (!mImg) {
        return sendJson(res, 400, { error: '请上传有效的图片文件（PNG / JPG / WEBP）' });
      }
      const ext = mImg[1].toLowerCase() === 'jpeg' ? 'jpg' : mImg[1].toLowerCase();
      const buf = Buffer.from(mImg[2], 'base64');
      if (buf.length > 7 * 1024 * 1024) {
        return sendJson(res, 413, { error: '图片超过 7 MB，请压缩后再上传' });
      }
      const upDir = ensureDir(path.join(STUDY_ROOT, 'uploads'));
      const fname = `photo-${Date.now()}.${ext}`;
      const absPath = path.join(upDir, fname);
      fs.writeFileSync(absPath, buf);
      const relPath = `uploads/${fname}`;
      setActiveContext({
        anchor: 'photo-upload',
        image_path: relPath,
        ...(body.quote ? { quote: String(body.quote) } : {}),
      });
      return sendJson(res, 200, { ok: true, image_path: relPath, abs_path: absPath, bytes: buf.length });
    }

    // --- Instant Photo / Screenshot OCR & Visual Understanding (Vision LLM -> Markdown + LaTeX) ---
    if (method === 'POST' && pathname === '/api/ocr/image') {
      const body = await readBody(req);
      const imageDataUrl = String(body.imageDataUrl || '').trim();
      if (!/^data:image\/(png|jpeg|jpg|webp|gif|bmp);base64,/i.test(imageDataUrl)) {
        return sendJson(res, 400, { error: '请上传有效的图片文件（PNG / JPG / WEBP）' });
      }
      const { apiKey, baseUrl } = resolveDirectLlm({
        baseUrl: body.baseUrl || process.env.FORGE_OCR_BASE || DEFAULT_LLM_BASE,
        apiKey: body.apiKey || process.env.FORGE_OCR_KEY || '',
        model: body.ocrModel || process.env.FORGE_OCR_MODEL || '',
      });
      if (!apiKey) {
        return sendJson(res, 400, {
          error: '未配置视觉模型的 API Key：请在「⚙ 设置」中填写 API Key，或切到「MCP 伴随」直接把原图传给外部多模态 Agent。',
        });
      }
      const ocrModel =
        String(body.ocrModel || '').trim() ||
        process.env.FORGE_OCR_MODEL ||
        (isLocalBaseUrl(baseUrl) ? 'qwen2.5vl:7b' : 'Qwen/Qwen2.5-VL-72B-Instruct');
      const ocrPrompt =
        String(body.prompt || '').trim() ||
        '请准确识别并理解这张学习照片/截图的内容，输出干净 Markdown（不要用 ```markdown 包裹）：\n' +
        '1. 逐字转写题目文字、已知条件与推导步骤，数学/化学公式统一用标准 LaTeX（行内 $...$，独立 $$...$$）；\n' +
        '2. 若图中包含任何无法仅靠纯文字还原的学科图示（如生物细胞/代谢通路/解剖图、化学分子结构式/反应机理/实验装置图、物理受力/电路/光路图、几何/函数曲线或工程示意图），请额外用【图示结构】小节忠实描述其中的空间位置、连接/层级关系、箭头流向、关键标注与数值；\n' +
        '3. 严格忠实于原图，不编造图中不存在的数据；若某处模糊无法辨认，请明确标出「[模糊待确认]」。';

      const llmRes = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: ocrModel,
          temperature: 0.1,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: ocrPrompt },
                { type: 'image_url', image_url: { url: imageDataUrl } },
              ],
            },
          ],
        }),
      });
      if (!llmRes.ok) {
        const errTxt = await llmRes.text().catch(() => '');
        return sendJson(res, 502, { error: `视觉 OCR 返回 HTTP ${llmRes.status}: ${errTxt.slice(0, 200)}` });
      }
      const llmJson = await llmRes.json();
      const text = String(llmJson.choices?.[0]?.message?.content || '')
        .replace(/^```(?:markdown|md)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      return sendJson(res, 200, { ok: true, text, model: ocrModel });
    }

    // --- KB Forge Studio Routes (Standalone One-Time Textbook Processing) ---
    if (method === 'GET' && pathname === '/api/forge/job') {
      return sendJson(res, 200, { job: forgeJob });
    }

    if (method === 'POST' && pathname === '/api/forge/inspect') {
      const body = await readBody(req);
      const pdfPath = String(body.pdf || '').trim();
      if (!pdfPath || !fs.existsSync(pdfPath)) {
        return sendJson(res, 400, { error: '找不到指定的本地 PDF 文件路径' });
      }
      const py = resolvePythonBin();
      const out = await new Promise((resolve, reject) => {
        const child = spawn(py, [path.join(__dirname, 'forge', 'stage1_parse.py'), '--pdf', pdfPath, '--inspect-toc'], {
          cwd: __dirname,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
        child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve(stdout) : reject(new Error(stderr || `exit ${code}`))));
      });
      const jsonLine = out.trim().split(/\r?\n/).pop();
      return sendJson(res, 200, JSON.parse(jsonLine));
    }

    if (method === 'POST' && pathname === '/api/forge/start') {
      const body = await readBody(req);
      if (forgeJob.status === 'running') {
        return sendJson(res, 409, { error: '已有教材正在加工中，请等待当前任务完成' });
      }
      const engine = String(body.engine || 'qwen-vl').trim();
      const pdf = String(body.pdf || '').trim();
      const mineruZip = String(body.mineruZip || '').trim();
      const mineruToken = String(body.mineruToken || process.env.MINERU_API_TOKEN || '').trim();
      const pageOffset = String(Number(body.pageOffset) || 0);
      const courseId = String(body.courseId || '').trim();
      const courseTitle = String(body.courseTitle || courseId).trim();
      const chapter = String(body.chapter || 'ch01').trim();
      if (!['qwen-vl', 'mineru', 'mineru-zip'].includes(engine)) return sendJson(res, 400, { error: '未知加工引擎' });
      if (![courseId, chapter].every(isPackId)) return sendJson(res, 400, { error: '课程与章节 ID 须为 1–64 个字母、数字、汉字、下划线或短横线' });
      const chapterTitle = String(body.chapterTitle || chapter).trim();
      const pages = String(body.pages || '').trim();
      const forceOcr = Boolean(body.forceOcr);
      const windowSize = String(Math.max(1, Math.min(4, Number(body.windowSize) || 3)));
      const { apiKey, baseUrl, model } = resolveDirectLlm(body);
      const ocrModel = String(body.ocrModel || process.env.FORGE_OCR_MODEL || 'Qwen/Qwen3-VL-8B-Instruct').trim();
      const ocrBaseUrl = String(body.ocrBaseUrl || process.env.FORGE_OCR_BASE || baseUrl).trim().replace(/\/+$/, '');
      let ocrApiKey = '';
      if (isLocalBaseUrl(ocrBaseUrl)) {
        ocrApiKey = 'local';
      } else if (String(body.ocrApiKey || '').trim()) {
        ocrApiKey = String(body.ocrApiKey).trim();
      } else if (process.env.FORGE_OCR_KEY && sameOrigin(ocrBaseUrl, process.env.FORGE_OCR_BASE || DEFAULT_LLM_BASE)) {
        ocrApiKey = String(process.env.FORGE_OCR_KEY).trim();
      } else if (sameOrigin(ocrBaseUrl, baseUrl)) {
        ocrApiKey = apiKey;
      }

      if (engine === 'mineru-zip') {
        if (!mineruZip || !fs.existsSync(mineruZip)) return sendJson(res, 400, { error: 'MinerU ZIP 文件不存在' });
      } else {
        if (!pdf || !fs.existsSync(pdf)) return sendJson(res, 400, { error: 'PDF 文件不存在' });
        if (engine === 'mineru' && !mineruToken) {
          return sendJson(res, 400, { error: '使用 MinerU 云端引擎需要填写 MINERU_API_TOKEN（可在 mineru.net 免费申请）' });
        }
      }
      if (!fs.statSync(engine === 'mineru-zip' ? mineruZip : pdf).isFile()) return sendJson(res, 400, { error: '请选择文件，不可使用目录' });
      if (!Number.isInteger(+windowSize) || !Number.isInteger(+pageOffset)) return sendJson(res, 400, { error: '窗口大小与页码偏移必须为整数' });

      Object.assign(forgeJob, {
        status: 'running',
        stage: 'stage1',
        courseId,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        logs: [`[forge] 启动加工: engine=${engine} course=${courseId} chapter=${chapter} pages=${pages || 'all'} forceOcr=${forceOcr}`],
        report: null,
        error: null,
      });

      const py = resolvePythonBin();
      const envExtra = {
        FORGE_OCR_KEY: ocrApiKey,
        FORGE_OCR_BASE: ocrBaseUrl,
        FORGE_OCR_MODEL: ocrModel,
        FORGE_LLM_KEY: apiKey,
        FORGE_LLM_BASE: baseUrl,
        FORGE_LLM_MODEL: model,
        MINERU_API_TOKEN: mineruToken,
      };

      (async () => {
        try {
          if (engine === 'mineru' || engine === 'mineru-zip') {
            const mArgs = [path.join(__dirname, 'forge', 'stage1_mineru.py'), '--course', courseId];
            if (engine === 'mineru-zip') {
              mArgs.push('--mineru-zip', mineruZip, '--page-offset', pageOffset);
            } else {
              mArgs.push('--pdf', pdf);
              if (pages) mArgs.push('--pages', pages);
            }
            await runSubprocess(py, mArgs, envExtra);
          } else {
            const s1Args = [path.join(__dirname, 'forge', 'stage1_parse.py'), '--course', courseId, '--pdf', pdf];
            if (pages) s1Args.push('--pages', pages);
            if (forceOcr) s1Args.push('--force-ocr');
            await runSubprocess(py, s1Args, envExtra);
          }

          forgeJob.stage = 'stage2';
          const s2Args = [
            path.join(__dirname, 'forge', 'stage2_refine.mjs'),
            '--course', courseId,
            '--chapter', chapter,
            '--title', chapterTitle,
            '--window-size', windowSize,
            '--concurrency', '3',
          ];
          if (forceOcr && engine === 'qwen-vl') s2Args.push('--force-ocr');
          await runSubprocess(process.execPath, s2Args, envExtra);

          forgeJob.stage = 'stage3';
          const s3Args = [
            path.join(__dirname, 'forge', 'stage3_index.mjs'),
            '--course', courseId,
            '--title', courseTitle,
          ];
          await runSubprocess(process.execPath, s3Args, envExtra);

          const repPath = path.join(STUDY_ROOT, 'kb', courseId, 'index', 'build_report.json');
          forgeJob.report = fs.existsSync(repPath) ? JSON.parse(fs.readFileSync(repPath, 'utf8')) : null;
          forgeJob.status = 'done';
          forgeJob.stage = 'done';
          forgeJob.finishedAt = new Date().toISOString();
          forgeJob.logs.push(`[forge] 加工完成！status=${forgeJob.report?.status || 'ok'}`);
        } catch (err) {
          forgeJob.status = 'error';
          forgeJob.error = err.message;
          forgeJob.finishedAt = new Date().toISOString();
          forgeJob.logs.push(`[forge] 失败: ${err.message}`);
        }
      })();

      return sendJson(res, 202, { ok: true, job: forgeJob });
    }

    // --- Static Web GUI ---
    if (method === 'GET') {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const full = path.resolve(UI_DIR, rel);
      if (full.startsWith(UI_DIR + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        return serveFile(res, full);
      }
    }

    sendJson(res, 404, { error: 'Not Found' });
  } catch (err) {
    sendJson(res, err.status || 500, { error: err.message || 'Internal Server Error' });
  }
});

server.listen(PORT, HOST, () => {
  const actualPort = server.address().port;
  const pidFile = path.join(STUDY_ROOT, 'server.pid');
  try { fs.writeFileSync(pidFile, String(process.pid), 'utf8'); } catch {}
  const cleanupPid = () => { try { if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) fs.unlinkSync(pidFile); } catch {} };
  process.on('SIGINT', () => { cleanupPid(); process.exit(0); });
  process.on('SIGTERM', () => { cleanupPid(); process.exit(0); });
  console.log(`[study-v4] core-server listening on http://${HOST}:${actualPort} (pid=${process.pid})`);
  console.log(`[study-v4] STUDY_ROOT = ${STUDY_ROOT}`);
});
