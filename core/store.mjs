import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const STUDY_ROOT = process.env.STUDY_ROOT
  ? path.resolve(process.env.STUDY_ROOT)
  : path.join(PROJECT_ROOT, 'data');

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, Math.max(1, ms));
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

export function safeId(raw, fallback = 'item') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_')
    .slice(0, 64);
  return cleaned || fallback;
}

export function makeId(prefix) {
  const ts = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(4).toString('hex');
  return `${prefix}-${ts}-${rand}`;
}

/**
 * Cross-process file lock using O_CREAT | O_EXCL ('wx') with backoff and stale lock cleanup.
 */
export function withFileLock(targetPath, fn, { timeoutMs = 5000, staleMs = 15000 } = {}) {
  ensureDir(path.dirname(targetPath));
  const lockPath = `${targetPath}.lock`;
  const lockToken = `${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
  const deadline = Date.now() + timeoutMs;
  let fd = null;

  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token: lockToken, at: Date.now() }), 'utf8');
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          const staleRaw = fs.readFileSync(lockPath, 'utf8');
          const stat2 = fs.statSync(lockPath);
          if (stat2.mtimeMs === stat.mtimeMs && fs.readFileSync(lockPath, 'utf8') === staleRaw) {
            fs.unlinkSync(lockPath);
          }
          continue;
        }
      } catch {
        // lock released concurrently
        continue;
      }
      if (Date.now() >= deadline) {
        throw Object.assign(new Error(`Lock timeout on ${path.basename(targetPath)}`), {
          code: 'ELOCKTIMEOUT',
          status: 503,
        });
      }
      sleepSync(8 + Math.floor(Math.random() * 18));
    }
  }

  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try {
      const current = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (current.token === lockToken) fs.unlinkSync(lockPath);
    } catch { /* ignore */ }
  }
}

/**
 * Windows-safe atomic file write: retries renameSync on transient EPERM/EBUSY/EACCES.
 */
export function writeTextAtomic(filePath, text) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  let lastErr = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') {
        sleepSync(12 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  throw lastErr;
}

export function readJson(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  writeTextAtomic(filePath, JSON.stringify(data, null, 2) + '\n');
}

/**
 * Strict JSONL reader: preserves raw file and throws with exact line number on corruption
 * instead of silently dropping lines before a rewrite.
 */
export function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch (err) {
      throw Object.assign(
        new Error(`Corrupted JSONL in ${path.basename(filePath)} at line ${i + 1}: ${err.message}`),
        { code: 'ECORRUPT_JSONL', file: filePath, line: i + 1, status: 500 }
      );
    }
  }
  return rows;
}

export function writeJsonlAtomic(filePath, rows) {
  const body = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
  writeTextAtomic(filePath, body);
}

/**
 * Atomic, cross-process locked read-modify-write for JSONL ledgers.
 */
export function mutateJsonl(filePath, mutator) {
  return withFileLock(filePath, () => {
    const rows = readJsonl(filePath);
    const result = mutator(rows);
    writeJsonlAtomic(filePath, rows);
    return result;
  });
}

export function courseKbDir(courseId) {
  return path.join(STUDY_ROOT, 'kb', safeId(courseId));
}

export function courseLedgerDir(courseId) {
  return path.join(STUDY_ROOT, 'ledger', safeId(courseId));
}
