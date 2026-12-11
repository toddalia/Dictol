# 原生双按复制监听与旧补丁移除

- 完成日期：2026-12-11（实现完成，保留验收待办）
- 关联计划：[活动执行计划](../../exec-plans/active/2026-12-11-native-double-copy-monitor.md)

## 结果与改动

- 采用方案 1：在 `native/accessibility` 内接续 macOS 双架构实现，完成 Windows 原生监听、环境退出清理和 x64 预构建；统一导出三个监听/剪贴板接口。
- 根因是双按复制依附第三方鼠标划词生命周期及异步启动，并将全局按键推送至 JS。现在手势识别在原生线程完成，仅完成双按时通知主进程，启动同步等待钩子就绪。
- `DoubleCopyLookupAction` 使用原生手势事件，保留新剪贴板校验、词典匹配与翻译、上下文补全；暂停捕获会停止监听并使旧回调失效。
- `AppRuntime` 独立管理双按复制；`SelectionHookService` 移除键盘和剪贴板补丁 API。
- 原生过滤仅针对新双按复制链路：仅开启此功能时不会启动 `selection-hook`；启用选区功能时，上游原版 `selection-hook` 仍会转发其自身的键盘事件，本次未改变该行为。
- 删除 `native/selection-hook/` 和旧启动测试；`package.json` / lockfile 恢复 `^2.1.2` 与标准安装流程。本地依赖用上游缓存原包完整恢复，清除旧本地构建优先加载风险。
- 新增双平台原生手势测试、macOS 启停测试和主进程生命周期测试，更新原生模块说明。

## 验证与剩余事项

- 通过：Windows `cargo check`、`cargo xwin build --release`、Rust 6 项单测、macOS 原生 4 组测试及 3 项启动/退出测试、61 项相关主进程回归、定向 ESLint、`npm run build` 和 `git diff --check`。
- 三端产物架构和新导出检查通过，上游依赖 JS 与三端预构建逐字节一致，恢复后的模块可加载。
- 全仓主进程测试中 13 个翻译位置测试在 HEAD 基线也失败（缺少翻译服务 mock）；另外两个 Electron 测试沙箱外通过。全仓跟踪源文件 ESLint 存在既有 97 errors / 107 warnings，未做无关修复。因此执行计划保留 active，待剩余验收后归档。
- Windows 尚无桌面实测，仅完成交叉编译与状态机测试；macOS x64 本轮只核对已有产物，实际启动测试在 arm64 桌面完成。
