#!/usr/bin/env node
/**
 * KB Forge — Stage 2 (Modern No-Rewrite Engine):
 * 1. Concurrent visual OCR (Qwen3-VL-8B default) with page-level ocr_cache.json resume.
 * 2. Deterministic Markdown cleaning -> nav/<chapter>.md (zero LLM full-text rewriting, zero truncation).
 * 3. Lightweight LLM structured unit indexing only (title/type/anchor/summary/tags) -> index/units.jsonl.
 *
 * Usage:
 *   node forge/stage2_refine.mjs --course tongji-linalg --chapter ch03 --title "第3章 §2 矩阵的秩" --force-ocr
 */
import '../core/env.mjs';
import { createHash } from 'node:crypto';
import { isPackId, forgeEndpoint } from '../core/forge-config.mjs';
import { withFileLock, writeTextAtomic } from '../core/store.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { courseKbDir, ensureDir, readJson, writeJsonAtomic, readJsonl, writeJsonlAtomic } from '../core/store.mjs';



const { values } = parseArgs({
  options: {
    course: { type: 'string' },
    chapter: { type: 'string', default: 'ch01' },
    title: { type: 'string', default: '' },
    'window-size': { type: 'string', default: '3' },
    concurrency: { type: 'string', default: '3' },
    'local-only': { type: 'boolean', default: false },
    'force-ocr': { type: 'boolean', default: false },
  },
});

if (!values.course) {
  console.error('Usage: node forge/stage2_refine.mjs --course <id> [--chapter ch01] [--title "..."] [--force-ocr] [--concurrency 3] [--local-only]');
  process.exit(1);
}

if (!isPackId(values.course) || !isPackId(values.chapter)) throw new Error('Invalid course or chapter ID');
const courseId = values.course;
const chapter = values.chapter;
const windowSize = Math.max(1, Number(values['window-size']) || 3);
const concurrency = Math.max(1, Math.min(6, Number(values.concurrency) || 3));
if (!Number.isSafeInteger(windowSize) || !Number.isInteger(concurrency)) throw new Error('窗口大小与并发数必须为整数');
const kbDir = courseKbDir(courseId);
const parsedDir = path.join(kbDir, 'parsed');
const navDir = ensureDir(path.join(kbDir, 'nav'));
const indexDir = ensureDir(path.join(kbDir, 'index'));

const pages = readJsonl(path.join(parsedDir, 'pages.jsonl')).filter((p) => !p.ignored_reason);
const figures = readJson(path.join(kbDir, 'assets', 'figures.json'), []);
const figById = new Map(figures.map((f) => [f.fig_id, f]));
const ocrCachePath = path.join(parsedDir, 'ocr_cache.json');
if (!pages.length) throw new Error('没有可用教材页，已保留原章节。请检查页码范围和解析结果。');
const ocrCache = readJson(ocrCachePath, {});

async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function runner() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => runner()));
  return results;
}

