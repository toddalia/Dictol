# Web 目录切换词典改用父窗口 instant 跳转

- 完成日期：2026-12-24

## 结果与改动

- 保留当前外层 `window` 滚动与非模态目录抽屉（`modal={false}`），将目录跳转改为父窗口直接执行 `window.scrollTo({ top, behavior: 'instant' })`，避免跨多本词典平滑滚动触发沿途懒加载图片撑高导致偏移，并大幅简化代码：
  - `resources/web-entry.js`：`expandAndLocateDictionary` 默认 `behavior = 'instant'`，移除 `verify` 二次核对参数，保留折叠展开与 `scroll-target` 携带最新 `height`。
  - `src/renderer/src/web/WebDictionaryApp.tsx`：移除 `jumpControllerRef`、控制器初始化、`displayedRequestKey` 取消、`wheel`/`touchstart`/`keydown` 取消监听和 `updateActive` 暂停逻辑；保留滚动前同步 `applyIframeHeight` 与扣除顶部 `sticky` header 高度的计算公式；`handleJumpToDictionary` 发送 `behavior: 'instant'`。
  - 删除 `src/renderer/src/web/scroll-jump.ts` 与 `tests/main/web-scroll-jump.test.cjs`。

## 验证与剩余事项

- 临时符号链接主仓 `node_modules` 执行（结束后已移除符号链接）：
  - `node --check resources/web-entry.js`：通过。
  - `node --test tests/main/web-queries.test.cjs tests/main/web-server.test.cjs`：9/9 通过。
  - `npm run typecheck`（`typecheck:node` + `typecheck:web`）：通过。
  - `npx eslint src/renderer/src/web/WebDictionaryApp.tsx src/renderer/src/web/DictionaryDirectoryDrawer.tsx`：0 error / 0 warning。
- 尚未在真实浏览器中实测多词典切换效果。改动目前仅在当前 worktree 中，尚未提交或合并到主工作区。
