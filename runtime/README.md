# Android 本机开发环境

主应用和开发环境是两个 APK。开发环境使用独立的应用 UID。程序和依赖在无网络的 Alpine 来宾系统中运行，每次只接收该任务的工程和附件。采购清单核对由内置模板处理，报告记录原件位置、金额和文件校验值。

已锁定且依赖齐全的纯 Python wheel 由 PyPA 安装器校验后直接安装到任务目录。其他 wheel 由 pip 离线处理。Node.js 依赖由 npm 离线安装。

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

开发环境由 FreeSeek 的 Android 按需安装流程下载。下载验证通过后由 Android 确认安装。版本、校验摘要和对应源码见[运行环境下载目录](https://wikg1018.github.io/FreeSeekApp/downloads/android-runtime/v1/)。

## 验收

用 `runtime/android/verify_apk.py` 检查 ELF，包括 Chaquopy 内嵌归档中的动态库。Android SDK 的 `zipalign -c -P 16 4` 检查 APK 内文件的对齐。

`guest-lock.json` 记录 Alpine 软件包的校验值、许可证与对应源码。部署 APK 时提供第三方声明和对应源码，并核对 `android/runtime/build/distribution/release/agent-runtime-release.json` 中生成的大小、SHA-256 和 APK 签名。运行环境版本与其下载路径和校验信息保持对应。
