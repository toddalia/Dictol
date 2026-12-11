# 修复 macOS 冷启动时双按复制未生效

- 启动时应用已读取双按复制开关。macOS 原生键盘监听在独立线程初始化，首次启用采样时可能过早读到“未就绪”，导致本次启动没有注册双按监听。
- [selection-hook 原生补丁](../../../native/selection-hook/copy-sampling.patch)在启用采样时等待已有的初始化完成信号，再检查键盘监听是否可用。已重建并安装 macOS arm64 和 x64 预构建模块。
- 在有输入监控权限的 macOS arm64 桌面会话运行 `node --test tests/native/macos/selection-hook-startup.cjs`，旧版冷启动失败，修复后首次启用成功。双按复制、选区查词及工具栏的 28 项主进程测试通过。
- x64 已交叉编译并核对产物架构。尚未在 Intel Mac 或第三方应用中实测完整双按手势。
