const state = {
  courses: [],
  courseId: null,
  navFiles: [],
  navFile: null,
  ledger: { cuts: [], suspensions: [], scopes: [], artifacts: [], relations: [], pinned: [] },
  activeTab: 'cuts',
  showAddForm: false,
  formDraft: {},
  selectionContext: null, // { courseId, navFile, quote, anchor }
  courseChats: new Map(),
  harness: { connected: false, sessions: [], sessionId: '', lastSeq: 0, messages: [] },
  directAi: { serverConfigured: false, defaultBase: '', defaultModel: '' },
  aiMode: 'api', // 'api' (Direct API three-pane) | 'mcp' (MCP two-pane companion for DSH/AGY/Codex/Claude)
};

const $ = (id) => document.getElementById(id);

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2400);
}

// --- Lightweight Offline Markdown + Math Prettifier ---
function prettifyLatex(src) {
  const map = [
    [/\\infty(?![a-zA-Z])/g, '∞'], [/\\oplus(?![a-zA-Z])/g, '⊕'], [/\\times(?![a-zA-Z])/g, '×'],
    [/\\cdot(?![a-zA-Z])/g, '·'], [/\\mapsto(?![a-zA-Z])/g, '↦'], [/\\to(?![a-zA-Z])/g, '→'],
    [/\\subset(?![a-zA-Z])/g, '⊂'], [/\\in(?![a-zA-Z])/g, '∈'], [/\\neq(?![a-zA-Z])/g, '≠'],
    [/\\le(?![a-zA-Z])/g, '≤'], [/\\ge(?![a-zA-Z])/g, '≥'], [/\\dots(?![a-zA-Z])/g, '…'],
    [/\\sum(?![a-zA-Z])/g, '∑'], [/\\prod(?![a-zA-Z])/g, '∏'],
    [/\\alpha(?![a-zA-Z])/g, 'α'], [/\\beta(?![a-zA-Z])/g, 'β'], [/\\gamma(?![a-zA-Z])/g, 'γ'],
    [/\\lambda(?![a-zA-Z])/g, 'λ'], [/\\mu(?![a-zA-Z])/g, 'μ'],
    [/\\langle(?![a-zA-Z])/g, '⟨'], [/\\rangle(?![a-zA-Z])/g, '⟩'], [/\\mathrm\{([^}]+)\}/g, '$1'],
    [/\\mathbb\{R\}/g, 'ℝ'], [/\\mathbb\{C\}/g, 'ℂ'], [/\\mathbb\{F\}/g, '𝔽'],
    [/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)'],
    [/\\begin\{pmatrix\}([\s\S]*?)\\end\{pmatrix\}/g, '[$1]'],
    [/\\\\/g, '; '], [/\\,/g, ' '],
  ];
  let out = src;
  for (const [re, rep] of map) out = out.replace(re, rep);
  return out;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInline(line) {
  let html = escapeHtml(line);
  html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => {
    const file = src.split('/').pop();
    return `<img loading="lazy" decoding="async" alt="${alt}" src="/api/courses/${encodeURIComponent(state.courseId)}/assets/${encodeURIComponent(file)}" />`;
  });
  html = html.replace(/\$([^$]+)\$/g, (_, m) => `<span class="math-inline" data-tex="${m.replace(/"/g, '&quot;')}">${prettifyLatex(m)}</span>`);
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  return html;
}

function normalizeKatex(tex) {
  return String(tex || '')
    .replace(/\\overparen\s*\{([^}]+)\}/g, '\\overset{\\frown}{$1}')
    .replace(/\\overparen\s+([A-Za-z0-9]+)/g, '\\overset{\\frown}{$1}');
}

let mathReady = false;
function renderKatexIn(container) {
  if (!mathReady || !container || typeof window.katex === 'undefined') return;
  container.querySelectorAll('.math-inline[data-tex], .math-block[data-tex]').forEach((el) => {
    const tex = normalizeKatex(el.getAttribute('data-tex'));
    if (!tex) return;
    try {
      window.katex.render(tex, el, {
        displayMode: el.classList.contains('math-block'),
        throwOnError: false,
      });
    } catch { /* fallback text already present */ }
  });
}

