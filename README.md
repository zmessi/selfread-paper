# SelfRead —— 个人学术论文双语对照翻译与精读工具

> 本地优先（Local-First）、跨平台（Windows / macOS / Linux）的个人学术论文重排、逐段双语对照翻译、划线高亮、阅读笔记与文献管理工具。

---

## 核心特性

- **Markdown 文献导入与语义重排**：支持导入单个 `.md` 文件、含 `images/` 的 Markdown 文件夹或 `.zip` 压缩包（完美兼容 **MinerU / Marker / Docling** 等 PDF 转 Markdown 工具的导出结果），自动整理章节目录、图表说明、数学公式与参考文献区域。
- **逐段双语对照沉浸阅读**：
  - 英文学术衬线原文 + 中文虚线下划线译文，支持切换 **逐段对照 / 左右分栏 / 仅原文 / 仅译文**，以及 **虚线下划线 / 左侧引导线 / 柔和底纹 / 极简纯文本** 四种译文样式与 **纯白 / 暖纸 / 深色** 护眼主题。
  - 原生支持 **KaTeX 数学公式**、**图片灯箱缩放**、**图表钉选对照（PiP）** 以及正文 `[19]` 引用悬浮预览与点击跳转。
- **划线高亮与阅读笔记**：
  - 在原文或译文中拖选文字即可呼出悬浮工具条，支持 **5 种护眼高亮色**（明黄 / 嫩绿 / 晴蓝 / 樱粉 / 丁香紫）、**划线批注**、**一键引用到段落笔记**。
  - 每段支持独立的 **段落笔记**（支持 `Cmd/Ctrl + Enter` 快捷保存），左侧边栏提供 **「笔记」总览**（按全部 / 高亮 / 笔记筛选，点击平滑定位），且导出双语 Markdown 时自动附带高亮与笔记。
- **显眼 API 配置与翻译期灵活切换**：
  - 全局顶栏常驻 API 配置入口，内置 **DeepSeek、OpenAI、OpenRouter、通义千问（DashScope）、硅基流动、Gemini、Kimi、本地 Ollama** 及任意 OpenAI 兼容接口预设，支持一键拉取远程模型与连通性测试。
  - 内置 **AI 领域专业翻译**（含动态术语表注入）与 **通用翻译** 双提示词并支持自定义，发起翻译时可按需指定模型与提示词。
- **本地双层持久化 & 四重防二次翻译**：
  - 逐段翻译实时写入本地 SQLite（WAL 模式 + FTS5 全文检索）并同步备份 `data/papers/{id}/translations.json`。
  - 默认跳过已译段落、支持 **0 Token 本地历史版本切换**、**人工精修并锁定**、**跨文档内容指纹复用**，参考文献区域默认智能跳过（可按需单条点译）。
- **文献库分类、标签与极速切文**：
  - 支持 **专题分类**（自定义颜色 + 为分类绑定多个标签 + 一键同步标签到本分类所有文献）、**全局标签管理**、收藏星标、卡片/紧凑列表双视图、多文献顶部标签页与全局速搜切文。

---

## 环境要求

- **Python 3.10+**
- **Node.js 18+**（首次运行自动构建前端界面时需要）

---

## 快速启动

克隆或下载项目后，进入项目根目录，按系统选择任意一种方式启动（首次启动会自动创建 Python 虚拟环境、安装依赖、构建前端并打开浏览器）：

### Windows
1. **双击启动（推荐）**：直接双击项目根目录的 `start.bat`；关闭时双击 `stop.bat` 或点击网页右上角电源按钮。
2. **命令行启动**：
   ```bat
   start.bat
   ```
   开发模式（后端热重载 `:8765` + 前端 Vite `:5173`）：
   ```bat
   start.bat --dev
   ```

### macOS
1. **Finder 双击**：直接双击项目根目录的 `Start SelfRead.command`；关闭双击 `Stop SelfRead.command` 或点击网页右上角电源按钮。
2. **命令行启动**：
   ```bash
   ./start.sh
   ```
   开发模式：
   ```bash
   ./start.sh --dev
   ```
3. **安装到 Dock / Spotlight 聚焦搜索启动**（可选执行一次）：
   ```bash
   ./scripts/install_macos_app.sh
   ```
   执行后会在 `~/Applications/SelfRead.app` 生成原生应用图标，可直接拖入 Dock 栏或通过 Spotlight 搜索 `SelfRead` 启动。

### Linux / 通用 Python 启动器（全平台通用）
```bash
# 启动服务并自动打开浏览器
python3 scripts/launcher.py start

# 仅启动服务，不自动打开浏览器
python3 scripts/launcher.py start --no-open

# 开发模式
python3 scripts/launcher.py start --dev

# 安全关闭本地服务
python3 scripts/launcher.py stop
```

---

## 使用指南

### 1. 配置翻译 API
首次打开页面后，点击右上角 **「API 配置」** 按钮：
1. 选择预设服务商（如 DeepSeek、OpenAI、Qwen、本地 Ollama 等）或自定义 OpenAI 兼容接口；
2. 填入 `Base URL`、`API Key` 与模型名称（可点击「拉取模型」自动获取列表）；
3. 点击 **「测试连通」** 确认绿灯通过并保存。

