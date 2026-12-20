import fs from 'node:fs';
import path from 'node:path';
import { STUDY_ROOT, courseKbDir, ensureDir, writeJsonAtomic, writeJsonlAtomic } from './store.mjs';
import { listCuts, addCut, addSuspension, addScope, saveArtifact, addRelation } from './ledger.mjs';

export function seedIfEmpty() {
  const kbRoot = path.join(STUDY_ROOT, 'kb');
  if (fs.existsSync(kbRoot) && fs.readdirSync(kbRoot).length > 0) {
    return false;
  }

  const courseId = 'linear-algebra';
  const kbDir = courseKbDir(courseId);
  ensureDir(path.join(kbDir, 'nav'));
  ensureDir(path.join(kbDir, 'index'));
  ensureDir(path.join(kbDir, 'assets'));

  const ch01Md = `# 第一章 特殊矩阵与特殊线性变换

<!-- p21 -->
## 1.1 几类基本特殊矩阵

本章默认底域为实数域 $\\mathbb{R}$ 或复数域 $\\mathbb{C}$（特征不为 $2$）。在有限维线性空间 $V$ 中，一旦选定一组基 $\\alpha_1, \\dots, \\alpha_n$，线性变换与矩阵之间就建立了同构对应。我们先考察几类在结构分解中最常出现的特殊矩阵：

- **纯量矩阵（Scalar Matrix）**：形如 $kI_n$ 的矩阵，对应几何上的均匀伸缩变换 $T(x) = kx$。
- **对角矩阵（Diagonal Matrix）**：仅主对角线可能非零，记作 $\\mathrm{diag}(\\lambda_1, \\dots, \\lambda_n)$。它表示存在一组特征基，使变换在各个一维不变子空间上完全解耦。
- **对称与反对称矩阵**：满足 $A^T = A$ 或 $A^T = -A$。在底域特征不为 $2$ 时，任意方阵均可唯一拆分为对称部分与反对称部分之和：$A = \\frac{1}{2}(A + A^T) + \\frac{1}{2}(A - A^T)$。

<!-- p22 -->
## 1.2 幂等矩阵与投影变换

**定义 1.2（幂等矩阵 / 投影）** 若方阵 $P$ 满足 $P^2 = P$，则称 $P$ 为幂等矩阵；在线性空间视角下，满足 $T^2 = T$ 的线性变换 $T: V \\to V$ 称为**投影变换**。

**定理 1.2（空间直和分解）** 线性变换 $T$ 是投影变换，当且仅当空间 $V$ 可分解为直和
$$V = \\mathrm{Im}(T) \\oplus \\mathrm{Ker}(T)$$
且 $T$ 在 $\\mathrm{Im}(T)$ 上是恒等变换、在 $\\mathrm{Ker}(T)$ 上是零变换。

> **关键区分**：幂等性保证该变换是投影，但不能保证它是正交投影。仅靠 $P^2 = P$ 时 $\\mathrm{Im}(T)$ 与 $\\mathrm{Ker}(T)$ 可以斜交；只有当 $P$ 在标准内积下同时满足对称（实空间 $P^T = P$）或厄米（复空间 $P^* = P$）条件时，才成为**正交投影**。

<!-- p23 -->
## 1.3 幂零矩阵与循环不变子空间

**定义 1.3（幂零矩阵）** 若存在正整数 $k$ 使 $N^k = 0$，则称 $N$ 为幂零矩阵，最小的此类 $k$ 称为幂零指数。

**性质 1.3**：
1. 幂零矩阵的所有特征值均为 $0$；
2. 非零幂零矩阵**不可对角化**（若可对角化，则相似于零矩阵，从而自身必为零矩阵）；
3. 幂零变换把空间切分为若干链状的循环不变子空间，这正是若尔当标准型中非对角块（Jordan block）的几何来源。

<!-- p24 -->
## 1.4 正交变换与酉变换

**定义 1.4** 设 $V$ 是欧氏空间，若线性变换 $Q$ 保持内积不变，即对任意 $x, y \\in V$ 有 $\\langle Qx, Qy \\rangle = \\langle x, y \\rangle$，则称 $Q$ 为**正交变换**；在标准正交基下对应的矩阵满足 $Q^T Q = I$。

**核心视角对照**：
- 纯代数切法看矩阵方程（$P^2=P$、$N^k=0$、$Q^TQ=I$）；
- 几何/不变量切法看「变换保住了什么、压缩了什么、把空间拆成哪几个不变子空间」。
`;

  fs.writeFileSync(path.join(kbDir, 'nav', 'ch01_special_matrices.md'), ch01Md, 'utf8');

  const units = [
    {
      unit_id: 'u-ch1-01',
      course_id: courseId,
      chapter: 'ch01',
      type: 'section',
      title: '几类基本特殊矩阵（纯量、对角、对称与反对称）',
      page_range: ['p21'],
      md_file: 'ch01_special_matrices.md',
      md_anchor: 'p21',
      figure_refs: [],
      summary: '给出纯量、对角、对称与反对称矩阵的定义，以及特征不为 2 时任意方阵的对称/反对称唯一分解。',
      tags: ['纯量矩阵', '对角矩阵', '对称矩阵', '反对称矩阵'],
      body: '纯量矩阵 kI_n，对角矩阵 diag，特征不为 2 时对称与反对称分解 A = 1/2(A+A^T) + 1/2(A-A^T)。',
    },
    {
      unit_id: 'u-ch1-02',
      course_id: courseId,
      chapter: 'ch01',
      type: 'theorem',
      title: '幂等矩阵与投影变换的直和分解定理',
      page_range: ['p22'],
      md_file: 'ch01_special_matrices.md',
      md_anchor: 'p22',
      figure_refs: [],
      summary: 'T^2 = T 等价于 V = Im(T) ⊕ Ker(T)；幂等性保证是投影但不保证正交投影（需额外满足对称/厄米）。',
      tags: ['幂等矩阵', '投影变换', '斜投影', '正交投影', '直和分解'],
      body: '幂等性 P^2 = P 保证是投影 V = Im(T) ⊕ Ker(T)；额外满足 P^T = P 或 P* = P 才是正交投影。',
    },
    {
      unit_id: 'u-ch1-03',
      course_id: courseId,
      chapter: 'ch01',
      type: 'definition',
      title: '幂零矩阵与不可对角化性质',
      page_range: ['p23'],
      md_file: 'ch01_special_matrices.md',
      md_anchor: 'p23',
      figure_refs: [],
      summary: 'N^k = 0 的特征值全为 0，非零幂零矩阵不可对角化，对应若尔当块中的链状不变子空间。',
      tags: ['幂零矩阵', '不可对角化', '若尔当块', '特征值'],
      body: '非零幂零矩阵特征值全为 0 且不可对角化，把空间切分为链状循环不变子空间。',
    },
    {
      unit_id: 'u-ch1-04',
      course_id: courseId,
      chapter: 'ch01',
      type: 'definition',
      title: '正交变换、酉变换与代数/几何双视角',
      page_range: ['p24'],
      md_file: 'ch01_special_matrices.md',
      md_anchor: 'p24',
      figure_refs: [],
      summary: '保内积变换在标准正交基下对应 Q^T Q = I；对照矩阵方程切法与几何不变量切法。',
      tags: ['正交变换', '酉变换', '内积', '不变量'],
      body: '正交变换保持内积 <Qx, Qy> = <x, y>，标准正交基下矩阵满足 Q^T Q = I。',
    },
  ];

  writeJsonlAtomic(path.join(kbDir, 'index', 'units.jsonl'), units);
  writeJsonAtomic(path.join(kbDir, 'index', 'manifest.json'), {
    course_id: courseId,
    title: '高等代数（v4 样板知识包）',
    subtitle: '用于验证三栏工作台、认识论账本与跨 Agent MCP 协同',
    unit_count: units.length,
    updated_at: new Date().toISOString(),
    chapters: [
      { id: 'ch01', title: '第一章 特殊矩阵与特殊线性变换', file: 'ch01_special_matrices.md', pages: 'p21-p24' },
    ],
  });

  if (listCuts(courseId).length === 0) {
    const cut1 = addCut(courseId, {
      title: '矩阵方程切法 vs. 不变子空间几何切法',
      axis: '观察线性变换的入口',
      parts: ['代数方程特征（P²=P / Nᵏ=0 / QᵀQ=I）', '空间分解与不变量（直和 / 链状子空间 / 保内积）'],
      rationale: '只背矩阵方程容易把投影误以为正交投影，切换到沿核空间投到像空间的几何视角后直觉会立刻清晰。',
      anchors: ['p22', 'p24'],
    });
    const sus1 = addSuspension(courseId, {
      question: '为什么「任意方阵 = 对称 + 反对称」在域特征为 2 时会失效？',
      tension: '公式里出现了 1/2，平时默认在实数域或复数域上完全没注意这个前提。',
      status: 'open',
      anchors: ['p21'],
    });
    const scp1 = addScope(courseId, {
      claim: '幂等矩阵 P² = P 对应的投影是正交投影',
      valid_domain: '仅当在标准内积下同时满足对称（实）或厄米（复）条件 P* = P 时成立',
      failure_modes: ['一般斜投影满足 P² = P 但 Im(P) 与 Ker(P) 不正交'],
      counterexamples: ['P = [[1, 1], [0, 0]]：满足 P² = P，但 Pᵀ ≠ P，Im(P)=span{(1,0)} 与 Ker(P)=span{(1,-1)} 夹角 45°'],
      anchors: ['p22', 'u-ch1-02'],
    });
    const art1 = saveArtifact(courseId, {
      title: '斜投影反例手算检验',
      kind: 'counterexample',
      author: 'user',
      verified: true,
      anchors: ['p22', 'u-ch1-02'],
      body: '取 $P = \\begin{pmatrix}1 & 1\\\\ 0 & 0\\end{pmatrix}$：\n\n1. $P^2 = P$，故确为幂等矩阵。\n2. 像空间 $\\mathrm{Im}(P) = \\mathrm{span}\\{(1,0)^T\\}$，核空间 $\\mathrm{Ker}(P) = \\mathrm{span}\\{(1,-1)^T\\}$。\n3. 两者内积为 $1 \\neq 0$，因此是斜投影而非正交投影。',
    });
    addRelation(courseId, {
      from_id: art1.meta.id || art1.file,
      relation: 'supports',
      to_id: scp1.id,
      note: '具体 2×2 反例验证了幂等性推不出正交投影',
    });
    addRelation(courseId, {
      from_id: scp1.id,
      relation: 'derived_from',
      to_id: cut1.id,
      note: '区分代数方程与几何不变子空间时发现的边界',
    });
    void sus1;
  }

  return true;
}
