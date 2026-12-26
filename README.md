<p align="center">
  <img src="build/icon.png" width="128" alt="Dictol 应用图标" />
</p>

<h1 align="center">Dictol</h1>

一款基于 Electron 的桌面词典应用。Dictol 将本地 MDX/MDD 词典、在线词典和可选的 AI 服务放进同一个查词工作区，并提供跨应用划词、文本翻译、生词本等功能。

> Dictol 不随安装包分发本地词典。AI 功能同样是可选的，需要用户自行配置 OpenAI-compatible 服务。

## 功能特性

- **本地词典**：导入 MDX/MDD 词典，支持扫描目录批量导入、自定义样式，单词典和聚合两种视图。
- **在线词典**：配置在线词典并在侧边栏中浏览，支持多标签。
- **AI 查词**：在词条侧栏或划词浮窗中获取 AI 解释。
- **翻译**：通过可配置服务进行文本翻译和截图翻译，支持MacOS系统翻译、火山翻译、百度翻译、google、bing及LLM作为翻译引擎。
- **跨应用取词**：划词工具栏、快捷键取词和悬停查词；支持 AI 解释与朗读。
- **语境查词**：悬停英文单词，结合所在句子由 AI 解释词义和句意，并可保存为摘抄。
- **生词本**：创建多个词本，支持搜索、批量管理、导入和 Excel 导出。
- **摘抄与笔记**：保存词典例句和笔记，支持全文搜索

## 应用截图

<table>
  <tr>
    <th align="center">主界面查词</th>
    <th align="center">多词典聚合视图</th>
    <th align="center">在线词典</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/main-window.png" width="260" alt="Dictol 主窗口中的词典查词界面" /></td>
    <td align="center"><img src="docs/screenshots/aggregate-layout.png" width="260" alt="多个词典结果聚合显示" /></td>
    <td align="center"><img src="docs/screenshots/online-dictionary.png" width="260" alt="在本地词典右侧浏览在线词典" /></td>
  </tr>
  <tr>
    <th align="center">多栏词条布局</th>
    <th align="center">词典分组管理</th>
    <th align="center">扫描导入词典</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/multiple-column-layout.png" width="260" alt="同时并排查看多个词典的词条内容" /></td>
    <td align="center"><img src="docs/screenshots/dictionary-group.png" width="260" alt="编辑词典分组成员" /></td>
    <td align="center"><img src="docs/screenshots/scan-import.png" width="260" alt="扫描文件夹并批量导入词典" /></td>
  </tr>
  <tr>
    <th align="center">AI 查词与对话</th>
    <th align="center">AI 解释中文词条</th>
    <th align="center">文本翻译</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/ai-chat.png" width="260" alt="在词典侧栏中查看 AI 解释并继续提问" /></td>
    <td align="center"><img src="docs/screenshots/ai-with-chinese.png" width="260" alt="使用 AI 解释中文词条" /></td>
    <td align="center"><img src="docs/screenshots/translation.png" width="260" alt="Dictol 文本翻译工作区" /></td>
  </tr>
  <tr>
    <th align="center">语境查词</th>
    <th align="center">截图翻译</th>
    <th align="center">划词工具栏</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/context-aware-lookup.png" width="260" alt="结合上下文进行语境查词" /></td>
    <td align="center"><img src="docs/screenshots/capture-translation.gif" width="260" alt="框选屏幕区域并翻译识别出的文字" /></td>
    <td align="center"><img src="docs/screenshots/selection-toolbar-with-ai.gif" width="260" alt="跨应用划词工具栏演示" /></td>
  </tr>
  <tr>
    <th align="center">划词翻译</th>
    <th align="center">摘抄与笔记</th>
    <th align="center">自定义词典样式</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/selection-translation.png" width="260" alt="选中文本后进行划词翻译" /></td>
    <td align="center"><img src="docs/screenshots/notes.png" width="260" alt="在词条侧栏记录笔记和摘抄" /></td>
    <td align="center"><img src="docs/screenshots/custom-css-editor.png" width="260" alt="编辑词典自定义 CSS" /></td>
  </tr>
  <tr>
    <th align="center">Web 词典服务</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/dict-web-service.png" width="260" alt="通过局域网 Web 服务共享词典" /></td>
  </tr>
</table>

## 开源协议与商标声明

- **代码协议**：本项目采用 **GNU Affero General Public License v3.0（`AGPL-3.0-only`）** 开源，完整条款见 [LICENSE](LICENSE)。你可以自由修改与再分发，但对外分发或修改后对外提供网络服务时，必须依照 AGPL-3.0 公开完整对应源代码。
- **品牌与更名要求**：依据 AGPL-3.0 第 7(c)、7(e) 条，协议不授予 `Dictol` 名称、图标及相关品牌标识的使用权。任何公开分发的修改版或第三方构建版**必须更换名称与图标**并标明来源，详见 [TRADEMARK.md](TRADEMARK.md)。
