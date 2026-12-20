# Hunspell 候选上限提高与 DIDX 批量 exact

## 结果与改动

- `src/shared/hunspell.ts`：`MAX_HUNSPELL_FORMS` 由 16 提高到 64；逐字组合改为按替换字数**从多到少**排序，优先给出全简体/全繁体这类词典实际立目的写法。
  - 真实 `zh_CN.dic` 实测：`发达国家` 23 个候选，`發達國家` 从升序的第 18 位升到第 6 位；`买办资产阶级`、`解铃还须系铃人`、`经济技术开发区` 都有 64 个候选，升序时正确繁体写法被 64 上限截掉，降序后分别排第 2、2、5 位。
- `native/mdict/src/binding.rs`、`native/mdict/index.d.ts`：`DidxIndex` 新增 `exactMany(queries, limit?, cancelToken?)`，在一次 NAPI 调用中按顺序查询多个候选并保留取消检查（`ExactManyDidxTask`）。
- `src/main/didx-query-service.ts`：`DidxQueryService.exactMany(queries, options)` 按词典并发调用 `index.exactMany`，合并每个候选在各词典的命中；保留对没有 `exactMany` 的旧绑定或测试 mock 的逐条回退。
- `src/main/lookup-dictionary-headwords.ts`：`FORM_BATCH_SIZE` 由 4 调到 32，`lookupBaseForms` 改为每批调用一次 `service.exactMany`，最多查 2 批（64 个候选）。
- 测试：`tests/main/hunspell-lookup.test.cjs` 改为验证 32 个一批、最多 64 个候选；`tests/main/hunspell-engine.test.cjs` 新增 `发达国家` 的 23 个候选与全替换优先顺序断言；`tests/native/mdict/binding.test.mjs` 增加 `exactMany` 返回顺序断言。

## 验证与剩余事项

- `node --test tests/main/hunspell-engine.test.cjs tests/main/hunspell-lookup.test.cjs tests/build/build-pipeline.test.mjs`：45/45 通过。
- 改动文件 ESLint 通过；`native/mdict` 下 `cargo check --features node` 通过（本机为 Linux，实际 macOS 预编译由 CI 完成）。本地 `npm run typecheck` 在 `src/main/lib/clipboard.ts` 与 `src/main/window-manager.ts` 报 Electron 44 类型差异（本地 `node_modules` 仍是 Electron 43.9.2，main 的 `package.json` 要求 `^44.9.3`），与本次改动无关。
- 64 个候选在词典组较大时仍会乘以词典数量；如果实测延迟偏高，可优先调整 `FORM_BATCH_SIZE`（如 16/32）或按词典进一步限制。
