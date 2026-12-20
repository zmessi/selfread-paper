# SelfRead —— 个人学术论文逐段对照翻译阅读软件详细设计（v2）

> [!NOTE]
> 本文档为个人使用的学术论文逐段对照翻译与阅读软件的早期架构与详细设计方案。当前版本已聚焦于 **Markdown 文件夹 / `.md` / `.zip` 导入**（配合 MinerU / Marker / Docling 等工具转换后使用），移除了内置 PDF 解析依赖以保持 MIT 开源协议兼容。

---

## 1. 需求分析与产品定位

### 1.1 核心定位
面向个人研究者与开发者的 **本地优先（Local-First）学术论文精读、文献管理与双语对照翻译工具**。不追求复杂的多租户、云端同步或重型商业化功能，聚焦于以下 6 项核心能力：
1. **高质量重排**：将排版复杂的学术 PDF（双栏、跨页断段、公式、图表）或 Markdown 文件夹（如 MinerU / Marker / Docling 导出目录）统一重排为适合屏幕沉浸阅读的单栏流式文档，完整保留论文图片与图表说明。
2. **逐段精准对照**：忠实还原“原文段落在上、中文译文紧随其下”的阅读体验，保留加粗、行内公式、可交互引用标记与低干扰译文视觉区分。
3. **显眼便捷的 API 配置与按需选择**：界面顶部全局显眼位置常驻 API 配置入口，支持维护多套模型 API 参数（Base URL、Key、模型、并发、温度等）与一键连通性测试；在发起全文/章节/单段翻译时，可直接选择本次使用的 **API 模型** 与 **提示词模式（通用翻译 / AI 领域专业翻译）**。
4. **本地持久化与严防二次翻译浪费 Token**：每翻译完成一段即实时保存至本地数据库与明文 JSON 备份，实施“已译默认跳过 + 精确版本缓存秒级复用 + 跨文档内容指纹去重 + 在途防并发锁”四重防护，彻底避免重复调用 API 浪费 Token。
5. **参考文献智能跳过**：自动识别 References / Bibliography 区域，全文翻译时默认跳过，同时保留原文排版、正文引用悬浮预览与单条按需翻译能力。
6. **文献库管理与极速切换**：提供独立的文献管理界面（分类专题、标签、搜索、翻译与阅读进度总览）以及多文献顶部标签栏 / 侧栏抽屉 / `Cmd+K` 快捷切换，满足同时交叉精读多篇论文的科研场景。

### 1.2 参考阅读效果拆解
从目标阅读体验中可以提炼出 6 项关键阅读体验要素：
- **单栏流式重排**：去除 PDF 原始分栏与分页割裂感，适合桌面屏幕长时间连续阅读。
- **双语紧密配对**：每段英文原文下方紧贴对应中文译文，通过段内小间距 + 段间大间距自然分组。
- **轻量视觉区分**：原文采用学术衬线体（Serif），译文采用清晰中文字体并附带柔和的 **浅灰虚线下划线**（同时支持在阅读设置中切换左侧竖线、浅色底纹或纯文本样式）。
- **行内格式与实体保真**：原文的加粗小标题（如 **Profile Construction**、**Cognitive Alignment**）、模型专有名词（Ditto、CharacterGLM、Crab）与缩写（RPAs、SFT、CoT）在译文中保持精准一致。
- **引用高亮与交互**：文中的 `[19]`、`[6, 31]` 等文献编号在原文和译文中均以淡蓝紫色高亮渲染，支持悬浮查看对应参考文献内容。
- **段侧轻交互入口**：段落右侧留白处提供低干扰的悬浮图标（如图中右侧圆形图标），承载单段重译（可临时换模型/提示词）、AI 精读解释、隐藏/编辑译文等功能。

---

## 2. 总体技术架构

### 2.1 技术选型与形态决策

考虑到本软件为 **仅个人使用** 且高度依赖学术 PDF 解析与 LLM 生态，推荐采用 **本地单机 B/S Web 应用架构（Local-First Web App）**，一键脚本启动后在本地浏览器打开使用（后续如有独立桌面图标需求，可低成本套壳为 Tauri 或 PWA）。

| 层次 | 推荐技术栈 | 选型理由 |
| :--- | :--- | :--- |
| **前端界面与阅读器** | React 19 + TypeScript + Vite + Tailwind CSS | 极佳的排版与 CSS 控制力（虚线下划线、多文献标签、悬浮引用卡、图片灯箱），开发效率高 |
| **公式与富文本渲染** | KaTeX（主） + Markdown AST 自定义渲染器 | 学术公式毫秒级渲染无闪烁，便于精确控制引用标记与行内样式 |
| **前端状态管理** | Zustand + TanStack Query | 轻量管理多标签状态、翻译 SSE 流、阅读配置与文献库缓存 |
| **后端服务** | Python 3.11+ / FastAPI + Uvicorn | 原生契合学术 PDF 解析生态（MinerU/Docling/PyMuPDF）与异步 SSE 流式推送 |
| **PDF 解析引擎** | 策略模式可插拔：<br>1. **高精度**：MinerU / Docling（本地或 API）<br>2. **轻量内置**：PyMuPDF (`fitz`) + 启发式重排 | 兼顾“高难双栏公式论文的极致准确度”与“无 GPU 环境下的开箱即用” |
| **持久化存储** | SQLite（WAL 模式 + FTS5 全文检索） + 本地文件夹快照 | 单文件数据库零运维 + 每篇论文独立 JSON 译文备份，双保险防丢失、易迁移 |
| **LLM 接入层** | `httpx` 异步客户端（OpenAI 兼容协议为主，可扩展 Anthropic / Gemini 原生接口） | 一套协议通吃 OpenAI、DeepSeek、Claude、Gemini、Qwen、OpenRouter 及本地 Ollama |

### 2.2 系统分层架构图

```mermaid
flowchart TD
    subgraph UI["前端交互层 (React + Vite + KaTeX)"]
        U0["全局导航栏: 多文献标签 + 显眼 API 配置入口 + Cmd+K 切文"]
        U1["文献库管理中心 (专题/标签/搜索/导入/翻译进度)"]
        U2["双语逐段阅读器 (虚线对照/分栏/单语 + 图表灯箱与钉选)"]
        U3["翻译期选择器 (选模型/选提示词/防重命中预估确认)"]
        U4["API 模型 / 提示词 / 术语表滑出式配置中心"]
    end

    subgraph API["本地服务层 (FastAPI + SSE)"]
        A1["文献库、专题集合与多标签工作区 REST API"]
        A2["文档导入与解析进度 SSE API"]
        A3["翻译任务调度与 SSE 流式推送 API"]
        A4["API 模型配置/测速/远端模型拉取与设置 API"]
    end

    subgraph Core["核心业务引擎"]
        C1["输入适配层 (PDF 解析器 / Markdown 目录解析器)"]
        C2["文档重排与语义增强引擎 (去噪/合段/区域识别/引用索引)"]
        C3["四重防重缓存判别器 (已译跳过 / 精确缓存 / 跨文指纹 / 在途锁)"]
        C4["视口优先翻译调度队列 (P0 手动 / P1 视口 / P2 全文)"]
        C5["提示词装配、上下文窗口与术语动态注入器"]
        C6["行内公式与引用保护校验器 + 多模型 Provider 适配层"]
    end

    subgraph Store["本地双层持久化层 (~/SelfReadData)"]
        S1[("SQLite 数据库 (文献/专题/块/译文/FTS5/API配置)")]
        S2["单篇论文独立目录 (原文件 / 高清图片 / parsed_ir.json / translations.json)"]
    end

    UI <-->|"HTTP REST / SSE"| API
    API --> Core
    C1 --> C2
    C2 --> S1
    C2 --> S2
    C4 --> C3
    C3 <--> S1
    C3 -->|"仅未命中本地译文时"| C5 --> C6
    C6 -->|"逐段实时原子落盘"| S1
    C6 -->|"同步镜像备份"| S2
```

