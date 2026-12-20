#!/usr/bin/env node
/**
 * KB Forge — Standalone MCP Server (stdio JSON-RPC 2.0, zero npm dependencies).
 * Separated from daily study-v4 MCP so one-time textbook processing tools never bloat daily study sessions.
 */
import './core/env.mjs';
import { isPackId } from './core/forge-config.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STUDY_ROOT } from './core/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_INFO = { name: 'study-v4-forge', version: '0.1.0' };
const DEFAULT_PROTOCOL = '2024-11-05';

let cachedPythonBin = null;
function resolvePythonBin() {
  if (process.env.STUDY_PYTHON) return process.env.STUDY_PYTHON;
  if (cachedPythonBin) return cachedPythonBin;
  const candidates = process.platform === 'win32' ? [
    'python', 'py', 'python3', 'python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10',
    ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Python', 'bin', 'python.exe')] : []),
  ] : ['python3', 'python'];
  for (const bin of candidates) {
    try {
      const r = spawnSync(bin, ['-c', 'import pymupdf'], { stdio: 'ignore', timeout: 4000 });
      if (r.status === 0) {
        cachedPythonBin = bin;
        return bin;
      }
    } catch { /* try next */ }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function runProc(cmd, args, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: __dirname,
      env: { ...process.env, STUDY_ROOT, PYTHONIOENCODING: 'utf-8', ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(stderr || stdout || `exit ${code}`))));
  });
}

const TOOLS = [
  {
    name: 'forge_inspect_pdf',
    description: 'Inspect a local PDF textbook: return total page count and chapter TOC with page ranges (fast, <1s).',
    inputSchema: {
      type: 'object',
      properties: { pdf_path: { type: 'string', description: 'Absolute path to local PDF file.' } },
      required: ['pdf_path'],
      additionalProperties: false,
    },
  },
  {
    name: 'forge_run_pipeline',
    description: 'Run KB Forge Stage 1 -> Stage 2 -> Stage 3 on a PDF page range to produce a KB Pack Standard v1 knowledge base (clean Markdown + figures.json + units.jsonl). Supports force_ocr for scanned or garbled-text-layer PDFs.',
    inputSchema: {
      type: 'object',
      properties: {
        pdf_path: { type: 'string' },
        course_id: { type: 'string' },
        course_title: { type: 'string' },
        chapter: { type: 'string', default: 'ch01' },
        chapter_title: { type: 'string' },
        pages: { type: 'string', description: '1-based page range, e.g. "70-75".' },
        engine: { type: 'string', enum: ['qwen-vl', 'mineru', 'mineru-zip'], default: 'qwen-vl' },
        page_offset: { type: 'integer', default: 0 },
        mineru_zip: { type: 'string', description: 'Optional local MinerU result zip path when engine=mineru-zip.' },
        force_ocr: { type: 'boolean', default: true },
        window_size: { type: 'number', default: 3 },
      },
      required: ['course_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'forge_get_build_report',
    description: 'Read the KB Pack Standard v1 build_report.json and manifest.json for a processed course.',
    inputSchema: {
      type: 'object',
      properties: { course_id: { type: 'string' } },
      required: ['course_id'],
      additionalProperties: false,
    },
  },
];

async function handleTool(name, args = {}) {
  if (name === 'forge_inspect_pdf') {
    const { stdout } = await runProc(resolvePythonBin(), [
      path.join(__dirname, 'forge', 'stage1_parse.py'),
      '--pdf', String(args.pdf_path),
      '--inspect-toc',
    ]);
    return JSON.parse(stdout.trim().split(/\r?\n/).pop());
  }

  if (!isPackId(args.course_id)) throw new Error('Invalid course_id');
  if (name === 'forge_run_pipeline') {
    const courseId = String(args.course_id).trim();
    const chapter = String(args.chapter || 'ch01').trim();
    const engine = String(args.engine || 'qwen-vl').trim();
    if (!isPackId(chapter)) throw new Error('Invalid chapter');
    if (!['qwen-vl', 'mineru', 'mineru-zip'].includes(engine)) throw new Error('Invalid engine');
    const source = engine === 'mineru-zip' ? args.mineru_zip : args.pdf_path;
    if (!source || !fs.statSync(source, { throwIfNoEntry: false })?.isFile()) throw new Error('Expected a local PDF or MinerU ZIP file');
    if (engine === 'mineru' || engine === 'mineru-zip') {
      const m1 = [path.join(__dirname, 'forge', 'stage1_mineru.py'), '--course', courseId];
      if (engine === 'mineru-zip') m1.push('--mineru-zip', source, '--page-offset', String(args.page_offset ?? 0));
      else m1.push('--pdf', String(args.pdf_path), '--pages', String(args.pages || ''));
      await runProc(resolvePythonBin(), m1);
    } else {
      const s1 = [path.join(__dirname, 'forge', 'stage1_parse.py'), '--course', courseId, '--pdf', String(args.pdf_path), '--pages', String(args.pages || '')];
      if (args.force_ocr !== false) s1.push('--force-ocr');
      await runProc(resolvePythonBin(), s1);
    }

    const s2 = [
      path.join(__dirname, 'forge', 'stage2_refine.mjs'),
      '--course', courseId,
      '--chapter', chapter,
      '--title', String(args.chapter_title || chapter),
      '--window-size', String(args.window_size || 3),
      '--concurrency', '3',
    ];
    if (args.force_ocr !== false && engine === 'qwen-vl') s2.push('--force-ocr');
    await runProc(process.execPath, s2);

    const s3 = [
      path.join(__dirname, 'forge', 'stage3_index.mjs'),
      '--course', courseId,
      '--title', String(args.course_title || courseId),
    ];
    await runProc(process.execPath, s3);

    const repPath = path.join(STUDY_ROOT, 'kb', courseId, 'index', 'build_report.json');
    const report = fs.existsSync(repPath) ? JSON.parse(fs.readFileSync(repPath, 'utf8')) : null;
    return { ok: true, course_id: courseId, report };
  }

  if (name === 'forge_get_build_report') {
    const kbDir = path.join(STUDY_ROOT, 'kb', String(args.course_id), 'index');
    const report = fs.existsSync(path.join(kbDir, 'build_report.json'))
      ? JSON.parse(fs.readFileSync(path.join(kbDir, 'build_report.json'), 'utf8'))
      : null;
    const manifest = fs.existsSync(path.join(kbDir, 'manifest.json'))
      ? JSON.parse(fs.readFileSync(path.join(kbDir, 'manifest.json'), 'utf8'))
      : null;
    return { ok: Boolean(report), report, manifest };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk) => {
  buf += chunk;
  while (buf.includes('\n')) {
    const idx = buf.indexOf('\n');
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    const { id, method, params } = req;
    if (id === undefined) continue;
    try {
      if (method === 'initialize') {
        send({ jsonrpc: '2.0', id, result: { protocolVersion: DEFAULT_PROTOCOL, capabilities: { tools: {} }, serverInfo: SERVER_INFO } });
      } else if (method === 'tools/list') {
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      } else if (method === 'tools/call') {
        const result = await handleTool(params?.name, params?.arguments || {});
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] } });
      } else {
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
    } catch (err) {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } });
    }
  }
});
