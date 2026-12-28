# 开发与构建

[项目首页](../../README.md) · [使用指南](user-guide.md)

## 环境

- Node.js 24、pnpm 10。保留 `pnpm-lock.yaml` 和 [patches](../../patches) 中的依赖补丁。以下命令均在仓库根目录执行。
- 构建 Android 还需 JDK 21 与 Android SDK 37。Gradle 版本由工程内的 Wrapper 管理。
- 构建 Windows x64 安装包请在 Windows 执行。较短的 checkout 路径有助于避免打包工具遇到路径长度限制。

## 网页与静态部署

在工程根目录安装依赖并启动开发服务器。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

访问终端显示的本地地址。执行 `pnpm build` 会生成完整的 `dist/`。将整个目录部署到 HTTPS 静态站点，包括脚本、字体、图标、manifest、Service Worker 和 `web-version.json`。生产网页可部署在子路径下，资源使用相对路径。

[GitHub Pages 工作流](../../.github/workflows/pages.yml)在推送到 `master` 或手动运行时触发。验证通过后部署网页版，保留安卓开发环境 v1 的下载及其配套源码。推送主分支不会创建 GitHub Release。Android 和 Windows 的正式安装包由发行页单独提供。

只部署自己的聊天网页时，可将 `dist/` 上传到静态站点。使用 GitHub Pages 时，将来源设为 GitHub Actions，并核对触发分支。若保留组件下载步骤，需能读取对应的组件源码提交、安装包与依赖源文件。

域名、协议或端口改变后，浏览器会使用新的站点存储。迁移前先从原地址导出 ZIP。浏览器直连模型接口和 WebDAV，相关服务需要允许新站点的跨域请求。

### 公开站点的产品介绍与教程

普通构建保持独立。要复现公开站点，在已安装依赖和 Playwright Chromium 的环境中执行以下命令。

```sh
node docs/site/build.mjs --entry
FREESEEK_PAGES=1 pnpm build
node docs/site/build.mjs
node scripts/test/product-pages.mjs
```

这个环境变量只用于此处的网页构建。先生成带有搜索摘要和分享信息的入口模板，再由原构建流程生成网页版及离线资源清单，最后输出独立的中英文 HTML 和 `sitemap.xml`。产品页不需要加载聊天应用。

[中文](../site/zh.mjs)和[英文](../site/en.mjs)教程使用相同的路径名，截图对应 `docs/screenshots/current/` 和其中的 `en-US/`。发布新版安装包时，在两份 README 末尾同步更新 `android-download` 和 `windows-download`，填写本次公开发行页中实际存在的附件地址。产品页沿用中文 README 的下载地址。

## Android

构建 Web 资源并同步到 Android 工程。

```sh
pnpm build
pnpm exec cap sync android
```

在 Windows 上用 PowerShell 构建调试包。

```powershell
.\android\gradlew.bat -p android :app:assembleDebug
```

在 macOS 或 Linux 上运行以下命令。

```sh
sh ./android/gradlew -p android :app:assembleDebug
```

调试 APK 在 `android/app/build/outputs/apk/debug/`。正式签名配置读取本地的 `android/keystore.properties`，字段为 `storeFile`、`storePassword`、`keyAlias` 和 `keyPassword`。签名文件和凭据保存在项目托管范围之外。

已有正确签名配置后，在 Windows 上构建正式包并运行本机检查。

```powershell
.\android\gradlew.bat -p android :app:assembleRelease :app:lintRelease :app:testDebugUnitTest
```

APK 输出在 `android/app/build/outputs/apk/release/`。用 Android SDK Build Tools 的 `apksigner verify --print-certs` 检查 APK，并和旧版签名证书比对。调试包和正式包的签名可能不同，覆盖升级请使用同一签名和更高的 `versionCode`。硬件相关的升级和恢复测试使用独立测试设备或模拟器。