---

## 3. 文档解析与重排引擎设计

将异构输入（PDF 文件、Markdown 文件夹）转化为统一的、高保真的 **语义文档中间表示（Document IR）** 是高质量逐段阅读的基础。

### 3.1 统一文档中间表示（Document IR）

每篇论文解析后，都会被规范化为有序的 `ContentBlock` 列表。每个 Block 具备明确的 **文档区域（Zone）**、**块类型（BlockType）**、**内容指纹（`content_hash`）** 与 **可翻译策略**。

| Zone（区域） | 说明 | 默认 `translatable` | 默认 `auto_translate` |
| :--- | :--- | :---: | :---: |
| `front_matter` | 论文标题、作者、单位、邮箱、日期 | 仅 Title 为 `true`，作者/单位为 `false` | 仅 Title 自动翻译 |
| `abstract` | 摘要区域 | `true` | `true` |
| `body` | 正文各章节（Introduction ~ Conclusion） | 文本/标题/图表说明为 `true`；纯公式/代码块为 `false` | 视 BlockType 而定 |
| `references` | 参考文献区域 | `true`（允许手动单条译） | **`false`（默认跳过）** |
| `appendix` | 位于 References 之后的附录 / Supplementary | `true` | 可配置（默认 `true`） |

| BlockType（块类型） | 数据结构特点 | 阅读呈现与翻译策略 |
| :--- | :--- | :--- |
| `heading` | `level` (1–4), `section_number`, `text` | 生成左侧目录大纲；默认逐条双语显示 |
| `paragraph` | `markdown` 文本、行内公式、引用锚点 | 核心逐段对照单元 |
| `figure` | `image_path`, `figure_label`, `caption_raw`, `bbox`, `page` | 渲染高清原图 + 双语图注（Caption 参与翻译，图片居中/可缩放/可钉选） |
| `table` | `table_html` / `table_md`, `table_label`, `caption_raw` | 表格原样排版防错乱 + 双语表注（表格正文默认不自动翻译，支持按需点击翻译） |
| `formula` | `latex`（块级公式 `$$...$$`）, `eq_number` | 居中 KaTeX 渲染，`auto_translate = false` |
| `list` | 有序/无序列表项（保留缩进层级） | 整体或按列表项逐项对照翻译 |
| `code` / `algorithm` | 伪代码/算法框/代码块 | 等宽高亮原样渲染，`auto_translate = false` |
| `blockquote` | 引文/定理/定义/Callout 框 | 缩进边框样式 + 逐段对照翻译 |
| `reference_item` | `ref_key`（如 `"19"`）, `raw_text`, 结构化解析字段 | 紧凑列表渲染，**不主动翻译**，作为正文引用跳转目标 |

### 3.2 双路径输入适配与重排流程

```mermaid
flowchart LR
    subgraph Input["输入源"]
        I1["PDF 文件 (.pdf)"]
        I2["Markdown 文件夹 (.md + images/)"]
    end

    subgraph Adapters["解析适配层"]
        P1["高精度 PDF 引擎 (MinerU / Docling / Marker)"]
        P2["轻量内置 PDF 引擎 (PyMuPDF + 启发式重排)"]
        M1["Markdown AST 解析器 (markdown-it-py + 图片归一化)"]
    end

    subgraph Reflow["统一重排与语义增强管线"]
        R0["源文件指纹查重 (避免重复导入同一论文)"]
        R1["噪声清理与跨栏/跨页断段合并"]
        R2["图表提取与图注绑定 (含矢量图高DPI光栅化)"]
        R3["区域状态机划分 (FrontMatter -> Body -> References -> Appendix)"]
        R4["参考文献条目切分与正文引用双向索引"]
        R5["段落 content_hash 计算与跨库历史译文自动关联"]
    end

    I1 --> R0
    I2 --> R0
    R0 -->|"PDF 高精度"| P1
    R0 -->|"PDF 轻量内置"| P2
    R0 -->|"Markdown 目录"| M1
    P1 --> R1
    P2 --> R1
    M1 --> R2
    R1 --> R2 --> R3 --> R4 --> R5
```

#### 路径 A：PDF 解析与重排策略（分层可插拔）
1. **高精度引擎（推荐）**：通过统一抽象接口 `PDFParserStrategy` 接入 **MinerU** 或 **Docling**（支持用户配置本地 Python 环境 / 本地 HTTP 服务 / 云端 API），具备版面检测、双栏阅读顺序恢复、LaTeX 公式识别（UniMERNet）与高清图表裁剪能力。
2. **轻量内置回退引擎（开箱即用，零模型下载）**：基于 `PyMuPDF (fitz)` 实现确定性学术重排流水线：
   - **噪声过滤**：跨页统计重复页眉/页脚坐标并剔除；剔除左侧 90° 旋转的 arXiv 竖排时间戳、孤立页码与评审稿行号。
   - **混合版面分栏排序**：按页面 Y 轴投影先切分通栏区域（标题、摘要、跨栏大图 `figure*`）与双栏区域，双栏内严格按“左栏从上到下 → 右栏从上到下”排序。
   - **跨栏/跨页断段拼接**：若文本块末尾非句末标点且下一正文块为续接模式（自动越过中间插入的浮动图表/页眉/脚注），合并为同一自然段，并智能处理断词连字符（`-\n`）。
   - **矢量图表捕获**：针对论文中常见的 Matplotlib / TikZ 矢量图，利用 PDF 绘图路径聚集区域 + `Figure X:` 标题位置反推边界框，调用 `page.get_pixmap(clip=bbox, dpi=220)` 高清光栅化导出为 PNG，防止丢图。

#### 路径 B：Markdown 文件夹解析策略
针对 MinerU、Marker、Mathpix、ar5iv 导出的 Markdown 文件夹（包含 `.md` 与 `images/` 或 `assets/`）：
1. **入口探测**：自动扫描主 `.md` 文件（存在多个 `.md` 时弹窗由用户选择主文档或批量导入）。
2. **AST 语义解析**：使用 `markdown-it-py`（开启 `dollarmath`、`texmath`、`table` 插件），兼容 HTML `<table>` 与 `<img>` 标签。
3. **本地图片托管**：解析所有相对路径图片（含 `./images/` 及 URL 编码路径），按内容哈希拷贝至本地资产目录 `papers/{paper_id}/assets/`，原文件夹移动后不影响阅读。
4. **图文与图注配对**：图片紧邻 `^(?:Fig\.?|Figure|图)\s*\d+` 段落时合并为语义 `FigureBlock`，图文联动呈现与翻译。
5. **硬换行清理**：清理转换器遗留的段内 80 字符强行换行，避免错误拆段。

### 3.3 参考文献区域识别与“附录恢复”状态机

```mermaid
stateDiagram-v2
    [*] --> front_matter
    front_matter --> abstract : 匹配 Abstract 标题或首段摘要
    front_matter --> body : 匹配 1. Introduction 等正文一级标题
    abstract --> body : 匹配正文一级标题
    body --> references : 匹配 References/参考文献 标题或连续引文结构
    references --> appendix : 匹配 Appendix / Supplementary / 附录 / A. xxx 一级标题
    appendix --> [*]
    references --> [*]
```

- 进入 `references` 后按条目切分为独立 `reference_item`，全部标记 `auto_translate = false`，并自动构建 `citations` 索引供正文 `[19]` 悬浮查看与跳转。
- 若文末在 References 之后出现 `Appendix A` / `Supplementary Material`，状态机自动切换至 `appendix` 恢复正常正文排版。

---

## 4. 翻译引擎、API 配置与防二次翻译持久化设计

