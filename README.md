# FreeSeek 畅聊

[English](README.en.md) · [下载最新版](https://github.com/WikG1018/FreeSeekApp/releases/latest) · [打开网页版](https://wikg1018.github.io/FreeSeekApp/) · [使用指南](docs/guides/user-guide.md)

FreeSeek 是一个开源聊天客户端，支持 Android、Windows 和浏览器。用自己的 API Key 接入 DeepSeek 或其他模型服务。聊天和附件默认保存在本机。换设备时可以导入 ZIP，也可以用自己的网盘或局域网接着聊。

[![最新版本](https://img.shields.io/github/v/release/WikG1018/FreeSeekApp.svg)](https://github.com/WikG1018/FreeSeekApp/releases/latest) [![MIT 许可](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## 获取与安装

| 平台 | 使用方法 |
| --- | --- |
| **Android** | 在[发行页](https://github.com/WikG1018/FreeSeekApp/releases/latest)下载 `freeseek-v…-release.apk`。系统询问时允许当前应用安装 APK。安装门槛为 Android 7.0，重点兼容 Android 10–17。 |
| **Windows** | 在[发行页](https://github.com/WikG1018/FreeSeekApp/releases/latest)下载 `freeseek-v…-windows-x64-setup.exe`。安装后从开始菜单打开。 |
| **网页** | 直接[打开 FreeSeek](https://wikg1018.github.io/FreeSeekApp/)。浏览器版的接口需要允许跨域请求。 |
| **iPhone / iPad** | 用 Safari 打开同一站点，可[添加到主屏幕](docs/guides/iphone-web-app.md)。 |

已有聊天记录时，可以用新版安装包覆盖升级。换设备、重装或清除数据前，可先在「设置 → 数据管理」导出备份。[安装、校验与更新说明](docs/guides/user-guide.md#安装与更新)

## 开始使用

1. **使用 DeepSeek 聊天。** 在「设置 → API 服务」按页首教程创建 API Key，粘贴后点「验证并保存」，选择 Flash 或 V4 Pro。
2. **接入其他服务。** 在「API 服务」底部打开「高级自定义配置」，填写服务地址、密钥和模型。一个服务连接可以保存多个模型。
3. **先看旧聊天。** 在首次引导选择「把以前的聊天搬过来」，或到「设置 → 数据管理」导入 DeepSeek 或 FreeSeek 导出的 ZIP。导入和阅读旧聊天无需密钥。

充值和扣费由你选择的模型服务商处理。FreeSeek 显示的是估算费用，作者不收取 API 费用。

[连接模型](docs/guides/user-guide.md#连接模型) · [备份与找回](docs/guides/user-guide.md#备份导入与恢复) · [多设备同步](docs/guides/user-guide.md#多设备同步) · [安卓手机协助](docs/guides/user-guide.md#安卓手机协助)

## 当前功能

| 你可以做什么 | 在哪里使用 |
| --- | --- |
| **切模型、调思考、按需联网** | API 服务可配置 DeepSeek 或自定义模型。对话偏好可显示模型和思考强度选择。开启「智能搜索」后，模型在需要时查网页并展示来源。 |
| **搜索和整理聊天** | 侧边栏搜索标题与正文，展开会话内的多条命中，逐条定位。对话可置顶、按时间或类型排序、修改提问和切换回答版本。 |
| **选字与分享对话** | 长按消息选中文字，拖动手柄跨段选择，滚动时保留选区。也可勾选几条消息，分享文字或生成长图。 |
| **阅读长对话** | 输入区圆环查看预计上下文占用。侧边栏会话菜单可整理并压缩较早历史，留下近期原文继续聊。也可以在对话偏好开启自动压缩。 |
| **处理附件与成果** | 点输入框的「＋」选文件或图片。支持的内容取决于模型。图片可缩放，支持的 PDF、Word、Excel、PowerPoint 和 3D 成果可在应用内预览。 |
| **朗读和角色配音** | 麦克风可以将语音转成文字。普通朗读可选 DeepSeek 或 Google Gemini。角色配音可用小米 MiMo 或 Gemini，为旁白和人物分别选音色。 |
| **设置人设和记忆** | 人设可以只用于当前聊天，也可以设为新对话的默认人设。自动记忆默认关闭，开启后可查看和撤销已保存的偏好。 |
| **用 Agent 完成任务** | 在安卓和手机浏览器里，可以先看计划再执行，按轮次预览和保存成果。安卓还支持按需安装 Python 和 Node.js 环境，以及单独授权的跨应用协助。 |
| **在不同设备上接着聊** | 安卓和 Windows 支持网盘自动同步和局域网配对。网页版可手动同步到允许跨域访问的 WebDAV 网盘。同步默认关闭。 |
| **看用量和使用时长** | 「用量与费用」按会话、模型查看 Token、缓存命中率和费用估算。「使用时长」查看记录和会话排行。 |
| **换主题、字体和图标** | 在「外观与语言」选经典蓝、晨雾陶土、暮色暖陶或萤夜苔绿。默认使用系统字体和双鲸图标，也可选 MiSans 或经典图标。 |
| **迁移历史和反馈问题** | 数据管理支持备份和合并导入，对重复会话逐条选择版本。「关于 FreeSeek」可保存或分享诊断包。 |

Android 用户也可以在「关于 FreeSeek」点「分享安装包」，通过系统分享发送已安装的完整 APK。

## 使用截图

以下为 FreeSeek 3.3.1 Android 和 Windows 正式包的简体中文界面，使用演示会话。点图可查看原图。

| Android 对话 | 侧边栏正文搜索 | 角色配音 |
| :---: | :---: | :---: |
| <a href="docs/screenshots/current/android-chat.png"><img src="docs/screenshots/current/android-chat.png" alt="FreeSeek 安卓对话界面和表格回复" width="240" /></a> | <a href="docs/screenshots/current/android-history-search.png"><img src="docs/screenshots/current/android-history-search.png" alt="按聊天分组的多条正文命中" width="240" /></a> | <a href="docs/screenshots/current/android-role-voices.png"><img src="docs/screenshots/current/android-role-voices.png" alt="角色列表与主配角音色" width="240" /></a> |

| API 服务 | Agent 成果 | 合并导入 |
| :---: | :---: | :---: |
| <a href="docs/screenshots/current/android-api-service.png"><img src="docs/screenshots/current/android-api-service.png" alt="官方 DeepSeek 密钥配置和模型选项" width="240" /></a> | <a href="docs/screenshots/current/android-agent-results.png"><img src="docs/screenshots/current/android-agent-results.png" alt="Agent 成果预览与保存原件" width="240" /></a> | <a href="docs/screenshots/current/android-backup-duplicates.png"><img src="docs/screenshots/current/android-backup-duplicates.png" alt="合并导入时选择重复会话的版本" width="240" /></a> |

| 主题风格 | 分享对话 |
| :---: | :---: |
| <a href="docs/screenshots/current/android-appearance.png"><img src="docs/screenshots/current/android-appearance.png" alt="四套主题风格的选择列表" width="240" /></a> | <a href="docs/screenshots/current/android-share-conversation.png"><img src="docs/screenshots/current/android-share-conversation.png" alt="勾选消息后分享文字或生成长图" width="240" /></a> |

<a href="docs/screenshots/current/windows-chat.png"><img src="docs/screenshots/current/windows-chat.png" alt="Windows 版 FreeSeek 的会话侧栏和对话区" width="840" /></a>

*Windows 版对话和侧边栏*

## 文档与反馈

- [使用指南](docs/guides/user-guide.md)涵盖安装、聊天、语音、备份、同步和常见问题。开启联网、语音或手机协助前，可先看[哪些数据会发给其他服务](docs/guides/user-guide.md#数据去向)。
- [文档目录与各端功能对照](docs/README.md)列出安卓、Windows 和网页版的区别。[开发与构建](docs/guides/development.md)包含各端构建、测试和升级验收步骤。
- [版本记录](CHANGELOG.md)记录各版改动。应用内也可从「关于 FreeSeek」查看当前版本说明。
- [报告问题](https://github.com/WikG1018/FreeSeekApp/issues/new)时，请说明平台、版本和复现步骤。诊断包可以在「设置 → 关于 FreeSeek」保存或分享。发布前请检查其中的信息。

## 开源许可

FreeSeek 是基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) 开发的独立客户端，使用 [MIT 许可](LICENSE)。第三方组件与 MiSans 字体分别见[第三方声明](THIRD_PARTY_NOTICES.md)和[字体许可](docs/fonts/MiSans-License.pdf)。
