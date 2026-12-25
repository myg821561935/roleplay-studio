# 灵枢 · LingShu Studio

**灵枢**是一套面向个人创作的角色扮演与世界模拟引擎。它把剧本内容包、角色卡、世界书、Prompt 预设、分层记忆、世界状态与多模型调用组织成一条可审阅、可回退、可持续扩展的叙事流程。

它不只是聊天前端。你可以先选择或组装一个世界，塑造主角与开局命运，再进入持续演进的故事；系统会在后续对话中维护人物关系、事实、事件账本和长期记忆。

| 当前版本 | 运行方式 | 数据位置 | 兼容原则 |
| --- | --- | --- | --- |
| `v1.5.0` 正式里程碑版本 | Node.js 22.13+ 本地网页 | 角色卡、世界书、密钥与存档保存在本机 | 兼容酒馆资源格式和常见交互语义；自动沙箱接管常规脚本，仅高危外联特征触发确认 |

## 从世界设定到第一幕

1. **顶栏主路由同壳直达**：全局顶栏整合为 `书架 ｜ 创作 沉浸 设定 调试 ｜ 素材` 一级主导航，「剧本书架」与「素材中心」共享统一顶栏与 6 套阅读主题，一键互切无需弹窗往返。
2. **剧本书架**：选择内置剧本、继续已有故事，或通过五步向导创建独立的自定义世界。
3. **素材中心五页签中枢**：集中承载「收件箱雷达」「本地资产库」「在线采集」「剧本工坊」与「插件与扩展（含独立重前端隔离托管）」，支持监听本地下载目录、自动过滤日常截图、Discord 套组智能配对与全界面批量拖拽热入库。
4. **双栏典籍式开篇画报与开局向导**：空会话封面升级为全主题自适应双栏画报（角色立绘/舞台海报 + 虚化氛围底色 + 世界书背景亮点卡 + 初幕分支切换预览）；「设定」与「调试」采用正交双栏主从工作台，剧本工坊联动 Playbook 作者推荐配方、模型对齐提示与待下载预设清单复制。
5. **沉浸叙事与主动记忆伏笔雷达**：认知回合规划器协同输入区 Co-Pilot 辅助推进；主动记忆伏笔雷达（`foreshadowingRadar.js`）实时检测并注入本幕触达的重点伏笔，搭配动态世界书词条自动提炼（`worldInfoRecommender.js`）、可选双模型副导演幕前 3 行分镜推演（`coDirectorPreflight.js`）与场景感知群像导演条一键点名与策略切换；支持服务端后台常驻流式断线续生（`backgroundStreamRegistry.js`）、Edit、重生成、微调重掷/局部改写快捷指令胶囊与 Swipe 分支管理。
6. **长期演进**：事件账本、章节摘要、事实卡、世界状态和分层记忆共同维持长篇连续性。

## 核心能力

| 领域 | 能力 |
| --- | --- |
| 统一工作台 | 顶栏大一统主路由（书架 / 创作 / 沉浸 / 设定 / 调试 / 素材）、正交双栏设定与调试工作台、6 套沉浸阅读主题全页面/全弹窗零色差贯通 |
| 剧本与工程 | 内置/自定义剧本、独立故事存档、开局向导、五步自定义剧本向导、多开场卷轴轮播、主题与舞台背景联动 |
| 剧场表现层 | 状态玉简 HUD、灵枢思维脉搏胶囊、输入区智能 Co-Pilot、回合因果回响条、天机抉择卡 2.0 与 D20 天机灵签、双层表情立绘舞台、意境天气微粒子、卷中插画绘卷、阅读态命运分岔星图、分角色台词点读与 WebAudio 音景 |
| 角色与世界 | Character Card V2/V3、PNG/CharX 角色包与表情差分、SillyTavern Lorebook、Outlet/逻辑/XiaoBaiX 宏、Prompt 预设 |
| 创作控制 | 服务端后台常驻流式断线续生、双模型副导演幕前 3 行分镜推演、认知回合规划器、消息编辑、重生成、导演微调重掷与局部改写快捷指令胶囊、Swipe、群聊智能选人与空间认知过滤、深度思考与 KV 缓存断点控制 |
| 记忆与状态 | 最近对话、滚动摘要、Scene/Chapter/Arc 分层记忆、动态世界书词条自动提炼、资料库 Data Bank（BM25 + SQLite 向量混合 RAG）、事实卡、世界状态、SQLite 剧情知识图谱与事件账本 |
| 世界模拟 | 声明式动作协议、NPC 目标/知识/日程、幕后行动、世界时钟与状态裁定 |
| 模型接入 | OpenAI-compatible、DeepSeek、Anthropic、Gemini 与自定义模型 |
| 资产与兼容 | 收件箱雷达（下载目录监听/截图过滤/套组配对/全界面批量拖拽热入库）、本地资产库、在线采集、剧本工坊、插件注册表、Discord 游玩配方记忆（模型对齐/绑定高亮/清单复制）、双栏典籍式开篇画报、导入评定、上下文体量评估与智能瘦身、轻前端声明式适配、独立重前端隔离托管 |
| 本地治理 | Provider 测试连接、备份恢复、历史引用与配置迁移、仓库内容边界检查 |