### 4.1 多模型 API 抽象层与显眼配置中心

为了做到“开箱易配、多模型并存、随时切换”，后端构建统一的 `LLMProvider` 抽象层，前端提供全局显眼的 **API 配置抽屉（API Settings Drawer）**。

#### 1. 支持的协议与内置一键服务商预设
- **核心默认适配器 `OpenAICompatibleProvider`**：一套代码覆盖 OpenAI、DeepSeek、Qwen（DashScope）、SiliconFlow、OpenRouter、Kimi、Gemini OpenAI 兼容端点及本地 Ollama / LM Studio / vLLM。
- **可选原生适配器**：`AnthropicProvider`（支持 Prompt Caching）、`GeminiNativeProvider`。
- **服务商快捷模板**：在“新建 API 配置”时提供下拉预设（如选择 `DeepSeek` 自动填充 `https://api.deepseek.com/v1` 及推荐模型名 `deepseek-chat`，用户只需粘贴 API Key 即可开用）。

#### 2. API 配置档案（Model Profile）参数清单

| 参数项 | 类型 / 控件 | 说明 |
| :--- | :--- | :--- |
| **配置名称** | 文本输入 | 便于在翻译下拉框中识别，如 `DeepSeek-V3（日常高性价比）`、`Claude-Sonnet（精翻）`、`本地 Ollama` |
| **接口协议** | 下拉选择 | `OpenAI 兼容（推荐）` / `Anthropic 原生` / `Google Gemini 原生` |
| **Base URL** | 文本输入（支持模板自动填充） | 如 `https://api.deepseek.com/v1` 或 `http://localhost:11434/v1` |
| **API Key** | 密码输入框（支持显隐与脱敏） | 仅存本地不上传任何第三方；留空支持无需 Key 的本地 Ollama |
| **Model ID** | 下拉 + 手动输入 + `拉取模型列表` 按钮 | 点击按钮自动请求远端 `GET /models` 拉取可用模型，省去手输拼错 |
| **Temperature** | 滑块（默认 `0.2`） | 学术翻译建议低温（`0.1–0.3`），保证术语稳定、不自由发挥 |
| **最大并发数** | 数字输入（默认 `3`，范围 `1–10`） | 控制同时并发翻译的段落数，兼顾速度与 API 限流 |
| **高级设置（折叠）** | 可选展开 | `RPM 限流`、`单次超时秒数`、`Max Tokens`、`自定义 HTTP Headers（JSON）` |
| **连通性测试** | 按钮 + 实时状态反馈 | 发送极简探测请求，返回 `✓ 连接正常 (320ms)` 或精确报错原因（如 401 Key 无效 / 404 模型不存在 / 代理超时） |

### 4.2 翻译时的即时选择交互流

用户既可以在顶栏直接切换默认模型与提示词，也可以在每次点击翻译时灵活决策：
1. **顶栏常驻快捷选择器**：阅读器顶部工具栏常驻 `[模型: DeepSeek-V3 ▾]`、`[提示词: AI 专业翻译 ▾]` 与 `[▶ 翻译]`，下拉菜单底部直接提供 `+ 配置/管理 API...` 跳转入口。
2. **批量翻译前轻量确认面板（Translate Launch Popover）**：点击 `[▶ 翻译]` 时弹出紧凑面板（而非盲目直接消耗 Token），支持用户当场确认或调整：
   - **本次使用的 API 模型**：从已配置的 Model Profiles 中单选（附带状态绿点）。
   - **本次使用的翻译提示词**：`AI 领域专业翻译` / `通用翻译` / 自定义提示词。
   - **翻译范围**：`整篇论文（跳过参考文献）` / `仅当前章节` / `仅剩余未译段落`。
   - **防重策略（默认强保护）**：
     - ✅ **复用本地已译内容，仅翻译未译段落（推荐，0 浪费）**
     - 实时展示精确统计：**`本文共 46 个可译段：本地已保存 18 段（直接跳过）｜待新译 28 段｜参考文献 38 条（自动跳过）｜预计消耗 ~9.8k Tokens`**。
   - 若待新译段数为 `0`，主按钮自动变为 `✓ 全文已全部保存在本地`，避免误点重译；仅当用户主动展开“高级：强制覆盖重译”并二次确认后，才允许重新消耗 Token。
3. **单段级临时切模型/切提示词重译**：段落右侧悬浮工具球点击 `↻ 重译 ▾`，可直接选择“换用 Claude 精翻此段”或“改用通用翻译重译此段”，仅对该段落生效，不影响其他已保存段落。

### 4.3 双核心提示词体系与自定义扩展

内置两套经过学术场景打磨的默认提示词模板，同时支持用户复制、微调或新建自定义提示词：

- **模式一：通用翻译模式（`general`）**
  - 面向非 AI 论文、综述文章、技术文档与人文社科材料：强调信达雅、忠实还原句意与语气、保留 Markdown 格式、引用标记 `[19]` 与公式占位符 `[[MATH_1]]`。
- **模式二：AI 领域专业翻译模式（`ai_academic`）**
  - 面向深度学习、LLM、NLP、CV、Agent、RL 等顶会论文：
    1. **专业术语规范**：遵循 AI 学术界通用中文译法，首次或关键术语保留英文缩写（如 `Role-playing agents (RPAs)` → `角色扮演智能体 (RPAs)`，`SFT` → `监督微调 (SFT)`，`Chain-of-Thought (CoT)` → `思维链 (CoT)`）。
    2. **专有名词保护**：严禁直译模型名（`Ditto`、`CharacterGLM`、`Crab`、`LLaMA`）、数据集/基准名（`MMLU`、`GSM8K`）、框架名与作者姓氏（`Tang et al. [22]` → `Tang 等人 [22]`）；对业内习惯保留英文的词（`Token`、`Transformer`、`LoRA`、`KV Cache`）按术语表约定保留。
    3. **长难句学术重构**：拆解多层定语从句与被动语态为符合中文顶会阅读习惯的学术句式。
    4. **动态术语表注入（Dynamic Glossary Injection）**：内置可扩展 AI 高频术语表（及单篇论文缩写表），翻译前通过关键词匹配 **仅将当前段落命中的术语** 注入 Prompt，既统一全文译法又极致省 Token。

```text
[System Prompt — AI 领域专业翻译示例]
你是一位精通人工智能、机器学习与大语言模型领域的资深学术论文翻译专家。
请将用户提供的英文论文段落精准翻译为专业、流畅、符合中文顶会论文表达习惯的中文。

必须严格遵守以下规则：
1. 准确传递技术细节与因果逻辑，拆解英文长难句为自然的中文学术表达，避免生硬直译。
2. 保留模型名、方法名、数据集名、代码标识符及作者姓氏为英文（如 "Tang et al." 译为 "Tang 等人"）。
3. 严禁修改、遗漏或重排任何占位符（如 [[MATH_1]]、[[CODE_1]]）以及引用标注（如 [19]、[6, 31]）。
4. 保留原文中的关键加粗语义（**...**）或自然融入中文语境。
5. 仅输出最终中文译文，不要包含任何解释、前缀、引号或额外说明。

[User Prompt]
<paper_info>
标题: {paper_title} | 当前章节: {section_heading}
</paper_info>
<glossary>{matched_terms_for_this_paragraph}</glossary>
<previous_context_readonly>
前文原文: {prev_block_source}
前文译文: {prev_block_translation}
</previous_context_readonly>
<target_paragraph>{protected_source_text}</target_paragraph>
```

### 4.4 行内公式、代码与引用保护机制