function renderMarkdown(md) {
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  let inList = false;
  let inCode = false;
  let inMath = false;
  let mathBuf = [];
  let tableBuf = [];
  let currentAnchor = '';

  const closeList = () => {
    if (inList) { out.push('</ul>'); inList = false; }
  };

  const flushTable = () => {
    if (!tableBuf.length) return;
    const rows = tableBuf.map((r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
    const hasSep = rows.length >= 2 && rows[1].every((c) => /^:?-{2,}:?$/.test(c));
    const head = hasSep ? rows[0] : null;
    const body = hasSep ? rows.slice(2) : rows;
    let html = `<div class="table-wrap"><table class="md-table" data-anchor="${currentAnchor}">`;
    if (head) html += `<thead><tr>${head.map((c) => `<th>${renderInline(c)}</th>`).join('')}</tr></thead>`;
    html += `<tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    out.push(html);
    tableBuf = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (inMath) {
      if (trimmed === '$$' || trimmed.endsWith('$$')) {
        if (trimmed !== '$$') mathBuf.push(trimmed.slice(0, -2));
        const rawTex = mathBuf.join('\n').trim();
        out.push(`<div class="math-block" data-anchor="${currentAnchor}" data-tex="${escapeHtml(rawTex).replace(/"/g, '&quot;')}">${prettifyLatex(escapeHtml(rawTex))}</div>`);
        mathBuf = [];
        inMath = false;
      } else {
        mathBuf.push(raw);
      }
      continue;
    }

    if (trimmed.startsWith('```')) {
      closeList(); flushTable();
      if (!inCode) { inCode = true; out.push('<pre><code>'); }
      else { inCode = false; out.push('</code></pre>'); }
      continue;
    }
    if (inCode) { out.push(escapeHtml(raw) + '\n'); continue; }

    if (trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.includes('|')) {
      closeList();
      tableBuf.push(trimmed);
      continue;
    } else {
      flushTable();
    }

    const anchorMatch = trimmed.match(/^<!--\s*(p\d+[a-z0-9_-]*)\s*-->$/i);
    if (anchorMatch) {
      closeList();
      currentAnchor = anchorMatch[1];
      out.push(`<div class="page-anchor" id="anchor-${currentAnchor}" data-anchor="${currentAnchor}">${currentAnchor}</div>`);
      continue;
    }

    if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
      closeList();
      const rawTex = trimmed.slice(2, -2).trim();
      out.push(`<div class="math-block" data-anchor="${currentAnchor}" data-tex="${escapeHtml(rawTex).replace(/"/g, '&quot;')}">${prettifyLatex(escapeHtml(rawTex))}</div>`);
      continue;
    }
    if (trimmed === '$$' || (trimmed.startsWith('$$') && !trimmed.endsWith('$$'))) {
      closeList();
      inMath = true;
      const rest = trimmed.slice(2).trim();
      if (rest) mathBuf.push(rest);
      continue;
    }

    if (!trimmed) { closeList(); continue; }

    if (trimmed.startsWith('# ')) {
      closeList();
      out.push(`<h1 data-anchor="${currentAnchor}">${renderInline(trimmed.slice(2))}</h1>`);
    } else if (trimmed.startsWith('## ')) {
      closeList();
      out.push(`<h2 data-anchor="${currentAnchor}">${renderInline(trimmed.slice(3))}</h2>`);
    } else if (trimmed.startsWith('### ')) {
      closeList();
      out.push(`<h3 data-anchor="${currentAnchor}">${renderInline(trimmed.slice(4))}</h3>`);
    } else if (trimmed.startsWith('> ')) {
      closeList();
      out.push(`<blockquote data-anchor="${currentAnchor}">${renderInline(trimmed.slice(2))}</blockquote>`);
    } else if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li data-anchor="${currentAnchor}">${renderInline(trimmed.replace(/^([-*]|\d+\.)\s+/, ''))}</li>`);
    } else {
      closeList();
      out.push(`<p data-anchor="${currentAnchor}">${renderInline(trimmed)}</p>`);
    }
  }
  closeList();
  flushTable();
  return out.join('\n');
}

// --- Course & Reader ---
async function loadCourses() {
  const { courses } = await api('/api/courses');
  state.courses = courses;
  const sel = $('courseSelect');
  sel.innerHTML = courses.map((c) => `<option value="${c.id}">${escapeHtml(c.title)}</option>`).join('');
  if (courses.length) {
    let preferred = null;
    try { preferred = localStorage.getItem('study_v4_last_course'); } catch {}
    const hasPreferred = preferred && courses.some((c) => c.id === preferred);
    const hasLinear = courses.some((c) => c.id === 'linear-algebra');
    state.courseId = hasPreferred ? preferred : (hasLinear ? 'linear-algebra' : courses[0].id);
    sel.value = state.courseId;
    await loadCourse(state.courseId);
  }
}

function clearSelection() {
  state.selectionContext = null;
  state.pendingSelection = null;
  $('selectionBar').classList.add('hidden');
  renderContextBanner();
}

const reader = $('readerBody');
const drafts = new Map();
const trail = [];
let ready = false;
let loadId = 0;
let saveTimer;
const resumeKey = id => 'study_v4_reading:' + id;

function position() {
  if (!ready) return null;
  const box = reader.getBoundingClientRect();
  let el = document.elementFromPoint(box.left + box.width / 2, box.top + 24);
  while (el && el.parentElement !== reader) el = el.parentElement;
  return {
    file: state.navFile, top: reader.scrollTop,
    index: el ? Array.prototype.indexOf.call(reader.children, el) : -1,
    offset: el ? el.getBoundingClientRect().top - box.top : 0,
  };
}

function remember() {
  clearTimeout(saveTimer);
  const pos = position();
  if (pos) try { localStorage.setItem(resumeKey(state.courseId), JSON.stringify(pos)); } catch {}
}

function restore(pos) {
  const el = reader.children[pos.index];
  reader.scrollTop = el && Number.isFinite(pos.offset)
    ? reader.scrollTop + el.getBoundingClientRect().top - reader.getBoundingClientRect().top - pos.offset
    : Number(pos.top) || 0;
  updateProgress();
}

function updateProgress() {
  const max = reader.scrollHeight - reader.clientHeight;
  const pct = max > 0 ? Math.round(100 * reader.scrollTop / max) : 100;
  $('readProgress').textContent = ready ? '本节 ' + pct + '%' : '';
  $('readBack').disabled = !ready || !trail.length;
  const i = state.navFiles.findIndex(n => n.file === state.navFile);
  $('readPrev').hidden = $('readNext').hidden = state.navFiles.length < 2;
  $('readPrev').disabled = !ready || i <= 0;
  $('readNext').disabled = !ready || i < 0 || i >= state.navFiles.length - 1;
}

function markReturn() {
  const pos = position();
  if (!pos) return;
  trail.push(pos);
  if (trail.length > 24) trail.shift();
  updateProgress();
}

reader.addEventListener('scroll', () => {
  if (!ready) return;
  updateProgress();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(remember, 350);
});
window.addEventListener('pagehide', remember);
window.addEventListener('resize', updateProgress);
$('readBack').onclick = async () => {
  const pos = trail.pop();
  if (!pos) return;
  if (pos.file !== state.navFile && !await loadNavFile(pos.file, pos)) return;
  restore(pos);
};
for (const [id, step] of [['readPrev', -1], ['readNext', 1]]) {
  $(id).onclick = () => {
    const n = state.navFiles[state.navFiles.findIndex(x => x.file === state.navFile) + step];
    if (n) { markReturn(); loadNavFile(n.file); }
  };
}

async function revisit(snap) {
  if (!snap || snap.courseId !== state.courseId || !snap.navFile) return;
  markReturn();
  if (snap.navFile !== state.navFile && !await loadNavFile(snap.navFile)) return;
  const text = snap.quote?.trim();
  const block = text && [...reader.children].find(el =>
    (!snap.anchor || el.dataset.anchor === snap.anchor) && el.textContent.includes(text));
  if (block) highlight(block);
  else if (snap.anchor) await jumpToAnchor(snap.anchor, false);
  else if (snap.position) restore(snap.position);
  else toast('未找到原段落');
}

function highlight(target) {
  target.scrollIntoView({ behavior: 'instant', block: 'center' });
  target.classList.remove('anchor-flash');
  void target.offsetWidth;
  target.classList.add('anchor-flash');
}

async function loadCourse(courseId) {
  remember();
  const request = ++loadId;
  ready = false;
  trail.length = 0;
  updateProgress();
  if (state.courseId) drafts.set(state.courseId, {
    text: $('chatInput').value, action: $('actionModeSelect').value, context: state.selectionContext,
  });
  const draft = drafts.get(courseId);
  $('chatInput').value = draft?.text || '';
  $('actionModeSelect').value = draft?.action || 'probe';
  $('navSelect').innerHTML = '';
  $('readerTitle').textContent = '正在打开…';
  clearSelection();
  state.showAddForm = false;
  renderLedgerForm();
  state.navFile = null;
  state.courseId = courseId;
  $('readerBody').textContent = '';
  $('unitSearchResults').classList.add('hidden');
  $('unitSearchInput').value = '';
  if (!state.courseChats.has(courseId)) state.courseChats.set(courseId, []);
  state.harness.messages = state.courseChats.get(courseId);
  renderChatMessages();
  try { localStorage.setItem('study_v4_last_course', courseId); } catch {}
  const { navFiles } = await api(`/api/courses/${encodeURIComponent(courseId)}/manifest`);
  if (request !== loadId) return;
  state.navFiles = navFiles;
  const sel = $('navSelect');
  sel.innerHTML = navFiles.map((f) => `<option value="${f.file}">${escapeHtml(f.title)}</option>`).join('');
  if (navFiles.length) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(resumeKey(courseId))); } catch {}
    const resume = navFiles.some(n => n.file === saved?.file) ? saved : null;
    const file = resume?.file || navFiles[0].file;
    if (!await loadNavFile(file, resume)) return;
    if (draft?.context?.navFile === file) {
      state.selectionContext = draft.context;
      renderContextBanner();
      syncActiveContext({ anchor: draft.context.anchor, quote: draft.context.quote });
    }
  } else {
    $('readerTitle').textContent = '暂无资料';
    syncActiveContext({ anchor: '', quote: '' });
    $('readerBody').innerHTML = '<div class="empty-hint">该课程暂无导向 Markdown，运行 Phase 1 KB Forge 后会自动出现。</div>';
  }
  await loadLedger();
}

// Preserve user action order even when an earlier HTTP write is slow.
let contextWrites = Promise.resolve();
function syncActiveContext(patch = {}) {
  if (!state.courseId) return;
  const body = JSON.stringify({ course_id: state.courseId, nav_file: state.navFile, ...patch });
  contextWrites = contextWrites.then(() => api('/api/active-context', {
    method: 'POST', body, signal: AbortSignal.timeout(8000),
  })).then(() => true).catch(() => { toast('阅读位置同步失败，请检查本地服务'); return false; });
  return contextWrites;
}

async function loadNavFile(file, pos = null) {
  remember();
  const request = ++loadId;
  ready = false;
  updateProgress();
  $('navSelect').value = file;
  clearSelection();
  const course = state.courseId;
  state.navFile = file;
  $('readerBody').textContent = '';
  const doc = await api(`/api/courses/${encodeURIComponent(state.courseId)}/nav/${encodeURIComponent(file)}`);
  if (request !== loadId || course !== state.courseId) return;
  $('readerTitle').textContent = file;
  $('readerBody').innerHTML = renderMarkdown(doc.content);
  renderKatexIn($('readerBody'));
  ready = true;
  restore(pos || { top: 0 });
  syncActiveContext({ nav_file: file, anchor: '', quote: '' });
  return true;
}

async function jumpToAnchor(anchor, record = true) {
  const request = loadId;
  const clean = String(anchor || '').trim();
  if (!clean) return;
  if (record) markReturn();
  let target = document.getElementById(`anchor-${clean}`) || document.querySelector(`[data-anchor="${clean}"]`);
  if (!target && state.courseId) {
    try {
      const { unit } = await api(`/api/courses/${encodeURIComponent(state.courseId)}/units?id=${encodeURIComponent(clean)}`);
      if (request !== loadId) return;
      if (unit && unit.md_file) {
        if (unit.md_file !== state.navFile) {
          $('navSelect').value = unit.md_file;
          if (!await loadNavFile(unit.md_file)) return;
        }
        target = document.getElementById(`anchor-${unit.md_anchor}`) || document.querySelector(`[data-anchor="${unit.md_anchor}"]`);
      }
    } catch { /* fall through */ }
  }
  if (target) {
    highlight(target);
  } else {
    toast(`未找到锚点 ${clean}（可能位于其他资料或已失效）`);
  }
}

// --- Unit Search ---
async function runUnitSearch(q) {
  const drawer = $('unitSearchResults');
  if (!q.trim()) { drawer.classList.add('hidden'); return; }
  const course = state.courseId;
  const { units } = await api(`/api/courses/${encodeURIComponent(state.courseId)}/units?q=${encodeURIComponent(q)}`);
  if (course !== state.courseId || $('unitSearchInput').value !== q) return;
  if (!units.length) {
    drawer.innerHTML = '<div class="search-hit-meta">未命中逻辑单元</div>';
  } else {
    drawer.innerHTML = units
      .map(
        (u) => `<div class="search-hit" data-file="${escapeHtml(u.md_file)}" data-anchor="${escapeHtml(u.md_anchor)}">
          <div class="search-hit-title">[${escapeHtml(u.type)}] ${escapeHtml(u.title)}</div>
          <div class="search-hit-meta">${escapeHtml(u.unit_id)} · ${(Array.isArray(u.page_range) ? u.page_range : [u.page_range || '']).filter(Boolean).join('-')} · ${escapeHtml(u.summary || '')}</div>
        </div>`
      )
      .join('');
    drawer.querySelectorAll('.search-hit').forEach((el) => {
      el.addEventListener('click', async () => {
        markReturn();
        drawer.classList.add('hidden');
        if (el.dataset.file && el.dataset.file !== state.navFile) {
          $('navSelect').value = el.dataset.file;
          if (!await loadNavFile(el.dataset.file)) return;
        }
        jumpToAnchor(el.dataset.anchor, false);
      });
    });
  }
  drawer.classList.remove('hidden');
}

// --- Epistemic Ledger ---
async function loadLedger() {
  if (!state.courseId) return;
  const course = state.courseId;
  const ledger = await api(`/api/ledger/${encodeURIComponent(course)}`);
  if (course !== state.courseId) return;
  state.ledger = ledger;
  $('count-cuts').textContent = state.ledger.cuts.length;
  $('count-suspensions').textContent = state.ledger.suspensions.length;
  $('count-scopes').textContent = state.ledger.scopes.length;
  $('count-artifacts').textContent = state.ledger.artifacts.length;
  renderLedger();
}

function renderAnchorsHtml(anchors = []) {
  return anchors
    .map((a) => `<button class="anchor-pill" data-jump="${escapeHtml(a)}">${escapeHtml(a)}</button>`)
    .join('');
}

function findLedgerTarget(id) {
  for (const tab of ['cuts', 'suspensions', 'scopes', 'artifacts']) {
    const hit = (state.ledger[tab] || []).find((x) => x.id === id);
    if (hit) return { tab, label: hit.title || hit.question || hit.claim || id };
  }
  return null;
}

function renderRelationsHtml(itemId) {
  const rels = (state.ledger.relations || []).filter((r) => r.from_id === itemId || r.to_id === itemId);
  if (!rels.length) return '';
  return rels
    .map((r) => {
      const outgoing = r.from_id === itemId;
      const otherId = outgoing ? r.to_id : r.from_id;
      const target = findLedgerTarget(otherId);
      const text = outgoing ? `${r.relation} → ${otherId}` : `← ${r.relation} ${otherId}`;
      const title = [target?.label, r.note].filter(Boolean).join(' · ');
      return `<button class="rel-pill" data-rel-id="${escapeHtml(otherId)}" data-rel-tab="${escapeHtml(target?.tab || '')}" title="${escapeHtml(title)}">${escapeHtml(text)}</button>`;
    })
    .join('');
}

function renderLedger() {
  const host = $('ledgerList');
  const tab = state.activeTab;
  const items = state.ledger[tab] || [];

  if (!items.length) {
    host.innerHTML = `<div class="empty-hint">暂无 ${tab} 记录。选中左侧文本或点击右上角「+ 新增条目」即可记录。</div>`;
    return;
  }

  if (tab === 'cuts') {
    host.innerHTML = items
      .map(
        (c) => `<div class="card cut" id="card-${escapeHtml(c.id)}">
          <div class="card-title">${escapeHtml(c.title)}</div>
          <div class="card-body">${c.axis ? `主轴：${escapeHtml(c.axis)}\n` : ''}${(c.parts || []).map((p) => `• ${escapeHtml(p)}`).join('\n')}${c.rationale ? `\n动机：${escapeHtml(c.rationale)}` : ''}</div>
          <div class="card-meta">${renderAnchorsHtml(c.anchors)}${renderRelationsHtml(c.id)}</div>
        </div>`
      )
      .join('');
  } else if (tab === 'suspensions') {
    const nextMap = { open: 'probing', probing: 'resolved', resolved: 'transformed', transformed: 'open' };
    host.innerHTML = items
      .map(
        (s) => `<div class="card suspension" id="card-${escapeHtml(s.id)}">
          <div class="card-title">${escapeHtml(s.question)}</div>
          <div class="card-body">${escapeHtml(s.tension || '')}${s.resolution_note ? `\n进展：${escapeHtml(s.resolution_note)}` : ''}</div>
          <div class="card-meta">
            <button class="status-pill ${s.status}" data-sus-id="${s.id}" data-next="${nextMap[s.status] || 'probing'}" title="点击流转状态">${s.status} ↻</button>
            ${renderAnchorsHtml(s.anchors)}${renderRelationsHtml(s.id)}
          </div>
        </div>`
      )
      .join('');
  } else if (tab === 'scopes') {
    host.innerHTML = items
      .map(
        (sc) => `<div class="card scope" id="card-${escapeHtml(sc.id)}">
          <div class="card-title">${escapeHtml(sc.claim)}</div>
          <div class="card-body">成立域：${escapeHtml(sc.valid_domain || '待补')}${(sc.failure_modes || []).length ? `\n失效情形：${sc.failure_modes.map(escapeHtml).join('；')}` : ''}${(sc.counterexamples || []).length ? `\n反例：${sc.counterexamples.map(escapeHtml).join('；')}` : ''}</div>
          <div class="card-meta">${renderAnchorsHtml(sc.anchors)}${renderRelationsHtml(sc.id)}</div>
        </div>`
      )
      .join('');
  } else if (tab === 'artifacts') {
    host.innerHTML = items
      .map(
        (a) => `<div class="card artifact" id="card-${escapeHtml(a.id)}">
          <div class="card-title">[${escapeHtml(a.kind)}] ${escapeHtml(a.title)}</div>
          <div class="card-body" data-art-body="${escapeHtml(a.file)}">${escapeHtml(a.preview || '')}</div>
          <div class="card-meta">
            <span class="pill-muted">${a.author === 'ai' ? 'AI 草稿' : '自建'}${a.verified ? ' · 已验算' : ' · 待验算'}</span>
            <button class="btn-tiny" data-open-art="${escapeHtml(a.file)}">展开全文</button>
            ${renderAnchorsHtml(a.anchors)}${renderRelationsHtml(a.id)}
          </div>
        </div>`
      )
      .join('');
  }

  host.querySelectorAll('[data-jump]').forEach((btn) => {
    btn.addEventListener('click', () => jumpToAnchor(btn.dataset.jump));
  });
  host.querySelectorAll('[data-rel-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.relTab;
      const targetId = btn.dataset.relId;
      if (!targetTab) return;
      if (state.activeTab !== targetTab) {
        state.activeTab = targetTab;
        document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === targetTab));
        renderLedger();
      }
      const card = document.getElementById(`card-${targetId}`);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('anchor-flash');
        void card.offsetWidth;
        card.classList.add('anchor-flash');
      }
    });
  });
  host.querySelectorAll('[data-open-art]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const file = btn.dataset.openArt;
      const { artifact } = await api(`/api/ledger/${encodeURIComponent(state.courseId)}/artifacts/${encodeURIComponent(file)}`);
      const bodyEl = host.querySelector(`[data-art-body="${CSS.escape(file)}"]`);
      if (bodyEl && artifact) {
        bodyEl.textContent = artifact.body;
        btn.remove();
      }
    });
  });
  host.querySelectorAll('[data-sus-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/ledger/${encodeURIComponent(state.courseId)}/suspensions/${btn.dataset.susId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: btn.dataset.next }),
      });
      await loadLedger();
      toast(`Suspension 状态已流转为 ${btn.dataset.next}`);
    });
  });
}

function openLedgerForm(tab, prefill = {}) {
  state.activeTab = tab;
  state.showAddForm = true;
  state.formDraft = { ...prefill, courseId: state.courseId };
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  renderLedger();
  renderLedgerForm();
}

function renderLedgerForm() {
  const host = $('ledgerFormHost');
  if (!state.showAddForm) { host.classList.add('hidden'); return; }
  host.classList.remove('hidden');
  const d = state.formDraft || {};
  const anchors = d.anchors || '';

  if (state.activeTab === 'cuts') {
    host.innerHTML = `
      <input id="fTitle" placeholder="切分标题（例：代数方程 vs 几何不变子空间）" value="${escapeHtml(d.title || '')}" />
      <input id="fAxis" placeholder="切分主轴" value="${escapeHtml(d.axis || '')}" />
      <input id="fParts" placeholder="切分维度（逗号分隔）" value="${escapeHtml(d.parts || '')}" />
      <textarea id="fRationale" rows="2" placeholder="为什么这样切？">${escapeHtml(d.rationale || '')}</textarea>
      <input id="fAnchors" placeholder="锚点（如 p22, u-ch1-02）" value="${escapeHtml(anchors)}" />
      <button id="fSubmit" class="btn-primary">保存 Cut</button>`;
  } else if (state.activeTab === 'suspensions') {
    host.innerHTML = `
      <input id="fQuestion" placeholder="悬置的问题或猜想" value="${escapeHtml(d.question || '')}" />
      <textarea id="fTension" rows="2" placeholder="直觉冲突 / 卡壳处">${escapeHtml(d.tension || '')}</textarea>
      <input id="fAnchors" placeholder="锚点（如 p21）" value="${escapeHtml(anchors)}" />
      <button id="fSubmit" class="btn-primary">保存 Suspension</button>`;
  } else if (state.activeTab === 'scopes') {
    host.innerHTML = `
      <input id="fClaim" placeholder="命题 / 方法" value="${escapeHtml(d.claim || '')}" />
      <input id="fDomain" placeholder="成立前提 / 适用域" value="${escapeHtml(d.valid_domain || '')}" />
      <textarea id="fFailures" rows="2" placeholder="失效情形（分号或换行分隔）">${escapeHtml(d.failure_modes || '')}</textarea>
      <textarea id="fCounter" rows="2" placeholder="反例（分号或换行分隔）">${escapeHtml(d.counterexamples || '')}</textarea>
      <input id="fAnchors" placeholder="锚点（如 p22）" value="${escapeHtml(anchors)}" />
      <button id="fSubmit" class="btn-primary">保存 Scope</button>`;
  } else {
    host.innerHTML = `
      <input id="fTitle" placeholder="产物标题" value="${escapeHtml(d.title || '')}" />
      <input id="fKind" placeholder="类型（derivation / counterexample / note）" value="${escapeHtml(d.kind || 'note')}" />
      <textarea id="fBody" rows="4" placeholder="Markdown 正文">${escapeHtml(d.body || '')}</textarea>
      <input id="fAnchors" placeholder="锚点（如 p22）" value="${escapeHtml(anchors)}" />
      <button id="fSubmit" class="btn-primary">保存 Artifact</button>`;
  }

  $('fSubmit').addEventListener('click', async () => {
    try {
      const c = encodeURIComponent(d.courseId || state.courseId);
      if (state.activeTab === 'cuts') {
        await api(`/api/ledger/${c}/cuts`, {
          method: 'POST',
          body: JSON.stringify({
            title: $('fTitle').value,
            axis: $('fAxis').value,
            parts: $('fParts').value,
            rationale: $('fRationale').value,
            anchors: $('fAnchors').value,
          }),
        });
      } else if (state.activeTab === 'suspensions') {
        await api(`/api/ledger/${c}/suspensions`, {
          method: 'POST',
          body: JSON.stringify({
            question: $('fQuestion').value,
            tension: $('fTension').value,
            anchors: $('fAnchors').value,
          }),
        });
      } else if (state.activeTab === 'scopes') {
        await api(`/api/ledger/${c}/scopes`, {
          method: 'POST',
          body: JSON.stringify({
            claim: $('fClaim').value,
            valid_domain: $('fDomain').value,
            failure_modes: $('fFailures').value,
            counterexamples: $('fCounter').value,
            anchors: $('fAnchors').value,
            author: state.formDraft?.author || 'user',
            verified: state.formDraft?.verified,
            source_message: state.formDraft?.source_message || null,
          }),
        });
      } else {
        await api(`/api/ledger/${c}/artifacts`, {
          method: 'POST',
          body: JSON.stringify({
            title: $('fTitle').value,
            kind: $('fKind').value,
            body: $('fBody').value,
            anchors: $('fAnchors').value,
            author: state.formDraft?.author || 'user',
            verified: state.formDraft?.verified,
            source_message: state.formDraft?.source_message || null,
          }),
        });
      }
      state.showAddForm = false;
      state.formDraft = {};
      renderLedgerForm();
      await loadLedger();
      toast('已写入认识论账本');
    } catch (err) {
      toast(`保存失败：${err.message}`);
    }
  });
}

// --- Selection Floating Toolbar ---
function findNearestAnchor(node) {
  let el = node?.nodeType === 1 ? node : node?.parentElement;
  while (el && el !== $('readerBody')) {
    if (el.dataset?.anchor) return el.dataset.anchor;
    el = el.parentElement;
  }
  return '';
}

$('readerBody').addEventListener('mouseup', () => {
  const sel = window.getSelection();
  const text = sel ? sel.toString().trim() : '';
  const bar = $('selectionBar');
  if (!text || text.length < 2) {
    bar.classList.add('hidden');
    return;
  }
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  const anchor = findNearestAnchor(sel.anchorNode);
  state.pendingSelection = { quote: text, anchor };
  syncActiveContext({ anchor, quote: text });
  bar.style.top = `${Math.max(58, rect.top - 42)}px`;
  bar.style.left = `${Math.min(window.innerWidth - 360, Math.max(12, rect.left))}px`;
  bar.classList.remove('hidden');
});

document.addEventListener('mousedown', (e) => {
  if (!$('selectionBar').contains(e.target)) {
    $('selectionBar').classList.add('hidden');
  }
});

$('selectionBar').addEventListener('click', (e) => {
  const act = e.target.dataset?.sel;
  if (!act || !state.pendingSelection) return;
  const { quote, anchor } = state.pendingSelection;
  $('selectionBar').classList.add('hidden');
  window.getSelection()?.removeAllRanges();

  if (act === 'ask') {
    state.selectionContext = { courseId: state.courseId, navFile: state.navFile, quote, anchor };
    renderContextBanner();
    if ($('workspaceGrid').classList.contains('companion')) applyCollapseMid(false);
    $('chatInput').focus();
  } else if (act === 'suspension') {
    openLedgerForm('suspensions', { tension: quote, anchors: anchor });
  } else if (act === 'cut') {
    openLedgerForm('cuts', { rationale: quote, anchors: anchor });
  } else if (act === 'scope') {
    openLedgerForm('scopes', { claim: quote.slice(0, 120), anchors: anchor });
  }
});

function renderContextBanner() {
  const banner = $('contextBanner');
  if (!state.selectionContext) { banner.classList.add('hidden'); return; }
  banner.classList.remove('hidden');
  $('contextMeta').textContent = `附带上下文 · ${state.navFile || ''}${state.selectionContext.anchor ? ` · ${state.selectionContext.anchor}` : ''}`;
  $('contextQuote').textContent = state.selectionContext.quote;
}

// --- DSH Harness Relay ---
async function refreshHarness() {
  try {
    const info = await api('/api/harness/status');
    state.harness.connected = Boolean(info.connected);
    state.harness.sessions = info.sessions || [];
  } catch {
    state.harness.connected = false;
    state.harness.sessions = [];
  }
  updateAiModeStatus();
}

function directReady(local) {
  const { defaultBase, serverConfigured } = state.directAi;
  try {
    const dest = new URL(local.baseUrl || defaultBase);
    if (['localhost', '127.0.0.1', '[::1]'].includes(dest.hostname)) return true;
    return Boolean(local.apiKey || (serverConfigured && dest.origin === new URL(defaultBase).origin));
  } catch { return false; }
}

function updateAiModeStatus() {
  const dot = $('harnessDot');
  const label = $('harnessLabel');
  const hint = $('harnessHint');
  const local = getLocalAiConfig();
  const hasApi = directReady(local);
  const activeModel = (local.model || state.directAi.defaultModel || 'deepseek-ai/DeepSeek-V4.1-Flash').split('/').pop();

  if (state.aiMode === 'mcp') {
    dot.className = 'status-dot online';
    label.textContent = 'MCP 伴随 · SSE 同步';
    $('sendChatBtn').textContent = '同步给 MCP 并复制';
    if (hint) hint.textContent = 'MCP 伴随模式：左侧划词或在此输入问题后点发送，将同步到共享上下文供 DSH / AGY / Codex 读取';
  } else {
    dot.className = `status-dot ${hasApi ? 'online' : 'offline'}`;
    label.textContent = hasApi ? `API 直连 · ${activeModel}` : 'API 待配置';
    $('sendChatBtn').textContent = '发送提问';
    if (hint) {
      hint.textContent = hasApi
        ? `API 直连就绪（${activeModel}）：自动检索教材原文并带页码出处作答`
        : '点击右上角「⚙ 设置」填写 API Key，或切换到「MCP 伴随」联动外部 Agent';
    }
  }
}

function getLocalAiConfig() {
  try {
    return JSON.parse(localStorage.getItem('study_v4_ai_cfg') || '{}');
  } catch {
    return {};
  }
}

async function loadDirectAiConfig() {
  try {
    const info = await api('/api/chat/config');
    state.directAi = {
      serverConfigured: Boolean(info.directConfigured),
      defaultBase: info.defaultBase || 'https://api.siliconflow.cn/v1',
      defaultModel: info.defaultModel || 'deepseek-ai/DeepSeek-V4.1-Flash',
    };
    const local = getLocalAiConfig();
    $('cfgBaseUrl').value = local.baseUrl || state.directAi.defaultBase;
    $('cfgModel').value = local.model || state.directAi.defaultModel;
    $('cfgApiKey').value = local.apiKey || '';
  } catch {}
}

async function pollHarnessHistory(reset = false) {
  if (!state.harness.connected || !state.harness.sessionId) return;
  try {
    const since = reset ? 0 : state.harness.lastSeq;
    const { messages } = await api(
      `/api/harness/history?sessionId=${encodeURIComponent(state.harness.sessionId)}&since=${since}`
    );
    if (reset) state.harness.messages = messages;
    else if (messages.length) state.harness.messages.push(...messages);
    if (state.harness.messages.length) {
      state.harness.lastSeq = state.harness.messages[state.harness.messages.length - 1].seq;
    }
    renderChatMessages();
  } catch {
    // ignore transient poll errors
  }
}

function renderChatMessages() {
  const host = $('chatMessages');
  if (!state.harness.messages.length) {
    host.innerHTML = '<div class="empty-hint">选中左侧任意段落或公式即可带锚点发起提问；支持 DSH 中继或直连大模型结合教材原文作答。</div>';
    return;
  }
  host.innerHTML = state.harness.messages
    .map(
      (m, idx) => `<div class="msg ${m.role}">
        <div class="msg-role"><span>${m.role === 'user' ? '你' : (m.model ? `AI · ${escapeHtml(m.model)}` : 'AI 助手')}</span><span>#${m.seq ?? idx}</span></div>
        ${m.role === 'user' && m.snapshot?.navFile ? `<button class="cite-chip" data-return="${idx}">回看原文 ${escapeHtml(m.snapshot.anchor || '')}</button>` : ''}
        <div class="msg-body">${renderMarkdown(m.text)}</div>
        ${
          Array.isArray(m.citedUnits) && m.citedUnits.length
            ? `<div class="msg-cited">${m.citedUnits
                .map((u) => `<button class="cite-chip" data-jump-anchor="${escapeHtml(u.anchor || u.unit_id)}">出处 ${escapeHtml(u.anchor || u.unit_id)} · ${escapeHtml(u.title || '')}</button>`)
                .join('')}</div>`
            : ''
        }
        ${
          m.role === 'assistant'
            ? `<div class="msg-actions">
                <button class="btn-tiny" data-save-art="${idx}">沉淀为产物</button>
                <button class="btn-tiny" data-save-scope="${idx}">提炼为边界</button>
              </div>`
            : ''
        }
      </div>`
    )
    .join('');
  renderKatexIn(host);
  host.querySelectorAll('[data-return]').forEach(btn => {
    btn.onclick = () => revisit(state.harness.messages[Number(btn.dataset.return)].snapshot);
  });
  host.querySelectorAll('[data-jump-anchor]').forEach((btn) => {
    btn.addEventListener('click', () => jumpToAnchor(btn.dataset.jumpAnchor));
  });

  const resolveSnapshotForMessage = (msgIdx) => {
    if (state.harness.messages[msgIdx].snapshot) return state.harness.messages[msgIdx].snapshot;
    for (let i = msgIdx - 1; i >= 0; i--) {
      const prev = state.harness.messages[i];
      if (prev.role === 'user') {
        const mAnchor = prev.text.match(/锚点:\s*([^\s\n·]+)/);
        const mFile = prev.text.match(/文档:\s*([^\s\n·]+)/);
        if (mAnchor || mFile) {
          return { anchor: mAnchor ? mAnchor[1] : '', navFile: mFile ? mFile[1] : '', verifiedOrigin: true };
        }
        break;
      }
    }
    return { anchor: '出处待确认', navFile: '', verifiedOrigin: false };
  };

  host.querySelectorAll('[data-save-art]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.saveArt);
      const m = state.harness.messages[idx];
      const snap = resolveSnapshotForMessage(idx);
      openLedgerForm('artifacts', {
        title: `${(snap.navFile || '推演').replace(/\.md$/, '')} AI 回复草稿`,
        kind: 'ai-draft',
        author: 'ai',
        verified: false,
        source_message: `seq:${m.seq ?? idx}`,
        body: m.text,
        anchors: snap.anchor,
      });
    });
  });
  host.querySelectorAll('[data-save-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.saveScope);
      const m = state.harness.messages[idx];
      const snap = resolveSnapshotForMessage(idx);
      openLedgerForm('scopes', {
        claim: m.text.slice(0, 120),
        author: 'ai',
        verified: false,
        source_message: `seq:${m.seq ?? idx}`,
        anchors: snap.anchor,
      });
    });
  });
  host.scrollTop = host.scrollHeight;
}

async function sendToHarness() {
  const userPrompt = $('chatInput').value.trim();
  const clearSent = () => {
    if (state.courseId === frozen.courseId && $('chatInput').value.trim() === userPrompt) $('chatInput').value = '';
  };
  if (!userPrompt) return;
  const frozen = {
    sentAt: Date.now(),
    position: position(),
    courseId: state.selectionContext?.courseId || state.courseId,
    navFile: state.selectionContext?.navFile || state.navFile,
    anchor: state.selectionContext?.anchor || '',
    quote: state.selectionContext?.quote || '',
  };
  const messages = state.harness.messages;
  const context = { ...frozen };
  delete context.position;
  const payload = {
    ...context,
    action: $('actionModeSelect').value,
    userPrompt,
    sessionId: state.harness.sessionId,
  };
  if (state.aiMode === 'mcp') {
    if (!(await syncActiveContext({ nav_file: frozen.navFile, anchor: frozen.anchor, quote: frozen.quote }))) return;
    const { text } = await api('/api/harness/envelope', { method: 'POST', body: JSON.stringify(payload) });
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch { /* clipboard unavailable */ }
    messages.push({
      snapshot: frozen,
      role: 'user',
      seq: messages.length + 1,
      text: `[MCP 已同步${frozen.anchor ? ` · ${frozen.anchor}` : ''}] ${userPrompt}`,
    });
    renderChatMessages();
    clearSent();
    toast(copied ? '已同步至 MCP 并复制提问内容' : '已同步阅读位置，但未能复制提问内容');
    return;
  }

  if (!state.harness.connected || !state.harness.sessionId) {
    const local = getLocalAiConfig();
    const canDirect = directReady(local);
    if (!canDirect) {
      $('settingsModal').classList.remove('hidden');
      toast('请先在「⚙ 设置」中填写 API Key，或切换到 MCP 伴随模式');
      return;
    }
    const btn = $('sendChatBtn');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = '检索并思考中…';
    const priorHistory = messages.slice(-6).map((m) => ({ role: m.role, text: m.text }));
    messages.push({
      snapshot: frozen,
      role: 'user',
      seq: messages.length + 1,
      text: `${frozen.anchor ? `[${frozen.anchor}] ` : ''}${userPrompt}`,
    });
    renderChatMessages();
    clearSent();
    try {
      const res = await api('/api/chat/direct', {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          history: priorHistory,
          baseUrl: local.baseUrl || undefined,
          model: local.model || undefined,
          apiKey: local.apiKey || undefined,
        }),
      });
      messages.push({
        snapshot: frozen,
        role: 'assistant',
        seq: messages.length + 1,
        text: res.reply || '（模型未返回内容）',
        model: res.model,
        citedUnits: res.citedUnits || [],
      });
      renderChatMessages();
      toast(`直连回复完成（命中 ${(res.citedUnits || []).length} 条教材出处）`);
    } catch (err) {
      toast(`直连调用失败：${err.message}`);
    } finally {
      btn.disabled = false;
      updateAiModeStatus();
    }
    return;
  }
  await api('/api/harness/send', { method: 'POST', body: JSON.stringify(payload) });
  clearSent();
  toast('已发送到 DSH Harness 会话（来源快照已冻结）');
  setTimeout(() => pollHarnessHistory(false), 900);
}

// --- Wire Events ---
$('courseSelect').addEventListener('change', (e) => loadCourse(e.target.value));
$('navSelect').addEventListener('change', (e) => { markReturn(); loadNavFile(e.target.value); });
$('unitSearchInput').addEventListener('input', (e) => runUnitSearch(e.target.value));
$('clearContextBtn').addEventListener('click', () => { clearSelection(); syncActiveContext({ anchor: '', quote: '' }); });
$('refreshHarnessBtn').addEventListener('click', refreshHarness);
$('sessionSelect').addEventListener('change', (e) => {
  state.harness.sessionId = e.target.value;
  state.harness.lastSeq = 0;
  state.harness.messages = [];
  pollHarnessHistory(true);
});
$('sendChatBtn').addEventListener('click', sendToHarness);
$('chatInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendToHarness();
});
$('copyEnvelopeBtn').addEventListener('click', async () => {
  const { text } = await api('/api/harness/envelope', {
    method: 'POST',
    body: JSON.stringify({
      courseId: state.courseId,
      navFile: state.navFile,
      anchor: state.selectionContext?.anchor || '',
      quote: state.selectionContext?.quote || '',
      action: $('actionModeSelect').value,
      userPrompt: $('chatInput').value.trim() || '请结合当前锚点与账本帮我推进理解。',
    }),
  });
  await navigator.clipboard.writeText(text);
  toast('已复制 Harness 上下文包');
});

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.activeTab = btn.dataset.tab;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === btn));
    renderLedger();
    if (state.showAddForm) renderLedgerForm();
  });
});

$('toggleAddFormBtn').addEventListener('click', () => {
  state.showAddForm = !state.showAddForm;
  state.formDraft = {};
  renderLedgerForm();
});

// Live SSE subscription so writes from DSH bridge refresh GUI automatically
function connectSSE() {
  const es = new EventSource('/api/events');
  es.addEventListener('hello', () => { $('sseStatus').textContent = '实时同步已就绪'; });
  es.addEventListener('ledger:update', (ev) => {
    const data = JSON.parse(ev.data || '{}');
    if (data.courseId === state.courseId) {
      loadLedger();
      toast(`学习记录已同步更新 (${data.kind})`);
    }
  });
  es.onerror = () => { $('sseStatus').textContent = '同步重连中…'; };
}

// Dual-mode switch: API Direct vs MCP Companion (middle pane stays visible in BOTH modes; collapse is independent!)
function applyAiMode(mode, notify = false) {
  state.aiMode = mode === 'mcp' ? 'mcp' : 'api';
  const isMcp = state.aiMode === 'mcp';
  $('modeApiBtn').classList.toggle('active', !isMcp);
  $('modeMcpBtn').classList.toggle('active', isMcp);
  try { localStorage.setItem('study_v4_ai_mode', state.aiMode); } catch {}
  updateAiModeStatus();
  if (notify) {
    toast(isMcp ? '已切换 MCP 伴随模式（中栏可同步问题给 DSH / AGY / Codex）' : '已切换 API 直连模式（中栏直接调用大模型）');
  }
}

function applyCollapseMid(collapsed) {
  const pos = position();
  $('workspaceGrid').classList.toggle('companion', collapsed);
  if (pos) restore(pos);
  $('companionModeBtn').textContent = collapsed ? '展开中栏' : '折叠中栏';
  if ($('chkCollapseMid')) $('chkCollapseMid').checked = collapsed;
  try { localStorage.setItem('study_v4_collapse_mid', collapsed ? '1' : '0'); } catch {}
}

$('modeApiBtn').addEventListener('click', () => applyAiMode('api', true));
$('modeMcpBtn').addEventListener('click', () => applyAiMode('mcp', true));
$('companionModeBtn').addEventListener('click', () => {
  applyCollapseMid(!$('workspaceGrid').classList.contains('companion'));
});
if ($('chkCollapseMid')) {
  $('chkCollapseMid').addEventListener('change', (e) => applyCollapseMid(e.target.checked));
}

const PROVIDER_PRESETS = {
  siliconflow: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V4.1-Flash' },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
  lmstudio: { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model' },
};

$('cfgBaseUrl').addEventListener('input', () => { $('cfgApiKey').value = ''; });
if ($('cfgProviderPreset')) {
  $('cfgProviderPreset').addEventListener('change', (e) => {
    const p = PROVIDER_PRESETS[e.target.value];
    $('cfgApiKey').value = ''; // Never carry previous provider's API key across hosts
    if (!p) return;
    $('cfgBaseUrl').value = p.baseUrl;
    $('cfgModel').value = p.model;
  });
}

$('aiConfigBtn').addEventListener('click', () => {
  const curBase = ($('cfgBaseUrl').value || '').trim();
  const matched = Object.entries(PROVIDER_PRESETS).find(([, v]) => curBase.startsWith(v.baseUrl));
  if ($('cfgProviderPreset')) $('cfgProviderPreset').value = matched ? matched[0] : (curBase ? 'custom' : 'siliconflow');
  $('settingsModal').classList.remove('hidden');
});
$('closeAiConfigBtn').addEventListener('click', () => {
  $('settingsModal').classList.add('hidden');
});
$('settingsModal').addEventListener('click', (e) => {
  if (e.target === $('settingsModal')) $('settingsModal').classList.add('hidden');
});
$('saveAiConfigBtn').addEventListener('click', () => {
  const cfg = {
    baseUrl: $('cfgBaseUrl').value.trim(),
    model: $('cfgModel').value.trim(),
    apiKey: $('cfgApiKey').value.trim(),
  };
  try { localStorage.setItem('study_v4_ai_cfg', JSON.stringify(cfg)); } catch {}
  $('settingsModal').classList.add('hidden');
  updateAiModeStatus();
  toast('API 直连配置已保存至本机浏览器');
});
$('clearApiKeyBtn').addEventListener('click', () => {
  $('cfgApiKey').value = '';
  const cfg = { baseUrl: $('cfgBaseUrl').value.trim(), model: $('cfgModel').value.trim(), apiKey: '' };
  try { localStorage.setItem('study_v4_ai_cfg', JSON.stringify(cfg)); } catch {}
  updateAiModeStatus();
  toast('已清除浏览器本地 Key（将回退使用服务端 .env）');
});
$('copyMcpSnippetBtn').addEventListener('click', async () => {
  const snippet = JSON.stringify({
    mcpServers: {
      'study-v4': {
        command: 'node',
        args: ['<path-to-study-v4>/mcp-server.mjs'],
      },
    },
  }, null, 2);
  await navigator.clipboard.writeText(snippet).catch(() => {});
  toast('已复制标准 MCP JSON（适用于 AGY / Claude / Codex）');
});
$('copyDshMcpBtn').addEventListener('click', async () => {
  const yaml = `- id: mcp-study-v4\n  name: "@deepseek-ai/dsh-mcp-client"\n  config:\n    serverName: study_v4\n    transport: stdio\n    command: node\n    args:\n      - "<path-to-study-v4>/mcp-server.mjs"`;
  await navigator.clipboard.writeText(yaml).catch(() => {});
  toast('已复制 DSH cordis.patch.yml 片段');
});

(async function init() {
  let savedMode = 'api';
  let savedCollapse = false;
  try {
    savedMode = localStorage.getItem('study_v4_ai_mode') || 'api';
    savedCollapse = localStorage.getItem('study_v4_collapse_mid') === '1';
  } catch {}
  await loadDirectAiConfig();
  applyCollapseMid(savedCollapse);
  applyAiMode(savedMode, false);
  await loadCourses();
  await refreshHarness();
  connectSSE();
})();

// Load optional math typesetting after the local application is interactive.
window.addEventListener('load', () => {
  const base = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/';
  const css = document.createElement('link');
  const script = document.createElement('script');
  css.rel = 'stylesheet';
  css.media = 'print';
  css.href = base + 'katex.min.css';
  script.src = base + 'katex.min.js';
  const loaded = el => new Promise((resolve, reject) => {
    el.onload = resolve;
    el.onerror = reject;
    document.head.append(el);
  });
  Promise.all([loaded(css), loaded(script)]).then(() => {
    const pos = position();
    css.media = 'all';
    mathReady = true;
    renderKatexIn(reader);
    renderKatexIn($('chatMessages'));
    if (pos) restore(pos);
  }).catch(() => { /* keep readable plain text when offline */ });
}, { once: true });
