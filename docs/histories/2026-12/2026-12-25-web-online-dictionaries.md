# Web 服务支持在线词典链接

- 完成日期：2026-12-25
- 关联计划：[Web 服务支持在线词典链接](../../exec-plans/completed/2026-12/2026-12-25-web-online-dictionaries.md)

## 结果与改动

- `src/main/web-server-app.ts`：
  - 新增受 `/api/*` 鉴权保护的只读接口 `GET /api/online-dictionaries`，直接从 WAL 只读 SQLite 按 `sort_order, id` 读取 `online_dictionary` 表（桌面端增删/排序后免重启生效）。
  - 读取时原样返回 URL 模板和 favicon，仅将 ID 转为字符串。保存时校验配置，前端用实际查询词生成并检查最终链接。
- `src/renderer/src/web/api.ts`、`src/renderer/src/web/queries.ts`：
  - 新增 `WebOnlineDictionary`、`ResolvedOnlineDictionaryLink`、`getWebOnlineDictionaries()` 与 `resolveOnlineDictionaryLink()`。
  - 新增 `webQueryKeys.onlineDictionaries` 与 `useWebOnlineDictionaries()`（局部开启 `refetchOnWindowFocus: true`，便于切回浏览器标签页同步桌面端改动）。
- `src/renderer/src/web/OnlineDictionaryDrawer.tsx`、`src/renderer/src/web/WebDictionaryApp.tsx`、`src/renderer/src/web/SearchOverlay.tsx`：
  - 采用方案 H1：阅读态顶栏搜索框右侧新增 `[🌐]` 圆形图标按钮（为后续 AI 会话按钮预留同排空间），并将首页、搜索浮层与阅读态顶栏搜索框及操作按钮统一改为 `rounded-full` 大圆角胶囊样式，底部仅保留原有「目录」胶囊以避开 iOS Safari 底部控件冲突。
  - 无在线词典时隐藏顶栏入口；配置 1 个或多个在线词典时统一点击打开底部抽屉（与 `DictionaryDirectoryDrawer` 同款 `swipeDirection="down"` 样式，且两抽屉互斥），未命中页第一步不额外内联卡片。
  - 外链使用原生 `<a target="_blank" rel="noopener noreferrer">`，favicon 使用 `loading="lazy"` 与 `referrerPolicy="no-referrer"` 并在加载失败时回退 `Globe2`。
- `tests/main/web-server.test.cjs`、`tests/main/web-queries.test.cjs`：
  - 补充 `/api/online-dictionaries` 鉴权拦截、排序、URL 原样返回与 SQLite 实时热更新测试，以及前端 `useWebOnlineDictionaries` 与 `resolveOnlineDictionaryLink` 单元测试。

## 验证与剩余事项

- `node --test tests/main/web-server.test.cjs tests/main/web-queries.test.cjs tests/main/online-dictionary-template.test.cjs`：16/16 通过。
- `npm run typecheck`：通过（`typecheck:node` 与 `typecheck:web` 均 0 错误）。
- `npx eslint src/main/web-server-app.ts src/renderer/src/web/api.ts src/renderer/src/web/queries.ts src/renderer/src/web/OnlineDictionaryDrawer.tsx src/renderer/src/web/WebDictionaryApp.tsx tests/main/web-server.test.cjs tests/main/web-queries.test.cjs`：通过（0 错误 0 警告）。
- `npx electron-vite build`：通过。
- 未验证项：尚未在真实 iOS Safari / Android Chrome 及桌面浏览器实机验证抽屉交互与外链跳转。
## 在线词典抽屉修订

- 在线词典仅打开外链，无需在关闭时滚动背景页面。移除手动遮罩，使用公共 Drawer 默认的模态行为和向下滑动方向。词典目录保持原有非模态实现。
- `npm run typecheck:web`、在线词典抽屉 ESLint 和 `node --test tests/main/web-queries.test.cjs`（6/6）通过。未实测浏览器遮罩点击和滑动关闭。

## 首页请求优化

- WebDictionaryApp 仅在鉴权就绪且有查询词时启用在线词典查询，避免首页加载和重新获得焦点时请求列表。
- `npm run typecheck:web`、WebDictionaryApp ESLint、`node --test tests/main/web-queries.test.cjs`（6/6）和 `git diff --check` 通过。未实测浏览器请求次数。

## 精简在线词典读取

- 删除读取时的模板填充和 URL 校验。绕过保存校验写入的异常 favicon 将原样传给浏览器，加载失败时显示默认图标。
- 相关测试 16/16 通过，`npm run typecheck`、改动文件 ESLint 和 `git diff --check` 通过。未实测浏览器图标加载。