async function callOpenAiCompat({ base, key, model, messages, temperature = 0.1, timeoutMs = 90000 }) {
  const endpoint = `${base.replace(/\/+$/, '')}/chat/completions`;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({ model, messages, temperature }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`LLM HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }
      const data = await res.json();
      return data.choices?.[0]?.message?.content || '';
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        console.error(`[stage2] retry ${attempt}/2 after error: ${err.message}`);
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
  throw lastErr;
}

function cleanMarkdown(md) {
  return String(md || '')
    .replace(/<img\s+[^>]*src=["']https?:\/\/[^"']+["'][^>]*\/?>/gi, '[见原书插图]')
    .replace(/!\[[^\]]*\]\(https?:\/\/[^)]+\)/gi, '[见原书插图]')
    .split(/\r?\n/)
    .filter((ln) => !/^```[a-zA-Z]*\s*$/.test(ln.trim()) && !/公众号[:：]/.test(ln))
    .map((ln) => (/^\s{4,}\S/.test(ln) ? ln.trimStart() : ln))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildPageMarkdown(p) {
  const figHints = (p.figure_refs || [])
    .map((id) => {
      const f = figById.get(id);
      return f ? `![${f.caption || id}](../assets/${f.file})` : '';
    })
    .filter(Boolean)
    .join('\n');
  const body = cleanMarkdown(p.text || '');
  return `<!-- p${p.pdf_page} -->\n${body}${figHints ? `\n\n${figHints}` : ''}`.trim();
}

async function runOcrForPage(pageRec, idx) {
  const { base, key } = forgeEndpoint('OCR');
  const model = process.env.FORGE_OCR_MODEL || 'Qwen/Qwen3-VL-8B-Instruct';
  const imgBytes = fs.readFileSync(path.join(kbDir, pageRec.page_image));
  const cacheKey = createHash('sha256').update(JSON.stringify(['ocr-v2', base, model, pageRec.pdf_page]))
    .update(imgBytes).digest('hex');
  if (ocrCache[cacheKey]) {
    console.log(`[stage2] ocr p${pageRec.pdf_page} (${idx + 1}/${pages.length}) cache-hit`);
    return ocrCache[cacheKey];
  }
  if (!key) throw new Error('扫描页需要 OCR。请配置对应服务商的 FORGE_OCR_KEY 或选择本地视觉模型。');
  const dataUri = `data:image/png;base64,${imgBytes.toString('base64')}`;

  const text = await callOpenAiCompat({
    base,
    key,
    model,
    timeoutMs: 120000,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '请逐字转写此教材页面为干净 Markdown（不要用 ```markdown 包裹）。数学公式用标准 LaTeX（行内 $...$，独立 $$...$$），不要遗漏定理条件、矩阵下标或公式符号；忽略页眉页脚与公众号水印；遇到插图只写“[见原书插图]”，绝对不要编造任何外部图片网址（如 imgur）。',
          },
          { type: 'image_url', image_url: { url: dataUri } },
        ],
      },
    ],
  });
  ocrCache[cacheKey] = cleanMarkdown(text);
  if (!ocrCache[cacheKey]) throw new Error('OCR 返回空白内容，未缓存或发布 p' + pageRec.pdf_page);
  withFileLock(ocrCachePath, () => {
    const current = readJson(ocrCachePath, {});
    current[cacheKey] = ocrCache[cacheKey];
    writeJsonAtomic(ocrCachePath, current);
  });
  console.log(`[stage2] ocr p${pageRec.pdf_page} (${idx + 1}/${pages.length}) done`);
  return ocrCache[cacheKey];
}

async function extractUnitsForWindow(winPages, fallback = false) {
  const { base, key } = forgeEndpoint('LLM');
  const pageByAnchor = new Map(winPages.map((p) => [`p${p.pdf_page}`, cleanMarkdown(p.text || '')]));
  const rawBlock = winPages.map((p) => buildPageMarkdown(p)).join('\n\n');

  if (fallback || values['local-only'] || !key) {
    return winPages.map((p) => ({
      unit_id: `u-${chapter}-p${p.pdf_page}`,
      course_id: courseId,
      chapter,
      type: 'section',
      title: `${chapter} 第 p${p.pdf_page} 页`,
      page_range: [`p${p.pdf_page}`],
      md_file: `${chapter}.md`,
      md_anchor: `p${p.pdf_page}`,
      figure_refs: p.figure_refs || [],
      summary: cleanMarkdown(p.text).replace(/\s+/g, ' ').slice(0, 140),
      tags: [],
      body: cleanMarkdown(p.text).slice(0, 800),
    }));
  }

  const model = process.env.FORGE_LLM_MODEL || process.env.STUDY_LLM_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash';
  const prompt = [
    '你是教材知识索引抽取器。请阅读下方带 <!-- pXX --> 锚点的教材正文，**不要重抄原文**，只输出一个严格合法的 JSON 数组，列出本片段中的关键语义单元（definition/theorem/proof/example/section）：',
    '每项格式：{"type":"definition|theorem|proof|example|section","title":"简洁准确的标题","page_range":["p70"],"md_anchor":"p70","figure_refs":[],"summary":"<=120字核心要点","tags":["关键词1","关键词2"]}',
    '要求：只输出 JSON 数组，不要附加解释，不要输出原文 body。',
    '',
    rawBlock,
  ].join('\n');

  const reply = await callOpenAiCompat({
    base,
    key,
    model,
    timeoutMs: 60000,
    messages: [{ role: 'user', content: prompt }],
  });

  const cleaned = String(reply || '').trim().replace(/^\x60{3}json\s*|\s*\x60{3}$/gi, '').trim();
  const list = JSON.parse(cleaned);
  if (!Array.isArray(list) || !list.length) throw new Error('索引结果不是非空数组');
  return list.map((u, idx) => {
    if (!u || typeof u !== 'object') throw new Error('索引结果含无效条目');
    const page = (x) => {
      const m = String(x ?? '').trim().replace(/^<!--\s*|\s*-->$/g, '').match(/^p?(\d+)$/i);
      return m ? 'p' + m[1] : null;
    };
    const raw = Array.isArray(u.page_range) ? u.page_range : [u.page_range];
    const span = raw.flatMap(x => x == null ? [] : String(x).split(/\s*[-–~至]\s*/)).map(page);
    const anchor = u.md_anchor ? page(u.md_anchor) : span[0];
    if (!pageByAnchor.has(anchor) || span.some(p => !pageByAnchor.has(p)) || !String(u.title || '').trim()) {
      throw new Error('单元缺少标题或页码不在当前窗口');
    }
    const pageRange = [...new Set([anchor, ...span])];
    const pageBody = pageByAnchor.get(anchor);
    return {
      unit_id: `u-${chapter}-${anchor}-${idx + 1}`,
      course_id: courseId,
      chapter,
      type: u.type || 'section',
      title: u.title || `${chapter} 单元 ${idx + 1}`,
      page_range: pageRange.length ? pageRange : [anchor],
      md_file: `${chapter}.md`,
      md_anchor: anchor,
      figure_refs: Array.isArray(u.figure_refs) ? u.figure_refs : [],
      summary: String(u.summary || '').slice(0, 140),
      tags: Array.isArray(u.tags) ? u.tags : [],
      body: pageBody.slice(0, 800),
    };
  });
}

