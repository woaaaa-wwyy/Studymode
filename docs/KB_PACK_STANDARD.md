# Study Mode v4 入库资料规范（KB Pack Standard v1）

设计原则：**轻量、纯文本、AI 易读易索引、可独立分发**。核心形态就是「干净 Markdown + 图片索引 + 轻量语义索引」，与加工期缓存彻底解耦。

---

## 1. 标准目录结构

```text
data/kb/<course_id>/
├── nav/                     # 【核心正文】干净可导航 Markdown（一章一文件）
│   ├── ch01.md
│   └── ch02.md
├── assets/                  # 【图片与索引】仅保留正文引用的教材插图
│   ├── figures.json         # 图片索引：fig_id / file / page / anchor / caption
│   └── fig_p139_1.png
└── index/                   # 【轻量索引与质检】供 AI 秒级检索与定位
    ├── manifest.json        # 课程标题、章节清单、页码范围与统计
    ├── units.jsonl          # 语义单元索引（每行一个定义/定理/例题/小节）
    └── build_report.json    # 自动质检报告（status: clean | warn）
```

> **构建缓存隔离**：加工期产生的 `parsed/`（整页扫描图 `pages/*.png`、`ocr_cache.json`、`pages.jsonl`）仅用于断点续跑与复查，**不属于入库交付物**；导出或跨机分享知识包时可直接排除 `parsed/`，单门课体积通常仅几百 KB～数 MB。

---

## 2. 五条入库硬门禁（`stage3_index.mjs` 自动校验）

1. **页码锚点门禁**：每个物理页正文前必须有独立行 `<!-- pXX -->`（如 `<!-- p139 -->`），确保前端点击跳转与 MCP `study_open_context` 严格按页抽取片段。
2. **Markdown 与公式门禁**：
   - 行内公式用 `$...$`，独立公式用 `$$...$$`，定界符必须成对闭合；
   - 禁止 OCR 残留的 ```` ```markdown ```` 外壳或正文误缩进 4 空格导致整段变代码块；
   - 自动剥离常见扫描水印（如页眉页脚广告、公众号水印）。
3. **图片索引门禁**：
   - `nav/*.md` 中所有图片均使用相对路径 `![图注](../assets/fig_pXX_N.png)`；
   - 每张图必须在 `assets/` 物理存在，并在 `assets/figures.json` 中登记 `{ fig_id, file, pdf_page, anchor, caption }`，AI 读图注即可决定是否需要查看原图。
4. **轻量语义单元门禁（`index/units.jsonl`）**：
   - 每条记录字段固定：`unit_id`、`course_id`、`chapter`、`type`（`definition | theorem | proof | example | section`）、`title`、`page_range`、`md_file`、`md_anchor`、`figure_refs`、`summary`（≤140 字）、`tags`、`body`（≤800 字）；
   - AI 先搜轻量索引再按 `md_anchor` 开窗读原文，避免整章塞爆上下文。
5. **缺页与残损诚实门禁**：
   - 遇到扫描 PDF 缺页、截断或模糊不可辨时，**禁止静默脑补伪造原文**；
   - 若借助模型根据前后文推断补全，必须用显式引用块标明：`> [缺页/残损推断：原书 pXX 缺失，以下内容为 AI 辅助补全，请核对原书]`。

---

## 3. 两种 PDF 输入策略

| 源 PDF 类型 | 判定方式 | 处理策略 |
|---|---|---|
| 干净文字版 PDF | 抽取文本可读且乱码率低 | 直接文本提取 + 窗口精炼（秒级完成） |
| 纯扫描版 / 烂文字层 PDF | 无文本层，或开启 `--force-ocr`（强制视觉 OCR） | 忽略原 PDF 乱码文字层，直接对页图做视觉 OCR 并写入 `ocr_cache.json` 断点缓存，再按 2 页窗口精炼 |
