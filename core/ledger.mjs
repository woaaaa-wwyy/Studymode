import fs from 'node:fs';
import path from 'node:path';
import {
  courseLedgerDir,
  ensureDir,
  makeId,
  readJsonl,
  mutateJsonl,
  withFileLock,
  writeTextAtomic,
  safeId,
} from './store.mjs';

const VALID_SUSPENSION_STATUS = new Set(['open', 'probing', 'resolved', 'transformed']);
const VALID_RELATION_TYPES = new Set(['resolves', 'refutes', 'supports', 'supersedes', 'derived_from']);
const VALID_AUTHORS = new Set(['user', 'ai', 'mixed']);

function ledgerFile(courseId, kind) {
  return path.join(courseLedgerDir(courseId), `${kind}.jsonl`);
}

function artifactsDir(courseId) {
  return ensureDir(path.join(courseLedgerDir(courseId), 'artifacts'));
}

function normalizeAuthor(raw, fallback = 'user') {
  return VALID_AUTHORS.has(raw) ? raw : fallback;
}

// --- Cuts (切分账本) ---
export function listCuts(courseId) {
  return readJsonl(ledgerFile(courseId, 'cuts'));
}

function parseCutParts(raw) {
  return Array.isArray(raw)
    ? raw.map((p) => String(p).trim()).filter(Boolean)
    : String(raw || '')
        .split(/[,，\n]/)
        .map((p) => p.trim())
        .filter(Boolean);
}

export function addCut(courseId, input) {
  return mutateJsonl(ledgerFile(courseId, 'cuts'), (rows) => {
    const now = new Date().toISOString();
    const item = {
      id: makeId('cut'),
      title: String(input.title || '').trim() || '未命名切分',
      axis: String(input.axis || '').trim(),
      parts: parseCutParts(input.parts),
      rationale: String(input.rationale || '').trim(),
      anchors: normalizeAnchors(input.anchors),
      supersedes: input.supersedes || null,
      author: normalizeAuthor(input.author, 'user'),
      verified: Boolean(input.verified ?? (input.author !== 'ai')),
      created_at: now,
      updated_at: now,
    };
    rows.unshift(item);
    return item;
  });
}

export function updateCut(courseId, id, patch) {
  return mutateJsonl(ledgerFile(courseId, 'cuts'), (rows) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const cur = rows[idx];
    const next = {
      ...cur,
      ...(patch.title !== undefined ? { title: String(patch.title).trim() } : {}),
      ...(patch.axis !== undefined ? { axis: String(patch.axis).trim() } : {}),
      ...(patch.parts !== undefined ? { parts: parseCutParts(patch.parts) } : {}),
      ...(patch.rationale !== undefined ? { rationale: String(patch.rationale).trim() } : {}),
      ...(patch.anchors !== undefined ? { anchors: normalizeAnchors(patch.anchors) } : {}),
      ...(patch.verified !== undefined ? { verified: Boolean(patch.verified) } : {}),
      updated_at: new Date().toISOString(),
    };
    rows[idx] = next;
    return next;
  });
}

// --- Suspensions (悬置与问题账本) ---
export function listSuspensions(courseId) {
  return readJsonl(ledgerFile(courseId, 'suspensions'));
}

export function addSuspension(courseId, input) {
  return mutateJsonl(ledgerFile(courseId, 'suspensions'), (rows) => {
    const now = new Date().toISOString();
    const status = VALID_SUSPENSION_STATUS.has(input.status) ? input.status : 'open';
    const item = {
      id: makeId('sus'),
      question: String(input.question || '').trim() || '未命名悬置问题',
      tension: String(input.tension || '').trim(),
      status,
      resolution_note: String(input.resolution_note || '').trim(),
      anchors: normalizeAnchors(input.anchors),
      author: normalizeAuthor(input.author, 'user'),
      created_at: now,
      updated_at: now,
    };
    rows.unshift(item);
    return item;
  });
}

