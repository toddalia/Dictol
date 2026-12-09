# DIDX v3 零格式改动性能优化

- 完成日期：2026-12-08
- 关联计划：[DIDX v3 零格式改动性能优化](../../exec-plans/completed/2026-12/2026-12-08-didx-v3-performance-optimization.md)

## 结果与改动

在不改变 `.didx` v3 磁盘布局、归一化 v2 与现有查询语义的前提下，完成了 DIDX 打开与查询热路径优化并打通扫描中途取消链路：

- **Rust 核心索引与匹配（`native/mdict/src/index.rs`、`native/mdict/src/index/matching.rs`、`native/mdict/src/error.rs`）**：
  - 将内存块目录 `Block.first_key` 由堆 `String` 改为引用 `mmap` 字节范围，减少 `open()` 堆分配与常驻内存；为已打开的不可变索引增加按块 1-bit 原子校验位图（显式 `validate()` 始终绕过缓存重算实际字节）；
  - 新增 `normal_candidates` 单次扫描接口，在同一次块定位中合并分拣 `exact`、`loose` 与 `prefix`（严格保留各自 `limit`、`5 * limit` 扫描预算和代表词规则）；
  - 重构 `fuzzy()`：按归一化首字符区间定界起止块、命中更小 `best_distance` 时同步收紧剪枝阈值、复用 `FuzzyMatcher` 缓冲区并保留共享前缀行、`BlockCursor::next_ref` 零拷贝借用词头；
  - 重构 `wildcard()`：增加基于 `loose_key` 连续字面段的保守预筛、`Cow` 零分配借用与延迟拷贝 `locator`/排序、复用两行滚动 DP 缓冲；
  - 新增 `Error::Cancelled` 及全查询方法的 `*_with_cancel` 协作取消检查。
- **N-API 绑定与类型（`native/mdict/src/binding.rs`、`native/mdict/index.d.ts`、`native/mdict/wrapper.js`、`native/mdict/prebuilds/darwin-arm64/dictol-mdict-node.darwin-arm64.node`）**：
  - 导出 `DidxIndex.normalCandidates` 与共享取消令牌 `DidxCancelToken`，为 DIDX 查询方法追加可选 `cancelToken` 参数，将 `Error::Cancelled` 映射为 `Status::Cancelled`。
- **Node 查询编排与取消接入（`src/main/didx-query-service.ts`、`src/main/db-service.ts`、`src/main/controller/dictionary-entry.ts`、`src/preload/index.ts`、`src/preload/index.d.ts`、`src/renderer/src/hooks/use-dictionary-entries.ts`、`src/main/web-server-app.ts`）**：
  - `DidxQueryService.normalCandidates()` 改用单词典 `normalCandidates`，普通阶段 N-API 调用从 `3N` 降为 `N`；
  - 新增 `withDidxAbortSignal` 与 `isDidxCancelledError`，在领取下一本词典与进入 `fuzzy` 前检查取消；
  - 桌面端改为按 `requestId` 显式取消（`useDictionarySearch` 绑定 TanStack Query 原生 `signal` 在旧查询失效时发 `dictionary-entries:cancel-search`，主进程按 `${senderId}:${requestId}` 精确取消；回车首条提交查询不绑定取消桶），解决同一窗口内紧凑搜索框与折叠的侧边栏 `SearchPanel` 以及回车查询互相取消的问题；同时在 `SearchPanel` 处于紧凑折叠态及 `CompactTitleBarSearch` 浮层关闭态暂停 `useDictionarySearch`，避免不可见组件重复发起候选请求；Web 端 `GET /api/search` 透传 `c.req.raw.signal`。
- **自动化测试（`tests/native/mdict/didx-optimization.test.mjs`、`tests/main/dictionary-entry-search-cancellation.test.cjs`、`tests/main/index-mismatch-and-rebuild.test.cjs`、`tests/main/web-server.test.cjs`）**：
  - 将本轮新增测试统一迁至 `tests/` 目录下（清理了 `native/mdict/src/index.rs` 中新增的 `build_fixture` 与 4 项内嵌测试），覆盖 `normalCandidates` 等价性、`fuzzy`/`wildcard` 语义与顺序、全接口取消链路，以及同窗口多并发候选与回车提交互不取消的控制器回归。
  - 更新 `block_queries_match_independent_oracles` 的 fuzzy 预期，按最小编辑距离保留同距候选，再应用结果数量上限。

## 验证与剩余事项

- **语义等价与同条件基准**：200k 单本（180,559 独立词头）与 20×25k 多词典全部查询快照与优化前 **100% 逐字段一致**；`open` 降低 25%–47%，普通候选多词典轻查询降低 16%–22%，`wildcard` 关键模式提速 1.5×–15.4×，`fuzzy` 提速 **14×–27×**（20 本 `aaqvxtest` 14.18 ms → 0.52 ms、`applf` 7.45 ms → 0.48 ms）。
- **验证命令**：
  - `cargo test --manifest-path native/mdict/Cargo.toml --offline --locked` 通过，31 项单测和 4 项文档测试全部通过。
  - `cargo build --manifest-path native/mdict/Cargo.toml --release --features node --lib`：通过并更新 `darwin-arm64` prebuild；
  - `node --test tests/main/dictionary-entry-search-cancellation.test.cjs tests/native/mdict/binding.test.mjs tests/native/mdict/didx-optimization.test.mjs tests/main/index-mismatch-and-rebuild.test.cjs tests/main/web-server.test.cjs`：13 passed；
  - `npx eslint ...`：0 errors, 0 warnings；
  - `npm run build`（含 `typecheck` 与 `electron-vite build`）：通过。
- **未验证项与剩余风险**：
  - `darwin-x64` 与 `win32-x64` 跨平台原生 prebuild 尚未在对应平台/交叉环境重新构建（打包其他平台前需运行 `node native/mdict/build.mjs` 重新生成）；
  - 未在真实 Electron 窗口中手工测试快速输入交互与用户真实大词典库上的端到端延迟。