## 快速开始（3 步）

1. 启动本地服务：

   ```bash
   npm install
   npm test
   npm start
   ```

   浏览器访问 `http://127.0.0.1:5178`。

2. 配置 Provider：在空会话封面点击“去配置”，选择协议与厂家，填写 API Key 和模型，然后执行“测试连接”。

3. 选择剧本并入局：打开“剧本书架”，选择基础剧本或自定义剧本，完成主角塑造与天命选择后进入第一幕。

停止和重启服务：

```bash
npm stop
npm restart
```

也可以双击项目根目录的 `start-local.command` 和 `stop-local.command`。服务默认只监听 `127.0.0.1`，运行日志与 PID 保存在 `.runtime/`。

## 创建与导入

### 使用现有剧本

从剧本书架选择题材包后，系统会创建独立故事工程，并自动绑定对应世界规则、角色边界、叙事约束、主题和舞台背景。切换剧本不会修改其他存档。

### 创建自定义世界

自定义剧本按以下顺序组装：

```text
题材基线 -> 角色卡 -> 世界书 -> Prompt 预设 -> 兼容校验 -> 独立故事工程
```

素材中心中的馆藏可直接参与组装，不需要每次重新从本地文件导入。外部资源的原始内容保持只读；本地整理信息和派生版本不会覆盖原件。

### 兼容性结论

导入评定只使用三种正式结论：

- **完整映射**：登记样例的主要行为与原资源一致，自动化断言通过。
- **安全降级**：保留静态内容，禁用不安全部分，并明确列出差异。
- **阻断运行**：严格模式下未审核或哈希已变化的脚本、父页面权限请求、无法受控隔离的代码或超出预算的递归；允许保存审阅，但拒绝执行。

项目支持常见静态正则、Quick Reply、MVU 补丁、有限生命周期和原生侧栏转换。默认“本地探索”在无父页面权限、禁止联网的沙箱中运行并记录审计；严格模式要求内容哈希绑定的人工批准。仅本地调试可显式启用“开发兼容探针”，向隔离子页面开放外部资源、网络、表单、嵌套页面与 Worker，以验证酒馆角色卡的真实运行需求；它仍不能访问主页面、存档、Provider 密钥或本机能力，所有启动、加载和错误都会进入审计。项目仍不复刻 SillyTavern 的原生第三方扩展环境。格式兼容不等于运行时兼容，未经过真实脱敏样例验证的能力不会宣称覆盖率。

对于已经发展为独立网页的“重前端”，素材中心提供单独的托管入口：导入完整网页目录后生成不可变版本和静态风险清单，人工批准当前 SHA-256 哈希后，页面才会在 `*.heavy.localhost` 隔离域名中启动。第三方页面保留自己的 Prompt、玩法和浏览器存档，但模型请求被改接到服务端受控网关；真实 API Key、主工作台 DOM、角色卡、世界书和其他剧本存档均不会进入 iframe。详见 [`docs/heavy-frontend-runtime-v1.md`](docs/heavy-frontend-runtime-v1.md)。

## Provider 配置

当前支持：

- **OpenAI Compatible**：OpenAI、DeepSeek、OpenRouter、硅基流动、Ollama、LM Studio 及其他兼容接口。
- **Anthropic**：Claude Messages API。
- **Gemini**：Google Gemini `generateContent` 与流式接口。

界面会根据厂家提供常用模型候选，也允许填写自定义模型。不同 Provider 的额度、内容策略和模型能力由对应服务商决定。

Provider 配置保存在 `data/config/providers.local.json`，不会进入 Git。网页 `/api/state` 只返回遮罩后的 API Key。

### 单引擎通用与双擎分层路由