export function updateSuspension(courseId, id, patch) {
  return mutateJsonl(ledgerFile(courseId, 'suspensions'), (rows) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const cur = rows[idx];
    const nextStatus =
      patch.status && VALID_SUSPENSION_STATUS.has(patch.status) ? patch.status : cur.status;
    const next = {
      ...cur,
      ...(patch.question !== undefined ? { question: String(patch.question).trim() } : {}),
      ...(patch.tension !== undefined ? { tension: String(patch.tension).trim() } : {}),
      ...(patch.resolution_note !== undefined ? { resolution_note: String(patch.resolution_note).trim() } : {}),
      ...(patch.anchors !== undefined ? { anchors: normalizeAnchors(patch.anchors) } : {}),
      status: nextStatus,
      updated_at: new Date().toISOString(),
    };
    rows[idx] = next;
    return next;
  });
}

// --- Scopes (失效域与边界账本) ---
export function listScopes(courseId) {
  return readJsonl(ledgerFile(courseId, 'scopes'));
}

export function addScope(courseId, input) {
  return mutateJsonl(ledgerFile(courseId, 'scopes'), (rows) => {
    const now = new Date().toISOString();
    const item = {
      id: makeId('scp'),
      claim: String(input.claim || '').trim() || '未命名命题/方法',
      valid_domain: String(input.valid_domain || '').trim(),
      failure_modes: toStringList(input.failure_modes),
      counterexamples: toStringList(input.counterexamples),
      anchors: normalizeAnchors(input.anchors),
      author: normalizeAuthor(input.author, 'user'),
      verified: Boolean(input.verified ?? (input.author !== 'ai')),
      source_message: input.source_message || null,
      created_at: now,
      updated_at: now,
    };
    rows.unshift(item);
    return item;
  });
}

export function updateScope(courseId, id, patch) {
  return mutateJsonl(ledgerFile(courseId, 'scopes'), (rows) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const cur = rows[idx];
    const next = {
      ...cur,
      ...(patch.claim !== undefined ? { claim: String(patch.claim).trim() } : {}),
      ...(patch.valid_domain !== undefined ? { valid_domain: String(patch.valid_domain).trim() } : {}),
      ...(patch.failure_modes !== undefined ? { failure_modes: toStringList(patch.failure_modes) } : {}),
      ...(patch.counterexamples !== undefined ? { counterexamples: toStringList(patch.counterexamples) } : {}),
      ...(patch.anchors !== undefined ? { anchors: normalizeAnchors(patch.anchors) } : {}),
      ...(patch.verified !== undefined ? { verified: Boolean(patch.verified) } : {}),
      updated_at: new Date().toISOString(),
    };
    rows[idx] = next;
    return next;
  });
}

// --- Artifacts (自建产物库 — 排他新建防同名覆盖 + 作者/验证来源追踪) ---
export function listArtifacts(courseId) {
  const dir = artifactsDir(courseId);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .reverse();
  return files.map((file) => {
    const full = path.join(dir, file);
    const raw = fs.readFileSync(full, 'utf8');
    const stat = fs.statSync(full);
    const parsed = parseFrontmatter(raw);
    return {
      id: parsed.meta.id || file.replace(/\.md$/, ''),
      file,
      title: parsed.meta.title || file.replace(/\.md$/, ''),
      kind: parsed.meta.kind || 'note',
      author: parsed.meta.author || 'user',
      verified: parsed.meta.verified === 'true' || parsed.meta.verified === true,
      source_message: parsed.meta.source_message || null,
      anchors: parsed.meta.anchors || [],
      updated_at: stat.mtime.toISOString(),
      preview: parsed.body.trim().slice(0, 180),
    };
  });
}

export function readArtifact(courseId, filename) {
  const safeName = path.basename(filename);
  const full = path.join(artifactsDir(courseId), safeName);
  if (!fs.existsSync(full)) return null;
  const raw = fs.readFileSync(full, 'utf8');
  return { file: safeName, raw, ...parseFrontmatter(raw) };
}

