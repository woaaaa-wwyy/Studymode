# KB Forge 离线教材加工流水线（KB Pack Standard v1）

建议按「先跑 6–10 页小样验收，再扩整章」的节奏使用，或直接打开 Web 加工台 `http://127.0.0.1:3741/forge.html`：

```powershell
cd /path/to/study-v4

# 1. Stage 1：PyMuPDF 切页解析（扫描版/文字层异常可加 --force-ocr）
python forge/stage1_parse.py --course my-linalg --pdf "/path/to/textbook.pdf" --pages 70-75 --force-ocr
#    或使用 MinerU v4 云端 / 离线 ZIP 适配器：
# python forge/stage1_mineru.py --course my-linalg --pdf "/path/to/textbook.pdf" --pages 70-75
# python forge/stage1_mineru.py --course my-linalg --mineru-zip "/path/to/mineru_result.zip"

# 2. Stage 2：3 路并发视觉 OCR（支持 ocr_cache.json 断点续跑）+ No-Rewrite 确定性排版 + 轻量语义索引
#    默认复用硅基流动 1 个 Key；也可将 FORGE_OCR_BASE 设为 http://127.0.0.1:11434/v1（Ollama 本地免 Key）
node forge/stage2_refine.mjs --course my-linalg --chapter ch03 --title "第3章 §2 矩阵的秩" --force-ocr --concurrency 3

# 3. Stage 3：生成 manifest.json 与 build_report.json（含唯一 ID、锚点、配图与定界符质检）
node forge/stage3_index.mjs --course my-linalg --title "线性代数"
```
