# 角色剧场 / Roleplay Studio v1.2.0

`v1.2.0` 在 `v1.1.0` 的剧场视觉与生态底座之上，聚焦**高复杂度 Discord/酒馆社区卡开箱即玩体验**、**上下文智能瘦身与节奏导演**、**Discord 游玩配方记忆**与**三层安全边界分级**。

---

## 一、 社区角色卡兼容引擎深化

1. **`st-prompt-template` 安全 EJS 与 `getwi` 宏兼容**
   - 在 `server/compat/lightFrontendRuntime.js` 中扩展安全沙箱模板求值器，支持只读访问世界书条目 `getwi(bookName, entryKey)` 及常见社区模板判空写法，同时严守无副作用只读边界。
2. **MagVarUpdate Zod 声明式 `MVU` 初始状态自动提取**
   - 新增 `server/compat/mvuSchemaExtractor.js`，自动从社区卡前端脚本的 Zod Schema 定义中提取结构化初始变量表（支持嵌套字段与默认值），在剧场开局即正确点亮状态玉简 HUD。
3. **动作协议容错与兼容提示降噪**
   - 强化 `server/simulation/actionProtocol.js` 对混合 JSON/文本返回字段的容错归一；清理顶栏冗杂红点与过度告警文案，降低正常社区卡启动干扰。

---

## 二、 智能世界书瘦身、交互状态玉简与章节节奏导演

1. **Smart Lore Diet（`世界书瘦身` 开关）**
   - 新增 `server/agent/worldBookSlimmer.js` 与前端设置项开关，当世界书触发条目过多或超预算时，自动剔除注释冗余并按权重裁切，平衡长篇上下文 Token 效率与设定命中率。
2. **交互式状态玉简 HUD 与章节节奏导演**
   - 支持直接点击 `statusHudView.js` 中的交互标签/属性条目快速生成行动建议或切换状态视图；
   - 新增 `public/modules/pacingDirector.js` 章节节奏导演面板，按幕次、张力与节奏阶段辅助引导 AI 推进剧情。

---

## 三、 Discord 角色卡「游玩配方（Playbook）」与跨版本升级

1. **自动提取与发卡帖一键识别**
   - 新增前后端配方模块 `server/resources/cardPlaybook.js` 与 `public/modules/cardPlaybookView.js`：入库或详情页查看时自动解析角色卡 `creatorNotes` 中的推荐模型（含社区常见简称如 `哈基米3.1` → `Gemini 3.1`、`克劳德3.7` → `Claude 3.7`）、推荐预设名与 Discord 原帖链接。
   - 导入评审与素材中心均支持粘贴 Discord 发卡帖原文一键提取，自动拆解「或/和/与/顿号」分隔的多预设建议。
2. **本地预设库实时比对与开机自动挂载**
   - 自动将作者推荐预设与本地预设库匹配，明确标识 `🎛 已绑定`、`✓ 库内命中` 与 `📥 待下载`；
   - 点击「快捷启航」「用于新剧本」或在剧本工坊切换角色时，自动挂载角色专属的 `preferredPromptIds` 与 `preferredWorldBookIds`。
3. **跨文件名版本升级保留配方**
   - 增强 `ResourceRevisionService.findUpdateTarget`，支持识别带版本号后缀的同系列卡面更新（如 `道渊_v5.3.png` → `道渊_v5.4.png`），合并至同一修订链并保留及继承用户配置好的游玩配方与笔记（不改写原始 `payload`）。

---

## 四、 素材安全审查分级重构

1. **从「一刀切待审查」改为「自动沙箱接管 + 仅高危/外联提醒」**
   - 在 `server/resources/resourceEvaluator.js` 与 `server/services/resourceLibrary/resourceRevisionService.js` 中，将常规内联 `<script>` 模板、正则替换、MVU/EJS 及无危害 `#send_textarea` UI 按钮自动归类为 **`沙箱兼容`**（直接可玩，免去假黄灯干扰）；
   - 仅对包含外链远程脚本域名（提取具体 host）、`fetch / XHR / WebSocket` 网络请求、`document.cookie` / 父窗存储读写或 `child_process / mcpServers / shell_command` 的资产标为 **`含外联特征 · 待确认`** 并列出明确原因。
2. **按内容哈希一键知悉闭环**
   - 详情页新增「安全边界 · 外联与高危提醒」面板与 **`✓ 已知悉（保持沙箱隔离）`** 操作（通过 `PATCH /api/resource-library/resources/:id` 绑定当前 `fingerprint` 确认状态，不修改原卡内容）；未来更新版本且内容哈希变化时自动恢复提醒。

---

## 五、 验证基线

- **全量自动化测试**：`node --test tests/*.test.js` 共 **2,233 项** 全部通过（0 失败、0 跳过）；
- **仓库边界与发布门禁**：通过 `npm run repository:check` 与 `node scripts/release-check.mjs`，私密卡面与个人存档继续受 `.gitignore` 下的 `data/` 隔离。
