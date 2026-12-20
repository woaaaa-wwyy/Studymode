import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { listCourses, listUnits, readNavFile, searchUnits } from '../core/kb.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'study-kb-check-'));
const requests = [];
try {
  // The MCP server can seed a ledger. Always run it on a copy.
  for (const { id } of listCourses()) {
    const units = listUnits(id);
    if (!units.length) continue;
    for (const sub of ['nav', 'index']) {
      const rel = path.join('kb', id, sub);
      fs.cpSync(path.join(process.env.STUDY_ROOT || path.join(root, 'data'), rel), path.join(tmp, rel), { recursive: true });
    }
    assert.equal(new Set(units.map(u => u.unit_id)).size, units.length, id + ': duplicate ID');
    for (const u of units) {
      const text = readNavFile(id, u.md_file).content;
      const marks = [...text.matchAll(/<!--\s*(p\d+[a-z0-9_-]*)\s*-->/gi)].map(m => m[1]);
      assert.ok(Array.isArray(u.page_range) && u.page_range.includes(u.md_anchor), u.unit_id);
      for (const p of u.page_range) assert.ok(marks.includes(p), id + ' missing ' + p);
      requests.push({ id, u });
    }
    console.log(id, units.length);
  }
  assert.ok(requests.length);
  const input = requests.map(({ id, u }, n) => JSON.stringify({ jsonrpc: '2.0', id: n + 1,
    method: 'tools/call', params: { name: 'study_open_context', arguments: { course_id: id, unit_id: u.unit_id } }
  })).join('\n') + '\n';
  const res = spawnSync(process.execPath, [path.join(root, 'mcp-server.mjs')], {
    input, encoding: 'utf8', maxBuffer: 48 * 1024 * 1024, timeout: 30000, env: { ...process.env, STUDY_ROOT: tmp }
  });
  assert.equal(res.status, 0, res.stderr);
  const answers = res.stdout.trim().split(/\r?\n/).map(x => JSON.parse(x));
  assert.equal(answers.length, requests.length);
  const compact = text => text.replace(/<!--.*?-->|\s|\x60{3}(markdown)?/g, '');
  const seen = new Set();
  for (const reply of answers) {
    assert.ok(!seen.has(reply.id));
    seen.add(reply.id);
    const { id, u } = requests[reply.id - 1];
    const data = JSON.parse(reply.result.content[0].text);
    assert.equal(data.ok, true, data.error);
    assert.equal(data.anchor, u.md_anchor);
    assert.equal(data.nav_file, u.md_file);
    // A valid page number alone does not establish that the extract came from that page.
    const prefix = compact(u.body || '').slice(0, 38);
    if (prefix.length >= 24 && ['tongji-calculus', 'tongji-linalg', 'cheng-physics', 'husserl-ideas'].includes(id)) {
      const doc = compact(readNavFile(id, u.md_file).content);
      if (doc.includes(prefix)) assert.ok(compact(data.target_excerpt).includes(prefix), id + ': wrong page ' + u.unit_id);
    }
  }
  for (const [id, q, p] of [['tongji-calculus','拉格朗日中值定理','p141'], ['tongji-calculus','柯西中值定理','p144'], ['cheng-physics','平行轴定理','p134']]) {
    if (requests.some(x => x.id === id)) assert.equal(searchUnits(id, { q })[0]?.md_anchor, p, q);
  }
  console.log('MCP round-trip OK:', seen.size);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