export function saveArtifact(courseId, input) {
  const dir = artifactsDir(courseId);
  const title = String(input.title || '').trim() || '未命名产物';
  const kind = String(input.kind || 'derivation').trim();
  const author = normalizeAuthor(input.author, 'user');
  const verified = Boolean(input.verified ?? (author !== 'ai'));
  const sourceMessage = input.source_message ? String(input.source_message).trim() : '';
  const anchors = normalizeAnchors(input.anchors);
  const body = String(input.body || '').trim();
  const now = new Date().toISOString();

  // Explicit update by existing filename
  if (input.file) {
    const safeName = path.basename(input.file);
    const full = path.join(dir, safeName.endsWith('.md') ? safeName : `${safeName}.md`);
    return withFileLock(full, () => {
      if (!fs.existsSync(full)) {
        throw Object.assign(new Error(`Artifact not found for update: ${safeName}`), { status: 404 });
      }
      const existing = parseFrontmatter(fs.readFileSync(full, 'utf8'));
      const id = existing.meta.id || makeId('art');
      const fm = buildArtifactMarkdown({ id, title, kind, author, verified, sourceMessage, anchors, now, body });
      writeTextAtomic(full, fm);
      return readArtifact(courseId, path.basename(full));
    });
  }

  // New artifact: guaranteed unique ID + exclusive 'wx' creation (never silently overwrites)
  const id = makeId('art');
  const datePart = now.slice(0, 10);
  const filename = `${datePart}_${id}_${safeId(title, 'artifact')}.md`;
  const full = path.join(dir, filename);
  const fm = buildArtifactMarkdown({ id, title, kind, author, verified, sourceMessage, anchors, now, body });
  fs.writeFileSync(full, fm, { encoding: 'utf8', flag: 'wx' });
  return readArtifact(courseId, filename);
}

function cleanMetaLine(val) {
  return String(val || '').replace(/[\r\n]+/g, ' ').trim();
}

function buildArtifactMarkdown({ id, title, kind, author, verified, sourceMessage, anchors, now, body }) {
  const lines = [
    '---',
    `id: ${id}`,
    `title: ${cleanMetaLine(title)}`,
    `kind: ${cleanMetaLine(kind)}`,
    `author: ${author}`,
    `verified: ${verified}`,
  ];
  if (sourceMessage) lines.push(`source_message: ${cleanMetaLine(sourceMessage)}`);
  lines.push(`anchors: [${anchors.map(cleanMetaLine).join(', ')}]`, `updated_at: ${now}`, '---', '', body, '');
  return lines.join('\n');
}

// --- Relations (认识论演化关系账本 — resolves / refutes / supports / supersedes / derived_from) ---
export function listRelations(courseId) {
  return readJsonl(ledgerFile(courseId, 'relations'));
}

export function addRelation(courseId, input) {
  const relation = String(input.relation || '').trim();
  if (!VALID_RELATION_TYPES.has(relation)) {
    throw Object.assign(
      new Error(`Invalid relation "${relation}". Allowed: ${[...VALID_RELATION_TYPES].join(', ')}`),
      { status: 400 }
    );
  }
  const fromId = String(input.from_id || '').trim();
  const toId = String(input.to_id || '').trim();
  if (!fromId || !toId) {
    throw Object.assign(new Error('from_id and to_id are required'), { status: 400 });
  }
  return mutateJsonl(ledgerFile(courseId, 'relations'), (rows) => {
    const item = {
      id: makeId('rel'),
      from_id: fromId,
      relation,
      to_id: toId,
      note: String(input.note || '').trim(),
      created_at: new Date().toISOString(),
    };
    rows.unshift(item);
    return item;
  });
}

// --- Pinned Criteria (次级 FSRS-4.5 辅助复习，仅手动钉选) ---
export function listPinned(courseId) {
  return readJsonl(ledgerFile(courseId, 'pinned'));
}

export function addPinned(courseId, input) {
  return mutateJsonl(ledgerFile(courseId, 'pinned'), (rows) => {
    const now = new Date().toISOString();
    const item = {
      id: makeId('pin'),
      prompt: String(input.prompt || '').trim(),
      criterion: String(input.criterion || '').trim(),
      anchors: normalizeAnchors(input.anchors),
      due_at: now,
      interval_days: 1,
      reps: 0,
      created_at: now,
    };
    rows.unshift(item);
    return item;
  });
}

