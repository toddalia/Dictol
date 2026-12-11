# 自有原生双按复制监听并移除 selection-hook 补丁

- 状态：active（实现已完成，保留验收待办）
- 创建日期：2026-12-11

## 目标与范围

- 需求：移除对第三方库 `selection-hook` 的补丁、预构建覆盖及安装脚本，改为在项目自有原生模块 `@dictol/accessibility-native` 中直接实现 macOS / Windows 300 ms 双按 `Cmd/Ctrl+C` 手势监听与剪贴板版本读取。
- 涉及范围：
  - `native/accessibility` 的双平台实现、导出契约和三端预构建。
  - 删除 `native/selection-hook/`，恢复依赖声明、安装流程及无补丁上游依赖。
  - `DoubleCopyLookupAction`、`SelectionHookService`、`AppRuntime` 解耦。
  - `tests/native/accessibility/`、`tests/native/macos/`、`tests/main/` 中的相关回归。
- 原定验收标准：
  1. `native/selection-hook/` 完全移除，标准 `postinstall`，依赖恢复 `^2.1.2`。
  2. 三端导出 `startDoubleCopyMonitor`、`stopDoubleCopyMonitor`、`getCopyState`；同步等待钩子就绪，普通键盘事件不进入 JS。
  3. 双按复制与划词监听生命周期独立，保留词典匹配、翻译、上下文补全和暂停捕获。
  4. 三端预构建、原生及主进程单测、类型检查、ESLint 与 `npm run build` 通过。

## 步骤与进度

- [x] 建立执行计划文档。
- [x] 接续 macOS 原生实现、双架构产物，补充状态机及启停回归。
- [x] 完成 Windows 原生键盘钩子、就绪同步、退出清理和 `win32-x64` 预构建。
- [x] 切换主进程接口，移除 `SelectionHookService` 的旧键盘与采样接口。
- [x] 删除旧补丁、安装脚本、三端覆盖产物和旧启动测试；恢复上游依赖。
- [x] 完成本次相关自动化验证并记录变更历史。
- [ ] 完成剩余验收后归档：仓库全量 ESLint / 主进程回归目前有既有失败，另待 Windows 桌面实测。

## 关键决策

- 采用方案 1，监听器放入 `@dictol/accessibility-native`。此前由鼠标划词库承担全局键盘采样，造成生命周期耦合、异步启动竞态和每次按键跨 N-API 的额外开销；手势识别移入自有原生线程解决这些问题。
- macOS 使用独立只读 CGEventTap 与信号量就绪同步；Windows 仅使用 `WH_KEYBOARD_LL`、独立消息线程和 channel 就绪同步，不注册鼠标钩子。
- 第二次 C 抬起时只派发第一按的 `{ source, sequence }` 基线；主进程继续在 150 ms 内检查剪贴板版本和来源，再按原流程处理纯文本。
- Windows 停止时发送 `WM_QUIT`、join 线程并卸载钩子；注册 N-API 环境清理，避免退出遗留线程。
- 快捷键捕获暂停时停止原生监听，恢复时启动新会话；使用会话版本拒绝旧线程已排队的回调，避免跨暂停窗口误触。
- “普通按键不进入 JS”限定为自有双按复制监听器；仅开启此功能时不启动 `selection-hook`。选区功能启用后的上游原版 `selection-hook` 仍会转发自身键盘事件，未通过补丁改变。
- 依赖恢复采用 npm 缓存中的上游 2.1.2 原包完整替换安装目录，同时清除原先 `build/Release` 遗留产物，避免标准 loader 优先加载本地旧构建。

## 验证

- `cargo check --manifest-path native/accessibility/windows/Cargo.toml --target x86_64-pc-windows-msvc --offline --locked`：通过，无 warning。
- `cargo xwin build --manifest-path native/accessibility/windows/Cargo.toml --target x86_64-pc-windows-msvc --release --offline --locked`：通过，DLL 已复制至 `prebuilds/win32-x64/accessibility.node`。
- `cargo test --manifest-path native/accessibility/windows/Cargo.toml --lib --offline --locked`：6/6 通过，其中新手势测试 3 项，测试源码位于 `tests/`。
- `clang -fobjc-arc -fblocks tests/native/accessibility/macos/double-copy.m -framework ApplicationServices -framework Foundation -framework AppKit -o /private/tmp/dictol-double-copy-macos-tests` 后在桌面会话运行：4 组通过，覆盖时间边界、长按、来源切换、修饰键、鼠标中断和合成事件过滤。
- `node --test tests/native/macos/double-copy-monitor-startup.cjs`：在沙箱外桌面会话 3/3 通过，包括十次连续启停、同步返回可用状态和环境退出清理。沙箱内无法访问前台应用与输入监听。
- `node --test tests/main/double-copy-lookup.test.cjs tests/main/double-copy-runtime.test.cjs tests/main/selection-toolbar-lifecycle.test.cjs tests/main/clipboard-translation.test.cjs tests/main/selection-lookup.test.cjs tests/main/popup-context-lookup.test.cjs`：61/61 通过。
- `npm run build`：通过，含 Node/Web 类型检查与 Electron 主进程、preload、renderer 构建。
- 本次涉及的 TS/JS 源文件、新增 JS 测试及原生入口脚本的定向 ESLint：通过。
- 三端二进制架构与新接口字符串检查通过；上游 JS 与三端预构建逐字节对比一致，恢复后的 `selection-hook` 可加载且不再暴露补丁 API。
- `git diff --check`：通过。

## 剩余验收与恢复位置

- 全量主进程测试共 188 项：沙箱内 171 通过、15 失败、2 TODO。其中两个 Electron 网络测试在沙箱外复跑通过；其余 13 项 `translation-position.test.cjs` 由于缺少 `translationService.resolveTargetLanguage` mock 失败，已在 `git archive HEAD` 的独立临时副本复现相同失败，未修改无关测试。
- `npm run lint` 扫描整个目录长时间不结束，已停止；改对仍存在的 git 跟踪 TS/JS 文件检查，报告 97 errors / 107 warnings，集中在本次未修改的 OCR、renderer 和既有测试等文件（另含生成声明的既有 unused-disable warning）。日志：`/private/tmp/dictol-native-double-copy-tracked-lint.log`。未扩大任务范围修复。
- Windows 仅完成交叉构建和主机侧 Rust 状态机测试；钩子安装、物理 Ctrl+C 传递、延迟剪贴板和权限窗口仍需 Windows 桌面实测。
- 下一步：在 Windows 桌面验证单次/长按不触发、300 ms 双按触发、相同文本重复复制、开关与暂停恢复；处理或另行确认全仓既有检查失败后归档本计划。