async function main() {
  // 1. Concurrent visual OCR (with cache resume)
  await runPool(pages, concurrency, async (p, idx) => {
    const useOcr = (p.needs_ocr || values['force-ocr']) && !values['local-only'];
    p.text = useOcr ? await runOcrForPage(p, idx) : cleanMarkdown(p.raw_text || '');
  });

  // 2. Concurrent lightweight unit indexing BEFORE publishing nav/<chapter>.md (atomic staging)
  const windows = [];
  for (let i = 0; i < pages.length; i += windowSize) windows.push(pages.slice(i, i + windowSize));
  const winResults = await runPool(windows, concurrency, async (win) => {
    let units;
    try {
      units = await extractUnitsForWindow(win);
    } catch (error) {
      if (!(error instanceof SyntaxError) && !/索引结果|单元缺少/.test(error.message)) throw error;
      console.warn('[stage2] 索引格式异常，保留逐页索引，待复核：', error.message);
      units = (await extractUnitsForWindow(win, true)).map(u => ({ ...u, review_reason: 'invalid_model_index' }));
    }
    console.log(`[stage2] indexed p${win[0].pdf_page}-p${win[win.length - 1].pdf_page} -> +${units.length} units`);
    return units;
  });

  const unitsFile = path.join(indexDir, 'units.jsonl');
  withFileLock(unitsFile, () => {
    const existingUnits = readJsonl(unitsFile).filter((u) => u.chapter !== chapter);
    const seenIds = new Set(existingUnits.map((u) => u.unit_id));
    const allUnits = winResults.flat().map((u, seq) => {
      let uid = `u-${chapter}-${u.md_anchor}-${seq + 1}`;
      while (seenIds.has(uid)) uid = `${uid}x`;
      seenIds.add(uid);
      return { ...u, unit_id: uid };
    });

    // 3. Deterministic Markdown assembly + locked publication with rollback on index write failure
    const mdParts = [`# ${values.title || chapter}`, ...pages.map((p) => buildPageMarkdown(p))];
    const navFile = path.join(navDir, `${chapter}.md`);
    const previous = fs.existsSync(navFile) ? fs.readFileSync(navFile, 'utf8') : null;
    writeTextAtomic(navFile, mdParts.join('\n\n') + '\n');
    try {
      writeJsonlAtomic(unitsFile, [...existingUnits, ...allUnits]);
    } catch (error) {
      if (previous === null) fs.unlinkSync(navFile);
      else writeTextAtomic(navFile, previous);
      throw error;
    }

    console.log(`[stage2] course=${courseId} chapter=${chapter} nav=${path.basename(navFile)} units=${allUnits.length}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
