# selection-hook 剪贴板采样

Dictol 锁定 `selection-hook` 2.1.2。`copy-sampling.patch` 为现有只读键盘 hook 增加可开关的事件采样。采样包括按键时间、前台应用或窗口标识和剪贴板版本。样本随原有键盘事件送入主进程。普通复制继续由前台应用处理。

`install.mjs` 在 npm 安装后应用 JS 补丁并安装三个目标平台的预构建模块。使用 `npm ci --ignore-scripts` 时，可以手动运行 `node native/selection-hook/install.mjs`。

更新原生补丁后，在 macOS 上分别执行 `node native/selection-hook/build.mjs arm64` 和 `node native/selection-hook/build.mjs x64`，在安装了 Node.js 原生模块构建工具的 Windows 上执行 `node native/selection-hook/build.mjs x64`。重建后运行安装脚本。升级上游版本时同步更新补丁、安装脚本中的版本校验和三个预构建模块。
