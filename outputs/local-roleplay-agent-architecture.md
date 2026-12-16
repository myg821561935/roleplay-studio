# 本地角色扮演 Agent 架构（v1.1.0-rc.3）

Roleplay Studio 是一个基于 Node.js 原生 HTTP/SQLite 与模块化前端构建的本地剧本角色扮演与叙事引擎。

```text
Agent Turn = PromptAssembler + Memory/KnowledgeGraph + WorldSimulation/Arbiter + ProviderRouter + OutputParser + TurnCommitter
```

## 单轮运行流程

```text
用户输入 / 继续信号
  -> SessionService 可重入会话锁（withSessionLock）读取会话与会话级隔离配置
  -> 声明式生命周期钩子（onUser）与世界模拟上下文准备
  -> 混合记忆检索（最近轮次 + 滚动摘要 + 情节记忆 + 向量检索 + SQLite 知识图谱）
  -> Token 预算裁剪（PromptBudget）并按 KV 前缀稳定性组装 Prompt
  -> 分级 Provider 路由与故障降级（支持 MCP 工具调用循环与 SSE 流式输出）
  -> 流式隐藏块过滤，解析正文 / 天机选项 / actionEnvelope / MVU 补丁 / <turn_frame>
  -> 协议不变量与状态仲裁（AgreementGuard / WorldStateArbiter）
  -> 原子落盘（JsonStore UUID 临时文件写队列 + SQLite 知识图谱同步）
  -> 异步后台维护（compare-and-save 事实抽取与滚动摘要，不覆盖并发修改）
```

## 核心层次

- **前端工作台（`public/`）**
  - 原生 ES Modules + 分层 CSS，支持创作 / 沉浸 / 设定 / 调试 4 种工作模式与多阅读主题
  - 剧本书架、自定义剧本构建器与素材中心（支持 V2/V3 角色卡、世界书与预设导入评估）
  - Light Frontend 隔离渲染（无 `allow-same-origin` + CSP 的 `iframe` 沙箱，支持哈希绑定审核）
- **本地 Node 服务（`server/`）**
  - 默认监听 `127.0.0.1:5178`，强制校验 `Host`、`Origin` 与 `Sec-Fetch-Site` 防御 DNS Rebinding
  - 会话持久化与安全备份（`JsonStore` + `BackupService` 校验和快照与 SQLite 重连钩子）
  - 图片代理（`/api/proxy-image`）强制 HTTPS、DNS 解析后私网/CGNAT IP 拦截、栅格图片 MIME 白名单与 `nosniff` + CSP 沙箱头
  - Heavy Frontend 独立子域运行时（`hf-*.heavy.localhost` 能力令牌授权、托管 API 网关与调用预算审计）

## 记忆与状态分层

- `recentTurns`：近期对话原文与多分支时间线（Swipes / Timeline Branches）
- `rollingSummary`：后台调度压缩的旧对话滚动摘要
- `worldState` & `eventLedger`：经过仲裁器（`WorldStateArbiter`）校验的结构化世界状态与只追加事件账本
- `memoryCards` & `worldBook`：支持递归触发、深度注入与动态记忆晋升的设定/事实条目
- `knowledgeGraph`：持久化于 `data/knowledge-graph.sqlite` 的有向实体关系图谱与权威度审计日志
