# 显式划词查词时读取上下文

- 完成日期：2026-12-10

## 结果与改动

- [划词工具栏控制器](../../../src/main/controller/selection-toolbar.ts)原先在收到划词事件时预读上下文。现在自动划词只显示工具栏，按钮和划词查词快捷键共用读取入口，等待读取完成或超时后再显示解释弹窗。缺少上下文时仍展示普通词典结果。
- [Windows 工具栏](../../../src/main/window-manager.ts)和 [macOS 原生工具栏](../../../native/macos/src/selection_panel.m)调整了焦点配置，使鼠标点击可以保留来源应用的选区。已重建 macOS 两个架构的预构建产物。悬停查词继续按快捷键获取光标下文字和上下文。
- macOS 工具栏无需面板内键盘操作，原生 `NSPanel` 的 `canBecomeKeyWindow` 返回 `NO`，创建时校验该策略。移除 [Electron 包装层](../../../src/main/native-selection-panel.ts)中没有调用者的 `focus()`、[原生桥接](../../../native/macos/src/addon.mm)的 `focus` 参数与焦点事件。
- 工具栏显示期间取消全局按键监听，任意键按下时工具栏继续显示。显式查词等待上下文期间单独监听按键，用于取消当前请求。鼠标点外、滚轮和闲置计时继续管理工具栏的收起。

## 验证与剩余事项

- `node --test tests/main/{popup-context-lookup,selection-toolbar-lifecycle,selection-lookup,ocr-routing,hover-word-anchor}.test.cjs` 共 49 项通过。`npm run typecheck`、改动代码的 ESLint 和 Prettier 检查、`git diff --check` 通过。
- `npm --prefix native/macos run build` 和 `npm --prefix native/macos run build -- --target x86_64-apple-darwin` 通过。`./node_modules/.bin/electron tests/native/macos/panel.cjs` 在桌面环境通过。
- [AppKit 测试](../../../tests/native/macos/panel-collection-behavior.m)按文件头命令编译，通过 `inherited` 和 `local` 两种运行模式，覆盖面板显示时无键盘焦点及菜单定位。
- 更新[工具栏回归](../../../tests/main/selection-toolbar-lifecycle.test.cjs)，在 macOS 和 Windows 模拟全局按键，确认显示期间工具栏保持可见，等待上下文期间仍可取消查词。49 项相关 Node 用例、类型、ESLint 和 Prettier 复查通过。
- macOS 和 Windows 第三方应用中的真实选区焦点、上下文命中与端到端耗时尚待验证。[现有执行计划](../../exec-plans/active/2026-11-30-popup-context-lookup.md)
