# 精简 Windows 安装包

- 完成日期：2026-12-12

## 结果与改动

- Windows 仅保留 `en-US`、`en-GB`、`zh-CN`、`zh-TW` 四个 Electron 语言包。打包规则排除 ExcelJS 浏览器构建和 MDict 原生构建留下的 `.node.*.tmp`。
- 0.4.5 x64 安装包从 137,177,336 字节减至 126,793,800 字节，缩小 7.57%。

## 验证与剩余事项

- `npm run build:win -- --publish never` 成功。检查解包目录及 ASAR，确认语言包、ExcelJS Node 入口、MDict 原生模块和排除规则的产物结果。
- 安装包带时间戳签名，本机不信任签名证书链的根证书。未实际安装或操作界面导出。
