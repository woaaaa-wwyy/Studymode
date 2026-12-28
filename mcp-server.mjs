#!/usr/bin/env node
/**
 * Study Mode v4 — Zero-Dependency MCP Server (stdio JSON-RPC 2.0)
 *
 * Compatible with Gemini Desktop, Claude Desktop, Codex / GPT Desktop,
 * WorkBuddy, Cursor, DSH, and any standard MCP Client.
 * Supports both newline-delimited JSON-RPC and Content-Length framed messages.
 */
import './core/env.mjs';
import { seedIfEmpty } from './core/seed.mjs';
import { listCourses, getManifest, listNavFiles, readNavFile, searchUnits, getUnit, listKbQaRequests } from './core/kb.mjs';
import {
  getFullLedger,
  addCut,
  updateCut,
  addSuspension,
  updateSuspension,
  addScope,
  updateScope,
  readArtifact,
  saveArtifact,
  addNote,
  updateNote,
  addRelation,
  addPinned,
} from './core/ledger.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { STUDY_ROOT } from './core/store.mjs';
import { getActiveContext } from './core/active-context.mjs';
import { getPromptProfile } from './core/prompt-profile.mjs';

seedIfEmpty();

const SERVER_INFO = { name: 'study-v4', version: '0.2.0' };
const DEFAULT_PROTOCOL = '2024-11-05';

const TOOLS = [
  {
    name: 'study_get_active_context',
    description:
      'Read the user’s current Study v4 reading viewport (course, chapter file, page anchor, highlighted quote) along with matching logical units and active Cuts/Suspensions/Scopes. Call this first when the user refers to what they are currently reading or just highlighted.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'study_search_kb',
    description:
      'Search logical units in a Study v4 knowledge base using deterministic term-frequency saturation and title weighting over clean semantic units (excluding TOC/noise pages). Omit course_id to list all available courses.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: { type: 'string', description: 'Course ID (e.g. linear-algebra). Omit to list courses.' },
        query: { type: 'string', description: 'Search keywords or concept name.' },
        chapter: { type: 'string', description: 'Optional chapter filter (e.g. ch01).' },
        type: { type: 'string', description: 'Optional unit type (definition, theorem, proof, example, section).' },
        limit: { type: 'number', description: 'Max units to return (default 8).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'study_open_context',
    description:
      'Open navigable Markdown content from a course KB by nav_file, unit_id, or page anchor (e.g. p22). Returns an explicit error with no body if unit_id, nav_file, or anchor does not exist or is ambiguous; separates target_excerpt from neighbor_context.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: { type: 'string', description: 'Course ID.' },
        nav_file: { type: 'string', description: 'Navigable Markdown filename (e.g. ch01_special_matrices.md).' },
        unit_id: { type: 'string', description: 'Optional unit_id to resolve file and anchor strictly.' },
        anchor: { type: 'string', description: 'Optional page anchor (e.g. p22) to extract strictly.' },
      },
      required: ['course_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'study_get_ledger',
    description:
      'Read the user’s Epistemic Ledger (Cuts, Suspensions, Scopes, Artifacts, Relations, Pinned Criteria) for a course, or read a specific Artifact file in full.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: { type: 'string', description: 'Course ID.' },
        kind: {
          type: 'string',
          enum: ['all', 'cuts', 'suspensions', 'scopes', 'artifacts', 'notes', 'relations', 'pinned'],
          description: 'Optional subset to return (default: all).',
        },
        artifact_file: { type: 'string', description: 'Optional artifact filename to read full Markdown content.' },
      },
      required: ['course_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'study_record_epistemic',
    description:
      'Create or update an entry in the Epistemic Ledger (cut, suspension, scope, artifact, relation, or pinned criterion). Concurrent writes are file-locked and sync live to the Study v4 Web GUI via SSE.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: { type: 'string', description: 'Course ID.' },
        kind: {
          type: 'string',
          enum: ['cut', 'suspension', 'scope', 'artifact', 'note', 'relation', 'pinned'],
          description: 'Ledger object type to write.',
        },
        tag: { type: 'string', description: 'Freeform tag for note (e.g. 提醒, 错题, 灵感, 待办).' },
        id: { type: 'string', description: 'Existing item ID if updating (omit to create a new entry).' },
        title: { type: 'string', description: 'Title (for cut / artifact).' },
        axis: { type: 'string', description: 'Cutting axis (for cut).' },
        parts: { type: 'array', items: { type: 'string' }, description: 'Decomposition dimensions (for cut).' },
        rationale: { type: 'string', description: 'Why this cut helps (for cut).' },
        question: { type: 'string', description: 'Unresolved question or conjecture (for suspension).' },
        tension: { type: 'string', description: 'Intuition conflict or sticking point (for suspension).' },
        status: {
          type: 'string',
          enum: ['open', 'probing', 'resolved', 'transformed'],
          description: 'Status transition (for suspension).',
        },
        resolution_note: { type: 'string', description: 'Progress or resolution note (for suspension).' },
        claim: { type: 'string', description: 'Proposition or method being bounded (for scope).' },
        valid_domain: { type: 'string', description: 'Conditions where the claim holds (for scope).' },
        failure_modes: { type: 'array', items: { type: 'string' }, description: 'Where it fails (for scope).' },
        counterexamples: { type: 'array', items: { type: 'string' }, description: 'Concrete counterexamples (for scope).' },
        artifact_kind: { type: 'string', description: 'Artifact subtype (derivation, counterexample, note).' },
        body: { type: 'string', description: 'Markdown body (for artifact).' },
        file: { type: 'string', description: 'Optional existing filename to update explicitly (for artifact).' },
        author: { type: 'string', enum: ['user', 'ai', 'mixed'], description: 'Authorship attribution.' },
        verified: { type: 'boolean', description: 'Whether the user has verified this entry.' },
        source_message: { type: 'string', description: 'Optional source message ID/reference.' },
        from_id: { type: 'string', description: 'Source ledger item ID (for relation).' },
        relation: {
          type: 'string',
          enum: ['resolves', 'refutes', 'supports', 'supersedes', 'derived_from'],
          description: 'Epistemic relation type (for relation).',
        },
        to_id: { type: 'string', description: 'Target ledger item ID (for relation).' },
        note: { type: 'string', description: 'Short explanation of the relation.' },
        prompt: { type: 'string', description: 'Review prompt (for pinned criterion).' },
        criterion: { type: 'string', description: 'Core criterion to recall (for pinned criterion).' },
        anchors: {
          type: 'array',
          items: { type: 'string' },
          description: 'Source anchors such as ["p22", "u-ch1-02"].',
        },
      },
      required: ['course_id', 'kind'],
      additionalProperties: false,
    },
  },
];