为防止大模型破坏复杂 LaTeX 公式或丢失引用，在调用 API 前后执行 **保护 → 校验 → 还原** 三步流水线：
1. **前置保护**：将复杂行内公式（含 `\mathbb`、`\frac` 或长度 > 12 的 `$...$`）替换为稳定占位符 `[[MATH_1]]`，行内代码替换为 `[[CODE_1]]`，并提取原文引用标记集合（如 `[19]`、`[6, 31]`）。
2. **后置校验**：验证模型返回结果中所有 `[[MATH_i]]`、`[[CODE_i]]` 与引用集合 100% 完整保留；若偶发缺失，自动发起最多 1 次定点修复重试，仍异常时做降级提醒。
3. **还原与引用标注**：精准还原 LaTeX 与行内代码，并统一结构化标注引用编号供前端渲染为淡蓝紫色可交互引用链接。

### 4.5 本地译文持久化与四重防二次翻译机制（核心省 Token 设计）

个人精读论文时经常反复打开同一篇论文、切换不同模型或中途关闭软件。为确保 **“译过的内容永久留存本地、绝不因误操作或重开软件产生二次翻译浪费 Token”**，设计 **双层本地持久化 + 四重防重判别器**：

#### 1. 双层本地持久化存储
- **主存储（SQLite 原子实时落盘）**：单个段落翻译流结束并通过占位符校验后，**立即**写入 SQLite `translations` 表并更新 `blocks.active_translation_id` 与 `papers.translated_blocks`。即使断电、杀进程或 API 突然报 429 限流，已译出的每一个段落都已安全落盘。
- **镜像快照（每篇论文独立 `translations.json`）**：每当某篇论文翻译批次结束或用户手动编辑译文时，自动将该篇论文的译文映射表异步写入 `~/SelfReadData/papers/{paper_id}/translations.json`。
  - 好处：单篇论文目录完全自包含（原文件 + 图片 + `parsed_ir.json` + `translations.json`），拷贝文件夹即可迁移备份，即使极端情况下重建数据库也能 100% 无损恢复所有历史译文。

#### 2. 四重防二次翻译保护流程

```mermaid
flowchart TD
    Start["调度器收到段落翻译请求 (block_id, model, prompt, policy)"] --> L1{"防护1: 是否在途锁中 (in_flight_block_ids)?"}
    L1 -->|"是 (防连点/滚动重复触发)"| Drop["直接合并订阅，不重复发 API"]
    L1 -->|"否"| L2{"防护2: 默认跳过模式且本地已有激活译文?"}
    L2 -->|"是"| Skip["直接返回本地已保存译文 (0 Token)"]
    L2 -->|"否 (切换版本或重译)"| L3{"防护3: 是否人工精修已锁定 (translation_locked)?"}
    L3 -->|"是 (且非手动解锁)"| SkipLock["跳过锁定段落，保护人工精修译文"]
    L3 -->|"否"| L4{"防护4a: 精确缓存命中 (内容+模型+提示词+术语)?"}
    L4 -->|"命中本地历史版本"| ReuseExact["切换激活该历史版本并返回 (0 Token)"]
    L4 -->|"未命中"| L5{"防护4b: 同内容指纹 content_hash 在本地已有译文?"}
    L5 -->|"命中 (如重复导入同论文)"| ReuseCross["复制关联本地译文并激活 (0 Token)"]
    L5 -->|"未命中"| CallAPI["调用 LLM API 流式翻译"]
    CallAPI --> Save["原子写入 SQLite + 更新 translations.json"]
```

- **防护 1 — 在途请求去重锁（In-Flight Lock）**：后端维护 `in_flight_block_ids` 集合。无论用户快速上下滚动触发视口上报、连点翻译按钮还是刷新页面重连 SSE，同一段落绝不会同时发出两次 API 请求。
- **防护 2 — 默认“已译即跳过”策略（`skip_translated`）**：这是最关键的省 Token 细节！假如昨天用 DeepSeek 译了前 20 段，今天把顶部模型换成了 Claude 再点“翻译全文”，默认 `skip_translated` 策略会 **直接跳过已落盘本地的 1–20 段，仅用 Claude 翻译剩余未译的 21–46 段**，避免把前 20 段白白重译一遍。
- **防护 3 — 人工精修锁定保护（`translation_locked`）**：凡是用户手工修改完善的段落自动上锁，即便后续对全文触发“强制重译”，也会跳过已锁定段落，既省 Token 又保护心血。
- **防护 4 — 精确版本缓存 + 跨文档指纹复用**：
  - 同一段落在不同时间分别用“通用翻译”和“AI 专业翻译”译过，两个版本均持久化保存在 `translations` 表中；日后切换查看或对比时 **0 Token 瞬间切换**。
  - 若同一篇论文被先后以 PDF 和 Markdown 文件夹重复导入，或存在相同摘要/复用段落，通过规范化文本指纹 `content_hash` 自动命中本地译文并复用，零浪费。

### 4.6 视口优先的异步翻译调度队列

```mermaid
sequenceDiagram
    participant Reader as 前端阅读器
    participant Scheduler as 后端优先级调度器
    participant Guard as 四重防重与本地存储
    participant LLM as LLM API Provider

    Reader->>Scheduler: 启动翻译 (model=DeepSeek, prompt=ai_academic, policy=skip_translated)
    Note over Scheduler: 过滤 auto_translate=false (跳过参考文献/纯公式/代码块)
    Reader->>Scheduler: 上报视口可见块 [B3, B4, B5] (提升为 P1 优先)
    Scheduler->>Guard: 校验 B3 本地持久化与缓存状态
    alt 本地已保存 / 命中历史缓存
        Guard-->>Scheduler: 零 Token 立即返回本地译文
        Scheduler-->>Reader: SSE: block_reused(B3, source="local_cache")
    else 确实未译
        Scheduler->>LLM: 并发流式请求 B3 (附带 B2 只读上下文 + 命中术语)
        loop SSE 流式输出
            LLM-->>Scheduler: delta token
            Scheduler-->>Reader: SSE: block_delta(B3, text)
        end
        Scheduler->>Scheduler: 占位符校验与还原
        Scheduler->>Guard: 原子落盘 SQLite + 同步 translations.json
        Scheduler-->>Reader: SSE: block_completed(B3)
    end
```

- **三级优先级队列**：`P0（用户手动点击单段）` > `P1（浏览器当前视口及下方 3–5 段）` > `P2（后台全文顺序队列）`。
- **断点续译**：任何时候暂停、切换其他文献阅读、或重启软件，下次打开同一篇论文直接秒显全部已保存译文，点击继续翻译自动从剩余未译段落接续。

---

## 5. 界面与交互设计（UI/UX）

### 5.1 全局顶栏：多文献标签 + 显眼 API 配置入口

无论处于 **文献管理界面** 还是 **论文阅读界面**，页面最上方均保留统一的 **全局应用导航栏（Global Top Bar）**，确保“切换文献”和“配置 API”始终一步直达：

```text
+---------------------------------------------------------------------------------------------------+
| [📚 文献库] | [Role-Playing Agents... ×] [CharacterGLM ×] [Ditto ×] [+]  | [🔍 Cmd+K] [⚙ API配置: DeepSeek-V3 ●] |
+---------------------------------------------------------------------------------------------------+
```

- **最右侧常驻显眼 API 配置按钮**：`[⚙ API 配置 · DeepSeek-V3 ●]`
  - **绿色圆点**：当前默认 API 已配置且最近测试/调用正常；
  - **橙色高亮脉冲提示**（`⚠ 未配置 API，点击配置`）：首次使用或尚未填 Key 时高亮提醒，点击直接弹出配置抽屉；
  - **红色圆点**：最近一次调用出现鉴权/额度/网络错误，点击直达对应档案排查。
- **滑出式 API 配置中心（右侧 Drawer / Modal）**：
  - 无需跳转离开当前阅读位置，随时打开新增/编辑多套 API 参数、一键测试连通性、拉取远端模型列表、管理提示词模板（通用/AI专业/自定义）与 AI 术语表。

