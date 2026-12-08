# 词典释义区鼠标前进/后退导航拦截

- 完成日期：2026-12-08
- 关联计划：[词典释义区鼠标前进/后退导航拦截](../../exec-plans/completed/2026-12/2026-12-08-dictionary-mouse-navigation.md)

## 结果与改动

- 新增 `src/preload/mouse-navigation.ts`，在捕获阶段拦截 `mousedown`/`auxclick`/`mouseup` 中的鼠标侧键（`button === 3` 后退、`button === 4` 前进）并在 `mouseup` 时触发回调；在 `electron.vite.config.ts` 中将其加入 sandboxed preload 内联插件白名单，确保 `dictionary.js` 与 `selection-entry.js` 无跨 chunk `require`。
- 在 `src/preload/dictionary.ts` 和 `src/preload/selection-entry.ts` 中接入侧键拦截并上报 `dictionary-view:mouse-navigate` 与 `selection-explanation:mouse-navigate`。
- 在 `src/main/controller/dictionary-view.ts` 中于 `did-navigate` 及主框架 `did-navigate-in-page` 清空 `navigationHistory`，阻止词典 `WebContentsView` 默认历史导航；入口校验方向参数后，单词典模式复用 `dictionary-view:switch-dictionary` 切换上一本/下一本词典，汇总模式复用 `app:menu-action` 转发主窗体历史导航。
- 在 `src/main/action/selection-explanation.ts` 与 `src/main/controller/selection-explanation.ts` 中于 `did-navigate` 及主框架 `did-navigate-in-page` 清空 `navigationHistory`，入口校验方向参数后复用 `switchExplanationDictionary` 在词典释义区切换上一本/下一本词典。
- 新增 `tests/main/dictionary-mouse-navigation.test.cjs` 覆盖 preload 拦截、单栏/汇总路由、Explanation Window 切换、历史栈清空及非法入参校验。
- 关键决策：通过 `navigationHistory.clear()` 根治词典视图默认历史跳转，不额外收紧 `will-navigate`；不适配第三方改键驱动，不引入 macOS 原生 `NSEvent` local monitor。

## 验证与剩余事项

- 已通过：`npm run typecheck`、`npm run build`、`grep -n "require(" out/preload/dictionary.js out/preload/selection-entry.js`（仅 `require("electron")`）、`node --test tests/main/dictionary-mouse-navigation.test.cjs`（3/3）、`node --test tests/main/popup-context-lookup.test.cjs tests/main/selection-lookup.test.cjs`（20/20），改动文件的 `eslint` / `prettier --check`（`dictionary-view.ts` 仅保留原有未改动行的 3 处 prettier warning），以及 macOS 桌面端实机验收。
- 未验证与剩余风险：Windows 客户端尚未实机验证（后续在 Windows 端重点确认物理鼠标侧键派发与汇总模式转发主窗体时无双触发）。
