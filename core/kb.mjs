import fs from 'node:fs';
import path from 'node:path';
import { STUDY_ROOT, courseKbDir, ensureDir, readJson, readJsonl, mutateJsonl, makeId } from './store.mjs';

export function listCourses() {
  const kbRoot = path.join(STUDY_ROOT, 'kb');
  if (!fs.existsSync(kbRoot)) return [];
  const entries = fs.readdirSync(kbRoot, { withFileTypes: true });
  const courses = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const manifest = readJson(path.join(kbRoot, ent.name, 'index', 'manifest.json'), null);
    courses.push({
      id: ent.name,
      title: manifest?.title || ent.name,
      subtitle: manifest?.subtitle || '',
      chapters: manifest?.chapters || [],
      unitCount: manifest?.unit_count ?? 0,
      updatedAt: manifest?.updated_at || null,
    });
  }
  courses.sort((a, b) => (b.unitCount > 0) - (a.unitCount > 0) || b.unitCount - a.unitCount || a.id.localeCompare(b.id));
  return courses;
}

export function getManifest(courseId) {
  const dir = courseKbDir(courseId);
  return readJson(path.join(dir, 'index', 'manifest.json'), {
    course_id: courseId,
    title: courseId,
    chapters: [],
    unit_count: 0,
  });
}

export function listNavFiles(courseId) {
  const navDir = path.join(courseKbDir(courseId), 'nav');
  if (!fs.existsSync(navDir)) return [];
  return fs
    .readdirSync(navDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((file) => {
      const full = path.join(navDir, file);
      const firstLine = fs.readFileSync(full, 'utf8').split(/\r?\n/).find((l) => l.startsWith('# ')) || '';
      return {
        file,
        title: firstLine.replace(/^#\s+/, '').trim() || file.replace(/\.md$/, ''),
      };
    });
}

export function readNavFile(courseId, filename) {
  const safeName = path.basename(filename);
  const full = path.join(courseKbDir(courseId), 'nav', safeName);
  if (!fs.existsSync(full)) return null;
  const content = fs.readFileSync(full, 'utf8');
  return { file: safeName, content };
}

export function resolveAssetPath(courseId, filename) {
  const safeName = path.basename(filename);
  const full = path.join(courseKbDir(courseId), 'assets', safeName);
  if (!fs.existsSync(full)) return null;
  return full;
}

export function listUnits(courseId) {
  const unitsPath = path.join(courseKbDir(courseId), 'index', 'units.jsonl');
  return readJsonl(unitsPath);
}

export function getUnit(courseId, unitId) {
  return listUnits(courseId).find((u) => u.unit_id === unitId) || null;
}

function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const latin = s.match(/[a-z0-9_]+/g) || [];
  const cjk = s.match(/[\u4e00-\u9fa5]/g) || [];
  const cjkBigrams = [];
  for (let i = 0; i < cjk.length - 1; i++) {
    cjkBigrams.push(cjk[i] + cjk[i + 1]);
  }
  return [...latin, ...cjk, ...cjkBigrams];
}

/**
 * Deterministic BM25-like search over logical units (excludes noise pages by design).
 */
export function searchUnits(courseId, { q = '', chapter = '', type = '', limit = 8 } = {}) {
  let units = listUnits(courseId);
  if (chapter) units = units.filter((u) => u.chapter === chapter);
  if (type) units = units.filter((u) => u.type === type);

  const queryTokens = tokenize(q);
  if (!queryTokens.length) {
    return units.slice(0, limit);
  }

  const scored = units.map((u) => {
    const haystack = `${u.title || ''} ${u.summary || ''} ${(u.tags || []).join(' ')} ${u.body || ''}`;
    const docTokens = tokenize(haystack);
    const freq = new Map();
    for (const t of docTokens) freq.set(t, (freq.get(t) || 0) + 1);

    let score = 0;
    const titleLower = String(u.title || '').toLowerCase();
    const qLower = String(q || '').toLowerCase().trim();
    if (qLower && titleLower.includes(qLower)) score += 6;
    // An exact concept title should outrank an introduction mentioning it.
    if (qLower && titleLower.trim() === qLower) score += 12;

    for (const qt of queryTokens) {
      const tf = freq.get(qt) || 0;
      if (tf > 0) {
        score += (tf * 2.2) / (tf + 1.2);
      }
    }
    return { unit: u, score };
  });

  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => ({ ...x.unit, _score: Number(x.score.toFixed(3)) }));
}

// --- Textbook Content QA / Revision Requests (user-initiated from middle pane) ---
function qaRequestsFile(courseId) {
  const dir = ensureDir(courseKbDir(courseId));
  return path.join(dir, 'qa_requests.jsonl');
}

export function listKbQaRequests(courseId) {
  return readJsonl(qaRequestsFile(courseId));
}

export function addKbQaRequest(courseId, input = {}) {
  return mutateJsonl(qaRequestsFile(courseId), (rows) => {
    const now = new Date().toISOString();
    const item = {
      id: makeId('kbqa'),
      course_id: courseId,
      nav_file: String(input.nav_file || input.navFile || '').trim(),
      anchor: String(input.anchor || '').trim(),
      quote: String(input.quote || '').trim().slice(0, 1000),
      issue_desc: String(input.issue_desc || input.userPrompt || '').trim() || '请求教材内容质检与修订',
      proposed_fix: String(input.proposed_fix || '').trim(),
      status: 'pending',
      created_at: now,
      updated_at: now,
    };
    rows.unshift(item);
    return item;
  });
}

export function updateKbQaRequest(courseId, id, patch = {}) {
  return mutateJsonl(qaRequestsFile(courseId), (rows) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const cur = rows[idx];
    const next = {
      ...cur,
      ...(patch.status !== undefined ? { status: String(patch.status).trim() } : {}),
      ...(patch.proposed_fix !== undefined ? { proposed_fix: String(patch.proposed_fix).trim() } : {}),
      ...(patch.note !== undefined ? { note: String(patch.note).trim() } : {}),
      updated_at: new Date().toISOString(),
    };
    rows[idx] = next;
    return next;
  });
}
