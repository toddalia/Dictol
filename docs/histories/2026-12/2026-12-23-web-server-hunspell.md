# Web 服务接入 Hunspell 词形还原与 Web 端体验优化

- 完成日期：2026-12-23
- 关联计划：[Web Server 接入 Hunspell 词形还原](../../exec-plans/completed/2026-12/2026-12-23-web-server-hunspell.md)

## 结果与改动

### 1. Web Server 接入 Hunspell 词形还原

- **Main 中转通道**：
  - `src/main/app-runtime.ts`：将 `this.hunspell.getBaseForms` 注入 `WebServerManager`。
  - `src/main/web-server-worker.ts`、`src/main/web-server-manager.ts`：新增 `hunspell-lookup` / `hunspell-lookup-result` 消息，共享唯一 `HunspellService` / `hunspell-worker` 内存，桌面端规则变更实时生效；worker 侧支持 5s 超时与停服时清理 pending，main 侧异常回退空数组且校验 `this.worker === worker`。
- **Web Server 路由**：
  - `src/main/web-server-app.ts`：`/api/search` 改用 `searchDictionaryCandidates` 并透出可选 `isBaseForm: true`；`/api/lookup` 与 `/api/aggregate` 共用 `lookupScopedMatches`，复用 `lookupDictionaryHeadwords`（精确命中优先）与 `buildRecordRequests`，保持目录与正文顺序一致并避免二次索引查询。
- **Web 前端**：
  - `src/renderer/src/web/api.ts`：为 `WebSearchCandidate` 增加可选字段 `isBaseForm?: boolean`。
  - `src/renderer/src/web/SearchOverlay.tsx`：展示「原形」标签，未显式选中候选项直接回车时通过 `webLookupQueryOptions` 确定性判断是否保留原词查询，以合并展示原词与全部原形释义。
- **测试**：
  - `tests/main/web-server.test.cjs`：新增 Web App Hunspell 集成测试（搜索标注、精确优先排序、聚合多词头分隔、仅原形命中及动态规则更新）与 `WebServerManager` 中转协议及错误回退测试。

### 2. 修复 Web 搜索输入时「相近拼写」闪烁

- **根因**：`src/renderer/src/web/SearchOverlay.tsx` 此前通过 `!candidates[0]!.word.toLowerCase().startsWith(normalizedQuery.toLowerCase())` 猜测模糊匹配。一方面在 60ms 防抖窗口内 `normalizedQuery` 已更新而 `candidates` 仍属于上一个较短查询词，导致每次按键都误判并闪现「相近拼写」（高亮匹配与空态同样因状态错位闪烁）；另一方面 `loose`、变音符号归一化、通配符等合法命中也未必以输入串开头。
- **改动**：
  - `src/main/web-server-app.ts`：`/api/search` 增加 `activeIndexes.length === 0` 早退，并在 `match.matchKind === 'fuzzy'` 时透出可选字段 `isFuzzy: true`。
  - `src/renderer/src/web/api.ts`：`WebSearchCandidate` 增加可选字段 `isFuzzy?: boolean`。
  - `src/renderer/src/web/SearchOverlay.tsx`：拆分 `isDebouncing` / `isPending` 状态，`isFreshResults` 严格校验查询词一致且非 pending，`isFuzzyFallback` 直接读取服务端 `Boolean(candidates[0]!.isFuzzy)`（避免将原形或合法归一化候选误标为「相近拼写」），空态判断改为 `!isPending && candidates.length === 0`，高亮匹配改用当前响应对应的 `displayedQuery`。
  - `tests/main/web-server.test.cjs`：`DidxIndex` mock 支持 `fuzzy(query)`，补充普通/原形候选不含 `isFuzzy`、模糊回退包含 `isFuzzy: true`、原形命中跳过模糊回退的断言。

### 3. Web 端接入 TanStack Query

- `src/renderer/src/web/main.tsx`：挂载 `QueryClientProvider`（关闭默认重试与窗口聚焦重拉，`networkMode: 'always'`）。
- `src/renderer/src/web/queries.ts`（新增）：集中定义 `webQueryKeys`、`useWebAuthStatus`、`useWebLogin`、`useWebInfo`、`webSearchQueryOptions`、`useWebSearch`、`webLookupQueryOptions`、`useWebLookup`。
  - `useWebSearch` 与 `useWebLookup` 在非空查询切换时使用 `keepPreviousData`，清空输入时复位为 `undefined`，消除防抖和请求间隙的闪空。
  - `webLookupQueryOptions` 设置 `staleTime: 1000`，让 `SearchOverlay` 回车预查结果直接复用到 `WebDictionaryApp`。
