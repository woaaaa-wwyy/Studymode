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
  if ($('count-notes')) $('count-notes').textContent = (state.ledger.notes || []).length;
  renderLedger();
}

function renderAnchorsHtml(anchors = []) {
  return anchors
    .map((a) => `<button class="anchor-pill" data-jump="${escapeHtml(a)}">${escapeHtml(a)}</button>`)
    .join('');
}

function findLedgerTarget(id) {
  for (const tab of ['cuts', 'suspensions', 'scopes', 'artifacts', 'notes']) {
    const hit = (state.ledger[tab] || []).find((x) => x.id === id);
    if (hit) return { tab, label: hit.title || hit.question || hit.claim || hit.body?.slice(0, 24) || id };
  }
  return null;
}

const RELATION_LABELS = {
  resolves: '解答',
  refutes: '反驳',
  supports: '支撑',
  supersedes: '替代',
  derived_from: '源自',
  refines: '细化',
  challenges: '反驳',
  answers: '解答',
  grounds: '锚定',
  relates: '关联',
};

function shortLabel(text, max = 14) {
  const s = String(text || '').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function renderRelationsHtml(itemId) {
  const rels = (state.ledger.relations || []).filter((r) => r.from_id === itemId || r.to_id === itemId);
  if (!rels.length) return '';
  return rels
    .map((r) => {
      const outgoing = r.from_id === itemId;
      const otherId = outgoing ? r.to_id : r.from_id;
      const target = findLedgerTarget(otherId);
      const relVerb = RELATION_LABELS[r.relation] || r.relation;
      const targetName = shortLabel(target?.label || otherId, 16);
      const text = outgoing ? `${relVerb} → ${targetName}` : `← ${relVerb} ${targetName}`;
      const title = [target?.label || otherId, r.note].filter(Boolean).join(' · ');
      return `<button class="rel-pill" data-rel-id="${escapeHtml(otherId)}" data-rel-tab="${escapeHtml(target?.tab || '')}" title="${escapeHtml(title)}">${escapeHtml(text)}</button>`;
    })
    .join('');
}

function jumpToLedgerCard(targetTab, targetId) {
  if (!targetTab || !targetId) return;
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
}

function openInlineRelationPicker(cardEl, fromId) {
  const existing = cardEl.querySelector('.rel-inline-form');
  if (existing) { existing.remove(); return; }
  const tabLabels = { cuts: 'Cut 切分', suspensions: 'Suspension 存疑', scopes: 'Scope 边界', artifacts: 'Artifact 产物', notes: '随手记' };
  const groups = ['cuts', 'suspensions', 'scopes', 'artifacts', 'notes']
    .map((t) => {
      const opts = (state.ledger[t] || [])
        .filter((x) => x.id !== fromId)
        .map((x) => `<option value="${escapeHtml(x.id)}">${escapeHtml(shortLabel(x.title || x.question || x.claim || x.body || x.id, 30))}</option>`)
        .join('');
      return opts ? `<optgroup label="${tabLabels[t]}">${opts}</optgroup>` : '';
    })
    .filter(Boolean)
    .join('');
  if (!groups) {
    toast('当前课程还没有其他可关联的卡片');
    return;
  }
  const box = document.createElement('div');
  box.className = 'rel-inline-form';
  box.innerHTML = `
    <select class="rel-type-sel">
      <option value="supports">支撑 (supports)</option>
      <option value="resolves">解答 (resolves)</option>
      <option value="refutes">反驳 (refutes)</option>
      <option value="derived_from">源自 (derived_from)</option>
      <option value="supersedes">替代 (supersedes)</option>
      <option value="refines">细化 (refines)</option>
    </select>
    <select class="rel-target-sel">${groups}</select>
    <input class="rel-note-inp" placeholder="关联说明（可选）" />
    <div class="rel-inline-actions">
      <button class="btn-primary rel-bind-btn" style="padding:3px 10px;font-size:12px">绑定关联</button>
      <button class="btn-tiny rel-cancel-btn">取消</button>
    </div>`;
  cardEl.appendChild(box);
  box.querySelector('.rel-cancel-btn').addEventListener('click', () => box.remove());
  box.querySelector('.rel-bind-btn').addEventListener('click', async () => {
    try {
      await api(`/api/ledger/${encodeURIComponent(state.courseId)}/relations`, {
        method: 'POST',
        body: JSON.stringify({
          from_id: fromId,
          to_id: box.querySelector('.rel-target-sel').value,
          relation: box.querySelector('.rel-type-sel').value,
          note: box.querySelector('.rel-note-inp').value.trim(),
        }),
      });
      await loadLedger();
      toast('已建立卡片关联');
    } catch (err) {
      toast(`关联失败：${err.message}`);
    }
  });
}

function renderLedger() {
  const host = $('ledgerList');
  const tab = state.activeTab;
  const items = state.ledger[tab] || [];

  if (!items.length) {
    host.innerHTML = `<div class="empty-hint">暂无 ${tab} 记录。选中左侧文本、让中页 AI 自动沉淀，或点击右上角「+ 新增条目」即可记录。</div>`;
    return;
  }

  if (tab === 'cuts') {
    host.innerHTML = items
      .map((c) => {
        const md = [
          c.axis ? `**主轴**：${c.axis}` : '',
          ...(c.parts || []).map((p) => `- ${p}`),
          c.rationale ? `**动机**：${c.rationale}` : '',
        ].filter(Boolean).join('\n');
        return `<div class="card cut" id="card-${escapeHtml(c.id)}">
          <div class="card-head">
            <div class="card-title">${escapeHtml(c.title)}</div>
            <div class="card-head-actions">
              <button class="btn-tiny" data-edit-tab="cuts" data-edit-id="${escapeHtml(c.id)}">编辑</button>
              <button class="btn-tiny" data-link-from="${escapeHtml(c.id)}">+ 关联</button>
              <button class="btn-tiny" data-del-tab="cuts" data-del-key="${escapeHtml(c.id)}">删除</button>
            </div>
          </div>
          <div class="card-body">${renderMarkdown(md)}</div>
          <div class="card-meta">${renderAnchorsHtml(c.anchors)}${renderRelationsHtml(c.id)}</div>
        </div>`;
      })
      .join('');
  } else if (tab === 'suspensions') {
    const nextMap = { open: 'probing', probing: 'resolved', resolved: 'transformed', transformed: 'open' };
    host.innerHTML = items
      .map((s) => {
        const md = [
          s.tension || '',
          s.resolution_note ? `**进展**：${s.resolution_note}` : '',
        ].filter(Boolean).join('\n\n');
        return `<div class="card suspension" id="card-${escapeHtml(s.id)}">
          <div class="card-head">
            <div class="card-title">${escapeHtml(s.question)}</div>
            <div class="card-head-actions">
              <button class="btn-tiny" data-edit-tab="suspensions" data-edit-id="${escapeHtml(s.id)}">编辑</button>
              <button class="btn-tiny" data-link-from="${escapeHtml(s.id)}">+ 关联</button>
              <button class="btn-tiny" data-del-tab="suspensions" data-del-key="${escapeHtml(s.id)}">删除</button>
            </div>
          </div>
          <div class="card-body">${renderMarkdown(md)}</div>
          <div class="card-meta">
            <button class="status-pill ${s.status}" data-sus-id="${s.id}" data-next="${nextMap[s.status] || 'probing'}" title="点击流转状态">${s.status} ↻</button>
            ${renderAnchorsHtml(s.anchors)}${renderRelationsHtml(s.id)}
          </div>
        </div>`;
      })
      .join('');
  } else if (tab === 'scopes') {
    host.innerHTML = items
      .map((sc) => {
        const md = [
          `**成立域**：${sc.valid_domain || '待补'}`,
          (sc.failure_modes || []).length ? `**失效情形**：${sc.failure_modes.join('；')}` : '',
          (sc.counterexamples || []).length ? `**反例**：${sc.counterexamples.join('；')}` : '',
        ].filter(Boolean).join('\n\n');
        return `<div class="card scope" id="card-${escapeHtml(sc.id)}">
          <div class="card-head">
            <div class="card-title">${escapeHtml(sc.claim)}</div>
            <div class="card-head-actions">
              <button class="btn-tiny" data-edit-tab="scopes" data-edit-id="${escapeHtml(sc.id)}">编辑</button>
              <button class="btn-tiny" data-link-from="${escapeHtml(sc.id)}">+ 关联</button>
              <button class="btn-tiny" data-del-tab="scopes" data-del-key="${escapeHtml(sc.id)}">删除</button>
            </div>
          </div>
          <div class="card-body">${renderMarkdown(md)}</div>
          <div class="card-meta">${renderAnchorsHtml(sc.anchors)}${renderRelationsHtml(sc.id)}</div>
        </div>`;
      })
      .join('');
  } else if (tab === 'artifacts') {
    host.innerHTML = items
      .map(
        (a) => `<div class="card artifact" id="card-${escapeHtml(a.id)}">
          <div class="card-head">
            <div class="card-title">[${escapeHtml(a.kind)}] ${escapeHtml(a.title)}</div>
            <div class="card-head-actions">
              <button class="btn-tiny" data-edit-tab="artifacts" data-edit-id="${escapeHtml(a.id)}" data-edit-file="${escapeHtml(a.file)}">编辑</button>
              <button class="btn-tiny" data-link-from="${escapeHtml(a.id)}">+ 关联</button>
              <button class="btn-tiny" data-del-tab="artifacts" data-del-key="${escapeHtml(a.file)}">删除</button>
            </div>
          </div>
          <div class="card-body" data-art-body="${escapeHtml(a.file)}">${renderMarkdown(a.preview || '')}</div>
          <div class="card-meta">
            <span class="pill-muted">${a.author === 'ai' ? 'AI 草稿' : '自建'}${a.verified ? ' · 已验算' : ' · 待验算'}</span>
            <button class="btn-tiny" data-open-art="${escapeHtml(a.file)}">展开全文</button>
            ${renderAnchorsHtml(a.anchors)}${renderRelationsHtml(a.id)}
          </div>
        </div>`
      )
      .join('');
  } else if (tab === 'notes') {
    host.innerHTML = items
      .map(
        (n) => `<div class="card" id="card-${escapeHtml(n.id)}">
          <div class="card-head">
            <div class="card-title"><span class="pill-muted">${escapeHtml(n.tag || '随手记')}</span> ${escapeHtml(n.title || '')}</div>
            <div class="card-head-actions">
              <button class="btn-tiny" data-edit-tab="notes" data-edit-id="${escapeHtml(n.id)}">编辑</button>
              <button class="btn-tiny" data-link-from="${escapeHtml(n.id)}">+ 关联</button>
              <button class="btn-tiny" data-del-tab="notes" data-del-key="${escapeHtml(n.id)}">删除</button>
            </div>
          </div>
          <div class="card-body">${renderMarkdown(n.body || '')}</div>
          <div class="card-meta">${renderAnchorsHtml(n.anchors)}${renderRelationsHtml(n.id)}</div>
        </div>`
      )
      .join('');
  }

  renderKatexIn(host);

  host.querySelectorAll('[data-jump]').forEach((btn) => {
    btn.addEventListener('click', () => jumpToAnchor(btn.dataset.jump));
  });
  host.querySelectorAll('[data-rel-id]').forEach((btn) => {
    btn.addEventListener('click', () => jumpToLedgerCard(btn.dataset.relTab, btn.dataset.relId));
  });
  host.querySelectorAll('[data-link-from]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cardEl = btn.closest('.card');
      if (cardEl) openInlineRelationPicker(cardEl, btn.dataset.linkFrom);
    });
  });
  host.querySelectorAll('[data-del-key]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!window.confirm('确认删除这条学习记录吗？（关联关系也会同步清理）')) return;
      try {
        await api(`/api/ledger/${encodeURIComponent(state.courseId)}/${btn.dataset.delTab}/${encodeURIComponent(btn.dataset.delKey)}`, { method: 'DELETE' });
        await loadLedger();
        toast('已删除卡片');
      } catch (err) {
        toast(`删除失败：${err.message}`);
      }
    });
  });
  host.querySelectorAll('[data-edit-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const editTab = btn.dataset.editTab;
      const editId = btn.dataset.editId;
      const item = (state.ledger[editTab] || []).find((x) => x.id === editId);
      if (!item) return;
      if (editTab === 'cuts') {
        openLedgerForm('cuts', {
          editingId: item.id,
          title: item.title || '',
          axis: item.axis || '',
          parts: (item.parts || []).join(', '),
          rationale: item.rationale || '',
          anchors: (item.anchors || []).join(', '),
        });
      } else if (editTab === 'suspensions') {
        openLedgerForm('suspensions', {
          editingId: item.id,
          question: item.question || '',
          tension: item.tension || '',
          resolution_note: item.resolution_note || '',
          anchors: (item.anchors || []).join(', '),
        });
      } else if (editTab === 'scopes') {
        openLedgerForm('scopes', {
          editingId: item.id,
          claim: item.claim || '',
          valid_domain: item.valid_domain || '',
          failure_modes: (item.failure_modes || []).join('\n'),
          counterexamples: (item.counterexamples || []).join('\n'),
          anchors: (item.anchors || []).join(', '),
        });
      } else if (editTab === 'artifacts') {
        try {
          const { artifact } = await api(`/api/ledger/${encodeURIComponent(state.courseId)}/artifacts/${encodeURIComponent(item.file)}`);
          openLedgerForm('artifacts', {
            editingId: item.id,
            editingFile: item.file,
            title: item.title || '',
            kind: item.kind || 'note',
            body: artifact?.body || item.preview || '',
            anchors: (item.anchors || []).join(', '),
            author: item.author,
            verified: item.verified,
          });
        } catch (err) {
          toast(`读取产物全文失败：${err.message}`);
        }
      } else if (editTab === 'notes') {
        openLedgerForm('notes', {
          editingId: item.id,
          tag: item.tag || '随手记',
          title: item.title || '',
          body: item.body || '',
          anchors: (item.anchors || []).join(', '),
        });
      }
    });
  });
  host.querySelectorAll('[data-open-art]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const file = btn.dataset.openArt;
      const bodyEl = host.querySelector(`[data-art-body="${CSS.escape(file)}"]`);
      if (!bodyEl) return;
      if (btn.dataset.expanded === '1') {
        const item = (state.ledger.artifacts || []).find((a) => a.file === file);
        bodyEl.innerHTML = renderMarkdown(item?.preview || '');
        renderKatexIn(bodyEl);
        btn.dataset.expanded = '0';
        btn.textContent = '展开全文';
        return;
      }
      try {
        const { artifact } = await api(`/api/ledger/${encodeURIComponent(state.courseId)}/artifacts/${encodeURIComponent(file)}`);
        if (artifact) {
          bodyEl.innerHTML = renderMarkdown(artifact.body || '');
          renderKatexIn(bodyEl);
          btn.dataset.expanded = '1';
          btn.textContent = '收起全文';
        }
      } catch (err) {
        toast(`展开全文失败：${err.message}`);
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
  const isEdit = Boolean(d.editingId);
  const tabNameMap = { cuts: 'Cut', suspensions: 'Suspension', scopes: 'Scope', artifacts: 'Artifact', notes: '随手记' };
  const submitLabel = isEdit ? '保存修改' : `保存 ${tabNameMap[state.activeTab] || '条目'}`;

  if (state.activeTab === 'cuts') {
    host.innerHTML = `
      <input id="fTitle" placeholder="切分标题（例：代数方程 vs 几何不变子空间）" value="${escapeHtml(d.title || '')}" />
      <input id="fAxis" placeholder="切分主轴" value="${escapeHtml(d.axis || '')}" />
      <input id="fParts" placeholder="切分维度（逗号分隔）" value="${escapeHtml(d.parts || '')}" />
      <textarea id="fRationale" rows="2" placeholder="为什么这样切？">${escapeHtml(d.rationale || '')}</textarea>
      <input id="fAnchors" placeholder="锚点（如 p22, u-ch1-02）" value="${escapeHtml(anchors)}" />
      <div class="form-btn-row"><button id="fSubmit" class="btn-primary">${submitLabel}</button><button id="fCancel" class="btn-secondary">取消</button></div>`;
  } else if (state.activeTab === 'suspensions') {
    host.innerHTML = `
      <input id="fQuestion" placeholder="悬置的问题或猜想" value="${escapeHtml(d.question || '')}" />
      <textarea id="fTension" rows="2" placeholder="直觉冲突 / 卡壳处">${escapeHtml(d.tension || '')}</textarea>
      ${isEdit ? `<textarea id="fResolution" rows="2" placeholder="研究进展 / 解决备注">${escapeHtml(d.resolution_note || '')}</textarea>` : ''}
      <input id="fAnchors" placeholder="锚点（如 p21）" value="${escapeHtml(anchors)}" />
      <div class="form-btn-row"><button id="fSubmit" class="btn-primary">${submitLabel}</button><button id="fCancel" class="btn-secondary">取消</button></div>`;
  } else if (state.activeTab === 'scopes') {
    host.innerHTML = `
      <input id="fClaim" placeholder="命题 / 方法" value="${escapeHtml(d.claim || '')}" />
      <input id="fDomain" placeholder="成立前提 / 适用域" value="${escapeHtml(d.valid_domain || '')}" />
      <textarea id="fFailures" rows="2" placeholder="失效情形（分号或换行分隔）">${escapeHtml(d.failure_modes || '')}</textarea>
      <textarea id="fCounter" rows="2" placeholder="反例（分号或换行分隔）">${escapeHtml(d.counterexamples || '')}</textarea>
      <input id="fAnchors" placeholder="锚点（如 p22）" value="${escapeHtml(anchors)}" />
      <div class="form-btn-row"><button id="fSubmit" class="btn-primary">${submitLabel}</button><button id="fCancel" class="btn-secondary">取消</button></div>`;
  } else if (state.activeTab === 'artifacts') {
    host.innerHTML = `
      <input id="fTitle" placeholder="产物标题" value="${escapeHtml(d.title || '')}" />
      <input id="fKind" placeholder="类型（derivation / counterexample / note）" value="${escapeHtml(d.kind || 'note')}" />
      <textarea id="fBody" rows="4" placeholder="Markdown 正文（支持 $...$ 与 $$...$$ 公式）">${escapeHtml(d.body || '')}</textarea>
      <input id="fAnchors" placeholder="锚点（如 p22）" value="${escapeHtml(anchors)}" />
      <div class="form-btn-row"><button id="fSubmit" class="btn-primary">${submitLabel}</button><button id="fCancel" class="btn-secondary">取消</button></div>`;
  } else {
    host.innerHTML = `
      <input id="fTag" list="noteTags" placeholder="标签（提醒 / 错题 / 灵感 / 待办 / 随手记）" value="${escapeHtml(d.tag || '随手记')}" />
      <datalist id="noteTags"><option value="提醒"></option><option value="错题"></option><option value="灵感"></option><option value="待办"></option><option value="考前必看"></option><option value="随手记"></option></datalist>
      <input id="fTitle" placeholder="标题（可留空）" value="${escapeHtml(d.title || '')}" />
      <textarea id="fBody" rows="3" placeholder="随便记点什么（支持 Markdown 与 $...$ 公式）">${escapeHtml(d.body || '')}</textarea>
      <input id="fAnchors" placeholder="锚点（可选，如 p22）" value="${escapeHtml(anchors)}" />
      <div class="form-btn-row"><button id="fSubmit" class="btn-primary">${submitLabel}</button><button id="fCancel" class="btn-secondary">取消</button></div>`;
  }

  $('fCancel').addEventListener('click', () => {
    state.showAddForm = false;
    state.formDraft = {};
    renderLedgerForm();
  });

  $('fSubmit').addEventListener('click', async () => {
    try {
      const c = encodeURIComponent(d.courseId || state.courseId);
      if (state.activeTab === 'cuts') {
        const url = isEdit ? `/api/ledger/${c}/cuts/${encodeURIComponent(d.editingId)}` : `/api/ledger/${c}/cuts`;
        await api(url, {
          method: isEdit ? 'PATCH' : 'POST',
          body: JSON.stringify({
            title: $('fTitle').value,
            axis: $('fAxis').value,
            parts: $('fParts').value,
            rationale: $('fRationale').value,
            anchors: $('fAnchors').value,
          }),
        });
      } else if (state.activeTab === 'suspensions') {
        const url = isEdit ? `/api/ledger/${c}/suspensions/${encodeURIComponent(d.editingId)}` : `/api/ledger/${c}/suspensions`;
        const body = {
          question: $('fQuestion').value,
          tension: $('fTension').value,
          anchors: $('fAnchors').value,
        };
        if (isEdit && $('fResolution')) body.resolution_note = $('fResolution').value;
        await api(url, {
          method: isEdit ? 'PATCH' : 'POST',
          body: JSON.stringify(body),
        });
      } else if (state.activeTab === 'scopes') {
        const url = isEdit ? `/api/ledger/${c}/scopes/${encodeURIComponent(d.editingId)}` : `/api/ledger/${c}/scopes`;
        await api(url, {
          method: isEdit ? 'PATCH' : 'POST',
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
      } else if (state.activeTab === 'artifacts') {
        await api(`/api/ledger/${c}/artifacts`, {
          method: 'POST',
          body: JSON.stringify({
            file: d.editingFile || undefined,
            title: $('fTitle').value,
            kind: $('fKind').value,
            body: $('fBody').value,
            anchors: $('fAnchors').value,
            author: state.formDraft?.author || 'user',
            verified: state.formDraft?.verified,
            source_message: state.formDraft?.source_message || null,
          }),
        });
      } else {
        const url = isEdit ? `/api/ledger/${c}/notes/${encodeURIComponent(d.editingId)}` : `/api/ledger/${c}/notes`;
        await api(url, {
          method: isEdit ? 'PATCH' : 'POST',
          body: JSON.stringify({
            tag: $('fTag').value,
            title: $('fTitle').value,
            body: $('fBody').value,
            anchors: $('fAnchors').value,
          }),
        });
      }
      state.showAddForm = false;
      state.formDraft = {};
      renderLedgerForm();
      await loadLedger();
      toast(isEdit ? '卡片修改已保存' : '已写入学习记录');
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

function getCleanSelectionText(sel) {
  if (!sel || sel.rangeCount === 0) return '';
  try {
    const frag = sel.getRangeAt(0).cloneContents();
    frag.querySelectorAll('.math-inline[data-tex], .math-block[data-tex]').forEach((el) => {
      const tex = el.getAttribute('data-tex') || '';
      const wrapped = el.classList.contains('math-block') ? `$$${tex}$$` : `$${tex}$`;
      el.replaceWith(document.createTextNode(wrapped));
    });
    frag.querySelectorAll('.katex-mathml, annotation').forEach((el) => el.remove());
    return (frag.textContent || '').replace(/\s+/g, ' ').trim();
  } catch {
    return sel.toString().trim();
  }
}

$('readerBody').addEventListener('mouseup', () => {
  const sel = window.getSelection();
  const text = getCleanSelectionText(sel);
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
  } else if (act === 'note') {
    openLedgerForm('notes', { tag: '随手记', body: quote, anchors: anchor });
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
    if ($('cfgVisionModel')) $('cfgVisionModel').value = local.visionModel || '';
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
          Array.isArray(m.recorded) && m.recorded.length
            ? `<div class="auto-recorded-bar">${m.recorded
                .map((r) => `<button class="recorded-chip" data-jump-card-tab="${escapeHtml(r.tab)}" data-jump-card-id="${escapeHtml(r.id)}">✨ 已自动沉淀 · ${escapeHtml(r.title)}</button>`)
                .join('')}</div>`
            : ''
        }
        ${
          m.role === 'assistant'
            ? `<div class="msg-actions">
                <button class="btn-tiny" data-save-cut="${idx}">存为切分</button>
                <button class="btn-tiny" data-save-sus="${idx}">存为存疑</button>
                <button class="btn-tiny" data-save-scope="${idx}">提炼为边界</button>
                <button class="btn-tiny" data-save-art="${idx}">沉淀为产物</button>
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

  host.querySelectorAll('[data-jump-card-id]').forEach((btn) => {
    btn.addEventListener('click', () => jumpToLedgerCard(btn.dataset.jumpCardTab, btn.dataset.jumpCardId));
  });
  host.querySelectorAll('[data-save-cut]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.saveCut);
      const m = state.harness.messages[idx];
      const snap = resolveSnapshotForMessage(idx);
      openLedgerForm('cuts', {
        title: m.text.split(/\r?\n/)[0].replace(/^#+\s*/, '').slice(0, 60),
        rationale: m.text.slice(0, 220),
        anchors: snap.anchor,
      });
    });
  });
  host.querySelectorAll('[data-save-sus]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.saveSus);
      const m = state.harness.messages[idx];
      const snap = resolveSnapshotForMessage(idx);
      openLedgerForm('suspensions', {
        question: m.text.split(/\r?\n/)[0].replace(/^#+\s*/, '').slice(0, 80),
        tension: m.text.slice(0, 220),
        anchors: snap.anchor,
      });
    });
  });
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
    let qaId = '';
    if (payload.action === 'kb-qa' && frozen.courseId) {
      try {
        const qa = await api(`/api/kb/${encodeURIComponent(frozen.courseId)}/qa-requests`, {
          method: 'POST',
          body: JSON.stringify({
            nav_file: frozen.navFile,
            anchor: frozen.anchor,
            quote: frozen.quote,
            issue_desc: userPrompt,
          }),
        });
        qaId = qa?.item?.id || '';
      } catch {}
    }
    const { text } = await api('/api/harness/envelope', { method: 'POST', body: JSON.stringify(payload) });
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch { /* clipboard unavailable */ }
    messages.push({
      snapshot: frozen,
      role: 'user',
      seq: messages.length + 1,
      text: `[${qaId ? `教材质检申请 ${qaId}` : 'MCP 已同步'}${frozen.anchor ? ` · ${frozen.anchor}` : ''}] ${userPrompt}`,
    });
    renderChatMessages();
    clearSent();
    toast(qaId
      ? `已提交教材质检修订申请 (${qaId}) 并同步给 MCP`
      : (copied ? '已同步至 MCP 并复制提问内容' : '已同步阅读位置，但未能复制提问内容'));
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
        recorded: res.recorded || [],
      });
      renderChatMessages();
      if (res.qaRequest) {
        toast(`已生成教材质检修订建议并登记申请单 (${res.qaRequest.id})`);
      } else if (Array.isArray(res.recorded) && res.recorded.length) {
        await loadLedger();
        toast(`直连回复完成，已自动沉淀 ${res.recorded.length} 张卡片`);
      } else {
        toast(`直连回复完成（命中 ${(res.citedUnits || []).length} 条教材出处）`);
      }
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

async function runPhotoOcrFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  if (file.size > 7 * 1024 * 1024) {
    toast('图片超过 7 MB，请压缩后再上传');
    return;
  }
  const btn = $('ocrPhotoBtn');
  const origLabel = btn ? btn.textContent : '📷 传图 OCR';
  if (btn) { btn.disabled = true; btn.textContent = '识别中…'; }
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
    const local = getLocalAiConfig();
    // 1. Always save raw photo locally & sync to MCP active_context (so flagship multimodal MCP agents see the exact diagram!)
    const up = await api('/api/uploads/image', {
      method: 'POST',
      body: JSON.stringify({ imageDataUrl: dataUrl }),
    });
    if (state.aiMode === 'mcp' || !directReady(local)) {
      state.selectionContext = {
        courseId: state.courseId,
        navFile: state.navFile || 'photo-upload',
        anchor: 'photo-upload',
        quote: `[已上传原图：${up.image_path}] 请直接看图分析其中的题目、电路或物理图示`,
      };
      renderContextBanner();
      toast('原图已直传 MCP 上下文（外部强多模态 Agent 可直接看原图，无需 OCR 降质）');
      return;
    }
    // 2. In Web Direct API mode, run strong Vision LLM understanding (text + LaTeX + circuit/physics diagram topology)
    const res = await api('/api/ocr/image', {
      method: 'POST',
      body: JSON.stringify({
        imageDataUrl: dataUrl,
        baseUrl: local.baseUrl || undefined,
        apiKey: local.apiKey || undefined,
        ocrModel: local.visionModel || undefined,
      }),
    });
    const text = (res.text || '').trim();
    if (!text) {
      toast('未识别到有效内容，请换一张更清晰的图片或改用 MCP 伴随直看原图');
      return;
    }
    state.selectionContext = {
      courseId: state.courseId,
      navFile: state.navFile || 'photo-ocr',
      anchor: 'photo-ocr',
      quote: text,
    };
    renderContextBanner();
    syncActiveContext({ anchor: 'photo-ocr', quote: text, image_path: up.image_path });
    const cur = $('chatInput').value.trim();
    $('chatInput').value = cur ? `${cur}\n\n${text}` : `请结合以下拍图识别内容帮我讲解/核验：\n${text}`;
    $('chatInput').focus();
    toast(`视觉识别完成（${res.model}），原图与识别结果已同步`);
  } catch (err) {
    toast(`拍图 OCR 失败：${err.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = origLabel; }
  }
}

if ($('ocrPhotoBtn') && $('ocrPhotoInput')) {
  $('ocrPhotoBtn').addEventListener('click', () => $('ocrPhotoInput').click());
  $('ocrPhotoInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) runPhotoOcrFile(file);
  });
}
$('chatInput').addEventListener('paste', (e) => {
  const items = e.clipboardData?.items || [];
  for (const item of items) {
    if (item.type && item.type.startsWith('image/')) {
      e.preventDefault();
      const file = item.getAsFile();
      if (file) runPhotoOcrFile(file);
      return;
    }
  }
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

$('modeApiBtn').addEventListener('click', () => {
  applyAiMode('api', true);
  applyCollapseMid(false);
});
$('modeMcpBtn').addEventListener('click', () => {
  applyAiMode('mcp', true);
  applyCollapseMid(true);
});
$('companionModeBtn').addEventListener('click', () => {
  applyCollapseMid(!$('workspaceGrid').classList.contains('companion'));
});
if ($('chkCollapseMid')) {
  $('chkCollapseMid').addEventListener('change', (e) => applyCollapseMid(e.target.checked));
}

const PROVIDER_PRESETS = {
  siliconflow: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V4.1-Flash', visionModel: 'Qwen/Qwen2.5-VL-72B-Instruct' },
  doubao: { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed-1-6-250615', visionModel: 'doubao-1-5-vision-pro-32k-250115' },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', visionModel: '' },
  dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', visionModel: 'qwen-vl-max' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', visionModel: 'qwen2.5vl:7b' },
  lmstudio: { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model', visionModel: '' },
};

$('cfgBaseUrl').addEventListener('input', () => { $('cfgApiKey').value = ''; });
if ($('cfgProviderPreset')) {
  $('cfgProviderPreset').addEventListener('change', (e) => {
    const p = PROVIDER_PRESETS[e.target.value];
    $('cfgApiKey').value = ''; // Never carry previous provider's API key across hosts
    if (!p) return;
    $('cfgBaseUrl').value = p.baseUrl;
    $('cfgModel').value = p.model;
    if ($('cfgVisionModel') && p.visionModel !== undefined) $('cfgVisionModel').value = p.visionModel;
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
    visionModel: $('cfgVisionModel') ? $('cfgVisionModel').value.trim() : '',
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
  toast('已复制标准 MCP JSON（适用于 WorkBuddy / AGY / Codex / Claude）');
});
$('copyDshMcpBtn').addEventListener('click', async () => {
  const yaml = `- id: mcp-study-v4\n  name: "@deepseek-ai/dsh-mcp-client"\n  config:\n    serverName: study_v4\n    transport: stdio\n    command: node\n    args:\n      - "<path-to-study-v4>/mcp-server.mjs"`;
  await navigator.clipboard.writeText(yaml).catch(() => {});
  toast('已复制 DSH cordis.patch.yml 片段');
});

let promptPresetsCache = {};

async function loadPromptProfile() {
  try {
    const { profile } = await api('/api/prompt-profile');
    if (!profile) return;
    promptPresetsCache = profile.presets || {};
    if ($('cfgPromptPreset')) $('cfgPromptPreset').value = profile.preset || 'intuition';
    if ($('cfgSystemPrompt')) $('cfgSystemPrompt').value = profile.system_prompt || '';
    if ($('cfgCardGuidance')) $('cfgCardGuidance').value = profile.card_guidance || '';
  } catch {}
}

if ($('cfgPromptPreset')) {
  $('cfgPromptPreset').addEventListener('change', (e) => {
    const p = promptPresetsCache[e.target.value];
    if (!p) return;
    if ($('cfgSystemPrompt')) $('cfgSystemPrompt').value = p.system_prompt || '';
    if ($('cfgCardGuidance')) $('cfgCardGuidance').value = p.card_guidance || '';
  });
}
if ($('cfgSystemPrompt')) {
  $('cfgSystemPrompt').addEventListener('input', () => {
    if ($('cfgPromptPreset')) $('cfgPromptPreset').value = 'custom';
  });
}
if ($('savePromptProfileBtn')) {
  $('savePromptProfileBtn').addEventListener('click', async () => {
    try {
      await api('/api/prompt-profile', {
        method: 'POST',
        body: JSON.stringify({
          preset: $('cfgPromptPreset')?.value || 'custom',
          system_prompt: $('cfgSystemPrompt')?.value || '',
          card_guidance: $('cfgCardGuidance')?.value || '',
        }),
      });
      toast('提示词已保存（网页直连与 MCP 同步生效）');
    } catch (err) {
      toast(`保存提示词失败：${err.message}`);
    }
  });
}
if ($('resetPromptProfileBtn')) {
  $('resetPromptProfileBtn').addEventListener('click', async () => {
    try {
      const { profile } = await api('/api/prompt-profile/reset', { method: 'POST', body: '{}' });
      if (profile) {
        if ($('cfgPromptPreset')) $('cfgPromptPreset').value = profile.preset || 'intuition';
        if ($('cfgSystemPrompt')) $('cfgSystemPrompt').value = profile.system_prompt || '';
        if ($('cfgCardGuidance')) $('cfgCardGuidance').value = profile.card_guidance || '';
      }
      toast('已恢复默认提示词');
    } catch (err) {
      toast(`恢复失败：${err.message}`);
    }
  });
}

(async function init() {
  let savedMode = 'api';
  let savedCollapse = false;
  try {
    savedMode = localStorage.getItem('study_v4_ai_mode') || 'api';
    savedCollapse = localStorage.getItem('study_v4_collapse_mid') === '1';
  } catch {}
  await loadDirectAiConfig();
  await loadPromptProfile();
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
    renderKatexIn($('ledgerList'));
    if (pos) restore(pos);
  }).catch(() => { /* keep readable plain text when offline */ });
}, { once: true });
