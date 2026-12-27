# Android 本机开发环境

主应用和开发环境是两个 APK。开发环境使用独立的应用 UID。程序和依赖在无网络的 Alpine 来宾系统中运行，每次只接收该任务的工程和附件。采购清单核对由内置模板处理，报告记录原件位置、金额和文件校验值。

已锁定且依赖齐全的纯 Python wheel 由 PyPA 安装器校验后直接安装到任务目录。其他 wheel 由 pip 离线处理。Node.js 依赖由 npm 离线安装。

## 下载与源码

手机上的「安装环境」从[组件下载页](https://wikg1018.github.io/FreeSeekApp/downloads/android-runtime/v1/)获取独立组件。该页同时提供校验文件和与安装包配套的源码。[现有 v1 安装包的源码](https://github.com/WikG1018/FreeSeekApp/tree/04a7d7ddf4b373e9be5e55e3ba5fa8fadc348397/runtime)已固定。主分支中的改动会在重新构建、校验并更新组件后才进入下载包。

修改运行结果统计后，可在仓库根目录运行 `python -B -m unittest discover -s runtime/android`。这些测试区分通过、跳过、失败及未运行的用例。设备上的安装、连接和脚本执行需另外验证。

## 构建

在仓库根目录安装 pnpm 依赖。本机构建使用 Python 3.12 以上、用于 Chaquopy 构建的 Python 3.13、Android NDK r28 和 CMake 3.31。将 `FREESEEK_BUILD_PYTHON` 指向 Python 3.13。

```powershell
$sdk = $env:ANDROID_HOME
$cache = Join-Path ([IO.Path]::GetTempPath()) 'freeseek-runtime-build'
python -B runtime/android/build_guest.py --cache (Join-Path $cache 'guest') --out android/runtime/build/guest-v1
python -B runtime/android/build_office_libraries.py --ndk (Join-Path $sdk 'ndk/28.2.13676358') --cmake (Join-Path $sdk 'cmake/3.31.0/bin/cmake.exe') --cache (Join-Path $cache 'native') --out android/runtime/build/office-wheels
pnpm build
pnpm exec cap copy android
Set-Location android
.\gradlew.bat :runtime:assembleDebug
.\gradlew.bat :app:assembleDebug
```

开发时将同一签名构建的主应用和开发环境装到测试设备。构建正式包时使用对应的 `assembleRelease` 任务。

签名版主应用仅包含开发环境的版本和校验信息。用户可在「记忆与 Agent → 工具设置 → 编程与建模 → 本机开发环境」点「安装环境」，也可从需要该环境的 Agent 任务开始下载。下载验证通过后由 Android 确认安装。版本校验信息、运行环境和对应源码可从[运行环境下载目录](https://wikg1018.github.io/FreeSeekApp/downloads/android-runtime/v1/)取得。

## 验收

用 `runtime/android/verify_apk.py` 检查 ELF，包括 Chaquopy 内嵌归档中的动态库。Android SDK 的 `zipalign -c -P 16 4` 检查 APK 内文件的对齐。用 `scripts/test/android-device-runtime.mjs` 向专用模拟器的调试 WebView 提交合成任务。

`guest-lock.json` 记录 Alpine 软件包的校验值、许可证与对应源码。部署 APK 时，随包提供第三方声明及各许可证要求的对应源码。对照 `android/runtime/build/distribution/release/agent-runtime-release.json` 中生成的体积和 SHA-256，验证签名，并在主应用对应版本的 `android/app/src/release/assets/agent-runtime-release.json` 固定包信息和签名指纹。运行环境版本与其下载路径和校验信息保持对应。