- **单引擎开箱即玩（免费 / 高性价比模型）**：只需配置 1 个默认 Provider，主剧情对话（`chat`）、天机提词（`suggest`）、事实抽取（`fact`）与滚动摘要（`summary`）默认共用同一套引擎。天机提词采用约 `1.3K tokens` 的精简旁路上下文并默认关闭推理思考链，单套免费模型也能秒级刷新选项。
- **大小模型双擎分流（旗舰推理重模型 + 轻量快模型）**：在 `设定 -> 模型与接口 -> 任务路由` 中，可将 `对话生成 (chat)` 绑定重文笔/强推理旗舰模型，同时将 `天机提词 (suggest)`、`事实抽取 (fact)`、`滚动摘要 (summary)` 单独绑定到免费接口或本地/云端轻量 Flash 模型。主模型专注正文叙事，副模型秒出行动建议与记忆卡片，可节省 90% 以上的旁路 Token 消耗。

## 数据、隐私与备份

个人角色卡、世界书、Prompt、立绘、故事工程、会话记录和 Provider 密钥只保存在本机。这个 GitHub 仓库发布的是技术框架、格式规范、测试与最小演示内容，不是社区资源镜像。

```bash
npm run backup
npm run backup:list
npm run restore -- <backup-id> --yes
```

提交或发布前执行：

```bash
npm run repository:check
npm run release:check
```

`release:check` 是签发门禁：要求发布文件均已纳入 Git，且暂存区、工作区和未跟踪文件全部为空。本机社区黄金样例还需单独执行 `npm run release:check:local`；样例原件只保存在本机，不进入仓库。

仓库内容边界详见 [`docs/repository-content-policy.md`](docs/repository-content-policy.md)。

## 技术结构

```text
浏览器工作台
  -> 剧本 / 素材 / Provider / 会话控制器
  -> Prompt 与世界书装配
  -> Provider Adapter
  -> 角色回复 + 声明式动作
  -> 状态裁定 / 事件账本 / 分层记忆
  -> 本地 JSON / SQLite 存储、素材库与故事工程
```

核心 Agent 不是单一提示词，而是：

```text
Agent = 角色与世界资产 + Prompt 装配 + 模型调用
      + 记忆管理 + 状态裁定 + 分支与存档
```

## 文档与发布

- 项目长期上下文与新任务交接：[`docs/project-context.md`](docs/project-context.md)
- 当前稳定版本：[`v1.3.0`](docs/release-v1.3.0.md)
- 历史稳定版本：[`v1.2.0`](docs/release-v1.2.0.md)、[`v1.1.0`](docs/release-v1.1.0.md)、[`v0.5.0`](docs/release-v0.5.0.md)
- 历史发布候选归档：[`v1.1.0-rc.2`](docs/release-v1.1.0-rc.2.md)、[`v1.1.0-rc.3 验收记录`](docs/release-v1.1.0-rc.3.md)
- 版本更新记录：[GitHub Releases](https://github.com/myg821561935/roleplay-studio/releases)
- 酒馆机制兼容契约与黄金矩阵：[`docs/tavern-compatibility-contract-v2.md`](docs/tavern-compatibility-contract-v2.md)
- 历史兼容政策：[`docs/tavern-compatibility-policy-v1.md`](docs/tavern-compatibility-policy-v1.md)
- 轻前端运行时：[`docs/light-frontend-runtime-v1.md`](docs/light-frontend-runtime-v1.md)
- 重前端隔离运行时：[`docs/heavy-frontend-runtime-v1.md`](docs/heavy-frontend-runtime-v1.md)
- 内容包规范：[`docs/content-pack-spec-v1.md`](docs/content-pack-spec-v1.md)
- 插件清单规范：[`docs/plugin-manifest-spec-v1.md`](docs/plugin-manifest-spec-v1.md)
- 动作协议：[`docs/action-protocol-v1.md`](docs/action-protocol-v1.md)
- 分层记忆系统：[`docs/memory-system-v1.md`](docs/memory-system-v1.md)
- 剧情知识图谱：[`docs/knowledge-graph-v1.md`](docs/knowledge-graph-v1.md)
- 剧情图谱工程契约：[`docs/graph-engineering-contract-v1.md`](docs/graph-engineering-contract-v1.md)

产品名称统一为 **灵枢 / LingShu Studio**，npm 包名为 `lingshu-studio`。既有本地目录与 GitHub 仓库暂维持原名；备份格式、数据协议、健康检查身份及浏览器偏好键中的 `local-roleplay-agent` 保留为兼容标识，旧存档和设置可继续使用。