### 2. 导入论文（推荐工作流）
SelfRead 专注于高保真 Markdown 论文精读，推荐先用 **[MinerU](https://github.com/opendatalab/MinerU)**、**[Marker](https://github.com/VikParuchuri/marker)** 或 **[Docling](https://github.com/docling-project/docling)** 将学术 PDF 转为 Markdown（含 `images/` 文件夹或 `.zip` 包），然后通过以下任一方式导入：
- **直接拖拽**：将 `.md` 文件、含图片的文件夹或 `.zip` 压缩包拖入文献库窗口；
- **弹窗上传**：点击左侧「导入 Markdown 文献」，选择 **MD 文件夹** 或 **MD / ZIP**；
- **粘贴本机路径（最快）**：直接粘贴本地文件夹或 `.md` 文件的绝对路径导入。

### 3. 翻译与阅读
- 在阅读器顶部选择 **模型** 与 **提示词**，点击 **「开始翻译」**，系统会先展示精确的 **已译跳过 / 缓存复用 / 新增待译预估 Token**，确认后再开始流式翻译；
- 点击段落右侧 **灯泡图标** 可进行单段重译、切换提示词重译、**0 Token 切换历史版本**、**手动精修并锁定**、隐藏译文或复制双语文本；
- **划线高亮与笔记**：
  - 鼠标拖选原文或译文文本 → 在弹出的悬浮条中选色高亮、写批注或引用到段落笔记；
  - 点击已高亮文本 → 可切换颜色、修改批注或删除；
  - 点击段落右侧 **黄色笔记图标** → 随时记录段落笔记；
  - 点击左侧边栏 **「笔记」** 标签 → 集中浏览全篇高亮与笔记并点击跳转。
- 点击阅读器右上角 **下载图标** 可导出包含双语对照、高亮摘录与笔记的 Markdown 文件。

### 4. 文献库分类与标签管理
- **专题分类**：在文献库左侧点击新建分类图标，可设置分类名称、颜色与初始标签；选中分类后，可在顶部横幅快捷为分类增删标签，并支持 **「同步标签到本分类文献」** 一键批量打标。
- **全局标签**：侧栏「标签」区支持新建、筛选（同时匹配文献标签与所属分类标签）及全局删除；每篇文献卡片与列表视图均支持弹窗勾选已有标签、输入新标签或点击 `×` 移除。

### 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Cmd + K` / `Ctrl + K` | 打开全局速搜与快速切文面板（支持标题、标签与正文/译文全文检索） |
| `Cmd + 1` / `Ctrl + 1` | 返回文献库管理中心 |
| `Cmd + Enter` / `Ctrl + Enter` | 在段落笔记编辑器中快捷保存笔记 |
| `Esc` | 关闭当前弹窗 / 图片灯箱 |

---

## 环境变量（可选）

| 环境变量 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `SELFREAD_DATA_DIR` | 自定义个人数据存储目录（数据库、论文图片、译文备份与日志） | `./data` |
| `SELFREAD_NO_OPEN` | 设为 `1` 时启动后不自动打开浏览器 | `0` |

---

## 项目结构与技术栈

```text
selfread/
├── start.bat / stop.bat                # Windows 一键启动 / 停止脚本
├── Start SelfRead.command              # macOS Finder 双击启动脚本
├── Stop SelfRead.command               # macOS Finder 双击停止脚本
├── start.sh / stop.sh                  # macOS / Linux 命令行启动 / 停止脚本
├── scripts/
│   ├── launcher.py                     # 跨平台 Python 启动器（Win / macOS / Linux）
│   └── install_macos_app.sh            # 生成 ~/Applications/SelfRead.app
├── backend/                            # Python / FastAPI / Uvicorn / SQLite (WAL + FTS5)
│   ├── requirements.txt
│   └── app/
│       ├── main.py                     # 应用入口、本地 CORS 防护、静态托管与优雅退出
│       ├── config.py                   # 路径与环境变量配置
│       ├── db/session.py               # SQLite Schema、自动迁移与内置种子数据
│       ├── parsers/                    # Markdown 文件夹解析与学术语义重排引擎
│       ├── routers/                    # 文献/分类/标签/高亮/笔记、翻译、模型设置路由
│       └── translator/                 # 流式翻译调度器、四重防重缓存与公式/代码保护
└── frontend/                           # React 19 / TypeScript / Vite / Tailwind CSS / KaTeX
    └── src/
        ├── api/client.ts               # 后端 API 封装
        ├── stores/useAppStore.ts       # Zustand 全局状态管理
        ├── utils/renderRichText.tsx    # 行内富文本、KaTeX 公式、引用与划线高亮渲染
        └── components/                 # 文献库、双语阅读器、API 配置抽屉、速搜切文
```

---

## 常见问题（FAQ）

- **默认端口被占用怎么办？**  
  启动器会自动从 `8765` 开始顺序探测空闲端口（`8765`–`8799`），无需手动修改配置。
- **如何备份或迁移我的所有论文、译文、高亮和笔记？**  
  直接拷贝整个 `./data/` 目录即可（包含 `selfread.db` 数据库和 `papers/` 下的图片与 `translations.json` 备份）。
- **macOS 双击 `.command` 提示无权限或无法打开？**  
  在终端进入项目目录执行 `chmod +x start.sh stop.sh "Start SelfRead.command" "Stop SelfRead.command"` 即可；首次通过 `SelfRead.app` 启动时若系统询问是否允许访问「文稿 (Documents)」文件夹，请点击「允许」。
- **启动失败如何排查？**  
  查看 `./data/logs/app.log` 中的详细日志即可定位原因。

---

## 数据安全与隐私说明

- 所有个人文献、图片、译文、高亮、笔记与模型配置均保存在本地 `./data/` 目录中，默认已被 `.gitignore` 忽略，**不会随 Git 提交上传**。
- **安全提示**：本项目定位为 **单机本地使用工具**，服务默认仅绑定 `127.0.0.1` 且不含用户鉴权机制；模型 API Key 仅保存在本机 `data/selfread.db` 中。**请勿将本服务直接暴露至公网或不受信任的局域网**，也切勿将 `data/` 目录手动上传到公开仓库。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