手机运行 Python、Node.js 所需的[开发环境](../../runtime/README.md)是单独安装的组件。主应用编译通过后，还需分别验证未安装、按需下载、安装后连接、连接中断及恢复。[用户端操作说明](user-guide.md#人设记忆与-agent)

## Windows

```powershell
pnpm install --frozen-lockfile
pnpm build:windows
```

命令同时构建网页资源和 Electron 客户端。交付物是 `build/windows/freeseek-v<版本>-windows-x64-setup.exe`。当前构建脚本关闭自动查找签名证书，安装包可能显示「未知发布者」。

验证数据迁移时，从旧版和新版安装包分别解出应用，依次用同一个独立的 `--user-data-dir` 启动，等前一个进程退出后再打开下一版。这样可以核对应用数据保留情况。安装向导、卸载和快捷方式需要另做安装测试。

## 验证

```sh
pnpm type
pnpm lint
pnpm build
pnpm test:compat
pnpm test:smoke
pnpm exec playwright install chromium
pnpm test
node scripts/test/pwa-shell-cases.mjs
node --test scripts/test/sync-transport.test.cjs scripts/test/windows-close.test.cjs scripts/test/native-appearance.test.mjs
python -B -m unittest discover -s runtime/android
```

| 检查 | 内容 |
| --- | --- |
| `pnpm type` / `pnpm lint` | 类型、静态规则 |
| `pnpm test:compat` | 构建后的旧 WebView 语法和启动脚本 |
| `pnpm test:smoke` | 基础客户端逻辑 |
| `pnpm test` | 浏览器回归，包含对话、模型、导入恢复、语音和更新等流程 |
| `node scripts/test/pwa-shell-cases.mjs` | 使用生产构建验证离线启动、缓存隔离和旧浏览器兼容性 |
| 上面的三项 `node --test` 测试 | 桌面同步传输、关闭保护和原生外观 |
| `python -B -m unittest discover -s runtime/android` | 本机开发环境的测试结果统计 |
| `pnpm test:desktop` | Windows 上用临时用户目录和测试服务检查 Electron 请求与重启 |

### 界面与文档验收

1. 用演示数据走完对话、图片搜索、分享、记忆、任务成果和合并导入。检查断网、图片失效、撤销授权、同名附件和重复会话。
2. 截图使用对应语言的应用和示例对话。简体中文放在 [current](../screenshots/current)，英文放在 [en-US](../screenshots/current/en-US)。公开图片中不要包含真实聊天、账户、密钥或系统通知。
3. 同步两份 README、使用指南和 [Android 商店资料](../../fastlane/metadata/android)。商店图片与介绍对应可安装的功能。源码预览和网页更新无需新增安装包版本记录。

### 升级验收

1. 在旧版创建合成聊天，包含置顶、两个回答版本、一个已知内容的附件和一段未发送的草稿。记录选中版本和附件的 SHA-256。
2. 安装或打开新版，检查原会话、选中版本、置顶和草稿。切到后台再返回，完全退出后再打开。安卓首次迁移还要覆盖升级中断、空间不足及从本机备份找回。
3. 导出 ZIP，检查会话编号、消息分支、选中回复及附件原件。用另一个测试环境导入，分别检查新增对话和重复项选择。同步功能另用两台测试设备核对双向修改和取消信任。
4. 对最终的 APK、EXE 计算 SHA-256，检查版本、应用标识、签名状态和包内网页资源。上传后再下载核对文件名、长度和摘要。

发布清单脚本 [update-manifest.mjs](../../scripts/update-manifest.mjs) 从 `package.json` 读取版本，校验 APK 文件名并写出 `update.json`。它使用项目的公开下载地址，仅生成 Android 附件记录。若另外维护 Windows 清单，需要单独核对 EXE 的正式下载地址、大小和 SHA-256。

## 代码入口

| 路径 | 内容 |
| --- | --- |
| [`src/app/`](../../src/app) 和 [`src/components/`](../../src/components) | 应用入口、对话组件、侧边栏和设置 |
| [`src/services/`](../../src/services) | 请求协议、对话、备份、记忆、工具、语音、更新和诊断 |
| [聊天存储](../../src/services/chat/db.ts)、[安卓迁移](../../src/services/chat/androidHistory.ts)、[本机备份](../../src/services/chat/historyVault.ts) | 主库选择、分批迁移和缺失记录恢复 |
| [图片搜索](../../src/services/api/imageSearch.ts)、[聊天中的找图请求](../../src/services/chat/photoTurn.ts)、[图片读取](../../src/services/api/pictureMedia.ts) | 判断找图需求、确认权限、读取原图和预览 |
| [记忆管理](../../src/services/assistants/library.ts)、[记忆检索](../../src/services/assistants/memory.ts)、[分时估算](../../src/services/peakSchedule.ts) | 记忆的保存与引用、计价时段匹配 |
| [设备同步](../../src/services/sync)、[Windows 传输](../../desktop/syncTransport.cjs) | 网盘加密副本、局域网配对、自动同步和连接配置 |
| [语音](../../src/services/speech)、[手机操作](../../src/services/tasks/phone.ts)、[开发环境连接](../../src/services/tasks/deviceRuntime.ts) | 朗读、角色音色、手机操作和运行任务 |
| [`src/i18n/`](../../src/i18n) | 简体中文和英文界面 |
| [`src/pwa/`](../../src/pwa) | 网页 App 清单、离线外壳和图标 |
| [`android/`](../../android) 和 [`desktop/`](../../desktop) | Android 原生能力与 Windows 桌面壳 |
| [`scripts/test/`](../../scripts/test) | 合成会话与回归用例 |
| [`src/services/chat/history/README.md`](../../src/services/chat/history/README.md) | 备份格式、导入校验和兼容范围 |
