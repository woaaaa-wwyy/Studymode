import os from 'node:os';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'study-loop-'));
const env = { ...process.env, STUDY_ROOT: DATA_DIR, STUDY_HOST: '127.0.0.1', STUDY_PORT: '0' };
let BASE;

async function waitForServer(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Temporary server startup timeout')), 12000);
    const fail = error => { clearTimeout(timer); reject(error); };
    child.once('error', fail);
    child.once('exit', code => fail(new Error('Server exited: ' + code)));
    let text = '';
    child.stdout.on('data', buf => {
      text += buf.toString();
      const m = text.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
  });
}

async function httpJson(method, urlPath, body) {
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

function openSse() {
  return new Promise((resolve, reject) => {
    const events = [];
    const req = http.get(`${BASE}/api/events`, (res) => {
      assert.equal(res.statusCode, 200, 'SSE endpoint should return 200');
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        while (buf.includes('\n\n')) {
          const idx = buf.indexOf('\n\n');
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let evName = 'message';
          let dataStr = '';
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) evName = line.slice(6).trim();
            if (line.startsWith('data:')) dataStr += line.slice(5).trim();
          }
          try {
            events.push({ event: evName, data: JSON.parse(dataStr) });
          } catch {
            events.push({ event: evName, data: dataStr });
          }
        }
      });
      resolve({ req, res, events });
    });
    req.on('error', reject);
  });
}

function createMcpClient() {
  const proc = spawn(process.execPath, [path.join(ROOT, 'mcp-server.mjs')], {
    cwd: ROOT, env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let seq = 1;
  let buf = '';
  const pending = new Map();

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    while (buf.includes('\n')) {
      const idx = buf.indexOf('\n');
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    }
  });

  function call(method, params = {}) {
    const id = seq++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  return {
    call,
    close: () => proc.kill(),
  };
}

// Never attach a write test to a live study server.
let child;
let sse = null;
let mcp = null;

try {
  // Start with a completely empty DATA_DIR so core-server auto-seeds linear-algebra (verifying cold-start reproducibility).
  child = spawn(process.execPath, [path.join(ROOT, 'core-server.mjs')], {
    cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'],
  });
  BASE = await waitForServer(child);
  // 1. Health & courses
  const health = await httpJson('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.studyRoot, DATA_DIR);
  for (const body of [{ engine: 'unknown' }, { courseId: 'demo', chapter: '../bad' }]) {
    assert.equal((await httpJson('POST', '/api/forge/start', body)).status, 400);
  }
  await httpJson('POST', '/api/active-context', { course_id: 'a', nav_file: 'a.md', anchor: 'p1', quote: 'old' });
  const reset = await httpJson('POST', '/api/active-context', { course_id: 'b' });
  assert.equal(reset.data.activeContext.nav_file, null);
  assert.equal(reset.data.activeContext.quote, '');
  assert.equal(reset.data.activeContext.anchor, '');

  const courses = await httpJson('GET', '/api/courses');
  const ids = courses.data.courses.map((c) => c.id);
  assert.ok(ids.includes('linear-algebra'), 'linear-algebra should be auto-seeded');
  console.log('[PASS] 1. Health & courses live:', ids.join(', '));

  // 2. Open SSE stream
  sse = await openSse();
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(sse.events.some((e) => e.event === 'hello'), 'SSE should emit hello');
  console.log('[PASS] 2. SSE stream connected (/api/events)');

  // 3. Simulate GUI highlight in auto-seeded linear-algebra
  const quote = '若方阵 P 满足 P^2 = P，则称 P 为幂等矩阵';
  const setRes = await httpJson('POST', '/api/active-context', {
    courseId: 'linear-algebra',
    navFile: 'ch01_special_matrices.md',
    anchor: 'p22',
    quote,
  });
  assert.equal(setRes.status, 200);
  console.log('[PASS] 3. GUI active-context updated for linear-algebra @ p22');

  // 4. Spawn MCP client & test zero-copy handoff
  mcp = createMcpClient();
  await mcp.call('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'e2e-test', version: '1.0' },
  });

  const ctxRes = await mcp.call('tools/call', {
    name: 'study_get_active_context',
    arguments: {},
  });
  const ctxPayload = JSON.parse(ctxRes.content[0].text);
  assert.equal(ctxPayload.active_context.course_id, 'linear-algebra');
  assert.equal(ctxPayload.active_context.quote, quote);
  console.log('[PASS] 4. MCP study_get_active_context matched GUI highlight verbatim');

  const searchRes = await mcp.call('tools/call', {
    name: 'study_search_kb',
    arguments: { course_id: 'linear-algebra', query: '幂等 投影', limit: 4 },
  });
  const searchPayload = JSON.parse(searchRes.content[0].text);
  assert.ok(Array.isArray(searchPayload.units) && searchPayload.units.length > 0, 'Should return linear-algebra units');
  console.log('[PASS] 5. MCP study_search_kb returned', searchPayload.units.length, 'linear-algebra units');

  // 5. MCP writes to Epistemic Ledger -> expect SSE external-sync push!
  const beforeLen = sse.events.length;
  const writeRes = await mcp.call('tools/call', {
    name: 'study_record_epistemic',
    arguments: {
      course_id: 'linear-algebra',
      kind: 'suspension',
      question: '[E2E] 幂等矩阵在什么条件下才是正交投影？',
      tension: '幂等性 vs 对称/厄米性',
      anchor: 'p22',
      author: 'mcp-e2e',
    },
  });
  const writePayload = JSON.parse(writeRes.content[0].text);
  assert.ok(writePayload.item && writePayload.item.id, 'MCP write should return created item');

  // Wait up to 2s for fs.watch debounce -> SSE broadcast
  const deadline = Date.now() + 2000;
  let syncEv = null;
  while (Date.now() < deadline) {
    syncEv = sse.events
      .slice(beforeLen)
      .find((e) => e.event === 'ledger:update' && e.data?.courseId === 'linear-algebra');
    if (syncEv) break;
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.ok(syncEv, 'SSE should receive ledger:update for linear-algebra after MCP write');
  console.log('[PASS] 6. MCP write triggered live SSE push:', JSON.stringify(syncEv.data));

  console.log('ALL 6 MCP + GUI + SSE CLOSED-LOOP CHECKS PASSED');
} finally {
  if (mcp) mcp.close();
  if (sse) sse.req.destroy();
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 4 });
}
