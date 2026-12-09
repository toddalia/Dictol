# 移除未使用的 DIDX 查询方法

- 完成日期 2026-12-07

## 结果与改动

- 删除未接入应用的 `DidxQueryService.lookup()`、专用结果类型和词形参数，并删除仅供该方法使用的逐词典查询包装层截断参数。
- 同步桌面端、Web 端和 benchmark 的构造调用。现有候选和精确查询沿用 `candidate()` 和 `exact()`，应用查询默认并发为 8。
- 更新 DIDX API 指南和查词流程文档。独立的 ECDICT `WordFormService` 文件保留。

## 验证与剩余事项

- `npm run typecheck` 通过，覆盖主进程和前端类型检查。
- `node --test tests/main/index-mismatch-and-rebuild.test.cjs tests/main/web-server.test.cjs tests/native/didx-query-benchmark/candidates.test.cjs tests/native/didx-query-benchmark/collection.test.cjs` 通过，共 11 项。
- 改动的 TypeScript 和 CJS 文件通过 ESLint，`git diff --check` 通过。未手工运行 Electron 界面。