// --- Free Notes (自由卡片 / 随手记：提醒、错题、灵感、待办等) ---
export function listNotes(courseId) {
  return readJsonl(ledgerFile(courseId, 'notes'));
}

export function addNote(courseId, input = {}) {
  return mutateJsonl(ledgerFile(courseId, 'notes'), (rows) => {
    const now = new Date().toISOString();
    const item = {
      id: makeId('note'),
      tag: String(input.tag || '随手记').trim() || '随手记',
      title: String(input.title || '').trim(),
      body: String(input.body || input.content || '').trim(),
      anchors: normalizeAnchors(input.anchors),
      author: normalizeAuthor(input.author, 'user'),
      created_at: now,
      updated_at: now,
    };
    rows.unshift(item);
    return item;
  });
}

export function updateNote(courseId, id, patch = {}) {
  return mutateJsonl(ledgerFile(courseId, 'notes'), (rows) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const cur = rows[idx];
    const next = {
      ...cur,
      ...(patch.tag !== undefined ? { tag: String(patch.tag).trim() || '随手记' } : {}),
      ...(patch.title !== undefined ? { title: String(patch.title).trim() } : {}),
      ...(patch.body !== undefined ? { body: String(patch.body).trim() } : {}),
      ...(patch.anchors !== undefined ? { anchors: normalizeAnchors(patch.anchors) } : {}),
      updated_at: new Date().toISOString(),
    };
    rows[idx] = next;
    return next;
  });
}

function purgeRelationsFor(courseId, id) {
  if (!id) return;
  mutateJsonl(ledgerFile(courseId, 'relations'), (rows) => {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].from_id === id || rows[i].to_id === id) rows.splice(i, 1);
    }
    return true;
  });
}

function deleteJsonlItem(courseId, kind, id) {
  const removed = mutateJsonl(ledgerFile(courseId, kind), (rows) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    return rows.splice(idx, 1)[0];
  });
  if (removed) purgeRelationsFor(courseId, id);
  return removed;
}

export function deleteCut(courseId, id) {
  return deleteJsonlItem(courseId, 'cuts', id);
}
export function deleteSuspension(courseId, id) {
  return deleteJsonlItem(courseId, 'suspensions', id);
}
export function deleteScope(courseId, id) {
  return deleteJsonlItem(courseId, 'scopes', id);
}
export function deleteNote(courseId, id) {
  return deleteJsonlItem(courseId, 'notes', id);
}
export function deleteArtifact(courseId, filenameOrId) {
  const dir = artifactsDir(courseId);
  const safeName = path.basename(filenameOrId);
  const full = path.join(dir, safeName.endsWith('.md') ? safeName : `${safeName}.md`);
  if (!fs.existsSync(full)) return null;
  let artId = safeName.replace(/\.md$/, '');
  try {
    const parsed = parseFrontmatter(fs.readFileSync(full, 'utf8'));
    if (parsed.meta?.id) artId = parsed.meta.id;
  } catch {}
  withFileLock(full, () => {
    if (fs.existsSync(full)) fs.unlinkSync(full);
  });
  purgeRelationsFor(courseId, artId);
  return { id: artId, file: path.basename(full) };
}

export function getFullLedger(courseId) {
  return {
    course_id: courseId,
    cuts: listCuts(courseId),
    suspensions: listSuspensions(courseId),
    scopes: listScopes(courseId),
    artifacts: listArtifacts(courseId),
    notes: listNotes(courseId),
    relations: listRelations(courseId),
    pinned: listPinned(courseId),
  };
}

function normalizeAnchors(anchors) {
  if (!anchors) return [];
  if (Array.isArray(anchors)) {
    return anchors.map((a) => String(a).trim()).filter(Boolean);
  }
  return String(anchors)
    .split(/[,，\s]+/)
    .map((a) => a.trim())
    .filter(Boolean);
}

function toStringList(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((x) => String(x).trim()).filter(Boolean);
  return String(val)
    .split(/\r?\n|；|;/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    if (v.startsWith('[') && v.endsWith(']')) {
      v = v
        .slice(1, -1)
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    }
    meta[k] = v;
  }
  return { meta, body: m[2] };
}
