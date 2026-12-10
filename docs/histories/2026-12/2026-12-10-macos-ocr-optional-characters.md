# macOS OCR 按需计算字符级文本框

- 完成日期：2026-12-10

## 结果与改动

- 在 `native/ocr/macos/src/ocr.h`、`native/ocr/macos/src/ocr.m` 与 `native/ocr/macos/src/addon.mm` 中为 `recognizeMacPng`、`captureAndRecognizeMacText` 和 `MacOcrImage.recognize` 增加可选布尔参数 `includeCharacters`（默认 `false`，非布尔值在 Node-API 输入边界直接抛出 `TypeError`），仅在开启时逐组合字符调用 Vision `boundingBoxForRange:` 并输出 `characters`。
- 更新 `native/ocr/index.js`、`native/ocr/index.d.ts` 与 `src/main/ocr/ocr-screen-capture.ts`：仅 macOS 悬停取词（普通查词与 AI 语境查词）传入 `includeCharacters = true`；静默 OCR、截图翻译与剪贴板图片翻译保持默认 `false`，不再承担无用的逐字取框和庞大 JSON 序列化/反序列化开销。
- 重新编译 `native/ocr/prebuilds/darwin-arm64/ocr.node` 与 `native/ocr/prebuilds/darwin-x64/ocr.node`，并更新 `docs/macos-ocr.md`、`native/ocr/README.md` 与 `tests/native/ocr/` 下的相关测试及诊断程序。

## 验证与剩余事项

- 已通过 `node native/ocr/build.mjs --target aarch64-apple-darwin`、`node native/ocr/build.mjs --target x86_64-apple-darwin`、`npm run typecheck`、`npx eslint src/main/ocr/ocr-screen-capture.ts`、`npx prettier --check`、主进程 OCR 单元测试（37 项通过）以及 `tests/native/ocr/` 原生与包装层测试（含 `macos-native.test.cjs` 真实 Vision 识别验证默认省略 `characters` 与显式开启返回 `characters`）。
- 剩余事项：`darwin-x64` 仅验证了交叉编译与符号导出，未在 Intel 机器实机运行；macOS Vision 脱离 `libuv` 线程池/主进程隔离以及 `TextRecognition.CRImageReaderError` 错误 1 的恢复策略按约定暂未在本次改动中处理。
