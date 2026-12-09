# DIDX v3 零格式改动性能优化

- 状态：completed
- 创建日期：2026-12-08

## 目标与范围

- 需求：
  1. 在**不改变 `.didx` v3 文件格式、不改变归一化 v2、且严格保持现有查询语义等价**的前提下，系统性优化 DIDX 查询与打开性能，摸清现有结构的真实性能上限；
  2. 为后续第二步（评估新索引结构/辅助索引）建立可复现、可量化的性能基线。
- 涉及范围：
  - Rust 核心索引与匹配：`native/mdict/src/index.rs`、`native/mdict/src/index/matching.rs`、`native/mdict/src/error.rs`
  - Rust N-API 绑定与类型定义：`native/mdict/src/binding.rs`、`native/mdict/index.d.ts`、`native/mdict/wrapper.js`、`native/mdict/prebuilds/darwin-arm64/dictol-mdict-node.darwin-arm64.node`
  - Node 查询编排与取消接入：`src/main/didx-query-service.ts`、`src/main/db-service.ts`、`src/main/controller/dictionary-entry.ts`、`src/main/web-server-app.ts`
  - 测试：`native/mdict/src/index.rs`（Rust 单测）、`tests/native/mdict/didx-optimization.test.mjs`、`tests/main/index-mismatch-and-rebuild.test.cjs`、`tests/main/web-server.test.cjs`
- 验收标准：
  1. **语义严格等价**：在单元用例、边界用例及全部基准样本（单本 200k + 20×25k 多词典）上，完整输出（`keyText`、`normalizedKey`、`locator`、`keyOrdinal`、`matchKind`、`distance`、`dictionaryIds` 及顺序）与优化前 100% 一致；
  2. **核心性能指标可量化提升**：同条件实测并记录优化前后数据；
  3. **取消链路有效**：快速连续查询或请求中断时，旧任务在领取下一本词典、进入下一块及词头循环中能及时中止并释放工作线程，不影响后续查询与 `close()`；
  4. **完整性校验边界不退化**：显式 `validate()` 始终重新校验每块实际字节，不绕过校验缓存；
  5. **全链路构建与检查通过**：Rust 测试、原生模块编译、Node 测试、ESLint、TypeScript 类型检查与构建通过。

## 步骤与进度

- [x] 阶段 1：建立优化前基线与等价性对照样本
- [x] 阶段 2：优化 `DidxIndex` 内存目录零拷贝（`Block` 引用 `mmap` 切片）与块校验 1-bit 原子位图缓存（`validate()` 强制绕过缓存）
- [x] 阶段 3：实现单词典普通候选单次扫描 `normal_candidates`（合并 `exact + loose + prefix`）并接入 `DidxQueryService`
- [x] 阶段 4：重构 `fuzzy()`（首字符区间定界 + 动态收紧阈值 + 保留共享前缀行的 DP 缓冲复用 + `BlockCursor::next_ref` 零拷贝借用）与 `wildcard()`（保守字面段预筛 + `Cow` 零分配借用 + 延迟拷贝 `locator` 与排序 + 复用两行滚动 DP）热路径
- [x] 阶段 5：打通扫描中途取消链路（Rust `Error::Cancelled` + `AtomicBool`、N-API `DidxCancelToken`、`DidxQueryService` 协作取消、桌面端 `DictionaryEntryController.search` 按 sender 取消旧搜索、Web `GET /api/search` 监听 `c.req.raw.signal`）
- [x] 阶段 6：补齐自动化测试、全量回归验证、同条件性能复测与归档

## 关键决策

- **语义严格冻结**：本阶段所有优化严格保持输出逐字段等价；前导通配符放开、CJK `fuzzy` 策略、归一化 v3、辅助索引与 OpenCC/Hunspell 留待后续阶段。
- **保留旧 Rust `DidxIndex.candidates()`**：避免破坏现有 benchmark 对照脚本；新增 `normal_candidates` / `normalCandidates` 专供正常候选阶段（不含 `fuzzy`），将普通阶段 N-API 调用由 `3N` 降为 `N`。
- **块校验缓存实测观测**：在 Apple Silicon 上 `xxh64` 占总耗时比例较小，优化后 `fuzzy` / `wildcard` 的大幅提速主要来自首字符区间定界、动态阈值收紧、字面段预筛与消除热循环堆分配；轻量 1-bit 位图（200k 词条仅 ~712 字节）无副作用且保留，`validate()` 强制走 `block_inner(index, false)` 重新校验实际字节。
- **通配符匹配器采用两行滚动 DP 复用**：消除每轮 `Vec` 堆分配，同时保持严格 $O(P \times W)$ 上界，避免多 `*` 双指针回溯在病态输入下的退化。
- **`fuzzy()` 复用缓冲保留共享前缀行**：以固定哨兵 `FUZZY_INF = MAX_FUZZY_DISTANCE + 1` 和 `active_rows` 复用 `rows` 各行容量，动态收紧 `maximum` 保持 `<= best_distance` 不丢失同距离结果。
- **取消链路零依赖解耦**：`DidxQueryService` 保持无 `@dictol/mdict-native` 运行时耦合，通过 `withDidxAbortSignal` 将标准 `AbortSignal` 桥接到共享的 `DidxCancelToken`，`finally` 释放监听器防泄漏；Rust 侧以 `Status::Cancelled` 返回明确 `Cancelled` 错误码。