const ANCHOR_TOKEN_RE = /<!--\s*(p\d+[a-z0-9_-]*)\s*-->/gi;

/**
 * Strictly extracts the section belonging to `anchor` (up to the next page anchor),
 * separating `target_excerpt` from `neighbor_context`. Returns null if anchor is absent.
 */
function extractAnchorStrict(markdown, anchor) {
  const escaped = String(anchor).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<!--\\s*${escaped}\\s*-->`, 'i');
  const m = re.exec(markdown);
  if (!m) return null;

  const targetStart = m.index;
  const afterTag = m.index + m[0].length;
  ANCHOR_TOKEN_RE.lastIndex = afterTag;
  const nextMatch = ANCHOR_TOKEN_RE.exec(markdown);
  const targetEnd = nextMatch ? nextMatch.index : markdown.length;

  const targetExcerpt = markdown.slice(targetStart, targetEnd).trim();
  const before = markdown.slice(Math.max(0, targetStart - 220), targetStart).trim();
  const after = nextMatch ? markdown.slice(targetEnd, Math.min(markdown.length, targetEnd + 220)).trim() : '';

  return {
    target_excerpt: targetExcerpt,
    neighbor_context: { before, after },
  };
}

function handleToolCall(name, args = {}) {
  if (name === 'study_get_active_context') {
    const ctx = getActiveContext();
    const courseId = ctx.course_id || listCourses()[0]?.id || null;
    if (!courseId) {
      return { ok: true, active_context: ctx, courses: [] };
    }
    const ledger = getFullLedger(courseId);
    const units = ctx.quote ? searchUnits(courseId, { q: ctx.quote.slice(0, 80), limit: 4 }) : [];
    const pp = getPromptProfile();
    let mcpImage = null;
    if (ctx.image_path) {
      const resolved = path.resolve(STUDY_ROOT, ctx.image_path);
      const uploadsRoot = path.resolve(STUDY_ROOT, 'uploads');
      if (resolved.startsWith(uploadsRoot + path.sep) && fs.existsSync(resolved)) {
        const stat = fs.statSync(resolved);
        if (stat.size > 0 && stat.size <= 5 * 1024 * 1024) {
          const ext = path.extname(resolved).toLowerCase().replace('.', '');
          const mimeMap = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
          mcpImage = {
            data: fs.readFileSync(resolved).toString('base64'),
            mimeType: mimeMap[ext] || 'image/png',
          };
        }
      }
    }
    return {
      ok: true,
      active_context: { ...ctx, course_id: courseId },
      prompt_profile: {
        preset: pp.preset,
        system_prompt: pp.system_prompt,
        card_guidance: pp.card_guidance,
      },
      matched_units: units,
      pending_kb_qa_requests: listKbQaRequests(courseId).filter((r) => r.status === 'pending').slice(0, 6),
      ...(mcpImage ? { _mcpImage: mcpImage } : {}),
      active_ledger: {
        cuts: ledger.cuts.slice(0, 5),
        open_suspensions: ledger.suspensions.filter((s) => s.status === 'open' || s.status === 'probing').slice(0, 6),
        scopes: ledger.scopes.slice(0, 5),
        recent_artifacts: ledger.artifacts.slice(0, 4),
        recent_notes: (ledger.notes || []).slice(0, 6),
        recent_relations: ledger.relations.slice(0, 6),
      },
    };
  }

  if (name === 'study_search_kb') {
    if (!args.course_id) {
      return { ok: true, courses: listCourses() };
    }
    const manifest = getManifest(args.course_id);
    const units = searchUnits(args.course_id, {
      q: args.query || '',
      chapter: args.chapter || '',
      type: args.type || '',
      limit: Number(args.limit || 8),
    });
    return { ok: true, course_id: args.course_id, title: manifest.title, units };
  }

  if (name === 'study_open_context') {
    const courseId = args.course_id;
    let navFile = args.nav_file ? String(args.nav_file).trim() : '';
    let anchor = args.anchor ? String(args.anchor).trim() : '';

    // Strict unit_id check: never silently fall back if unit_id does not exist
    if (args.unit_id) {
      const unit = getUnit(courseId, args.unit_id);
      if (!unit) {
        return { ok: false, error: `Unit not found: ${args.unit_id}`, course_id: courseId };
      }
      navFile = navFile || unit.md_file;
      anchor = anchor || unit.md_anchor;
    }

    // If anchor is specified without nav_file, locate across all nav files strictly
    if (!navFile && anchor) {
      const files = listNavFiles(courseId);
      const matches = [];
      for (const f of files) {
        const doc = readNavFile(courseId, f.file);
        if (doc && extractAnchorStrict(doc.content, anchor)) {
          matches.push({ nav_file: f.file, title: f.title });
        }
      }
      if (matches.length === 0) {
        return { ok: false, error: `Anchor not found: ${anchor}`, course_id: courseId };
      }
      if (matches.length > 1) {
        return {
          ok: false,
          error: `Ambiguous anchor "${anchor}" found in multiple nav files; specify nav_file.`,
          course_id: courseId,
          candidates: matches,
        };
      }
      navFile = matches[0].nav_file;
    }

    if (!navFile) {
      return {
        ok: false,
        error: 'Specify at least one of nav_file, unit_id, or anchor.',
        available_nav_files: listNavFiles(courseId),
      };
    }

    const doc = readNavFile(courseId, navFile);
    if (!doc) {
      return { ok: false, error: `Nav file not found: ${navFile}`, course_id: courseId };
    }

    if (anchor) {
      const extracted = extractAnchorStrict(doc.content, anchor);
      if (!extracted) {
        return {
          ok: false,
          error: `Anchor "${anchor}" not found in ${doc.file}`,
          course_id: courseId,
          nav_file: doc.file,
        };
      }
      return {
        ok: true,
        course_id: courseId,
        nav_file: doc.file,
        anchor,
        target_excerpt: extracted.target_excerpt,
        neighbor_context: extracted.neighbor_context,
      };
    }

    return { ok: true, course_id: courseId, nav_file: doc.file, anchor: null, target_excerpt: doc.content };
  }

  if (name === 'study_get_ledger') {
    const courseId = args.course_id;
    if (args.artifact_file) {
      const art = readArtifact(courseId, args.artifact_file);
      return art ? { ok: true, artifact: art } : { ok: false, error: `Artifact not found: ${args.artifact_file}` };
    }
    const full = getFullLedger(courseId);
    const kind = args.kind || 'all';
    if (kind === 'all') return { ok: true, ...full };
    return { ok: true, course_id: courseId, [kind]: full[kind] || [] };
  }

  if (name === 'study_record_epistemic') {
    const { course_id: courseId, kind, id } = args;
    if (kind === 'cut') {
      const item = id ? updateCut(courseId, id, args) : addCut(courseId, args);
      return item ? { ok: true, kind, item } : { ok: false, error: `Cut not found: ${id}` };
    }
    if (kind === 'suspension') {
      const item = id ? updateSuspension(courseId, id, args) : addSuspension(courseId, args);
      return item ? { ok: true, kind, item } : { ok: false, error: `Suspension not found: ${id}` };
    }
    if (kind === 'scope') {
      const item = id ? updateScope(courseId, id, args) : addScope(courseId, args);
      return item ? { ok: true, kind, item } : { ok: false, error: `Scope not found: ${id}` };
    }
    if (kind === 'artifact') {
      const artifact = saveArtifact(courseId, {
        title: args.title,
        kind: args.artifact_kind || 'note',
        body: args.body,
        file: args.file,
        author: args.author || 'ai',
        verified: args.verified ?? false,
        source_message: args.source_message || '',
        anchors: args.anchors,
      });
      return { ok: true, kind, artifact };
    }
    if (kind === 'note') {
      const item = args.id ? updateNote(courseId, args.id, args) : addNote(courseId, args);
      return { ok: Boolean(item), kind, item };
    }
    if (kind === 'relation') {
      const item = addRelation(courseId, args);
      return { ok: true, kind, item };
    }
    if (kind === 'pinned') {
      const item = addPinned(courseId, args);
      return { ok: true, kind, item };
    }
    return { ok: false, error: `Unknown kind: ${kind}` };
  }

  throw new Error(`Unknown tool: ${name}`);
}

// --- Dual-framing stdio transport (auto-matches client framing) ---
let useContentLength = false;

function sendMessage(obj) {
  const json = JSON.stringify(obj);
  if (useContentLength) {
    const bytes = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${json}`);
  } else {
    process.stdout.write(json + '\n');
  }
}

