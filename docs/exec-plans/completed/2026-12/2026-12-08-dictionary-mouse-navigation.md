# 词典释义区鼠标前进/后退导航拦截

- 状态：completed
- 创建日期：2026-12-08

## 目标与范围

- 需求：拦截词典释义区 `WebContentsView` 内鼠标前进/后退侧键触发的默认 `WebContents` 历史导航，按视图与布局模式执行自定义导航：
  - 主窗体单词典模式词典释义区（`dictionaryView`）：后退切换上一本词典（`left`），前进切换下一本词典（`right`）。
  - 主窗体汇总模式词典释义区（`aggregateDictionaryView`）：转发给主窗体执行历史导航（`back` / `forward`，即 `navigate(-1)` / `navigate(1)`）。
  - Explanation Window 词典释义区（`selectionExplanationView`）：后退切换上一本词典（`left`），前进切换下一本词典（`right`）。
- 涉及范围：
  - `src/preload/mouse-navigation.ts`（新增）、`src/preload/dictionary.ts`、`src/preload/selection-entry.ts`
  - `electron.vite.config.ts`（sandboxed preload 共享模块内联配置）
  - `src/main/controller/dictionary-view.ts`
  - `src/main/controller/selection-explanation.ts`、`src/main/action/selection-explanation.ts`
  - `tests/main/dictionary-mouse-navigation.test.cjs`（新增）
  - 明确不在范围内：主窗体框架及其他页面、内置浏览器（`embedBrowserViews`）、划词工具栏、第三方鼠标改键驱动适配、以及 macOS 原生 `NSEvent` monitor。
- 验收标准：
  - 三个目标词典释义区 `WebContentsView` 在词条加载及页内导航后清空自身 `navigationHistory`，不再发生 `WebContentsView` 自身历史回退/前进。
  - 主窗体单词典模式释义区内按鼠标后退/前进键可切换上一本/下一本词典（首尾停住不循环）；释义区外仍保持主窗体默认 history 导航。
  - 主窗体汇总模式释义区内按鼠标后退/前进键转发触发主窗体 navigate history。
  - Explanation Window 词典释义区内按鼠标后退/前进键可切换上一本/下一本词典；AI 模式及非释义区域不受影响。
  - 内置浏览器前进/后退功能不受影响。
  - `npm run typecheck`、`npm run build`、新增单元测试及改动文件的 `eslint`/`prettier` 检查全部通过，且 sandboxed preload 构建产物无跨 chunk `require`。

## 步骤与进度

- [x] 新增 `src/preload/mouse-navigation.ts` 实现标准侧键拦截（`mousedown`/`mouseup`/`auxclick` 拦截 `button === 3 | 4`，在 `mouseup` 回调 `'back' | 'forward'`），并在 `electron.vite.config.ts` 的 `inline-shared-modules-in-sandboxed-preloads` 中注册 `./mouse-navigation` 内联。
- [x] 在 `src/preload/dictionary.ts` 与 `src/preload/selection-entry.ts` 接入侧键拦截，分别通过 `dictionary-view:mouse-navigate` 与 `selection-explanation:mouse-navigate` 上报主进程。
- [x] 在 `src/main/controller/dictionary-view.ts` 中于 `did-navigate` 及主框架 `did-navigate-in-page` 清空 `navigationHistory`，并新增 `dictionary-view:mouse-navigate` 处理：入口校验方向参数，单栏模式复用 `dictionary-view:switch-dictionary`，汇总模式转发 `app:menu-action`。
- [x] 在 `src/main/action/selection-explanation.ts` 中于 `did-navigate` 及主框架 `did-navigate-in-page` 清空 `navigationHistory` 并新增 `handleEntryMouseNavigate` 复用 `switchExplanationDictionary`；在 `src/main/controller/selection-explanation.ts` 注册 `selection-explanation:mouse-navigate` 并完成入口校验。
- [x] 在 `tests/main/dictionary-mouse-navigation.test.cjs` 补齐 preload 拦截、单栏/汇总分发、Explanation Window 切换、历史栈清理及非法输入校验单元测试。
- [x] 运行 `npm run typecheck`、`npm run build`、`node --test tests/main/dictionary-mouse-navigation.test.cjs` 及改动文件 `eslint`/`prettier --check`，核查构建后的 sandboxed preload 产物。
- [x] 完成 macOS 客户端实机验收并归档本计划、更新变更历史链接。

## 关键决策

- 不收紧 `will-navigate`：词条加载和主框架页内导航后调用 `view.webContents.navigationHistory.clear()` 已可彻底消除 `WebContentsView` 历史栈，避免过度防御并防止误伤合法同协议跳转。
- 不适配第三方改键驱动，不引入 macOS 原生 `NSEvent` local monitor：仅基于 Chromium/Electron 标准鼠标侧键事件（`MouseEvent.button === 3 | 4`）与 `navigationHistory.clear()` 实现，保持跨平台方案直接、低复杂度。
- 复用现有业务通道：单栏切词典复用 `dictionary-view:switch-dictionary`（`SingleDictionaryResult.tsx`），汇总模式主窗体导航复用 `app:menu-action`（`AppLayout.tsx`），Explanation Window 切词典复用 `switchExplanationDictionary`。
- Sandboxed preload 共享模块内联：`dictionary.ts` 与 `selection-entry.ts` 均启用 `sandbox: true`，共享 `src/preload/mouse-navigation.ts` 需同步加入 `electron.vite.config.ts` 的内联插件白名单。

## 验证

- `npm run typecheck` 通过（node 与 web 均无类型错误）。
- `npm run build` 通过；检查 `grep -n "require(" out/preload/dictionary.js out/preload/selection-entry.js`，仅存在 `require("electron")`，确认 sandboxed preload 无外部 chunk 依赖。
- `node --test tests/main/dictionary-mouse-navigation.test.cjs` 通过（3/3 用例全绿）；`node --test tests/main/popup-context-lookup.test.cjs tests/main/selection-lookup.test.cjs` 通过（20/20 用例全绿）。
- 改动文件 `eslint` 0 errors（`dictionary-view.ts` 仅保留原有 3 处未改动行的 prettier warning），其余新增与改动文件 `eslint` / `prettier --check` 全部通过。
- macOS 桌面端实机测试通过（单栏词典切换、汇总模式转发主窗体历史导航、Explanation Window 词典切换均符合预期）。
- 未验证项：Windows 客户端实机尚未测试（后续在 Windows 上重点确认汇总模式转发主窗体历史时无双触发）。交付记录见[变更历史](../../../histories/2026-12/2026-12-08-dictionary-mouse-navigation.md)。