### 5.2 文献管理界面与多维度极速切换设计

#### 1. 独立的「文献库管理中心」（点击左上角 `📚 文献库` 或按 `Cmd+1` 进入）

```text
+---------------------------------------------------------------------------------------------------+
| [📚 文献库 (当前)] | [Role-Playing Agents... ×] [CharacterGLM ×]         | [🔍 Cmd+K] [⚙ API配置: DeepSeek-V3 ●] |
+----------------------+----------------------------------------------------------------------------+
|  [ + 导入 PDF / MD ] |  [ 搜索标题、作者、正文/译文关键词... ]  状态:[全部▾] 译文:[全部▾] 排序:[最近阅读▾] [⊞|☰] |
|                      +----------------------------------------------------------------------------+
|  智能分类            |  +----------------------------------------------------------------------+  |
|  ● 全部文献    (24)  |  | ★ Role-Playing Agents with Event-Aware Memory           [PDF] [已读至 3.2] |
|  ⏱ 最近阅读    (6)   |  |   事件感知记忆驱动的角色扮演智能体                                        |
|  ★ 我的收藏    (8)   |  |   译文已保存: [████████████░░░░] 32/46 段 (70%)   标签: #Agent #Memory   |
|  ○ 待翻译      (5)   |  |   上次阅读: 10分钟前      [继续阅读] [继续翻译剩余14段] [导出] [⋯]         |
|  ✓ 已译完      (14)  |  +----------------------------------------------------------------------+  |
|                      |  +----------------------------------------------------------------------+  |
|  专题集合 (+ 新建)   |  | ☆ CharacterGLM: Customizing Social Characters...        [MD ] [已读完]  |
|  ▸ 📁 Role-Playing(7)|  |   CharacterGLM：定制化社交角色大语言模型                                  |
|  ▸ 📁 Memory & RAG(9)|  |   译文已保存: [████████████████] 54/54 段 (100% 本地完整) #Agent #LLM  |
|  ▸ 📁 RLHF/Align  (8)|  |   上次阅读: 昨天          [打开阅读] [导出双语] [⋯]                       |
|                      |  +----------------------------------------------------------------------+  |
|  常用标签            |  +----------------------------------------------------------------------+  |
|  #Agent #LLM #RAG    |  | ☆ Ditto: Self-Alignment for Role-Playing LLMs           [PDF] [未读]    |
|  #Memory #Survey     |  |   译文已保存: [░░░░░░░░░░░░░░░░] 0/39 段 (未翻译)       标签: #Alignment  |
|                      |  |   导入于: 2天前           [打开阅读] [选择模型并翻译] [⋯]                  |
|                      |  +----------------------------------------------------------------------+  |
+----------------------+----------------------------------------------------------------------------+
```

- **拖拽即导入**：在文献库任何空白区域拖入 `.pdf` 文件、Markdown 文件夹或 `.zip` 压缩包即可直接触发解析导入，自动检测源文件指纹防止重复导入。
- **清晰呈现本地保存状态**：每篇文献一目了然显示 **本地已保存译文进度**（如 `32/46 段 · 70%` 或 `100% 本地完整`）、**上次阅读章节**、**来源类型（PDF / MD）** 与 **自定义标签**。
- **高效检索与批量操作**：支持基于 SQLite FTS5 的中英文标题与全文段落搜索；支持卡片视图与紧凑表格视图切换；支持多选文献批量移动专题、打标签、导出或删除。

#### 2. 阅读时的三种“零阻力”极速切换方式
针对学术研究时“边读主论文、边切到参考文献里的某篇论文查方法、再切回来”的高频动作，提供三种互补切换入口：
1. **顶部多文献标签栏（Paper Tabs）**：像浏览器/Zotero 一样同时挂起多篇正在读的论文标签，点击秒切，各自独立保持精确滚动位置与后台翻译流，关闭重开应用自动恢复上次打开的标签页。
2. **阅读页左侧可折叠抽屉（`[目录大纲 | 切换文献]` 双 Tab）**：无需切回文献库首页，在阅读器左侧直接浏览最近阅读/当前专题的文献列表并一键切换。
3. **全局快捷切文面板（`Cmd + K` / `Ctrl + K`）**：任意页面呼出命令搜索框，输入中英文标题碎片或标签，上下键回车 0.5 秒切至目标论文。

### 5.3 双语对照阅读器界面与微交互

```text
+---------------------------------------------------------------------------------------------------+
| [📚 文献库] | [Role-Playing Agents... (当前) ×] [CharacterGLM ×]         | [🔍 Cmd+K] [⚙ API配置: DeepSeek-V3 ●] |
+---------------------------------------------------------------------------------------------------+
| [≡] [双语对照|分栏|仅原文|仅译文] | [模型: DeepSeek-V3 ▾] [提示词: AI专业翻译 ▾] [▶ 翻译 (余14段)] [Aa] |
+---------------------+-----------------------------------------------------------------------------+
| [目录] [切文]       |                        居中阅读画布 (max-width: 820px)                       |
|                     |                                                                             |
| ● Abstract      ✓   |  Role-playing agents (RPAs) aim to achieve high-fidelity simulations...     |
| ● 1 Intro       ✓   |  **Profile Construction:** Injecting static profiles via SFT or prompting.  |
| ● 2 Related     ◐   |  **Ditto** [19] utilizes self-alignment mechanisms...              [💡/↻]  |
|   2.1 RPA       ✓   |  角色扮演智能体 (RPAs) 旨在实现对特定人格的高保真模拟。                     |
|   2.2 Memory    ○   |  - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -      |
| ● 3 Method      ○   |  既往研究主要集中于：(1) 档案构建：通过监督微调 (SFT)... Ditto [19] ...     |
| ● 4 Experiments ○   |  - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -      |
| ○ References (跳过) |  (悬停微标: 本地已保存 · AI专业翻译 · DeepSeek-V3)                          |
|                     |                                                                             |
|                     |  +-----------------------------------------------------------------------+  |
|                     |  |                   [ 高清论文架构图 Figure 1 ]    [🔍放大] [📌钉选]    |  |
|                     |  +-----------------------------------------------------------------------+  |
|                     |  Figure 1: Overview of our event-aware memory framework...                  |
|                     |  图 1：事件感知记忆框架总览……（虚线下划线双语对照）                          |
+---------------------+-----------------------------------------------------------------------------+
```

关键微交互与排版细节：
1. **逐段对照排版（1:1 呼应效果图）**：
   - 英文原文采用学术衬线体（`Georgia` / `Source Serif 4` / `Charter`，`16.5px`，行高 `1.72`）；中文译文紧随其下（`PingFang SC` / `Noto Sans SC`，`15.5px`，行高 `1.8`）。
   - **默认虚线下划线**：`text-decoration: underline dashed rgba(100, 116, 139, 0.4); text-underline-offset: 5px;`（设置中可随时切换为“左侧引导线 / 浅色底纹 / 纯文本”）。
   - 每段鼠标移入时在底角展示极轻量的本地译文来源微标（如 `本地缓存 · AI专业翻译 · DeepSeek-V3`），让用户清晰感知译文已持久化、无需担心二次计费。
2. **段落右侧悬浮工具球（呼应效果图右侧圆形图标）**：
   - `↻ 重译 ▾`：按需单段重译，可展开选择其他 API 模型或切换通用/AI专业提示词；若该段曾用多套模型/提示词译过，可直接 `切换历史版本 (0 Token)`。
   - `💡 AI 解读`：侧边抽屉解释该段核心观点、公式含义或上下文逻辑。
   - `👁 折起/展开译文`：遮罩单段译文用于锻炼纯英文阅读。
   - `✎ 编辑译文 / 批注`：手动微调译文后自动置为锁定保护状态（`translation_locked = true`）。
