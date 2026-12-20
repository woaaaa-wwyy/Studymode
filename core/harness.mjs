import crypto from 'node:crypto';
import { getFullLedger } from './ledger.mjs';
import { searchUnits } from './kb.mjs';

const HTTP_SCHEME = 'http' + '://';

function resolveDshBase() {
  if (process.env.DSH_API_BASE) {
    return String(process.env.DSH_API_BASE).replace(/\/+$/, '');
  }
  const host = process.env.DSH_HOST || '127.0.0.1';
  const port = process.env.DSH_PORT || '3000';
  return `${HTTP_SCHEME}${host}:${port}`;
}

/**
 * DSH (DeepSeek Harness) Session Relay Client
 * Wire contract verified against ide-bridge/vscode-extension/dshApi.js:
 *   POST /api/<method> { type: 'client-request', rpcId, method, payload }
 *   Response: { type: 'server-response', rpcId, result: { ok: true, value } | { ok: false, error } }
 */
export class DshRelayClient {
  constructor(baseUrl = resolveDshBase(), fetchFn = globalThis.fetch) {
    this.base = String(baseUrl).replace(/\/+$/, '');
    this.fetchFn = fetchFn;
  }

  async _call(method, payload) {
    const rpcId = crypto.randomUUID();
    const res = await this.fetchFn(`${this.base}/api/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload }),
    });
    if (!res.ok) {
      let text = '';
      try { text = await res.text(); } catch { /* ignore */ }
      throw new Error(`DSH ${method} HTTP ${res.status}${text ? `: ${text}` : ''}`);
    }
    const env = await res.json();
    if (!env || env.type !== 'server-response' || !env.result) {
      throw new Error(`DSH ${method}: unexpected response shape`);
    }
    if (env.result.ok !== true) {
      const err = env.result.error || {};
      throw new Error(err.message || err.code || `DSH ${method} failed`);
    }
    return env.result.value;
  }

  async ping() {
    await this._call('session.list', {});
    return { ok: true, base: this.base };
  }

  async listSessions() {
    const value = await this._call('session.list', {});
    const items = Array.isArray(value?.items) ? value.items : [];
    return items
      .filter((s) => s && typeof s.sessionId === 'string')
      .map((s) => ({
        id: s.sessionId,
        title: typeof s.cwd === 'string' ? s.cwd : s.sessionId.slice(0, 12),
        updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : null,
      }));
  }

  async prompt(sessionId, text, mode = 'queue') {
    await this._call('session.prompt', {
      sessionId,
      mode,
      content: [{ type: 'text', text: String(text) }],
    });
    return { ok: true };
  }

  async history(sessionId, sinceSeq = 0) {
    const value = await this._call('session.history', { sessionId });
    const events = Array.isArray(value?.events) ? value.events : [];
    const messages = [];
    for (const entry of events) {
      const ev = entry && typeof entry === 'object' && entry.event ? entry.event : entry;
      if (!ev || typeof ev.seq !== 'number' || typeof ev.type !== 'string') continue;
      if (sinceSeq && ev.seq <= sinceSeq) continue;
      const msg = extractMessage(ev);
      if (msg) messages.push(msg);
    }
    return { messages };
  }
}

function extractMessage(ev) {
  const joinBlocks = (blocks) =>
    (Array.isArray(blocks) ? blocks : [])
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');

  if (ev.type === 'user/message') {
    return {
      seq: ev.seq,
      role: 'user',
      text: joinBlocks(ev.data?.content),
      time: ev.time || null,
    };
  }
  if (ev.type === 'assistant/message') {
    return {
      seq: ev.seq,
      role: 'assistant',
      text: joinBlocks(ev.data?.message?.content),
      time: ev.time || null,
    };
  }
  return null;
}

/**
 * Builds a structured epistemic context envelope so any full-powered harness
 * (DSH, Codex, Claude Code) receives grounded anchors + active ledger state
 * without needing fragile raw-chunk stuffing.
 */
export function buildHarnessEnvelope({ courseId, navFile, anchor, quote, userPrompt, action = 'probe' }) {
  const ledger = getFullLedger(courseId);
  const openSuspensions = ledger.suspensions.filter((s) => s.status === 'open' || s.status === 'probing').slice(0, 4);
  const recentCuts = ledger.cuts.slice(0, 3);
  const recentScopes = ledger.scopes.slice(0, 3);
  const relatedUnits = quote ? searchUnits(courseId, { q: quote.slice(0, 80), limit: 3 }) : [];

  const lines = [
    `[Study v4 · 认识论工作台上下文 | mode=${action}]`,
    `- 课程: ${courseId}${navFile ? ` · 文档: ${navFile}` : ''}${anchor ? ` · 锚点: ${anchor}` : ''}`,
  ];

  if (quote) {
    lines.push(`- 选中原文:\n> ${quote.trim().replace(/\r?\n/g, '\n> ')}`);
  }

  if (relatedUnits.length) {
    lines.push(
      `- 命中逻辑单元: ${relatedUnits
        .map((u) => `${u.unit_id}「${u.title}」(${(Array.isArray(u.page_range) ? u.page_range : [u.page_range || '']).filter(Boolean).join('-')})`)
        .join('；')}`
    );
  }

  if (recentCuts.length) {
    lines.push(`- 当前切分 (Cuts): ${recentCuts.map((c) => `[${c.id}] ${c.title}`).join('；')}`);
  }
  if (openSuspensions.length) {
    lines.push(`- 活跃悬置 (Suspensions): ${openSuspensions.map((s) => `[${s.id}|${s.status}] ${s.question}`).join('；')}`);
  }
  if (recentScopes.length) {
    lines.push(`- 已知失效边界 (Scopes): ${recentScopes.map((s) => `[${s.id}] ${s.claim}`).join('；')}`);
  }

  lines.push(
    '',
    '请区分 [source_grounded]（严格对应教材锚点）与 [model_inference]（推演/反例/补充）；若需要验证反例或数值计算，可直接动用你的 harness 工具。',
    '',
    `用户问题：\n${String(userPrompt || '').trim()}`
  );

  return lines.join('\n');
}
