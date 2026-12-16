# 本地角色扮演 Agent 运行手册（v1.1.0-rc.3）

## 启动与停止

```bash
npm start          # 启动后台本地服务（scripts/start-local.sh）
npm stop           # 停止本地服务（scripts/stop-local.sh）
npm run restart    # 重启服务
npm run dev        # 前台直接运行 node server/index.js
```

默认访问地址：

```text
http://127.0.0.1:5178
```

> **安全边界**：服务仅面向本地单机运行，请保持监听在 `127.0.0.1` / `localhost`。API 默认拒绝非本地 `Host`、跨站 `Origin` 与 `Sec-Fetch-Site: cross-site` 请求。

## 常用维护与校验命令

```bash
npm test                       # 运行全量单元与集成测试（node --test tests/*.test.js）
npm run test:compatibility     # 运行酒馆资源兼容性与沙箱专项测试
npm run repository:check       # 检查私人数据/配置/重前端资源未被 Git 跟踪
npm run release:check          # 全量签发校验（测试 + 仓库边界 + 数据版本与备份完整性）
npm run backup                 # 创建数据快照备份（backups/）
npm run backup:list            # 列出本地备份摘要
npm run restore -- <backupId>  # 恢复指定备份（自动生成恢复前安全快照）
```

## 数据备份与迁移说明

- 应用通过 `JsonStore` 原子写入 `data/`，并在全量/局部恢复前生成 `pre-restore:*` 安全备份。
- 通过 `GET /api/backups/:id/download?redactSecrets=1` 可导出不含 `providers.local.json` 与 `mcp-servers.json` 凭证的脱敏备份，便于排障分享。
- 恢复过程中会自动关闭并重连 SQLite 知识图谱（`data/knowledge-graph.sqlite`）及清空配置内存缓存。
- 导入的重前端包（Heavy Frontend）存储在 `data/heavy-frontends/bundles/`（并向后兼容旧版 `private-content/heavy-frontends/`），随全量备份一并保护。

## 常见本地数据路径

```text
data/config/providers.local.json    本地 Provider 与 API Key（Git 忽略）
data/config/mcp-servers.json        MCP 工具服务配置（Git 忽略）
data/sessions/*.json                各剧本会话状态与消息分支（Git 忽略）
data/knowledge-graph.sqlite         SQLite 实体关系知识图谱（Git 忽略）
data/library/                       导入的资产与社区资源库（Git 忽略）
data/heavy-frontends/               重前端包索引、审计日志与包体文件（Git 忽略）
backups/                            全量与增量备份快照（Git 忽略）
```