3. **论文图片与图表深度交互**：
   - **高清灯箱（Lightbox）**：点击放大，支持滚轮缩放与画布拖拽。
   - **图表钉选（Pin / PiP 浮窗）**：阅读 Method 章节多段文字时，将关键架构图钉选在屏幕角落悬浮参照。
   - **正文图表引用预览**：悬停正文中的 `Figure 1` / `Table 2` 自动弹出缩略图卡片。
4. **引用与参考文献交互**：
   - 原文和译文中的 `[19]`、`[6, 31]` 统一以淡蓝紫色（`#4F46E5`）高亮，悬停弹出完整参考文献预览卡（支持一键跳转、单条按需翻译、跳转 Google Scholar / arXiv）。
   - 文末 References 区顶部展示柔和提示条：*“参考文献区已自动跳过（节省 Token），点击单条右侧按钮可按需翻译”*。
5. **护眼主题与离线导出**：
   - 内置纯白（Paper White）、暖纸（Warm Sepia）、深色（Dark Slate）三套阅读主题。
   - 一键导出双语 Markdown（含本地图片目录）或离线单文件 HTML。

---

## 6. 数据模型与本地存储设计

### 6.1 本地目录结构

所有个人数据集中保存在可配置目录（默认 `~/SelfReadData/`），结构透明、天然自包含：

```text
~/SelfReadData/
├── selfread.db                  # SQLite 主数据库 (WAL 模式 + FTS5 全文索引)
├── workspace_state.json          # 打开的多文献标签、上次选中模型/提示词、主题与排版偏好
├── runtime.json                  # 运行时锁文件 (记录当前活跃 PID、监听端口与启动时间，支撑单实例复用)
├── logs/
│   └── app.log                   # 本地服务运行日志 (按大小轮转，启动异常时便于一键定位)
├── papers/
│   └── {paper_id}/
│       ├── original/             # 原始 PDF 或导入的 Markdown 副本
│       ├── assets/               # 归一化后的论文高清图片 (fig_01_a8f2.png, ...)
│       ├── parsed_ir.json        # 解析重排后的中间结构快照
│       └── translations.json     # 本篇论文全部本地译文及历史版本镜像备份（防丢失/易迁移）
└── exports/                      # 用户导出的双语 Markdown / HTML 文件
```

### 6.2 SQLite 实体关系设计（ER 图）

```mermaid
erDiagram
    COLLECTIONS ||--o{ PAPERS : organizes
    PAPERS ||--o{ BLOCKS : contains
    PAPERS ||--o{ CITATIONS : indexes
    PAPERS ||--o{ ANNOTATIONS : has
    BLOCKS ||--o{ TRANSLATIONS : has_versions
    BLOCKS ||--o{ ANNOTATIONS : attached_to
    PROMPT_PROFILES ||--o{ TRANSLATIONS : generates
    MODEL_PROFILES ||--o{ TRANSLATIONS : executes

    COLLECTIONS {
        text id PK
        text name
        text parent_id FK
        text color
        int sort_order
        datetime created_at
    }

    PAPERS {
        text id PK
        text collection_id FK
        text title
        text title_zh
        text authors_json
        text source_type "pdf | markdown_dir"
        text source_path
        text source_fingerprint "SHA256 防重复导入"
        text parser_engine "mineru | docling | pymupdf | markdown_ast"
        text status "importing | ready | failed"
        boolean is_starred
        text read_status "unread | reading | finished"
        real read_progress_pct
        text last_read_block_id
        datetime last_opened_at
        int total_translatable_blocks
        int translated_blocks
        text default_prompt_id FK
        text default_model_id FK
        text tags_json
        datetime created_at
        datetime updated_at
    }

    BLOCKS {
        text id PK
        text paper_id FK
        int order_index
        text section_path
        text zone "front_matter | abstract | body | references | appendix"
        text block_type "heading | paragraph | figure | table | formula | code | list | blockquote | reference_item"
        int heading_level
        text content_raw
        text content_plain
        text content_hash "SHA256 规范化内容指纹(带索引)"
        text active_translation_id FK "当前展示译文 ID (O(1) 判重)"
        boolean translation_locked "人工编辑锁定保护"
        text meta_json "image_path, caption, page, bbox, ref_key, citations"
        boolean translatable
        boolean auto_translate
    }

    TRANSLATIONS {
        text id PK
        text block_id FK
        text paper_id FK
        text prompt_profile_id FK
        text model_profile_id FK
        text content_hash "索引: 支持跨文档复用"
        text cache_key "唯一索引: content+prompt+ver+model+glossary"
        text translated_text
        boolean is_manual_edited
        int prompt_tokens
        int completion_tokens
        int latency_ms
        datetime created_at
    }

    CITATIONS {
        text id PK
        text paper_id FK
        text ref_key "e.g. 19"
        text target_block_id FK
        text raw_text
        text parsed_meta_json
    }

    PROMPT_PROFILES {
        text id PK
        text code "general | ai_academic | custom_*"
        text name
        text system_prompt
        text user_prompt_template
        boolean use_glossary
        boolean use_context_window
        boolean is_builtin
        int version
    }

    MODEL_PROFILES {
        text id PK
        text name
        text provider_type "openai_compat | anthropic | gemini"
        text base_url
        text api_key_secret
        text model_name
        real temperature
        int max_tokens
        int max_concurrency
        int rpm_limit
        text extra_headers_json
        text last_test_status "ok | error | untested"
        int last_test_latency_ms
        boolean is_default
    }

    GLOSSARY_TERMS {
        text id PK
        text scope "ai | general | paper:{id}"
        text source_term
        text target_term
        boolean enabled
        text notes
    }

    ANNOTATIONS {
        text id PK
        text paper_id FK
        text block_id FK
        text note_markdown
        datetime updated_at
    }
```

> [!TIP]
> **关键索引设计**：
> 1. `idx_blocks_content_hash` 与 `idx_translations_content_hash`：实现毫秒级跨文档 / 重复导入历史译文复用；
> 2. `uq_translations_block_cache_key(block_id, cache_key)`：保证同段落、同配置版本唯一存储，零冗余；
> 3. `search_index (FTS5)`：覆盖论文中英文标题、作者与全部正文/译文段落，支撑文献库与 `Cmd+K` 全局秒搜。

---

## 7. 后端接口规范（REST + SSE）

### 7.1 文献库、专题管理与快速切换

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `POST` | `/api/papers/import/pdf` | 上传 PDF 或传本机绝对路径，自动检查 `source_fingerprint` 提示重复导入；返回 `paper_id` |
| `POST` | `/api/papers/import/markdown-dir` | 传本地 Markdown 文件夹路径或 `.zip`，自动解析 `.md` 与图片并关联本地历史译文 |
| `GET` | `/api/papers/{paper_id}/import-events` | **SSE**：实时推送解析与重排各阶段进度 |
| `GET` | `/api/papers` | 文献库列表查询（支持 `collection_id`、`tag`、`read_status`、`translate_status`、`starred`、`sort_by`） |
| `GET` | `/api/papers/recent` | 获取最近打开的文献（供顶部标签与左侧切文抽屉快速渲染） |
| `GET` | `/api/search` | 基于 SQLite FTS5 的全库中英文标题 + 段落检索（供文献库与 `Cmd+K` 面板使用） |
| `POST` | `/api/papers/batch` | 批量管理文献（批量打标签、移动至专题集合、批量导出或删除） |
| `GET` | `/api/papers/{paper_id}` | 获取论文完整阅读数据（元数据、TOC、全部 Block 与当前本地激活译文、Citations 映射） |
| `PATCH` | `/api/papers/{paper_id}` | 更新论文标题、专题、标签、星标、阅读状态及 `last_read_block_id` |
| `DELETE` | `/api/papers/{paper_id}` | 删除论文及其本地图片/备份资产 |
| `GET/POST/PATCH/DELETE` | `/api/collections` | 管理自定义专题集合（文件夹层级与排序） |
| `GET/PUT` | `/api/workspace-state` | 读取/保存打开的多文献标签列表、当前激活标签、默认选中的模型/提示词与界面主题 |
| `POST` | `/api/papers/{paper_id}/export` | 导出双语对照 Markdown 压缩包或单文件离线 HTML |

