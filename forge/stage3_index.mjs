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
const chapters = [];
const anchorsByFile = new Map();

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
  lines.forEach((line, idx) => {
    const clean = line.replace(/\$\$/g, '').replace(/\\\$/g, '');
    const count = (clean.match(/\$/g) || []).length;
    if (count % 2 !== 0) {
      braceIssues.push({ nav_file: nf.file, line: idx + 1, sample: line.slice(0, 80) });
    }
  });

  chapters.push({
    id: nf.file.replace(/\.md$/, ''),
    title: nf.title,
    file: nf.file,
    pages: anchors.length ? `${anchors[0]}-${anchors[anchors.length - 1]}` : '',
    anchor_count: anchors.length,
  });
}

// Strict unit integrity validation: unique unit_id, array page_range, existing md_file & bare md_anchor
const seenIds = new Set();
for (const u of units) {
  if (!u.unit_id || seenIds.has(u.unit_id)) {
    unitIssues.push({ unit_id: u.unit_id || '(empty)', issue: 'duplicate_or_missing_unit_id' });
  }
  seenIds.add(u.unit_id);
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
}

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
  status: missingAssets.length === 0 && braceIssues.length === 0 && unitIssues.length === 0 ? 'clean' : 'needs_review',
};

writeJsonAtomic(path.join(indexDir, 'manifest.json'), manifest);
writeJsonAtomic(path.join(indexDir, 'build_report.json'), report);

console.log(
  `[stage3] course=${courseId} units=${units.length} figures=${figures.length} ` +
    `ignored=${ignored.length} status=${report.status}`
);
