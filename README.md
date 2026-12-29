# FreeSeek 畅聊：开源 DeepSeek 聊天客户端，旧对话接着聊，小说变成有声剧

[English](README.en.md) · [其他语言 · Languages](docs/README.md#languages) · [产品介绍](https://wikg1018.github.io/FreeSeekApp/about/) · [图文教程](https://wikg1018.github.io/FreeSeekApp/about/#guides)

用 DeepSeek 官方 App 写长篇故事，聊到一半却遇到使用限额？把旧聊天导入 FreeSeek，配置自己的 API Key 就能接着写，不用从头交代人物和伏笔。还能用小米 MiMo 或 Gemini 为旁白和人物分别配音。角色、记忆和 Agent 设置可以保留。支持安卓、Windows 和网页，聊天记录默认保存在本机。

**[下载安卓 APK][android-download]　·　[下载 Windows x64][windows-download]　·　[在线体验](https://wikg1018.github.io/FreeSeekApp/)**

软件本身免费开源。导入和查看旧聊天无需密钥。模型调用由所选服务商直接计费。[小米 MiMo V2.5 语音合成目前限时免费](https://mimo.mi.com/docs/zh-CN/news/latest/v2.5-tts-release)，实际规则以[小米官方价格页](https://mimo.mi.com/docs/zh-CN/price/pay-as-you-go)为准。

## 你可以这样用

- **续写同一个故事。** 从 DeepSeek 或 FreeSeek 导入 ZIP，搜一句对白就能回到原文。想试另一个结局，可以开分支，原稿还在。
- **让角色开口说话。** 给旁白和不同人物选音色，设好昵称和别名，边写边听。还可以保存常用人设，按需开启自动记忆。
- **换台设备接着聊。** 在安卓和 Windows 之间用自己的 WebDAV 网盘同步，也可以同一网络直接互传。两种方式默认关闭。
- **查资料、做文件。** 联网搜索网页和图片，回看来源。让手机 Agent 按计划生成网页、文档或表格，在「成果」里预览后保存。

也可以接入兼容 OpenAI 接口的模型服务，按需切换模型和思考强度。网页版支持 [13 种界面语言](docs/guides/user-guide.md#切换界面语言)，可跟随系统或单独选择。Android 和 Windows 的 v3.5.6 安装包仍提供简体中文和英文。[查看各端支持的功能](docs/README.md)

## 使用截图

<a href="docs/screenshots/current/android-history-search.png"><img src="docs/screenshots/current/android-history-search.png" width="30%" alt="搜索旧对话并定位到原文"></a>
<a href="docs/screenshots/current/android-role-voices.png"><img src="docs/screenshots/current/android-role-voices.png" width="30%" alt="为小说人物设置独立音色"></a>
<a href="docs/screenshots/current/android-agent-results.png"><img src="docs/screenshots/current/android-agent-results.png" width="30%" alt="预览手机 Agent 为读书会生成的文件"></a>

[Windows 聊天](docs/screenshots/current/windows-chat.png) · [找图](docs/screenshots/current/android-image-search.png) · [主题](docs/screenshots/current/android-appearance.png) · [更多演示](https://wikg1018.github.io/FreeSeekApp/about/#demo)

## 图文教程

1. [DeepSeek 提示使用限额怎么办？如何导入旧聊天继续聊](https://wikg1018.github.io/FreeSeekApp/guides/import-deepseek/)
2. [DeepSeek 小说如何自动配音？用小米 MiMo TTS 朗读角色对白](https://wikg1018.github.io/FreeSeekApp/guides/mimo-tts/)
3. [Android 和 Windows 如何同步 AI 聊天记录](https://wikg1018.github.io/FreeSeekApp/guides/sync-android-windows/)
4. [如何用 DeepSeek API Key 配置第三方 AI 客户端](https://wikg1018.github.io/FreeSeekApp/guides/deepseek-api-key/)
5. [如何用 FreeSeek 手机 Agent 完成任务](https://wikg1018.github.io/FreeSeekApp/guides/mobile-agent/)

## 获取与安装

[最新安装包与校验文件](https://github.com/WikG1018/FreeSeekApp/releases/latest) · [安装、校验与更新说明](docs/guides/user-guide.md#安装与更新)

安卓 7.0 及以上可安装 APK。Windows x64 安装包未做数字签名，系统可能显示「未知发布者」。网页版需要模型服务允许浏览器访问。iPhone 和 iPad 可用 Safari [添加到主屏幕](docs/guides/iphone-web-app.md)。

已有用户可覆盖升级。换设备、卸载或清除数据前，请先在「设置 → 数据管理」[导出聊天备份](docs/guides/user-guide.md#备份导入与恢复)。

## 文档与反馈

[繁體中文](docs/locales/zh-TW/README.md) · [日本語](docs/locales/ja/README.md) · [한국어](docs/locales/ko/README.md) · [Español](docs/locales/es/README.md) · [Русский](docs/locales/ru/README.md) · [Português (Brasil)](docs/locales/pt-BR/README.md) · [Français](docs/locales/fr/README.md) · [Deutsch](docs/locales/de/README.md) · [Bahasa Indonesia](docs/locales/id/README.md) · [Tiếng Việt](docs/locales/vi/README.md) · [العربية](docs/locales/ar/README.md)

- [使用指南](docs/guides/user-guide.md)涵盖安装、聊天、语音、备份、同步和常见问题。开启联网、语音或手机协助前，可先看[哪些数据会发给其他服务](docs/guides/user-guide.md#数据去向)。
- [文档目录与各端功能对照](docs/README.md)列出安卓、Windows 和网页版的区别。[开发与构建](docs/guides/development.md)包含各端构建、测试和升级验收步骤。
- [版本记录](CHANGELOG.md)记录各版改动。应用内也可从「关于 FreeSeek」查看当前版本说明。
- [报告问题](https://github.com/WikG1018/FreeSeekApp/issues/new)时，请说明平台、版本和复现步骤。诊断包可以在「设置 → 关于 FreeSeek」保存或分享。发布前请检查其中的信息。

## 开源许可

FreeSeek 是基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) 开发的独立客户端，使用 [MIT 许可](LICENSE)。第三方组件与 MiSans 字体分别见[第三方声明](THIRD_PARTY_NOTICES.md)和[字体许可](docs/fonts/MiSans-License.pdf)。

[android-download]: https://github.com/WikG1018/FreeSeekApp/releases/download/v3.5.6/freeseek-v3.5.6-release.apk
[windows-download]: https://github.com/WikG1018/FreeSeekApp/releases/download/v3.5.6/freeseek-v3.5.6-windows-x64-setup.exe