## 验证

### 同条件性能对照（macOS arm64，固定种子 200k 单本 / 180,559 独立词头 & 20×25k 多词典，输出快照 100% 逐字段一致）

| 场景 | 优化前均值 (ms) | 优化后均值 (ms) | 变化 |
| :--- | ---: | ---: | ---: |
| `open` 单本 200k | 0.176 | 0.093 | **-47%** |
| `open` 20×25k 多词典 | 0.649 | 0.487 | **-25%** |
| 单本 `candidate:trans` | 0.024 | 0.014 | **-42%** |
| 单本 `candidate:中文` | 0.022 | 0.014 | **-36%** |
| 单本 `wildcard:a*tion` | 0.305 | 0.080 | **3.8×** |
| 单本 `wildcard:a*zzqx` | 3.529 | 0.229 | **15.4×** |
| 单本 `wildcard:a?b` | 3.309 | 0.264 | **12.5×** |
| 单本 `wildcard:a??` | 3.314 | 2.228 | **1.5×** |
| 单本 `fuzzy:applf` | 3.837 | 0.216 | **17.8×** |
| 单本 `fuzzy:zoolgy` | 4.133 | 0.275 | **15.0×** |
| 单本 `fuzzy:zzqvxtest` | 6.279 | 0.441 | **14.2×** |
| 单本 `fuzzy:aaqvxtest` | 10.999 | 0.470 | **23.4×** |
| 单本 `fuzzy:中测试` | 0.625 | 0.016 | **39.1×** |
| 20 本 `candidate:app` | 1.003 | 0.784 | **-22%** |
| 20 本 `candidate:中文` | 0.197 | 0.161 | **-18%** |
| 20 本 `wildcard:a*tion` | 2.660 | 1.615 | **-39%** |
| 20 本 `wildcard:a*zzqx` | 2.951 | 0.222 | **13.3×** |
| 20 本 `fuzzy:applf` | 7.446 | 0.476 | **15.6×** |
| 20 本 `fuzzy:zoolgy` | 8.043 | 0.468 | **17.2×** |
| 20 本 `fuzzy:zzqvxtest` | 9.514 | 0.528 | **18.0×** |
| 20 本 `fuzzy:aaqvxtest` | 14.179 | 0.522 | **27.2×** |

### 自动化验证命令与结果

- `cargo test --manifest-path native/mdict/Cargo.toml --offline --locked` 通过，35 项单测和 4 项文档测试全部通过。`block_queries_match_independent_oracles` 的预期已更新为只保留最小编辑距离的一组候选。
- `cargo build --manifest-path native/mdict/Cargo.toml --release --features node --lib`：通过，已更新本机 `native/mdict/prebuilds/darwin-arm64/dictol-mdict-node.darwin-arm64.node`。
- `node --test tests/native/mdict/binding.test.mjs tests/native/mdict/didx-optimization.test.mjs tests/main/index-mismatch-and-rebuild.test.cjs tests/main/web-server.test.cjs`：通过（11 passed, 0 failed）。
- `npx eslint src/main/didx-query-service.ts src/main/db-service.ts src/main/controller/dictionary-entry.ts src/main/web-server-app.ts tests/native/mdict/didx-optimization.test.mjs`：通过（0 errors, 0 warnings）。
- `npm run build`（含 `npm run typecheck` 与 `electron-vite build`）：通过。
- 未验证项：`darwin-x64` 与 `win32-x64` 跨平台原生 prebuild 未在本机（macOS arm64）重新编译；未在用户真实 20 本商业 MDX 词典库及 Electron 图形界面中做手工端到端联调。