- `src/renderer/src/web/AuthGate.tsx`：改用 `useWebLogin` mutation 管理提交与错误状态。
- `src/renderer/src/web/SearchOverlay.tsx`：
  - 改用 `useWebSearch` 与 `queryClient.fetchQuery(webLookupQueryOptions(...))`，清空输入时同步重置 `debouncedQuery`；删除 `candidates[0].word.toLowerCase() === normalizedQuery.toLowerCase()` 字符串猜测，未显式选中候选项时统一通过 `webLookupQueryOptions` 确定性判断。
  - 新增 `submissionVersionRef` / `mountedRef` 修复异步回车提交竞态（输入变化、关闭或卸载后丢弃过期结果）。
  - 将候选高亮索引改为绑定 `selectionKey`（消除 `useEffect` 同步 `setState`）。
- `src/renderer/src/web/WebDictionaryApp.tsx`：
  - 改用 `useWebAuthStatus`、`useWebInfo`、`useWebLookup`，并集中通过 `queryClient.getQueryCache().subscribe(...)` 处理 `UnauthorizedError`（清理受保护缓存）和查词成功后的本地历史记录（缓存命中在 `openTerm` 中补记）。
  - 配合 `keepPreviousData`，使用 `displayedTerm` / `displayedRequestKey` 稳定 `iframeKey`、布局上报和目录高亮，切换词条期间保持旧内容不闪烁。
- `tests/main/web-queries.test.cjs`（新增）：覆盖 `useWebSearch` 的 `keepPreviousData` 切换与清空、`webLookupQueryOptions` 的命中/未命中与 `staleTime` 缓存复用、`useWebLogin` mutation。

### 4. 修复 Web 目录切换词典时无法精确滚动到顶部

- **根因**：
  1. **Drawer 滚动锁异步解锁竞态**：点击目录项同时关闭 `modal` Drawer 并触发滚动，Base UI 的 `useScrollLock` 通过 `setTimeout(unlock, 0)` 异步解锁；解锁前 `window.scrollTo` 可能被 `overflow-y: hidden` 忽略/打断，或因 `body` 锁定导致 `window.scrollY` 失真并在解锁时被还原，默认 `finalFocus` 还原焦点也可能干扰滚动。
  2. **`iframe` 高度异步提交**：`resources/web-entry.js` 同帧先发 `layout` 再发 `scroll-target`，父页面仅调用 React `setIframeLayout`（异步提交），紧接着 `window.scrollTo` 时文档高度可能仍是旧值而被截断。
  3. **懒加载图片 / 词典 JS 引起的布局漂移**：跨词典向下滚动途中上方词典的图片解码或 JS 展开撑高卡片，导致目标词典 `top` 下移。
- **改动（纯事件/数据驱动，无时间与字符串启发式）**：
  - `src/renderer/src/web/DictionaryDirectoryDrawer.tsx`：改为 `modal={false}` + 独立遮罩层（消除 `useScrollLock` 冲突），保留 `finalFocus={(closeType) => closeType === 'keyboard'}`，并先调用 `onOpenChange(false)` 再触发 `onSelectDictionary`。
  - `resources/web-entry.js`：`scroll-target` 一并携带最新 `height`，并支持 `verify: true` 只测量实时坐标不重复展开折叠项。
  - `src/renderer/src/web/scroll-jump.ts`（新增）：提供 `computeIframeScrollTargetTop` 与无定时器的 `createDictionaryJumpController`，在 `smooth` 滚动后监听一次原生 `scrollend` 事件向 iframe 发起单次 `verify: true` 核对，若有偏差则 `instant` 对齐一次即结束（已在目标或触底时不挂监听）。
  - `src/renderer/src/web/WebDictionaryApp.tsx`：滚动前用 `applyIframeHeight` 同步更新 `iframe.style.height`；接入 `createDictionaryJumpController`（`layout` 不再抢滚）；保留用户主动滚动取消监听；活跃跳转期间暂缓 `updateActive` 覆盖高亮项。
  - `tests/main/web-scroll-jump.test.cjs`（新增）：无 fake clock 覆盖坐标计算、`scrollend` 单次核对与对齐不循环、目标/触底跳过监听、主动 `cancel()` 清理监听与忽略过期回复。

## 验证与剩余事项

- 合并前各子任务均已通过自动化检查：
  - 单元测试：`tests/main/web-server.test.cjs`、`tests/main/hunspell-lookup.test.cjs`、`tests/main/hunspell-engine.test.cjs`、`tests/main/web-queries.test.cjs`、`tests/main/web-scroll-jump.test.cjs` 全部通过。
  - 静态检查：`npm run typecheck`（`typecheck:node` + `typecheck:web`）及改动文件的 `npx eslint` 均 0 error / 0 warning。
- 未验证项：
  - 未执行 `electron-vite build` 及真实 Electron + 真实 Hunspell/MDX 端到端联调。
  - 未在真实浏览器中实测搜索输入、弱网缓存切换及多词典（含懒加载图片与复杂词典 JS）目录滚动交互。
