# 项目维护说明

FreeSeek 基于 DeepSeek 官方开源 chat-demo 开发。[项目首页](README.md)和[使用指南](docs/guides/user-guide.md)介绍主分支的功能。[更新日志](CHANGELOG.md)区分源码更新和正式发布。Android 和 Windows 的最新安装包以发行页为准。

## 本地构建与验证

按[开发与构建指南](docs/guides/development.md)安装 Node.js、pnpm 和对应平台工具。指南列出了 Web、Android 和 Windows 的构建及验证步骤。

[验收记录](docs/reviews/)记载了各次验收的环境和覆盖范围。模拟器与模拟接口的结果以记录中的范围为准。

## 数据与更新

对话数据由应用在本机管理。迁移或清除本机数据前可使用「数据管理」导出备份。API 请求由应用发往当前配置的服务。

在 [GitHub Releases](https://github.com/WikG1018/FreeSeekApp/releases/latest)下载当前的 Android 和 Windows 安装包及校验文件。网页版见 [FreeSeek 网页版](https://wikg1018.github.io/FreeSeekApp/)。
