#!/usr/bin/env node
/**
 * KB Forge — Stage 3: Build Manifest & Quality Inspection Report.
 *
 * Usage:
 *   node forge/stage3_index.mjs --course linear-algebra --title "高等代数"
 */
import '../core/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { courseKbDir, ensureDir, readJson, writeJsonAtomic, readJsonl } from '../core/store.mjs';
import { listNavFiles } from '../core/kb.mjs';

const { values } = parseArgs({
  options: {
    course: { type: 'string' },
    title: { type: 'string', default: '' },
    subtitle: { type: 'string', default: '' },
  },
});

if (!values.course) {
  console.error('Usage: node forge/stage3_index.mjs --course <id> [--title "课程名"]');
  process.exit(1);
}

const courseId = values.course;
const kbDir = courseKbDir(courseId);
const indexDir = ensureDir(path.join(kbDir, 'index'));
const navFiles = listNavFiles(courseId);
const units = readJsonl(path.join(indexDir, 'units.jsonl'));
const figures = readJson(path.join(kbDir, 'assets', 'figures.json'), []);
const ignored = readJson(path.join(kbDir, 'parsed', 'ignored_pages.json'), []);

const missingAssets = [];
const braceIssues = [];
const unitIssues = [];
const contentQaIssues = [];
const chapters = [];
const anchorsByFile = new Map();

function readPngSize(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(24);
    fs.readSync(fd, buf, 0, 24, 0);
    fs.closeSync(fd);
    if (buf.toString('ascii', 1, 4) !== 'PNG') return null;
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } catch {
    return null;
  }
}

// Content QA 1: Check cropped figures against full-page scan dimensions (catch full-page scan leaks)
for (const f of figures) {
  const figPath = path.join(kbDir, 'assets', f.file || '');
  const figSize = readPngSize(figPath);
  const pageNum = Number(f.pdf_page || 0);
  const pageImgPath = pageNum ? path.join(kbDir, 'parsed', 'pages', `p${String(pageNum).padStart(3, '0')}.png`) : '';
  const pageSize = pageImgPath && fs.existsSync(pageImgPath) ? readPngSize(pageImgPath) : null;
  if (figSize && pageSize && pageSize.width > 0 && pageSize.height > 0) {
    const areaRatio = (figSize.width * figSize.height) / (pageSize.width * pageSize.height);
    if (areaRatio > 0.55) {
      contentQaIssues.push({
        severity: 'error',
        type: 'full_page_figure_leak',
        location: f.file,
        detail: `插图面积占整页 ${Math.round(areaRatio * 100)}%，疑似整页扫描底图误抽为插图`,
      });
    }
  }
}

for (const nf of navFiles) {
  const full = path.join(kbDir, 'nav', nf.file);
  const md = fs.readFileSync(full, 'utf8');
  const anchors = [...md.matchAll(/<!--\s*(p\d+[a-z0-9_-]*)\s*-->/gi)].map((m) => m[1]);
  anchorsByFile.set(nf.file, new Set(anchors));
  const imgRefs = [...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => path.basename(m[1]));

  for (const img of imgRefs) {
    if (!fs.existsSync(path.join(kbDir, 'assets', img))) {
      missingAssets.push({ nav_file: nf.file, asset: img });
    }
  }

  // Quick LaTeX delimiter check (odd unescaped $ count per line)
  const lines = md.split(/\r?\n/);
  const headingCounts = new Map();
  lines.forEach((line, idx) => {
    const clean = line.replace(/\$\$/g, '').replace(/\\\$/g, '');
    const count = (clean.match(/\$/g) || []).length;
    if (count % 2 !== 0) {
      braceIssues.push({ nav_file: nf.file, line: idx + 1, sample: line.slice(0, 80) });
    }
    const hm = line.match(/^(#{1,2})\s+(.+?)\s*$/);
    if (hm) {
      const hKey = hm[2].replace(/\s+/g, ' ');
      headingCounts.set(hKey, (headingCounts.get(hKey) || 0) + 1);
    }
  });

  // Content QA 2: Repeated running page headers turned into headings
  for (const [heading, cnt] of headingCounts.entries()) {
    if (cnt >= 2) {
      contentQaIssues.push({
        severity: 'warn',
        type: 'repeated_page_header',
        location: nf.file,
        detail: `标题「${heading}」重复出现 ${cnt} 次，疑似页眉未清洗`,
      });
    }
  }

  // Content QA 3: Mid-sentence truncation right before page breaks
  const pageChunks = md.split(/<!--\s*(p\d+[a-z0-9_-]*)\s*-->/i);
  for (let i = 1; i + 2 < pageChunks.length; i += 2) {
    const curPage = pageChunks[i];
    const nextPage = pageChunks[i + 2];
    const textLines = pageChunks[i + 1]
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('![') && !s.startsWith('<!--') && !s.startsWith('#') && s !== '---');
    const lastLine = textLines[textLines.length - 1] || '';
    if (
      lastLine.length >= 12 &&
      !/[。！？.!?：:;；”’）】)\]$]$/.test(lastLine) &&
      !lastLine.endsWith('$$')
    ) {
      contentQaIssues.push({
        severity: 'warn',
        type: 'cross_page_truncation',
        location: `${nf.file}:${curPage}->${nextPage}`,
        detail: `页末疑似半句截断：「…${lastLine.slice(-24)}」`,
      });
    }
  }

  chapters.push({
    id: nf.file.replace(/\.md$/, ''),
    title: nf.title,
    file: nf.file,
    pages: anchors.length ? `${anchors[0]}-${anchors[anchors.length - 1]}` : '',
    anchor_count: anchors.length,
  });
}

