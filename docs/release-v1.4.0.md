# 灵枢 · LingShu Studio v1.4.0

`v1.4.0` 是面向 **2.0 级体验跃升** 的阶段性正式里程碑版本（保持内容包引擎范围 `<2.0.0` 全面向后兼容），交付 **零摩擦收件箱雷达与拖拽热入库**、**Playbook 作者游玩配方联动与双栏典籍式开篇画报**，以及 **主动记忆伏笔雷达与场景感知群像导演条**。

---

## 一、 零摩擦资产摄取引擎（Inbox Radar & Global Batch Drop）

1. **下载目录「收件箱雷达」（`server/services/inboxRadarService.js`、`server/routes/inboxRoutes.js`）**
   - 默认监听 `~/Downloads`（支持安全切换其它本地目录，内置系统/凭据目录 403 防护与路径穿越校验）。
   - 毫秒级 PNG `chara`/`ccv3` 特征预筛，自动过滤日常截图；比对本地资产库指纹识别新卡 / 版本升级 / 已入库 / 阻断状态。
2. **Discord 套组智能配对与两阶段入库（`server/resources/inboxPairingEngine.js`）**
   - 基于 `creatorNotes` 推荐预设、系列词根与下载时间窗口，将角色卡与伴生预设、世界书自动成组，支持粘贴 Discord 发卡帖原文补充识别。
   - 原子化执行「先预设/世界书 → 后角色卡 → 自动写回 Playbook 绑定」，支持独立角色卡与套组 **「🚀 入库并直接开局」**。
3. **全界面批量拖拽热入库（`public/modules/globalDropImport.js`）**
   - 上传缓存上限提升至 `24`，在任意界面拖入多份 `.png` / `.charx` / `.json` / `.yaml` / `.yml`（及 `.txt` / `.md` 附言）即可弹出配对弹窗一键入库。

---

## 二、 Playbook 联动工作台与双栏典籍式开篇画报

1. **作者游玩配方联动（`public/modules/customStoryPlaybookBanner.js`、`public/modules/resourceMatching.js`）**
   - 剧本工坊自动检测当前连接模型与作者推荐模型是否对齐；配方绑定预设/世界书以 `100%` 置顶高亮，推荐预设支持一键勾选，缺失预设支持一键复制 **「待下载清单」**。
   - 开局前支持多开场卷轴语义标签预选与摘要预览，建档后自动应用选定开场。
2. **双栏典籍式开篇画报（`public/modules/storyCoverFolio.js`）**
   - 彻底修复浅色主题下开篇封面与「开局卷宗」弹窗对比度问题，完整继承 6 套阅读主题变量，清除模板双书名号 `《《...》》` 与 ```` ```yaml ```` 围栏残留。
   - 左栏展示角色立绘/舞台图 `3:4` 竖版海报与虚化氛围底色，右栏呈现标签芯片、公开世界书提炼的 3 张背景亮点卡与交互式「初幕引子预览」分支切换。

---

## 三、 主动记忆伏笔雷达与场景感知群像导演条

1. **零 LLM 延迟伏笔雷达与 Prompt 主动召回（`server/memory/foreshadowingRadar.js`）**
   - 基于当前在场人物、地点、知识图谱实体与玩家行动词实时匹配活跃承诺，将本幕触达的重点伏笔自动注入 `PromptAssembler` 上下文。
   - 自动从世界线程、情景记忆钩子与近期旁白中捕捉潜在伏笔，提供 `GET /api/sessions/:id/authoring/radar` 与 `POST /api/sessions/:id/authoring/promises/quick-action`（`adopt` / `advance` / `fulfill`）。
2. **剧场群像调度与伏笔浮层（`public/modules/ensembleForeshadowingBar.js`）**
   - 输入栏上方实时显示主卡与群聊成员在场绿点、一键点名与发言策略即时切换（`natural` / `talkativeness` / `list-order` / `manual`），并支持浮层内快速埋设、带入、推进与兑现伏笔。

---

## 四、 验证基线

- **全量自动化测试**：`npm test` 共 **2,263 项** 全部通过（0 失败、0 跳过）；
- **仓库边界与发布门禁**：通过 `npm run repository:check` 与 `npm run release:check`，并在 `冷砚极简 (modern)` 与 `玄渊曜金 (dark)` 主题下完成真实浏览器核验；个人 `data/` 目录零改动。
