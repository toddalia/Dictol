# Web Server 接入 Hunspell 词形还原

- 状态：completed
- 创建日期：2026-12-23

## 目标与范围

- 需求：为 Web Server 的候选项列表、查词元数据与聚合释义接入 Hunspell 词形还原能力，并与桌面端行为保持一致。
- 涉及范围：
  - Main 中转通道：`src/main/app-runtime.ts`、`src/main/web-server-manager.ts`、`src/main/web-server-worker.ts`
  - Web Server 路由：`src/main/web-server-app.ts`
  - Web 前端：`src/renderer/src/web/api.ts`、`src/renderer/src/web/SearchOverlay.tsx`
  - 测试：`tests/main/web-server.test.cjs`
- 验收标准：
  - `/api/search` 返回 Hunspell 原形候选并标记可选 `isBaseForm: true`。
  - `/api/lookup` 与 `/api/aggregate` 复用 `lookupDictionaryHeadwords` 与 `buildRecordRequests`，精确命中优先，支持原词与原形释义合并展示且词典顺序一致。
  - 桌面端修改或启停 Hunspell 规则后，Web 端无需重启即可实时生效。
  - `web-server-worker` 在停止或中转超时/失败时能安全回退空数组，不产生挂起或向已退出 worker 回发消息。
  - Web 前端候选列表展示「原形」标签，不再把原形候选误标为「相近拼写」，且直接回车时优先保留原词进入聚合页展示原词及全部原形释义。
  - 相关测试、类型检查和 ESLint 通过。

## 步骤与进度

- [x] 创建执行计划文档
- [x] 打通 Main 中转通道（`app-runtime.ts`、`web-server-manager.ts`、`web-server-worker.ts`）
- [x] Web Server 路由接入 Hunspell（`web-server-app.ts`）
- [x] Web 前端适配（`api.ts`、`SearchOverlay.tsx`）
- [x] 补充测试（`tests/main/web-server.test.cjs`）
- [x] 验证改动并归档计划、记录变更历史

## 关键决策

- 采用 **Main 中转方案**（`web-server-worker` 通过消息向 `WebServerManager` 发起 `hunspell-lookup`，由主进程调用 `runtime.hunspell.getBaseForms` 并回传 `hunspell-lookup-result`）：
  - 共享唯一一份 `HunspellService` / `hunspell-worker` 内存，避免词典/组合包双份占用。
  - 桌面端增删改/启停规则实时生效，无需重启 Web 服务或同步多份配置。
  - 协议最小化，不改动 `HunspellService` 与 `hunspell-worker`。
- `/api/lookup` 与 `/api/aggregate` 共用 `lookupScopedMatches`，复用已查出的 DIDX 命中分组给 `buildRecordRequests`，避免二次索引查询并保证词典顺序一致。

## 验证

- 通过临时符号链接复用主仓 `/Users/alan/projects/Dictol/node_modules`（验证完成后已移除），执行：
  - `node --test tests/main/web-server.test.cjs tests/main/hunspell-lookup.test.cjs tests/main/hunspell-engine.test.cjs`：24/24 通过。
  - `npm run typecheck`（`typecheck:node` + `typecheck:web`）：通过。
  - `npx eslint src/main/app-runtime.ts src/main/web-server-manager.ts src/main/web-server-worker.ts src/main/web-server-app.ts src/renderer/src/web/api.ts src/renderer/src/web/SearchOverlay.tsx tests/main/web-server.test.cjs`：通过（修复 `tests/main/web-server.test.cjs` 1 处 prettier 换行警告后 0 error / 0 warning）。
- 未验证项：未执行 `electron-vite build`、真实 Electron + 真实 Hunspell/MDX 端到端联调及移动端浏览器 UI 实测。