// Strict unit integrity validation + Content QA 4 & 5
const seenIds = new Set();
const idPrefixes = new Set();
for (const u of units) {
  if (!u.unit_id || seenIds.has(u.unit_id)) {
    unitIssues.push({ unit_id: u.unit_id || '(empty)', issue: 'duplicate_or_missing_unit_id' });
  }
  seenIds.add(u.unit_id);
  if (u.unit_id) {
    const pm = String(u.unit_id).match(/^([A-Za-z]+[-_]?)/);
    if (pm) idPrefixes.add(pm[1]);
  }
  if (!Array.isArray(u.page_range) || u.page_range.length === 0) {
    unitIssues.push({ unit_id: u.unit_id, issue: 'page_range_must_be_nonempty_array' });
  }
  if (u.review_reason) unitIssues.push({ unit_id: u.unit_id, issue: u.review_reason });
  const fileAnchors = anchorsByFile.get(u.md_file);
  if (!fileAnchors) {
    unitIssues.push({ unit_id: u.unit_id, issue: `missing_nav_file:${u.md_file}` });
  } else if (Array.isArray(u.page_range) && (!u.page_range.includes(u.md_anchor) || u.page_range.some(p => !fileAnchors.has(p)))) {
    unitIssues.push({ unit_id: u.unit_id, issue: 'invalid_page_range' });
  } else if (!u.md_anchor || !fileAnchors.has(u.md_anchor)) {
    unitIssues.push({ unit_id: u.unit_id, issue: `missing_anchor:${u.md_anchor}_in_${u.md_file}` });
  }

  // Content QA 4: Stub / header-only unit
  const strippedBody = String(u.body || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/\s+/g, '');
  if (strippedBody.length < 18) {
    contentQaIssues.push({
      severity: 'warn',
      type: 'empty_or_stub_unit',
      location: u.unit_id || '(empty)',
      detail: `单元「${u.title || ''}」正文过短（${strippedBody.length} 字），疑似空壳或纯页眉单元`,
    });
  }
}

// Content QA 5: Mixed unit_id naming conventions
if (idPrefixes.size > 1) {
  contentQaIssues.push({
    severity: 'warn',
    type: 'mixed_unit_id_schema',
    location: 'index/units.jsonl',
    detail: `unit_id 命名风格混杂（${[...idPrefixes].join(', ')}），疑似多窗口未统一编号`,
  });
}

const qaByType = {};
for (const q of contentQaIssues) qaByType[q.type] = (qaByType[q.type] || 0) + 1;
const hasBlockingQa = contentQaIssues.some((q) => q.severity === 'error');

const manifest = {
  course_id: courseId,
  title: values.title || courseId,
  subtitle: values.subtitle || 'KB Forge 构建知识包',
  unit_count: units.length,
  figure_count: figures.length,
  updated_at: new Date().toISOString(),
  chapters,
};

const report = {
  course_id: courseId,
  built_at: manifest.updated_at,
  nav_file_count: navFiles.length,
  unit_count: units.length,
  figure_count: figures.length,
  ignored_page_count: ignored.length,
  missing_assets: missingAssets,
  latex_delimiter_warnings: braceIssues,
  unit_integrity_issues: unitIssues,
  content_qa_issues: contentQaIssues,
  content_qa_summary: {
    total_issues: contentQaIssues.length,
    by_type: qaByType,
  },
  status:
    missingAssets.length === 0 && braceIssues.length === 0 && unitIssues.length === 0 && !hasBlockingQa
      ? (contentQaIssues.length === 0 ? 'clean' : 'clean_with_warnings')
      : 'needs_review',
};

writeJsonAtomic(path.join(indexDir, 'manifest.json'), manifest);
writeJsonAtomic(path.join(indexDir, 'build_report.json'), report);

console.log(
  `[stage3] course=${courseId} units=${units.length} figures=${figures.length} ` +
    `ignored=${ignored.length} qa_issues=${contentQaIssues.length} status=${report.status}`
);
