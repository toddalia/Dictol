# 修复 MDX/MDD 文件变动与重建索引全链路一致性问题

- 状态：completed
- 创建日期：2026-12-07

## 目标与范围

- 需求：
  1. 修复 MDX/MDD 文件变动导致与 DIDX 索引、数据库元数据、内存句柄、资源缓存和 Web 服务不一致的问题；
  2. 实现桌面端查词/搜索联想的单词典故障隔离（跳过失效词典，正常词典照常返回结果，并对异常词典去重提示）；
  3. 明确 MDD 异常非致命语义，统一所有词典（含 `external = false`）的文件校验；
  4. 完善“词典库 - 重建索引”全链路闭环（含元数据更新、句柄释放、缓存清理、Web 服务无感暂停/恢复、前端缓存与视图刷新、Rust 唯一临时文件命名）。
- 涉及范围：
  - Rust 原生索引模块：`native/mdict/src/index.rs`、`native/mdict/prebuilds/darwin-arm64/dictol-mdict-node.darwin-arm64.node`
  - 主进程文件校验与资源管理：`src/main/mdict-file-validator.ts`、`src/main/mdict-resource-manager.ts`
  - 重建索引与控制器：`src/main/didx-import-service.ts`、`src/main/controller/dictionary.ts`
  - Web 服务热更新：`src/main/web-server-manager.ts`、`src/main/web-server-worker.ts`、`src/main/web-server-app.ts`
  - 查词故障隔离与错误提示：`src/main/dictionary-index-manager.ts`、`src/main/db-service.ts`、`src/main/db/repository/dictionary-group-repository.ts`、`src/main/controller/dictionary-entry.ts`、`src/main/resource-protocol-handlers.ts`、`src/main/app-runtime.ts`
  - 前端渲染层：`src/renderer/src/hooks/use-dictionaries.ts`、`src/renderer/src/components/CompactTitleBarSearch.tsx`
  - 自动化测试：`tests/main/index-mismatch-and-rebuild.test.cjs`、`tests/main/web-server.test.cjs`、`native/mdict/src/index.rs`
- 验收标准：
  1. 存在残留 `.tmp` 文件时，Rust `DidxIndex::build` 仍可成功构建并原子发布 `index.didx`；
  2. `external = false` 与 `external = true` 均通过 `validateMdictFile` 执行校验；
  3. MDD 缺失、修改或损坏时，不阻塞 MDX 词条正文渲染（仅对应 MDD 资源降级/404 并记告警）；
  4. 重建索引前释放主进程 `DidxIndex`、`MdictResourceManager`、`WebServerManager` 句柄与 `ResourceCache`，前置校验 MDX 存在性，成功后单事务同步更新 `dictionary_index`（含统一后的 `sourceFingerprint`）、`dictionary_file`（MDX 与现存 MDD）、`dictionary.recordCount/status`，并自动恢复 Web 服务懒加载与刷新前端缓存/视图；
  5. 多词典中单部词典索引失效时，桌面端搜索联想与查词照常返回正常词典结果，并对异常词典去重提示，全部失效时报错；
  6. 相关单测、Rust 测试、类型检查与构建全部通过。

## 步骤与进度

- [x] 阶段 1：修复 Rust `DidxIndex::build` 唯一临时文件名并补充 Rust 单测、重新构建本地 native prebuild
- [x] 阶段 2：统一 `validateMdictFile`（覆盖 `external = false`）并在主进程/Web 服务中实现 MDD 逐卷容错降级
- [x] 阶段 3：完善重建索引闭环（前置校验、`dictionary_file`/`dictionary`/`dictionary_index` 事务更新、`MdictResourceManager` 与 `ResourceCache` 清理、Web 服务 `suspend`/`resume`、前端缓存与视图刷新）
- [x] 阶段 4：实现桌面端查词/搜索故障隔离（`acquireAvailable`、去重告警、标题栏搜索框禁用条件放宽、协议层聚合/单词典错误容错与可读提示）
- [x] 阶段 5：补齐并运行 `tests/` 自动化测试、Rust 测试、lint、类型检查与构建，归档计划并记录变更历史

## 关键决策

- **Web 服务热更新**：采用 `suspend-dictionary` / `resume-dictionary`（释放句柄并暂停接单但保留 `catalog`，重建后刷新单条 `catalog` 并恢复懒加载），替代 `releaseDictionary` + 手动重启，避免重启打断与重建期间词典消失。
- **重建索引对 MDD 增删的边界（方案 A）**：不重新扫描目录发现新 MDD；若已登记的 MDD 存在则刷新其 `fileSize`/`lastModified`/`checksum`，若已缺失则跳过并记告警，不阻断 MDX 索引重建。
- **`sourceFingerprint` 统一**：将 `DidxImportService` 的 `sourceFingerprint` 统一为 `hashFile(mdxPath)`，与 `dictionary-import-worker.ts` 保持一致。
- **故障隔离提示策略**：通过主进程 `AppRuntime` 按 `dictionaryId` 去重发送告警 Toast（重建、删除或禁用词典后清除去重状态），避免搜索联想逐字输入时刷屏，同时保证其余正常词典照常可用。

## 验证

- `cargo test --manifest-path native/mdict/Cargo.toml builds_unsorted_mdx_losslessly_and_owns_only_its_temporary_file`：通过（1 passed）。注：全量 `index::tests` 中原有 `block_queries_match_independent_oracles` 为本次改动前既有失败，未修改无关代码。
- `node native/mdict/build.mjs`：通过，已更新 `native/mdict/prebuilds/darwin-arm64/dictol-mdict-node.darwin-arm64.node`。
- `node --test tests/main/index-mismatch-and-rebuild.test.cjs tests/main/web-server.test.cjs`：通过（7 passed, 0 failed）。
- `npx eslint <modified files>`：通过（0 errors, 0 warnings）。
- `npm run build`（含 `npm run typecheck` 与 `electron-vite build`）：通过。
- 未验证项：`darwin-x64` 与 `win32-x64` 跨平台原生 prebuild 未在本机（macOS arm64）重新交叉编译；未在 Electron 桌面端窗口手工实测 UI 交互与 Windows 文件锁替换场景。