### 7.2 翻译预估、防重调度与本地版本管理

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `POST` | `/api/papers/{paper_id}/translate/estimate` | 翻译前精确预估（入参：`model_profile_id`, `prompt_profile_id`, `section_id?`, `reuse_policy`）；返回 `skipped_local_count`、`reused_exact_cache_count`、`pending_new_count`、`skipped_reference_count`、`estimated_tokens` |
| `POST` | `/api/papers/{paper_id}/translate/start` | 启动批量翻译；入参包含 `model_profile_id`、`prompt_profile_id`、`section_id?`、`reuse_policy`（默认 `skip_translated`，可选 `reuse_exact_cache` / `force_retranslate`）、`reuse_cross_paper_cache`（默认 `true`） |
| `POST` | `/api/papers/{paper_id}/translate/viewport` | 上报视口可见 `block_ids`，在队列中提升为 `P1` 优先 |
| `POST` | `/api/papers/{paper_id}/translate/control` | 任务控制：`action = pause \| resume \| cancel` |
| `GET` | `/api/papers/{paper_id}/translate/stream` | **SSE**：推送 `block_reused`（命中本地缓存 0 Token）、`block_started`、`block_delta`、`block_completed`、`block_error`、`job_progress` |
| `POST` | `/api/blocks/{block_id}/translate` | 单段立即翻译/重译（`P0` 优先，可自由指定模型与提示词；支持手动点译某条参考文献） |
| `PUT` | `/api/blocks/{block_id}/translation` | 保存用户人工编辑译文，默认置 `is_manual_edited = true` 与 `translation_locked = true` |
| `GET` | `/api/blocks/{block_id}/translations` | 获取该段在本地保存的所有历史译文版本（含模型名、提示词名、时间） |
| `POST` | `/api/blocks/{block_id}/translations/{translation_id}/activate` | **0 Token** 瞬间将某条本地历史译文切换为当前显示版本 |

### 7.3 API 参数配置、提示词与术语表

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET/POST/PUT/DELETE` | `/api/models` | 管理多套 LLM API 配置档案（返回时 API Key 自动脱敏为 `sk-****1234`） |
| `POST` | `/api/models/{id}/test` | 测试指定配置连通性并记录延迟与状态灯结果 |
| `POST` | `/api/models/fetch-remote-models` | 使用当前表单的 `base_url` + `api_key` 实时拉取服务商可用模型列表 |
| `GET/POST/PUT/DELETE` | `/api/prompts` | 管理通用翻译 / AI 专业翻译 / 自定义提示词模板（内置支持一键还原默认） |
| `GET/POST/PUT/DELETE` | `/api/glossary` | 管理全局 AI 术语表与单篇论文专属术语表 |

### 7.4 本地服务健康检查与生命周期接口

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/health` | 返回服务状态、版本号、数据目录路径与活跃翻译任务数（供一键启动脚本做单实例复用与就绪探测） |
| `POST` | `/api/system/shutdown` | 优雅关闭本地服务：先暂停新任务入队、等待当前在途单段译文安全写入 SQLite 与 `translations.json` 后清理 `runtime.json` 并退出进程 |

---

## 8. 一键式启动入口与生命周期管理设计（针对 macOS 优化）

为了彻底消除“每次看论文都要手动开两个终端敲命令”的繁琐体验，设计 **零门槛一键启动 + 单进程托管 + 优雅关闭** 完整生命周期方案。

### 8.1 三种一键启动入口（按个人习惯任选）

| 启动入口 | 使用方式 | 适用场景 |
| :--- | :--- | :--- |
| **1. macOS 应用程序图标（最推荐）** | 执行一次 `scripts/install_macos_app.sh` 生成 `~/Applications/SelfRead.app`，可直接固定到 **Dock 栏** 或按 `Cmd+Space` **Spotlight 搜索 “SelfRead”** 回车即开 | 日常像打开普通 Mac 软件一样零命令行启动 |
| **2. Finder 双击启动脚本** | 项目根目录直接提供 `Start SelfRead.command`（赋予可执行权限），双击即静默拉起服务并自动打开默认浏览器 | 无需安装到应用程序目录，项目文件夹内直接双击使用 |
| **3. 终端单命令入口** | 项目根目录 `./start.sh`（或软链为全局命令 `selfread`），一行命令拉起服务并自动打开页面；开发期支持 `./start.sh --dev` 启用前后端热重载 | 习惯终端工作流或二次开发调试 |

### 8.2 “真正一键”背后的 5 项核心保障机制

1. **生产态单进程架构（Single-Process Serving）**：
   - 前端打包产物（`frontend/dist/`）直接由 FastAPI 静态托管（`StaticFiles` + SPA 路由兜底）。日常使用时 **只需启动 1 个本地 Python 进程**，无需同时维护 Node 与 Python 两个进程，冷启动 1–2 秒即可进入阅读器。
2. **首次运行自动引导（First-Run Auto-Bootstrap）**：
   - 启动器自动检测后端虚拟环境（`.venv` / `uv`）与 `frontend/dist/` 是否存在：仅首次运行时自动安装依赖并构建前端；后续每次启动跳过安装，实现秒开。
3. **单实例检测与防端口冲突（Single-Instance & Auto-Port）**：
   - 默认监听 `127.0.0.1:8765`（避开常见 `3000/8000/8080` 开发端口）。
   - 启动前先读取 `~/SelfReadData/runtime.json` 并请求 `/api/health`：
     - **若服务已在运行**：不报错、不重复起进程，直接调用 `open http://127.0.0.1:{port}` 唤起浏览器页面！
     - **若端口被其他程序占用**：自动顺延探测空闲端口（`8766–8799`），确保永不因端口冲突启动失败。
4. **一键优雅退出（告别手动 `kill` PID）**：
   - 前端全局顶栏右上角菜单提供 **`关闭本地服务`** 按钮（调用 `POST /api/system/shutdown`），等待正在进行的单段译文安全落盘后自动结束后台进程并清理 `runtime.json`；
   - 同时在根目录配套 `Stop SelfRead.command` / `./stop.sh`，方便命令行或 Finder 直接关闭。
5. **异常可视化反馈**：
   - 后台服务日志统一写入 `~/SelfReadData/logs/app.log`（按大小轮转）。若通过 `.app` / `.command` 启动异常，调用 macOS 原生提示框（`osascript display dialog`）直接弹出报错摘要与日志文件路径，避免“点了没反应”。

### 8.3 一键启动执行流程图

```mermaid
flowchart TD
    Click["用户双击 SelfRead.app / Start SelfRead.command / 执行 ./start.sh"] --> CheckRun{"读取 runtime.json 检查 /api/health 是否存活?"}
    CheckRun -->|"已在运行"| OpenExisting["直接唤起浏览器打开已有地址 (单实例复用)"]
    CheckRun -->|"未运行 / 过期锁"| CheckEnv{"检查 .venv 与 frontend/dist 是否就绪?"}
    CheckEnv -->|"首次运行缺失"| Bootstrap["自动安装 Python/前端依赖并构建 dist"]
    CheckEnv -->|"已就绪"| PickPort["探测空闲端口 (默认 8765，冲突则自动顺延)"]
    Bootstrap --> PickPort
    PickPort --> Spawn["后台拉起单进程 Uvicorn (日志写入 app.log)"]
    Spawn --> WaitHealth{"轮询 /api/health (最长 15s)"}
    WaitHealth -->|"就绪 (200 OK)"| SaveRuntime["写入 runtime.json (PID + Port) 并自动打开浏览器"]
    WaitHealth -->|"超时或启动异常"| Alert["弹出 macOS 原生错误提示框并附带日志路径"]
```

