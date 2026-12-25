# 灵枢 · LingShu Studio v1.5.0

`v1.5.0` 是 `1.x` 世代收官正式里程碑版本（全面兼容内容包与插件 `<2.0.0` 引擎范围），交付 **服务端后台常驻流式断线续生**、**动态世界书词条自动提炼**、**双模型副导演幕前 3 行分镜推演** 与 **导演微调快捷指令胶囊**，并完成浅色主题弹窗与伏笔浮层细节精修。

---

## 一、 服务端后台常驻流式断线续生（Resilient Background Streaming）

1. **后台流任务注册表（`server/services/backgroundStreamRegistry.js`）**
   - 聊天流生成脱离单次 HTTP 连接生命周期托管；刷新页面、切换标签页或短暂网络抖动不会中断正在进行的正文生成。
   - 新增 `GET /api/chat/active` 查询活跃生成任务，`GET /api/chat/active/events` 支持增量事件重放与实时追尾（replay + tailing），`POST /api/chat/abort` 仅响应显式用户取消。
2. **前端自动重连恢复（`public/modules/backgroundStreamReconnect.js`）**
   - 载入会话时自动探测并无缝接回正在生成的流式回复，实时恢复流式气泡与停止按钮状态。

---

## 二、 动态世界书词条自动提炼（Dynamic WorldInfo Recommender）

1. **增量世界书推荐引擎（`server/memory/worldInfoRecommender.js`）**
   - 从对话演进、世界状态与知识图谱中自动识别尚未收录的高频新实体、地点与势力，生成结构化词条草稿。
   - 新增 `GET /api/sessions/:id/worldbook/recommendations` 与 `POST /api/sessions/:id/worldbook/recommendations/adopt`（支持一键收入当前世界书或忽略）。
2. **伏笔雷达浮层融合（`public/modules/ensembleForeshadowingBar.js`）**
   - 伏笔浮层统一展示触发伏笔、潜在伏笔与推荐新词条，支持在剧场内零跳转完成设定沉淀。

---

## 三、 双模型副导演幕前推演与微调快捷指令胶囊

1. **可选副导演幕前 3 行分镜（`server/agent/coDirectorPreflight.js`）**
   - 通过会话开关 `session.settings.coDirectorPreflight` 与剧场导演条 `🎬 副导演` 胶囊一键启停；开启后每轮主笔生成前先推演简明 3 行分镜提示，减少跑偏与越权。
2. **微调重掷与局部改写快捷指令胶囊（`public/modules/promptDialog.js`、`public/modules/directorMessageTools.js`）**
   - 为「微调重掷」与「局部改写」弹窗新增高频导演指令预设胶囊（衣着/伤势/位置校准、禁替玩家越权、加快冲突推进、深化对白张力、凝练文学质感等），点击即填。
3. **浅色主题视觉细节打磨（`public/styles/workbench-dialogs.css`、`public/styles/asset-center.css`）**
   - 全面统一 `.lingshu-prompt-dialog` 与 `.foreshadowing-popover` 至主题变量体系，修复浅色主题暗色弹窗与浮层边缘拥挤问题。

---

## 四、 验证基线

- **全量自动化测试**：`npm test` 共 **2,267 项** 全部通过（0 失败、0 跳过）；
- **仓库边界与发布门禁**：通过 `npm run repository:check` 与 `npm run release:check`；个人 `data/` 目录零改动。
