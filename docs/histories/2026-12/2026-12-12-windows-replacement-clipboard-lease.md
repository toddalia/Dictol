# 修复 Windows 翻译并替换与提示窗滚动条

- 完成日期：2026-12-12
- 关联计划：[Windows 剪贴板租约修复](../../exec-plans/completed/2026-12/2026-12-12-windows-replacement-clipboard-lease.md)

## 结果与改动

- 根因：Windows 首次关闭仅写入 Unicode 文本的剪贴板时会补充其他格式并推进序列号。旧代码在关闭前记录租约，导致自身写入被误判为外部复制；Win32 实测序号从 2098 变为 2101，之后销毁 owner 未再改变序号。
- `native/accessibility/windows/src/editable_replacement.rs`：剪贴板访问锁借用 owner，由事务保留 owner 到恢复结束。写入译文及本次唯一标记后，先关闭再重新打开，在锁内核对 owner、标记和译文后记录稳定租约；发送前及恢复前继续检查序号。事务统一负责按租约恢复，建立租约失败也仅清理仍属于自身的临时内容。
- `tests/native/accessibility/windows/editable-clipboard.rs`：新增显式运行、默认忽略的真实 Win32 回归测试，覆盖租约、备份恢复、外部复制及异常清理；不输出剪贴板正文。
- `src/renderer/screenshot-progress.html`：提示容器原先只有最小高度、字体使用默认行高，根文档允许滚动，内容撑高时会在固定尺寸的窗口中出现系统滚动条。将根元素和提示容器约束在窗口内，采用与主进程高度计算一致的 18px 行高，并关闭根文档滚动；覆盖空选区及共用此页面的翻译/OCR 提示。
- 更新 `native/accessibility/prebuilds/win32-x64/accessibility.node`；保留原有类型声明及其他工作区改动。未修改 macOS 原生替换逻辑。

## 验证与剩余事项

- 通过：真实 Win32 桌面剪贴板回归、Rust 常规测试（6 项）、`cargo check`、主进程及语言路由测试（11 项）、`npm run typecheck`、`npx electron-vite build`、Windows 原生构建与新产物导出检查、`git diff --check`。
- 提示窗调整后，`node --test tests/main/replace-editable-selection.test.cjs tests/main/screenshot-ocr.test.cjs tests/main/clipboard-translation.test.cjs`：28/28 通过；`npx electron-vite build` 通过。HTML 与本记录的 Prettier 检查通过，新增 Rust 测试的 rustfmt 检查通过。
- 桌面测试执行前用户已保存所需内容并复制测试文字；测试后按序号恢复可读取格式。应用附带的不可序列化 OLE 内部格式不承诺完整恢复；普通测试命令不会自动运行桌面测试。
- 用户实机验收通过：Windows 真实应用中的替换和 Undo 均正常。本次保留现有的宽容备份、280ms 粘贴消费窗口及通用 `SendInput` 路径，其完整恢复、异步消费和焦点竞态边界仍存在；选区端点校验和写后确认属于另外的改进范围。
- 提示窗的流程回归不验证像素布局；当前环境的浏览器预览不允许打开本地文件，修复后的 Windows 提示窗外观待实机确认。
