# 修复 Windows 翻译并替换与提示窗滚动条

- 状态：completed
- 创建日期：2026-12-12

## 目标与范围

- 需求：定位并修复 Windows「翻译并替换」在发送粘贴前误报 `clipboard-changed` 的问题，并消除空选区等状态提示窗的滚动条。
- 涉及范围：Windows 原生剪贴板事务、`tests/native/accessibility/windows/` 回归测试、Windows 预构建产物及共用提示页 `src/renderer/screenshot-progress.html`；保留现有多格式备份策略和通用粘贴行为，不调整 macOS 原生替换逻辑、选区验证或写回结果协议。
- 验收标准：实际 Win32 API 验证根因；自身关闭剪贴板及 owner 生命周期不再导致租约失效；外部复制（包括相同文本）仍被识别并保留；未变化时正确恢复备份；原生构建和相关主进程测试通过。

## 步骤与进度

- [x] 核对当前实现、两份 review、历史提交及执行计划规则。
- [x] 建立 Win32 回归测试并实测关闭剪贴板、销毁 owner 对序列号的影响。
- [x] 修正 owner 生命周期和关闭后的租约建立，保留发送前和恢复前守卫。
- [x] 运行原生和主进程回归测试、构建 Windows 产物并检查最终差异。
- [x] 限制共用提示页的容器高度、统一行高并关闭根文档滚动，完成相关流程回归及构建检查。
- [x] 记录结果和未验证项，满足本次剪贴板修复的验收条件后归档计划并添加变更历史。

## 关键决策

- 先复现根因，再修改；不忽略序列号变化、不硬编码序列号增量、不用额外延时绕过。
- 当前工作区已有 Windows accessibility 预构建产物及类型声明等改动，保留用户已有改动；重新构建前保留原预构建产物副本。
- 原拟用独立 window station 隔离测试，但当前账号无创建/访问权限；改用显式运行且默认忽略的桌面剪贴板测试。用户已先保存需要保留的内容并复制测试文本；测试备份/恢复可读取格式，不记录正文。因应用给普通文本附带不可序列化的 OLE 元数据，不承诺复原该内部元数据。
- 已实测根因：写入 `CF_UNICODETEXT` 后序列号为 2098，`CloseClipboard` 后变为 2101，销毁 owner 后仍为 2101；旧代码记录关闭前序列号，返回的租约 2105 与实际 2108 不一致。关闭时系统补充格式导致自身租约过期，owner 销毁不是本机这次序号变化的来源。
- 剪贴板锁借用 owner；事务持有 owner、备份和唯一标记。首次关闭后重新打开，在锁内核对 owner、标记与译文，再记录稳定序号；作用域结束统一按租约恢复。建立租约失败时只恢复仍属于本事务的内容。
- 提示页原先允许文档滚动，容器只有最小高度，字体默认行高可能撑高固定尺寸窗口。改用固定容器高度、18px 行高和根元素 `overflow: hidden`；两项修复统一记录在同一份变更历史中。

## 验证

- `cargo test --manifest-path native/accessibility/windows/Cargo.toml --lib --offline clipboard_transaction_regression -- --ignored --test-threads=1 --nocapture`：修复前失败，修复后通过。实测覆盖关闭时的序列号变化、稳定租约、owner 存活、正常/提前退出恢复、注册格式恢复、不同/相同文本新复制、重建租约前的外部接管、标记丢失/文本变更、重新打开失败后的清理和空剪贴板恢复。测试默认忽略，需先复制可丢弃的测试文字并显式运行；在沙箱内无法读取桌面文字，实际测试在沙箱外执行。
- `cargo test --manifest-path native/accessibility/windows/Cargo.toml --lib --offline`：6 项常规测试通过，1 项桌面剪贴板测试按默认设置忽略（已另行显式运行通过）。
- `cargo check --manifest-path native/accessibility/windows/Cargo.toml --offline`：通过。
- `node --test tests/main/replace-editable-selection.test.cjs tests/main/translation-language.test.cjs`：11/11 通过。
- `npm run typecheck`、`npx electron-vite build`：通过。
- `node native/accessibility/build.mjs --target x86_64-pc-windows-msvc`：通过并更新 `native/accessibility/prebuilds/win32-x64/accessibility.node`。沙箱阻止 NAPI CLI 硬链接，转为沙箱外构建；运行中的 Dictol 一度锁定产物，用户退出后写入成功。未修改第三方库。
- Node 加载新预构建产物：通过，确认新租约标记字符串及原有关键导出存在。构建前后的 `windows/index.d.ts` SHA-256 相同，用户已有声明改动保留。
- 新增测试文件 `rustfmt --edition 2024 --check tests/native/accessibility/windows/editable-clipboard.rs`、`git diff --check`：通过。业务文件存在既有 rustfmt 差异，本次只整理新增代码格式，未做整文件格式化。
- 提示窗样式调整后，`node --test tests/main/replace-editable-selection.test.cjs tests/main/screenshot-ocr.test.cjs tests/main/clipboard-translation.test.cjs`：28/28 通过；`npx electron-vite build` 及 HTML/文档 Prettier 检查通过。浏览器预览不允许打开本地文件，修复后的提示窗外观未做实机截图验证。
- 用户实机验收：Windows 替换和 Undo 均通过；未逐项确认 Chrome / VS Code / Office 等所有应用的覆盖情况。本次没有改变已有的宽容剪贴板备份策略、280ms 消费窗口或 `SendInput` 焦点竞态边界，也没有补回选区端点及写后内容验证。