---

## 9. 工程目录规划与关键边界对策

### 9.1 推荐代码仓库目录结构

```text
selfread/
├── Start SelfRead.command           # macOS Finder 双击一键启动入口
├── Stop SelfRead.command            # macOS Finder 双击一键优雅关闭入口
├── start.sh                          # 命令行一键启动（支持 --dev 热重载开发模式）
├── stop.sh                           # 命令行一键停止
├── backend/
│   ├── pyproject.toml                # uv / Python 依赖管理
│   └── app/
│       ├── main.py                   # FastAPI 入口、单进程静态前端托管与优雅关机钩子
│       ├── config.py                 # 本地数据路径与环境变量配置
│       ├── db/
│       │   ├── session.py            # SQLite WAL 初始化与连接管理
│       │   └── models.py             # ORM / Schema、指纹索引与 FTS5 触发器
│       ├── parsers/
│       │   ├── base.py               # 统一 Parser 接口与 IR Schema (Pydantic)
│       │   ├── pdf_mineru.py         # MinerU / Docling 高精度解析适配器
│       │   ├── pdf_pymupdf.py        # PyMuPDF 轻量解析 + 双栏排序/矢量图捕获
│       │   ├── markdown_dir.py       # Markdown 文件夹 AST 解析与图片托管
│       │   └── reflow.py             # 统一重排器：断段拼接、Zone 状态机、引文索引、内容指纹
│       ├── translator/
│       │   ├── providers.py          # OpenAI 兼容 / Anthropic / Gemini 异步客户端与远端模型发现
│       │   ├── prompts.py            # 通用 & AI 专业提示词模板与术语动态注入
│       │   ├── protector.py          # 行内公式/代码/引用占位符保护与校验器
│       │   ├── cache_guard.py        # 四重防重判别器 + translations.json 双层落盘同步
│       │   └── scheduler.py          # P0/P1/P2 优先级并发队列、在途锁与 SSE 事件总线
│       ├── routers/                  # papers / collections / translate / models / prompts / search / system / export
│       └── seeds/
│           ├── builtin_prompts.json  # 内置双模式提示词
│           ├── provider_presets.json # 主流 API 服务商一键配置预设
│           └── ai_glossary.json      # 内置 AI 学术高频术语表 (300+ 词条)
├── frontend/
│   ├── package.json
│   └── src/
│       ├── components/
│       │   ├── layout/               # GlobalTopBar, PaperTabsBar, ApiStatusButton, QuickSwitcherModal
│       │   ├── library/              # LibraryDashboard, CollectionSidebar, PaperCard, PaperListTable, ImportDropzone
│       │   ├── reader/               # BilingualBlock, FigureCard, CitationPopover, FormulaBlock, TranslateLaunchPopover
│       │   ├── sidebar/              # OutlineTOC, QuickSwitchPaperList
│       │   └── settings/             # ApiConfigDrawer, ModelProfileForm, PromptEditor, GlossaryTable
│       ├── hooks/                    # useTranslateStream (SSE), useViewportPriority, useKeyboardShortcuts
│       ├── stores/                   # workspaceStore, readerStore, settingsStore
│       └── utils/                    # markdownInlineRenderer, citationParser
└── scripts/
    └── install_macos_app.sh          # 一键生成 ~/Applications/SelfRead.app (支持固定到 Dock / Spotlight)
```

### 9.2 关键边界场景与容错设计

| 风险 / 边界场景 | 工程应对方案 |
| :--- | :--- |
| **切换模型后继续翻译，担心重译已译段落浪费 Token** | 默认采用 `skip_translated` 零浪费策略，只翻译 `active_translation_id IS NULL` 的剩余段落；发起前明确展示“本地跳过 X 段 / 待新译 Y 段”统计 |
| **重复导入同一篇论文（如先导 PDF 后导 Markdown）** | 导入前校验 `source_fingerprint` 提示已存在；若用户仍确认导入不同版本，解析阶段通过段落 `content_hash` 自动关联复用本地已有译文，0 Token 继承 |
| **快速滚屏、连点翻译或刷新页面重连** | 后端 `in_flight_block_ids` 在途去重锁确保同一段落绝不并发请求两次 LLM API |
| **手动改好的译文被批量重译覆盖** | 人工编辑过的段落自动加锁 `translation_locked = true`，即使触发强制重译也受保护 |
| **双栏 PDF 中跨栏大图/表格打断正文段落** | 重排器在拼段时跳过中间的浮动图表，将前后半句完整合并，并将图表放置在最近自然段结束后展示 |
| **PDF 中的图表是矢量绘图而非嵌入位图** | 轻量引擎通过绘图路径聚类 + `Figure` 标题定位边界框，220 DPI 光栅化整块区域；高精度引擎直接利用 Layout 模型裁剪 |
| **LLM 偶发破坏公式或丢失引用标记** | 复杂公式前置替换为 `[[MATH_i]]` 占位符，返回后严格校验完整性，异常自动修复重试 1 次并记录告警 |
| **References 后紧跟 Appendix 被误跳过** | 区域状态机明确监听 `Appendix` / `Supplementary` 一级标题，自动退出 `references` 免译区 |
| **API Key 本地安全** | 仅存本地不上传任何外部服务；接口回传前端自动脱敏（`sk-****1234`），日志强制过滤密钥字段 |

---

## 10. 分阶段实施路线规划

待详细设计确认后，建议按 4 个阶段渐进交付，确保从 Phase 1 起就具备顺手的日常可用体验：

1. **Phase 1 — 最小可用闭环（MVP）**
   - 搭建 FastAPI + SQLite + React/Vite 脚手架，并从第一阶段即实现 **单进程静态托管与一键式启动入口**（`Start SelfRead.command` / `./start.sh` / `SelfRead.app` 生成脚本 + 单实例复用 + 界面一键优雅关闭）。
   - 完成 **全局顶栏（含显眼 API 配置按钮、多文献标签栏）** 与 **API 配置抽屉**（支持多配置管理、服务商预设、拉取模型列表、连通性测试）。
   - 完成 **文献库管理基础版**（列表/卡片展示、搜索、导入 Markdown 文件夹与图片托管、点击极速切换）。
   - 完成 **四重防重本地持久化（SQLite + `translations.json`）**、翻译前选择与预估面板、通用/AI 专业双提示词、参考文献自动跳过、流式逐段对照阅读器（还原虚线下划线）。
2. **Phase 2 — PDF 解析重排与专业阅读增强**
   - 实现 **PyMuPDF 轻量内置解析器**（双栏排序、跨页拼段、矢量图高 DPI 捕获）及 **MinerU / Docling 高精度解析接口**。
   - 完善 KaTeX 公式保护渲染、正文引用 `[19]` 悬浮预览卡、图表灯箱与钉选浮窗（PiP）。
3. **Phase 3 — 文献管理完善与深度翻译调度**
   - 完善专题集合（Collections）、多标签筛选、星标/阅读状态管理、批量操作与 `Cmd+K` 全局快捷切文。
   - 实现 **视口优先调度队列**、滑动上下文窗、AI 术语表动态注入、单段多版本历史译文 0 Token 切换与人工精修锁定。
   - 补充护眼/深色主题、左右分栏模式与 FTS5 全文检索。
4. **Phase 4 — 精读拓展与归档导出**
   - 段落级“AI 精读解释”与个人批注笔记。
   - 一键导出双语 Markdown（含本地图片）与离线单文件 HTML。
   - （可选）封装 macOS 状态栏常驻菜单图标或 Tauri 独立桌面窗口。
