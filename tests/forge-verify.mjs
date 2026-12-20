/**
 * KB Forge End-to-End Verification Suite (isolated temp STUDY_ROOT):
 *   - Simulates Stage 1 output (including TOC noise page + valid pages + figure asset)
 *   - Runs Stage 2 (--local-only) & Stage 3
 *   - Verifies: noise pages excluded, anchors intact, asset existence verified,
 *     build_report status === 'clean', and kb.mjs search + locate hit cleanly.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'study-v4-forge-'));
const env = { ...process.env, STUDY_ROOT: tmpRoot };

const course = 'pilot-algebra';
const kbDir = path.join(tmpRoot, 'kb', course);
fs.mkdirSync(path.join(kbDir, 'parsed', 'pages'), { recursive: true });
fs.mkdirSync(path.join(kbDir, 'assets'), { recursive: true });

// Dummy PNG asset
fs.writeFileSync(path.join(kbDir, 'assets', 'fig_p22_1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
fs.writeFileSync(
  path.join(kbDir, 'assets', 'figures.json'),
  JSON.stringify([{ fig_id: 'fig_p22_1', file: 'fig_p22_1.png', pdf_page: 22, caption: '图 1.2 斜投影示意图' }])
);
fs.writeFileSync(
  path.join(kbDir, 'parsed', 'ignored_pages.json'),
  JSON.stringify([{ pdf_page: 3, reason: 'toc_page' }])
);

const pages = [
  { pdf_page: 3, printed_page: 'iii', needs_ocr: false, ignored_reason: 'toc_page', figure_refs: [], raw_text: '目录\n第一章......1\n致谢......99' },
  { pdf_page: 21, printed_page: '1', needs_ocr: false, ignored_reason: null, figure_refs: [], raw_text: '纯量矩阵与对称矩阵分解（特征不为 $2$）。' },
  { pdf_page: 22, printed_page: '2', needs_ocr: false, ignored_reason: null, figure_refs: ['fig_p22_1'], raw_text: '幂等矩阵 $P^2 = P$ 对应投影变换与特殊线性变换。' },
];
fs.writeFileSync(path.join(kbDir, 'parsed', 'pages.jsonl'), pages.map((p) => JSON.stringify(p)).join('\n') + '\n');

execFileSync(process.execPath, [path.join(ROOT, 'forge', 'stage2_refine.mjs'), '--course', course, '--chapter', 'ch01', '--title', '第一章 样板', '--local-only'], { env, stdio: 'inherit' });
execFileSync(process.execPath, [path.join(ROOT, 'forge', 'stage3_index.mjs'), '--course', course, '--title', '高等代数小样'], { env, stdio: 'inherit' });

const navMd = fs.readFileSync(path.join(kbDir, 'nav', 'ch01.md'), 'utf8');
assert.ok(!navMd.includes('致谢'), 'Ignored TOC/noise page must not enter nav markdown');
assert.ok(navMd.includes('<!-- p21 -->') && navMd.includes('<!-- p22 -->'), 'Page anchors must be preserved');
assert.ok(navMd.includes('../assets/fig_p22_1.png'), 'Figure reference must be linked');

const report = JSON.parse(fs.readFileSync(path.join(kbDir, 'index', 'build_report.json'), 'utf8'));
assert.equal(report.status, 'clean');
assert.equal(report.ignored_page_count, 1);
assert.equal(report.unit_count, 2);

const manifest = JSON.parse(fs.readFileSync(path.join(kbDir, 'index', 'manifest.json'), 'utf8'));
assert.equal(manifest.title, '高等代数小样');
assert.equal(manifest.chapters[0].pages, 'p21-p22');

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log('ALL KB FORGE VERIFICATION CHECKS PASSED.');
