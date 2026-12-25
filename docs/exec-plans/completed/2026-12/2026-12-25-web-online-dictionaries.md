# Web 服务支持在线词典链接

- 状态：completed
- 创建日期：2026-12-25

## 目标与范围

- 需求：让 Dictol Web 词典服务支持已配置的在线词典链接，兼顾移动端（避免与 iOS Safari 底部控件冲突）与桌面浏览器体验，并为下一步在顶栏增加 AI 会话入口预留自然扩展位。
- 涉及范围：
  - Web 服务后端：`src/main/web-server-app.ts`
  - Web 前端：`src/renderer/src/web/api.ts`、`src/renderer/src/web/queries.ts`、`src/renderer/src/web/OnlineDictionaryDrawer.tsx`、`src/renderer/src/web/WebDictionaryApp.tsx`
  - 共享模板工具：`src/shared/online-dictionary-template.ts`（复用）
  - 测试：`tests/main/web-server.test.cjs`、`tests/main/web-queries.test.cjs`
- 验收标准：
  1. `GET /api/online-dictionaries` 受 `/api/*` 鉴权保护，从只读 SQLite 按 `sort_order, id` 实时读取在线词典列表（桌面端增删/排序后免重启生效），原样返回已保存的 URL 模板，由前端检查最终链接的 HTTP(S) 协议。
  2. Web 阅读态顶栏采用方案 H1（单行搜索框右侧展示 `[🌐]` 图标按钮，底部保持仅在命中 `>= 2` 本本地词典时显示原「目录」胶囊）；无在线词典配置时隐藏该按钮。
  3. 无论配置 1 个还是多个在线词典，点击顶栏 `[🌐]` 统一打开底部抽屉（与「词典目录」同款 `swipeDirection="down"` 样式，互斥开关）；每条链接使用原生 `<a target="_blank" rel="noopener noreferrer">`，favicon 携带 `referrerPolicy="no-referrer"` 与 `loading="lazy"` 并在失败时回退图标。
  4. 模板填充使用当前查询词 `activeTerm`，复用 `fillDictionaryUrlTemplate`，并覆盖多本命中、仅 1 本命中、加载中/错误及未命中（`not-found` 页第一步仅保留顶栏入口，不额外内联卡片）等全部场景。
  5. `npm run typecheck`、ESLint、相关单元测试与 `npx electron-vite build` 全部通过。

## 步骤与进度

- [x] 建档执行计划
- [x] 在 `src/main/web-server-app.ts` 新增只读接口 `GET /api/online-dictionaries`
- [x] 实现 Web 端 API / TanStack Query、顶栏入口与 `OnlineDictionaryDrawer`
- [x] 扩展 `tests/main/web-server.test.cjs` 与 `tests/main/web-queries.test.cjs` 并执行全量验证
- [x] 归档计划并记录变更历史

## 关键决策

- 采用方案 H1（顶栏单行右侧图标 + 底部抽屉）：iOS Safari 底部存在系统控件，不新增常驻底部按钮可避免双层底栏冲突，同时顶栏单行右侧天然可容纳下一步的 AI 会话入口。
- 仅 1 个在线词典时同样弹出底部抽屉以保证交互一致性；0 个在线词典时不展示入口。
- 直接同步桌面端已配置的在线词典，不额外增加桌面 Web 服务配置项；通过只读 WAL SQLite 与前端 `refetchOnWindowFocus: true` 实现免重启实时生效。
- 未命中（`not-found`）页第一步不额外内联展示在线词典卡片，统一通过顶栏入口打开抽屉。

## 验证

- `node --test tests/main/web-server.test.cjs tests/main/web-queries.test.cjs tests/main/online-dictionary-template.test.cjs`：16/16 通过。
- `npm run typecheck`（`typecheck:node` + `typecheck:web`）：通过，0 错误。
- `npx eslint src/main/web-server-app.ts src/renderer/src/web/api.ts src/renderer/src/web/queries.ts src/renderer/src/web/OnlineDictionaryDrawer.tsx src/renderer/src/web/WebDictionaryApp.tsx tests/main/web-server.test.cjs tests/main/web-queries.test.cjs`：通过，0 错误 0 警告。
- `npx electron-vite build`：构建成功，产出 `out/main/web-server-worker.js` 与 `out/renderer/web.html`。
- 未验证项：尚未在真实 iOS Safari / Android Chrome 及桌面浏览器实机联调抽屉滑动手势与外部站点 favicon 加载。