function handleRequest(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      const protocolVersion = params?.protocolVersion || DEFAULT_PROTOCOL;
      return sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
    }
    if (method === 'ping') {
      return sendMessage({ jsonrpc: '2.0', id, result: {} });
    }
    if (method === 'tools/list') {
      return sendMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    }
    if (method === 'tools/call') {
      const data = handleToolCall(params?.name, params?.arguments || {});
      const mcpImage = data && data._mcpImage ? data._mcpImage : null;
      const cleanData = mcpImage ? { ...data, _mcpImage: undefined } : data;
      const content = [{ type: 'text', text: JSON.stringify(cleanData, null, 2) }];
      if (mcpImage) {
        content.push({ type: 'image', data: mcpImage.data, mimeType: mcpImage.mimeType });
      }
      return sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content,
          ...(data && data.ok === false ? { isError: true } : {}),
        },
      });
    }
    return sendMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    return sendMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: err.message || String(err) },
    });
  }
}

let buffer = Buffer.alloc(0);

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  drainBuffer();
});

function drainBuffer() {
  while (buffer.length > 0) {
    let lead = 0;
    while (lead < buffer.length && (buffer[lead] === 0x0d || buffer[lead] === 0x0a)) lead++;
    if (lead > 0) buffer = buffer.slice(lead);
    if (buffer.length === 0) return;

    const head = buffer.slice(0, 64).toString('utf8');
    if (/^Content-Length:/i.test(head)) {
      useContentLength = true;
      const sep = buffer.indexOf('\r\n\r\n');
      if (sep === -1) return;
      const headerStr = buffer.slice(0, sep).toString('utf8');
      const m = headerStr.match(/Content-Length:\s*(\d+)/i);
      if (!m) { buffer = buffer.slice(sep + 4); continue; }
      const len = Number(m[1]);
      const bodyStart = sep + 4;
      if (buffer.length < bodyStart + len) return;
      const raw = buffer.slice(bodyStart, bodyStart + len).toString('utf8');
      buffer = buffer.slice(bodyStart + len);
      try {
        handleRequest(JSON.parse(raw));
      } catch {
        sendMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
    } else {
      const nl = buffer.indexOf('\n');
      if (nl === -1) return;
      const line = buffer.slice(0, nl).toString('utf8').trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        handleRequest(JSON.parse(line));
      } catch {
        sendMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
    }
  }
}
