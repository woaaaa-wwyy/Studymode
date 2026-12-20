import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { forgeEndpoint } from '../core/forge-config.mjs';

const exec = promisify(execFile);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'study-ocr-check-'));
const kb = path.join(tmp, 'kb', 'fixture');
const parsed = path.join(kb, 'parsed');
const page = path.join(parsed, 'page.png');
const records = path.join(parsed, 'pages.jsonl');
const index = path.join(kb, 'index', 'units.jsonl');
const nav = path.join(kb, 'nav', 'ch01.md');
const script = name => fileURLToPath(new URL('../forge/' + name + '.mjs', import.meta.url));
let calls = 0;
let output = '[{"title":"fixture","md_anchor":"<!-- p1 -->","page_range":"1"}]';
const auth = [];
const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  auth.push(req.headers.authorization);
  const body = JSON.parse(raw);
  const content = Array.isArray(body.messages[0].content) ? 'sample text ' + (++calls) : output;
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
});
try {
  const creds = { STUDY_LLM_KEY: 'fake-main', FORGE_OCR_BASE: 'https://other.invalid/v1', SILICONFLOW_API_KEY: 'fake-sf' };
  assert.equal(forgeEndpoint('OCR', creds).key, '');
  assert.equal(forgeEndpoint('OCR', { ...creds, FORGE_OCR_KEY: 'fake-own' }).key, 'fake-own');
  assert.equal(forgeEndpoint('OCR', { ...creds, FORGE_OCR_KEY: '', FORGE_OCR_BASE: 'https://api.siliconflow.cn/v1' }).key, '');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const env = { ...process.env, STUDY_ROOT: tmp, FORGE_LLM_BASE: url, FORGE_OCR_BASE: url,
    FORGE_OCR_MODEL: 'a', FORGE_LLM_KEY: 'fake-main', FORGE_OCR_KEY: 'fake-ocr' };
  const run = (name = 'stage2_refine') => exec(process.execPath, [script(name), '--course', 'fixture'], { env, timeout: 15000 });
  fs.mkdirSync(parsed, { recursive: true });
  fs.writeFileSync(records, JSON.stringify({ pdf_page: 1, page_image: 'parsed/page.png', needs_ocr: true }));
  fs.writeFileSync(page, 'book-a');
  fs.writeFileSync(path.join(parsed, 'ocr_cache.json'), '{"p1":"unverified old text"}');
  await run();
  assert.equal(calls, 1);
  assert.equal(JSON.parse(fs.readFileSync(index)).md_anchor, 'p1');
  await run();
  assert.equal(calls, 1);
  fs.writeFileSync(page, 'book-b');
  await run();
  assert.equal(calls, 2);
  assert.match(fs.readFileSync(nav, 'utf8'), /sample text 2/);
  env.FORGE_OCR_MODEL = 'b';
  await run();
  assert.equal(calls, 3);
  for (output of ['invalid JSON', '[]', '[{"title":"wrong","md_anchor":"p999"}]']) {
    await run();
    await run('stage3_index');
    assert.equal(JSON.parse(fs.readFileSync(index)).review_reason, 'invalid_model_index');
    assert.equal(JSON.parse(fs.readFileSync(path.join(kb,'index','build_report.json'))).status, 'needs_review');
  }
  assert.ok(auth.every(v => v === 'Bearer local'));
  const previous = fs.readFileSync(nav, 'utf8');
  fs.writeFileSync(records, '');
  await assert.rejects(run(), /没有可用教材页/);
  assert.equal(fs.readFileSync(nav, 'utf8'), previous);
  console.log('Forge cache, credential isolation, malformed index and empty input OK');
} finally {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
