# Studymode（Study Mode v4）— 本地专业课 AI 学习工作台 & 教材加工台

[![Node.js 20+](https://img.shields.io/badge/node-20%2B-brightgreen.svg)](#二30-秒本地启动宝宝式步骤)
[![Zero npm Dependencies](https://img.shields.io/badge/npm%20dependencies-0%20zero%20install-blue.svg)](#二30-秒本地启动宝宝式步骤)
[![Windows Portable](https://img.shields.io/badge/Windows%20Portable-34%20MB%20免安装-0078D6.svg)](https://github.com/woaaaa-wwyy/Studymode/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**零第三方 npm 依赖**的本地专业课精读与认知账本（Epistemic Ledger）工作台：
- **Windows 绿色便携桌面版（推荐新手）**：直接前往 [Releases](https://github.com/woaaaa-wwyy/Studymode/releases/latest) 下载 `Studymode-Portable.zip`（约 34 MB，内置 Node.js 运行时），**无需安装 Node.js、无需命令行**，解压双击 `Studymode.exe` 即刻弹出无地址栏的独立桌面窗口，关闭窗口自动回收后台服务。
- **三栏精读界面**：左侧读教材（支持 LaTeX 数学公式渲染、页码锚点定位、干净划词引用），中间与 AI 深度研读（支持 **自由对话 / 追问 / 反例压测 / 重切 / 核验 / 教材质检申请**、**AI 指令自动沉淀卡片**、**可编辑提示词与输出风格**、**随时拍图/`Ctrl+V` 贴图视觉理解**），右侧沉淀概念切分（Cut）、悬置问题（Suspension）、适用边界（Scope）、手算反例（Artifact）与**自由随手记（Notes，支持提醒/错题/灵感/待办等自定义标签）**，全卡片支持**编辑、删除、一键 `+ 关联` 跨栏跳转与公式渲染**。
- **双模式随时切换**：支持 **API 直连**（硅基流动 / DeepSeek / 阿里云百炼 / 本地 Ollama，支持自定义强视觉理解模型解析电路/物理图），也支持 **MCP 伴随模式**（零额外 API 费用，自动收起中栏，支持**原生多模态直传原图**与 SSE 实时双向同步）。
- **独立教材加工台（`/forge.html`）+ 内容级质检**：支持把自己的 PDF 教材一键加工成结构化离线知识包（**KB Pack Standard v1**），Stage 3 内置 **5 项内容级质检**（防整页底图误抽、重复页眉、跨页断句、空壳单元与编号分裂），入库后永久离线可用。
- **开箱自带示例课**：仓库内置零版权风险的原创《线性代数》示例章节（`linear-algebra`，不含任何第三方版权教材扫描件），下载即可直接体验完整功能。

---

## 零、最简上手：Windows 绿色便携桌面版（免装 Node.js，解压双击即用）

如果你只想在 Windows 电脑上直接体验，不想装 Node.js 也不想碰命令行：

1. 前往本仓库 [Releases 页面](https://github.com/woaaaa-wwyy/Studymode/releases/latest)，下载 **`Studymode-Portable.zip`**（约 34 MB）。
2. 将压缩包**完整解压**到任意文件夹（不要单独把 `Studymode.exe` 拖出来）。
3. 双击 **`Studymode.exe`**：
   - 无黑框命令行窗口，自动启动本地服务并弹出独立桌面学习窗口；
   - 默认内置《线性代数》示例课，端口被占用时会自动避让；
   - 关闭窗口后，后台 `node.exe` 服务会自动退出，不留常驻进程。
4. 你的教材和所有学习笔记依然明文保存在旁边的 `data/` 文件夹里，随时可备份、可迁移。点右上角 **「⚙ 设置」** 即可填入硅基流动 / DeepSeek / 本地 Ollama。

> 💡 如果你使用的是 macOS / Linux，或者想自己定制源码、接入 MCP 伴随模式，请继续看下方步骤。

---

## 一、最省心玩法：直接 Fork，交给你的 AI 帮你配环境！

如果你不想自己折腾命令行或配置文件，**强烈推荐直接让 AI 帮你干活**：

1. 点击本仓库右上角的 **Fork**（复制到你自己的 GitHub 账号下），或者直接下载/克隆到本地：
   ```bash
   git clone https://github.com/woaaaa-wwyy/Studymode.git
   ```
2. 用你常用的 AI 编程助手（**Antigravity / Cursor / Claude Code / Codex / DeepSeek Harness**）打开这个文件夹，直接把下面这段话复制发给它：

> **📋 直接复制给 AI 的提示词：**
> ```text
> 请帮我把当前目录下的 Studymode（Study Mode v4）在本机配置并跑起来：
> 1. 检查我的 Node.js (>=20) 环境，并运行 npm test 确认 5 项自动化测试全部通过；
> 2. 帮我把 .env.example 复制为 .env，并引导我填入硅基流动（或本地 Ollama）的配置；
> 3. 如果我要接入当前 AI 客户端作为 MCP 伴随工具，请帮我生成可直接粘贴的 study-v4 / study-forge MCP 配置（自动填好本机绝对路径）；
> 4. （完全可选）仅当我需要本地切页加工全新 PDF 教材时，再帮我检查 Python (>=3.10) 并安装 pymupdf；日常学习、拍图识图与导入现成知识包都不需要 Python；
> 5. 全部准备好后启动本地服务，告诉我浏览器访问地址。
> ```

---

## 二、30 秒本地启动（宝宝式步骤）

核心工作台与双 MCP 服务**不需要 `npm install`**，只要电脑装了 **Node.js >= 20** 就能直接跑。

### 第 1 步：确认已安装 Node.js (>= 20)
打开终端（Windows 按 `Win + R` 输入 `cmd` 回车；macOS 打开「终端」），输入：
```bash
node -v
```
- 如果显示 `v20.x.x` 或更高版本（如 `v22`、`v24`），直接看第 2 步。
- 如果提示找不到命令，去官网 [https://nodejs.org/](https://nodejs.org/) 下载 **LTS 长期支持版**，一路点「下一步」安装即可。

### 第 2 步：下载代码
```bash
git clone https://github.com/woaaaa-wwyy/Studymode.git
cd Studymode
```
（不会用 Git 也可以直接点页面绿色按钮 **Code → Download ZIP** 解压到任意文件夹。）

### 第 3 步：一键启动
- **Windows**：直接双击文件夹里的 **`start-study.cmd`**（会自动启动服务并弹出浏览器）；如需关闭双击 `stop-study.cmd`。
- **macOS / Linux**：在项目目录运行：
  ```bash
  bash start-study.sh
  ```
- **通用命令（全平台）**：
  ```bash
  node core-server.mjs
  ```

### 第 4 步：浏览器打开
- **主学习工作台**：`http://127.0.0.1:3741/`
- **教材加工台**：`http://127.0.0.1:3741/forge.html`

打开后就能立刻看到内置的《线性代数》示例课和右侧的认知账本记录，点击段落划词即可体验！

---

## 三、配置 AI 对话与教材识别（三选一，保姆级指引）

你可以根据自己的习惯任选以下**三种方案之一**（也支持随时切换）：

| 方案 | 适合谁 | 费用 / Key | 一句话总结 |
| :--- | :--- | :---: | :--- |
| **方案 A：硅基流动 SiliconFlow（默认推荐）** | 想最省心、1 分钟配齐对话 + 扫描版 PDF 识别 | 1 个 Key 全通 | 注册领额度，填 1 个 Key 同时搞定对话与视觉 OCR |
| **方案 B：本地 Ollama / LM Studio** | 有独显/Apple Silicon，想完全离线免费 | 0 费用、免 Key | 本机跑开源模型，系统对 `127.0.0.1` 自动免 Key |
| **方案 C：MCP 伴随模式** | 已经在用 Antigravity / Claude / Cursor / Codex / DSH | 0 额外 API 费用 | 直接复用你现有的 AI 订阅，通过 MCP 实时读写工作台 |

---

### 方案 A：硅基流动 SiliconFlow（最省心，强烈推荐）

1. **获取 API Key**：
   - 打开硅基流动官网 [https://cloud.siliconflow.cn/](https://cloud.siliconflow.cn/) 注册并登录。
   - 在左侧菜单点击 **「API 密钥」→「新建 API 密钥」**，复制生成的 `sk-xxxx...`。
2. **填入方式（二选一）**：
   - **网页点点点（最简单）**：打开 `http://127.0.0.1:3741/`，点右上角 **「⚙ 设置」**，服务商选 **「硅基流动」**，粘贴你的 API Key 保存即可！
     - 研读对话默认推荐：`deepseek-ai/DeepSeek-V4.1-Flash`（也可换成 `deepseek-ai/DeepSeek-V3.2` 等任意模型）
     - 扫描版教材视觉 OCR 默认推荐：`Qwen/Qwen3-VL-8B-Instruct`（留空 OCR Key 时会自动复用你的硅基流动 Key）
   - **`.env` 文件配置（适合长期固定）**：把项目根目录的 `.env.example` 复制一份改名为 `.env`，填入：
     ```env
     STUDY_LLM_BASE=https://api.siliconflow.cn/v1
     STUDY_LLM_MODEL=deepseek-ai/DeepSeek-V4.1-Flash
     STUDY_LLM_KEY=sk-在这里粘贴你的硅基流动Key

     # 扫描版 PDF 视觉 OCR（不填 FORGE_OCR_KEY 会自动复用上面的 STUDY_LLM_KEY）
     FORGE_OCR_BASE=https://api.siliconflow.cn/v1
     FORGE_OCR_MODEL=Qwen/Qwen3-VL-8B-Instruct
     ```
     保存 `.env` 后重启 `node core-server.mjs` 即可生效。

> 💡 同样内置一键预设支持 **豆包 / 火山方舟 Ark**（`https://ark.cn-beijing.volces.com/api/v3`，**无需在本机安装豆包客户端**，在火山方舟控制台申请 API Key 并填入 `doubao-seed-1-6-250615` 或自己的接入点 `ep-xxxx`，视觉识图可选 `doubao-1-5-vision-pro-32k-250115`）、**DeepSeek 官方**（`https://api.deepseek.com/v1`）、**阿里云百炼** 或任何 OpenAI 兼容接口。

---

### 方案 B：本地完全离线（Ollama，0 API 费用）

1. 前往 [https://ollama.com/](https://ollama.com/) 安装 Ollama。
2. 在终端拉取文字模型（用于研读对话）与视觉模型（仅扫描版 PDF 需要）：
   ```bash
   ollama pull qwen2.5:7b
   ollama pull qwen2.5vl:7b
   ```
3. 打开工作台右上角 **「⚙ 设置」**（以及教材加工台 `/forge.html`），选择 **「Ollama 本地离线」**（地址 `http://127.0.0.1:11434/v1`），**无需填写 API Key**，系统对 `127.0.0.1` / `localhost` 自动免 Key。

---

### 方案 C：MCP 伴随模式（复用 WorkBuddy / AGY / Codex / Claude / Cursor，0 额外 API 额度）

如果你正在使用 **WorkBuddy / Antigravity / Claude Desktop / Cursor / Codex / DeepSeek Harness (DSH)**，可以直接把 Studymode 作为标准 `stdio` MCP 工具挂进去（在工作台右上角「⚙ 设置」中点击 **「复制标准 MCP JSON」** 即可一键粘贴进 WorkBuddy 的 MCP 配置页）：

1. 在你的 AI 客户端的 MCP 配置文件中添加以下内容（把 `/你的本机绝对路径/Studymode` 替换成你实际解压/克隆的目录，Windows 路径请用双反斜杠 `\\` 或正斜杠 `/`）：

```json
{
  "mcpServers": {
    "study-v4": {
      "command": "node",
      "args": ["/你的本机绝对路径/Studymode/mcp-server.mjs"]
    },
    "study-forge": {
      "command": "node",
      "args": ["/你的本机绝对路径/Studymode/forge-mcp-server.mjs"]
    }
  }
}
```
> 📌 如果使用 **DeepSeek Harness (DSH)**，在工作台右上角「⚙ 设置」中直接点击 **「复制 DSH YAML（cordis.patch.yml）」** 按钮即可一键复制配置。

2. 重启你的 AI 客户端，确认已加载 `study-v4` 工具（包含 `study_get_active_context`、`study_search_kb`、`study_open_context`、`study_get_ledger`、`study_record_epistemic`）。
3. 在浏览器工作台顶栏切换到 **「MCP 伴随」** 模式：
   - 你在左侧教材划词或提问 → 自动同步到共享上下文；
   - 你的 AI 助手读取你划的原文与页码、帮你查教材、并把总结出的概念切分/反例写入右侧认知账本 → 网页端通过 **SSE 实时自动刷新**，无需手动 F5！

---

## 四、把自己的 PDF 教材导入工作台（`/forge.html` + MinerU 指南）

内置示例课看完后，你可以用自带的 **KB Forge 教材加工台**（`http://127.0.0.1:3741/forge.html`）把任意专业课 PDF 加工成离线知识库。

### 关于 Python 与 PyMuPDF（完全可选，非必需）
- **日常学习完全不需要 Python 或 PyMuPDF**：看已入库/内置课程、划词、AI 对话、记卡片、随时拍图/`Ctrl+V` 识图、MCP 伴随模式均零 Python 依赖（Windows 绿色便携版连 Node.js 都免装）。
- **仅在本地切页加工全新 PDF 时需要**：如果你要直接导入一本本地整本 PDF 按页切图/切片，才需要 **Python >= 3.10** 并安装 `pymupdf`（如果用 MinerU 客户端/网页导出的结果 **ZIP** 离线导入，连 `pymupdf` 都不需要）：
```bash
pip install -r requirements-forge.txt   # 仅安装 pymupdf，不需要本地切 PDF 可直接跳过
```

### 三种教材加工引擎怎么选？

1. **普通文字版 PDF（最快、0 成本）**：
   - 打开 `http://127.0.0.1:3741/forge.html`，填入课程 ID（如 `my-calculus`）、本地 PDF 路径与页码范围（建议先试 5–10 页，如 `1-10`），引擎选 **「本地 PyMuPDF」**，点击开始即可。
2. **扫描版 / 含大量复杂数学公式的 PDF — 方式 1：MinerU v4 云端引擎（推荐）**：
   - 前往 MinerU 官网 [https://mineru.net/apiManage/token](https://mineru.net/apiManage/token) 免费申请 API Token（有效期 90 天）。
   - 把 Token 填入 `.env` 的 `MINERU_API_TOKEN=你的Token`（或在 `/forge.html` 页面直接填写）。
   - 在 `/forge.html` 引擎选择 **「MinerU v4 云端」**，一键切图 + 公式还原 + 自动建索引。
3. **扫描版 / 复杂公式 PDF — 方式 2：MinerU 网页端导出 ZIP 离线导入（免 Token、0 API 额度）**：
   - 直接在 MinerU 官网网页上传 PDF，解析完成后下载结果 **ZIP 压缩包**。
   - 打开 `/forge.html`，选择 **「导入 MinerU 结果 ZIP」**，填入本地 ZIP 路径即可直接入库。
   - ⚠️ 单次导入支持最多 20,000 个条目、解压总量 2 GiB；包含 `content_list.json` 或 `*_content_list.json` 的包可完整保留原书页码。
4. **扫描版 PDF — 方式 3：视觉模型 OCR（硅基流动 / 本地 Ollama）**：
   - 配置好 `Qwen/Qwen3-VL-8B-Instruct`（硅基流动）或 `qwen2.5vl:7b`（Ollama），在 `/forge.html` 选视觉 OCR 即可逐页识别。

> 所有引擎最终统一产出 **KB Pack Standard v1**（详见 [docs/KB_PACK_STANDARD.md](docs/KB_PACK_STANDARD.md)），入库后存放于本机 `data/kb/<你的课程ID>/`，**永久离线可用，不消耗二次额度**。

### 高质量知识库推荐组合（MinerU + 内容质检 + 强模型复核）

经过真实扫描版高数/线代/物理教材实测，单纯靠轻量小模型或纯正则切分容易出现“重复页眉变标题、页末半句截断、装饰竖条误当插图”等问题。**一本教材一生只加工一次，强烈推荐采用三层质量保障**：

1. **版面与插图分离优先用 MinerU（云端 API 或客户端导出 ZIP）**：自动剥离每页重复页眉、接回跨页断句，并精准裁出几何/物理插图；
2. **Stage 3 自动内容质检把关（已内化到程序）**：每次构建自动检查 5 项内容缺陷——整页扫描底图误抽（面积占比 > 55% 拦截）、重复页眉残留、翻页处半句截断、纯页眉空壳单元、多窗口 `unit_id` 命名分裂，并在 `index/build_report.json` 输出 `content_qa_issues`；
3. **语义切分与终审交给强模型（API 或 MCP Agent）**：按“定义 → 引理 → 定理 → 证明 → 例题”的逻辑结构切分并剔除装饰废图/补漏图，本质是阅读理解能力问题。推荐在 Stage 2 配置更强的推理模型，或直接让你的旗舰 MCP Agent（Antigravity / Codex / Claude）对照 `parsed/pages/` 原图抽检并精修 `units.jsonl`；
4. **日常遇到任意无法仅靠文字描述的学科插图（生物结构/通路图、化学分子式/机理/装置图、物理受力/电路/光路图、几何/工程图等）**：无需走整本教材流水线，直接点中栏 **`📷 传图 OCR`** 或在提问框 **`Ctrl+V` 粘贴截图**——
   - 在 **MCP 伴随模式** 下会通过 MCP 原生 `image` 内容块**直接把原图传给外部旗舰多模态模型亲眼看**（0 OCR 降质、0 额外费用，天然兼容所有学科图示）；
   - 在 **API 直连模式** 下可在右上角「⚙ 设置」选择更强的视觉理解模型（如 `Qwen/Qwen2.5-VL-72B-Instruct` / `doubao-1-5-vision-pro-32k-250115`），同步提取文字公式与图示中的空间结构、连接关系、箭头流向与关键标注。
5. **自定义讲解口吻与内容质检标准**：在右上角「⚙ 设置 → AI 提示词与输出风格」中，可先选默认风格预设（直觉优先 / 严谨证明 / 应试排雷 / 原著精读），再自由编辑主系统提示词与卡片沉淀规范，保存后网页直连与外部 MCP 共享生效。

---

## 五、一键验收测试（验证陌生环境是否完全正常）

在项目根目录运行：
```bash
npm test
```
这会自动执行全部 5 套离线自动化测试（无需安装任何 npm 包、无需真实 API Key、使用临时目录和随机回环端口，不会干扰正在运行的工作台）：
1. `tests/p0-regression.mjs` — 并发文件锁写入、同名产出保护、损坏 JSONL 报错、MCP 锚点精确定位
2. `tests/forge-verify.mjs` — KB Forge 样板加工与索引质检
3. `tests/forge-integrity.mjs` — OCR 缓存隔离、凭据隔离、异常输入容错
4. `tests/kb-roundtrip.mjs` — 知识库原文片段与 MCP 往返定位校验
5. `tests/mcp-sse-loop.mjs` — 空目录冷启动自动播种 + GUI 划词 + MCP 读写 + SSE 实时推送闭环验证

---

## 六、常见问题排错（FAQ）

- **Q：Windows 上双击 `start-study.cmd` 一闪而过？**  
  请先在 CMD 中运行 `node -v` 确认已安装 Node.js >= 20；如果在运行 `node core-server.mjs` 时提示端口 `3741` 被占用，可在 `.env` 中把 `STUDY_PORT=3741` 改成其他端口（如 `3742`）。
- **Q：Web 工作台和 MCP 看到的数据不同步？**  
  请确保 Web 服务和两个 MCP 服务使用相同的 `STUDY_ROOT`（默认均为项目下的 `data/` 目录；如自定义了 `STUDY_ROOT`，请使用绝对路径并在修改 `.env` 后重启服务与 MCP 客户端）。
- **Q：我加工的个人教材会被 `git push` 误传到公开仓库吗？**  
  不会！本仓库的 `.gitignore` 已默认忽略 `.env`、运行态文件（`data/server.pid`、`data/.active-context.json`）以及你在 `data/kb/`、`data/ledger/` 下新增的所有个人课程与笔记（仅跟踪内置的 `linear-algebra` 原创示例）。
- **Q：加工扫描版教材时提示 `needs_review`？**  
  当索引模型返回损坏 JSON 或窗口外页码时，系统会自动降级保留逐页索引并标记 `needs_review`，可查看 `build_report.json` 中对应页码后再决定是否重跑。

---

## 七、目录结构

```text
Studymode/
├── core-server.mjs          # 本地 Web 服务 + API 代理 + SSE 实时广播（零第三方依赖）
├── mcp-server.mjs           # 学习工作台 stdio MCP 服务（读上下文/查教材/写认知账本）
├── forge-mcp-server.mjs     # 教材加工台 stdio MCP 服务
├── core/                    # 知识库、认知账本、原子存储、自动播种（seed.mjs）
├── forge/                   # KB Forge 三阶段加工流水线（PyMuPDF / MinerU / 视觉 OCR）
├── ui/                      # 三栏学习工作台（index.html）与教材加工台（forge.html）
├── data/                    # 仅含内置原创 linear-algebra 示例（个人教材默认被 .gitignore 忽略）
├── tests/                   # 5 套全自动离线回归与闭环测试（npm test）
├── docs/                    # KB Pack Standard v1 规范文档
├── .env.example             # 环境变量模板
├── requirements-forge.txt   # 可选 Python 依赖（仅加工新 PDF 需要）
├── start-study.cmd / .sh    # 一键启动脚本（Windows / macOS / Linux）
└── LICENSE                  # MIT License
```

## License

Released under the [MIT License](LICENSE) by the Studymode Contributors.
