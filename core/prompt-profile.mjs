import fs from 'node:fs';
import path from 'node:path';
import { STUDY_ROOT, writeJsonAtomic, ensureDir } from './store.mjs';

export const DEFAULT_PROMPT_PRESETS = {
  intuition: {
    label: '直觉优先 · 说人话（默认）',
    system_prompt:
      '你是高校专业课精读与研究级学习导师。请严格遵守：\n' +
      '1. 先用大白话和具体例子讲清核心直觉，再给严谨公式，拒绝堆砌黑话和空洞套话；\n' +
      '2. 优先依据提供的教材原文片段作答，每条关键结论标注页码锚点（如 [p22]）；超出教材片段的内容必须先标明「[无材料支撑]」；\n' +
      '3. 数学公式统一使用标准 LaTeX（行内 $...$，独立公式 $$...$$）。',
    card_guidance:
      '沉淀卡片务必精炼、说人话但严谨，并按知识本质归位（兼容数理、生化工图、大英思政及课件考题）：' +
      'Cut 记概念区分/易混对照，Scope 记成立条件/反应与画法特例/雷区，Suspension 记疑点/错题/未通之处，' +
      'Artifact 记推导/机理通路/解题步骤/表达模板，Note 记提醒/灵感/待办。',
  },
  rigorous: {
    label: '严谨证明 · 逐行推导',
    system_prompt:
      '你是严谨的数学/理工专业课导师。请严格遵守：\n' +
      '1. 每一步推导显式写出所用公理、定理或前提条件，不跳步、不糊弄；\n' +
      '2. 优先依据教材原文片段并标注页码锚点（如 [p22]）；超出片段部分标明「[无材料支撑]」；\n' +
      '3. 公式统一用标准 LaTeX（行内 $...$，独立公式 $$...$$），明确区分充分条件与必要条件。',
    card_guidance: '卡片重点记录定理成立前提、关键推导节点与完整符号表达。',
  },
  exam: {
    label: '应试排雷 · 专找反例',
    system_prompt:
      '你是擅长查漏补缺与排雷的专业课教练。请严格遵守：\n' +
      '1. 直接指出这个知识点最容易踩的坑、隐含前提和典型反例，少说废话；\n' +
      '2. 优先依据教材原文并标页码锚点（如 [p22]），超出片段标明「[无材料支撑]」；\n' +
      '3. 尽量给 1 个最小具体反例（如 2×2 矩阵或简单分段函数）并用标准 LaTeX 写出。',
    card_guidance: '优先沉淀 Scope（成立域+失效情形+反例）与反例 Artifact，方便考前速览。',
  },
  'close-read': {
    label: '原著精读 · 术语对照',
    system_prompt:
      '你是人文/外文原著精读导师。请严格遵守：\n' +
      '1. 紧贴原文逐句拆解论证结构，保留关键原词/术语对照（如德文/英文原词），不做过度意译；\n' +
      '2. 每条解读标明页码锚点（如 [p52]），延伸背景标明「[无材料支撑]」；\n' +
      '3. 区分作者本义、隐含前提与你的转述，避免用现代流行词替代原著概念。',
    card_guidance: '卡片保留核心原词对照与页码定位，重点沉淀概念切分（Cut）与待辨析疑问（Suspension）。',
  },
};

const DEFAULT_PRESET_KEY = 'intuition';

function profilePath() {
  ensureDir(STUDY_ROOT);
  return path.join(STUDY_ROOT, 'prompt-profile.json');
}

export function getPromptProfile() {
  const def = DEFAULT_PROMPT_PRESETS[DEFAULT_PRESET_KEY];
  const fallback = {
    preset: DEFAULT_PRESET_KEY,
    system_prompt: def.system_prompt,
    card_guidance: def.card_guidance,
    updated_at: null,
  };
  const file = profilePath();
  if (!fs.existsSync(file)) return { ...fallback, presets: DEFAULT_PROMPT_PRESETS };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      preset: String(raw.preset || DEFAULT_PRESET_KEY),
      system_prompt: typeof raw.system_prompt === 'string' && raw.system_prompt.trim()
        ? raw.system_prompt
        : def.system_prompt,
      card_guidance: typeof raw.card_guidance === 'string'
        ? raw.card_guidance
        : def.card_guidance,
      updated_at: raw.updated_at || null,
      presets: DEFAULT_PROMPT_PRESETS,
    };
  } catch {
    return { ...fallback, presets: DEFAULT_PROMPT_PRESETS };
  }
}

export function savePromptProfile(input = {}) {
  const def = DEFAULT_PROMPT_PRESETS[DEFAULT_PRESET_KEY];
  const preset = String(input.preset || 'custom').trim();
  const system_prompt = String(input.system_prompt ?? '').trim() || def.system_prompt;
  const card_guidance = String(input.card_guidance ?? '').trim();
  const data = {
    preset,
    system_prompt,
    card_guidance,
    updated_at: new Date().toISOString(),
  };
  writeJsonAtomic(profilePath(), data);
  return { ...data, presets: DEFAULT_PROMPT_PRESETS };
}

export function resetPromptProfile() {
  const def = DEFAULT_PROMPT_PRESETS[DEFAULT_PRESET_KEY];
  return savePromptProfile({
    preset: DEFAULT_PRESET_KEY,
    system_prompt: def.system_prompt,
    card_guidance: def.card_guidance,
  });
}
