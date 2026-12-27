/**
 * P0 Regression Suite for Study v4 (isolated temp STUDY_ROOT):
 *   1. 4 concurrent child processes × 40 addCut calls = 160/160 persisted (0 lost)
 *   2. 2 same-name artifacts created on the same day = both preserved distinctly
 *   3. Corrupted JSONL throws explicit error with line number (no silent drop)
 *   4. MCP study_open_context rejects p999 / missing unit_id with ok:false & no body,
 *      and strictly bounds p22 target_excerpt without spilling into p23/p24.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'study-v4-p0-'));

function runNodeScript(code, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      cwd: ROOT,
      env: { ...process.env, STUDY_ROOT: tmpRoot, ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(`Child exited ${code}: ${err || out}`));
    });
  });
}

function callMcp(requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'mcp-server.mjs')], {
      cwd: ROOT,
      env: { ...process.env, STUDY_ROOT: tmpRoot },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const responses = [];
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) responses.push(JSON.parse(line));
      }
      if (responses.length >= requests.length) child.kill();
    });
    child.on('close', () => resolve(responses));
    child.on('error', reject);
    for (const r of requests) child.stdin.write(JSON.stringify(r) + '\n');
  });
}

async function main() {
  // 1. Concurrent 4 × 40 writes
  const workerCode = `
    import { addCut } from './core/ledger.mjs';
    const ids = [];
    for (let i = 0; i < 40; i++) {
      const item = addCut('stress-course', { title: 'p-' + process.pid + '-' + i });
      ids.push(item.id);
    }
    console.log(JSON.stringify(ids));
  `;
  const results = await Promise.all([0, 1, 2, 3].map(() => runNodeScript(workerCode)));
  const returnedIds = new Set(results.flatMap((r) => JSON.parse(r)));
  assert.equal(returnedIds.size, 160, 'All 160 concurrent writes should return unique IDs');

  const persisted = JSON.parse(
    await runNodeScript(`
      import { listCuts } from './core/ledger.mjs';
      console.log(JSON.stringify(listCuts('stress-course').map(c => c.id)));
    `)
  );
  assert.equal(persisted.length, 160, `Expected 160 persisted cuts, got ${persisted.length}`);
  for (const id of returnedIds) {
    assert.ok(persisted.includes(id), `Missing persisted ID ${id}`);
  }
  console.log('[PASS] 1. Concurrent 4x40 locked JSONL writes: 160/160 intact');

  // 2. Same-name artifacts on same day
  const artCheck = JSON.parse(
    await runNodeScript(`
      import { saveArtifact, listArtifacts, readArtifact } from './core/ledger.mjs';
      const a1 = saveArtifact('stress-course', { title: '同名笔记', body: '第一份正文' });
      const a2 = saveArtifact('stress-course', { title: '同名笔记', body: '第二份正文' });
      const list = listArtifacts('stress-course');
      console.log(JSON.stringify({ f1: a1.file, f2: a2.file, count: list.length, b1: readArtifact('stress-course', a1.file).body.trim(), b2: readArtifact('stress-course', a2.file).body.trim() }));
    `)
  );
  assert.notEqual(artCheck.f1, artCheck.f2);
  assert.equal(artCheck.count, 2);
  assert.equal(artCheck.b1, '第一份正文');
  assert.equal(artCheck.b2, '第二份正文');
  console.log('[PASS] 2. Same-name artifacts preserved without overwrite');

  // 3. Strict JSONL corruption detection
  const corruptPath = path.join(tmpRoot, 'ledger', 'corrupt-course', 'cuts.jsonl');
  fs.mkdirSync(path.dirname(corruptPath), { recursive: true });
  fs.writeFileSync(corruptPath, '{"id":"ok"}\n{broken json\n', 'utf8');
  const corruptErr = await runNodeScript(`
    import { listCuts } from './core/ledger.mjs';
    try { listCuts('corrupt-course'); console.log('NO_ERROR'); }
    catch (e) { console.log(e.code + ':line=' + e.line); }
  `);
  assert.equal(corruptErr, 'ECORRUPT_JSONL:line=2');
  console.log('[PASS] 3. Corrupted JSONL throws explicit error with line number');

  // 4. MCP strict localization (p999, bad unit_id, bounded p22)
  const mcpRes = await callMcp([
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'study_open_context', arguments: { course_id: 'linear-algebra', anchor: 'p999' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'study_open_context', arguments: { course_id: 'linear-algebra', unit_id: 'u-does-not-exist' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'study_open_context', arguments: { course_id: 'linear-algebra', anchor: 'p22' } } },
  ]);
  const r1 = JSON.parse(mcpRes[0].result.content[0].text);
  const r2 = JSON.parse(mcpRes[1].result.content[0].text);
  const r3 = JSON.parse(mcpRes[2].result.content[0].text);
  assert.equal(r1.ok, false);
  assert.equal(r1.target_excerpt, undefined);
  assert.equal(r2.ok, false);
  assert.equal(r2.target_excerpt, undefined);
  assert.equal(r3.ok, true);
  assert.ok(r3.target_excerpt.includes('<!-- p22 -->'));
  assert.ok(!r3.target_excerpt.includes('<!-- p23 -->'), 'p22 target_excerpt must not spill into p23');
  assert.ok(!r3.target_excerpt.includes('<!-- p24 -->'), 'p22 target_excerpt must not spill into p24');
  assert.equal(typeof r3.neighbor_context.after, 'string');
  console.log('[PASS] 4. MCP strict anchor/unit localization & bounded p22 window');

  // 5. Ledger edge cases: updateCut string parts & multiline artifact frontmatter
  const edgeCheck = JSON.parse(
    await runNodeScript(`
      import { addCut, updateCut, saveArtifact, readArtifact } from './core/ledger.mjs';
      const c = addCut('stress-course', { title: '边界切分', parts: 'A, B' });
      const u = updateCut('stress-course', c.id, { parts: 'X，Y\\nZ' });
      const a = saveArtifact('stress-course', { title: '第一行\\n第二行', body: '正文' });
      const r = readArtifact('stress-course', a.file);
      console.log(JSON.stringify({ parts: u.parts, title: r.meta.title, body: r.body.trim() }));
    `)
  );
  assert.deepEqual(edgeCheck.parts, ['X', 'Y', 'Z']);
  assert.equal(edgeCheck.title, '第一行 第二行');
  assert.equal(edgeCheck.body, '正文');
  console.log('[PASS] 5. updateCut string parts & multiline frontmatter round-trip');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log('ALL P0 REGRESSION TESTS PASSED.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
