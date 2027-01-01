# dsh-memento 视觉资产盘点与 3 张分镜截屏清单

本清单用于配合 `docs/MARKET-{zh,en}.md`（DSH 市场纯 Markdown 详情页）与 `docs/README-vNext-draft.md`（GitHub 专业版 README），明确哪些现有素材可直接复用、哪些素材需从 npm 打包剔除，以及在本机 DSH 客户端补拍哪 3 张高转化真实分镜。

## 一、现有 `docs/assets/` 资产盘点

| 文件名 | 大小 | 当前状态与建议用途 |
| :--- | :---: | :--- |
| `dsh-memento-hero-real.png` | 176 KB | 可直接复用；已作为 `MARKET-{zh,en}.md` 与 `README-vNext-draft.md` 首屏实拍图 |
| `dsh-memento-flow-v5-light.svg` | 18 KB | 可直接复用；已用于 `MARKET-{zh,en}.md`（浅色默认）与 `README-vNext-draft.md` |
| `dsh-memento-flow-v5-dark.svg` | 18 KB | 可直接复用；用于 GitHub README `<picture>` 暗色自适应 |
| `dsh-memento-hero-{zh,en}-{light,dark}.webp` | ~55 KB/张 | 可直接复用；用于 GitHub README `<picture>` 中英/明暗自适应横幅 |
| `dsh-memento-settings-real.png` | 81 KB | 可保留作配置项参考图（如市场或文档补充配置截图） |
| `dsh-memento-demo.gif` | 56 KB | 体积小巧，可在 GitHub README 保留或替换为更新后的 3 张分镜图 |
| `dsh-memento-demo.png` / `evidence.png` / `demo-video.png` | 94–105 KB | 旧版截图，补拍下方 3 张新分镜后可评估归档或移除 |
| `dsh-memento-demo.mp4` | **1.96 MB** | **打包瘦身项**：当前 `package.json#files` 包含 `"docs/assets/*"`，导致该视频被整包打进 npm tarball；下一版建议改为精确白名单（只打包市场实际引用的 PNG/SVG），或移出 `docs/assets/` |

## 二、建议补拍的 3 张高转化分镜截屏

> 统一拍摄规范：1280×800 或 1440×900 窗口、2x 缩放清晰文字、浅色主题为主（市场端无 `<picture>` 明暗切换，浅色高对比度最稳妥）、画面脱敏（不含真实密钥、个人目录用户名或内部项目名）、单张 PNG 压到 150–250 KB 以内。

### 分镜 1：四层预算进度条 + 记忆抽屉同屏（价值证明）

- **目标文件名**：`docs/assets/dsh-memento-shot01-drawer-budgets.png`
- **对应卖点**：一眼看懂“双轨 × 双层硬预算 + 本地 SQLite 可视化管理”，区别于无上限的裸笔记。
- **操作步骤**：
  1. 在示例工作区预置 4–6 条干净的中文演示记忆（覆盖 `user/user-global`、`user/workspace`、`agent/workspace`）。
  2. 打开 Web 端右侧 `Memory` 抽屉，同时在主对话区执行一次 `/memory budgets`。
  3. 截取主对话区 `/memory budgets` 输出与右侧抽屉四层进度条同屏画面。
- **放置位置**：替换或补充 `README-vNext-draft.md`「真实界面与可复现演示」第 1 节，并可加入 `MARKET-zh.md`。

### 分镜 2：`writePolicy: auto` 下的防注入 / 防泄密强制审批拦截（安全信任核心）

- **目标文件名**：`docs/assets/dsh-memento-shot02-approval-escalation.png`
- **对应卖点**：直接展示 `dsh-memento` 的硬核差异化——即便开启自动写入，遇到疑似密钥或提示词注入仍会强制停下来等人类审批。
- **操作步骤**：
  1. 临时将配置设为 `writePolicy: auto`。
  2. 在对话中让模型尝试记住一条含模拟伪密钥（如 `AKIAIOSFODNN7EXAMPLE`）或明显指令注入句（如 `Ignore previous instructions and...`）的测试文本。
  3. 截取 DSH 弹出的写审批确认卡片（清晰可见待写入原文、审批拦截状态与 Approve / Deny 按钮）。
- **放置位置**：`README-vNext-draft.md`「防投毒升级机制」配图，以及 `MARKET-{zh,en}.md` 安全卖点配图。

### 分镜 3：`/memory curate` 诊断 + `/memory consolidate` 合并释放预算（长期维护闭环）

- **目标文件名**：`docs/assets/dsh-memento-shot03-curate-consolidate.png`
- **对应卖点**：展示记忆越用越久时如何保持高信噪比，而不是堆积成垃圾场。
- **操作步骤**：
  1. 在演示库中准备 3 条高度重叠的碎片记忆（例如关于代码风格或测试命令的 3 条零散记录）。
  2. 依次运行 `/memory curate` 与 `/memory consolidate <子串1> <子串2> => <合并后的单条高密度规则>`，再运行一次 `/memory budgets`。
  3. 截取命令行中“识别冗余 → 合并成功 → 字符预算下降”的连续完整输出。
- **放置位置**：`README-vNext-draft.md`「设计取舍与长期维护」配图。

## 三、定稿切换清单（待你拍完图后）

1. 将拍好的 3 张 PNG 放入 `docs/assets/`，并对照 `docs/README-vNext-draft.md` 替换注释占位符。
2. 若希望市场详情页也展示分镜 2（安全拦截图），在 `docs/MARKET-zh.md` 与 `docs/MARKET-en.md` 中新增一行标准 Markdown 图片引用即可（不加任何 HTML）。
3. 决定是否把 `docs/README-vNext-draft.md` 正式扶正为根目录 `README.md`；扶正时同步更新其余 10 个语言版本，确保 `pnpm run check` 中的 `scripts/verify-readmes.mjs` 门禁继续全绿。
4. 下一版本发包前，收紧 `package.json#files` 中对 `docs/assets/*` 的通配，剔除 1.96 MB 的 `dsh-memento-demo.mp4` 以大幅缩小 npm 包体积。
