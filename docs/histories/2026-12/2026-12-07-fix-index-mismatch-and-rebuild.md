# 修复 MDX/MDD 文件变动与重建索引全链路一致性问题

- 完成日期：2026-12-07
- 关联计划：[2026-12-07-fix-index-mismatch-and-rebuild.md](../../exec-plans/completed/2026-12/2026-12-07-fix-index-mismatch-and-rebuild.md)

## 结果与改动

- **Rust DIDX 唯一临时文件（`native/mdict/src/index.rs`、`native/mdict/prebuilds/darwin-arm64/dictol-mdict-node.darwin-arm64.node`）**：将 `DidxIndex::build` 临时文件命名由固定 `index.didx.tmp` 改为 `index.didx.<pid>-<seq>.tmp`，避免进程异常退出残留 `.tmp` 导致后续重建永久报 `AlreadyExists`，同时仍不删除其他写者的临时文件。
- **统一文件校验与 MDD 非致命降级（`src/main/mdict-file-validator.ts`、`src/main/mdict-resource-manager.ts`、`src/main/web-server-app.ts`）**：移除 `validateMdictFile` 仅校验 `external = true` 的限制，内部与外部词典统一校验；将 MDX 与 MDD 打开解耦，MDD 缺失、变更或损坏时逐卷跳过并记告警，不阻断 MDX 正文加载。
- **重建索引端到端闭环（`src/main/didx-import-service.ts`、`src/main/controller/dictionary.ts`、`src/main/web-server-manager.ts`、`src/main/web-server-worker.ts`、`src/main/web-server-app.ts`、`src/renderer/src/hooks/use-dictionaries.ts`）**：
  - 重建前排空并关闭 `browseWindow`、`WebServerManager`（新增 `suspendDictionary` / `resumeDictionary` 免重启热更新）、`MdictResourceManager` 旧句柄及清理 `ResourceCache`；
  - `DidxImportService.rebuild` 前置校验 MDX 存在且可读（不破坏原索引与状态），构建成功后单事务更新 `dictionary_index`（`sourceFingerprint` 统一为 `hashFile(mdxPath)`）、`dictionary_file`（MDX 与现存 MDD 元数据）及 `dictionary.recordCount/status`；缺失的已登记 MDD 按方案 A 跳过并记告警；
  - 重建完成后自动恢复 Web 服务懒加载、清除异常词典提醒去重状态、刷新当前受影响词条视图，并在前端 `useReindexDictionary` 中 invalidate 相关 TanStack Query 缓存。
- **桌面端查词故障隔离与提示（`src/main/dictionary-index-manager.ts`、`src/main/db-service.ts`、`src/main/db/repository/dictionary-group-repository.ts`、`src/main/controller/dictionary-entry.ts`、`src/main/app-runtime.ts`、`src/main/resource-protocol-handlers.ts`、`src/renderer/src/components/CompactTitleBarSearch.tsx`）**：
  - 新增 `acquireAvailable` 支持多词典搜索/查词单词典隔离，有可用词典时正常返回结果并通过 `AppRuntime` 对异常词典去重弹出 Toast，仅在范围内全部词典不可用时报错；
  - 放宽标题栏搜索框禁用条件至全部词典索引不可用；协议层聚合视图跳过单部失败词典，单词典不可用时返回可读 HTML 错误页。
- **自动化测试（`tests/main/index-mismatch-and-rebuild.test.cjs`、`tests/main/web-server.test.cjs`）**：新增文件校验、MDD 降级、重建索引事务刷新与前置校验、查词故障隔离、Web 服务 `suspend`/`resume` 测试用例。

## 验证与剩余事项

- 验证命令与结果：
  - `cargo test --manifest-path native/mdict/Cargo.toml builds_unsorted_mdx_losslessly_and_owns_only_its_temporary_file`：通过（1 passed）。
  - `node native/mdict/build.mjs`：通过，生成本机 `darwin-arm64` prebuild。
  - `node --test tests/main/index-mismatch-and-rebuild.test.cjs tests/main/web-server.test.cjs`：通过（7 passed, 0 failed）。
  - `npx eslint`（改动文件）：通过（0 errors, 0 warnings）。
  - `npm run build`（含 `typecheck:node`、`typecheck:web`、`electron-vite build`）：通过。
- 未验证项与剩余风险：
  - `darwin-x64` 与 `win32-x64` 原生 prebuild 需在对应平台或 CI 重新构建同步；
  - 未在真实 Electron 窗口中手工点测 UI 与 Windows 平台 Web 服务并发重建文件锁替换；
  - Rust `native/mdict` 中原有 `index::tests::block_queries_match_independent_oracles` 为改动前既有失败，未作无关修改。
