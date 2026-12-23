# 资源请求改用单条主键校验开放作用域

- 完成日期：2026-12-24

## 结果与改动

- `src/main/web-server-app.ts`：
  - 新增 `resolveActiveDictionary(dictionaryId)`：先查内存（`closingIds`、`suspendedIds`、`catalog`），再按主键查单条校验 `status`/`enabled`/索引就绪（不读 `name` 和 `customCss`，不排序），配置了词典组时通过一条 `LEFT JOIN` 同时判断分组存在性与成员关系，保留分组不存在时回退开放全部就绪词典的语义。
  - `loadDictionaryResource` 参数类型收窄为 `CatalogDictionary`。
  - `/api/dict/:dictionaryId/*` 改用 `resolveActiveDictionary(dictionaryId)`，不再调用 `resolveActiveScope()` 全表扫描后 `.find()`。
  - 未改动 `resolveActiveScope()` 本身。
- `tests/main/web-server.test.cjs`：补充资源接口对启动后导入词典、禁用/重新启用词典、以及配置分组不存在回退行为的断言。

## 验证与剩余事项

- 临时符号链接主仓 `node_modules` 执行（结束后已移除符号链接）：
  - `node --test tests/main/web-server.test.cjs`：6/6 通过。
  - `npm run typecheck`（`typecheck:node` + `typecheck:web`）：通过。
  - `npx eslint src/main/web-server-app.ts tests/main/web-server.test.cjs`：0 error / 0 warning。
- 改动目前仅在当前 worktree 中，尚未提交或合并到主工作区。
