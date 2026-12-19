# FreeSeek

[简体中文](README.md) · [Download](https://github.com/WikG1018/FreeSeekApp/releases/latest) · [Open the web app](https://wikg1018.github.io/FreeSeekApp/) · [User guide](docs/guides/user-guide.en.md)

FreeSeek is an open-source chat client for Android, Windows, and the web. Connect DeepSeek or another model service with your own API key. Chats and attachments stay on your device by default. Move them with a ZIP backup or sync through your own cloud drive or local network.

[![Latest release](https://img.shields.io/github/v/release/WikG1018/FreeSeekApp.svg)](https://github.com/WikG1018/FreeSeekApp/releases/latest) [![MIT license](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Get FreeSeek

| Platform | How to open |
| --- | --- |
| **Android** | Download `freeseek-v…-release.apk` from the [latest release](https://github.com/WikG1018/FreeSeekApp/releases/latest). Allow your installer to install the APK if prompted. The minimum is Android 7.0, with Android 10–17 as the main compatibility target. |
| **Windows** | Download `freeseek-v…-windows-x64-setup.exe` from the [latest release](https://github.com/WikG1018/FreeSeekApp/releases/latest). Open FreeSeek from Start after installing. |
| **Web** | [Open FreeSeek](https://wikg1018.github.io/FreeSeekApp/) in a browser. The model endpoint must allow cross-origin requests. |
| **iPhone / iPad** | Open the same website in Safari and [add it to your Home Screen](docs/guides/user-guide.en.md#install-and-update). |

Install updates over the existing app to keep its local data. Export a backup under Settings → Data management before moving devices, reinstalling, or clearing storage. [Installation, checksums, and updates](docs/guides/user-guide.en.md#install-and-update)

## Get started

1. **Chat with DeepSeek.** Go to Settings → API service. Follow the setup steps at the top, enter your API key, verify and save it, then select Flash or V4 Pro.
2. **Connect another service.** Open the advanced custom configuration at the bottom of API service. Enter the endpoint, key, and model. A connection can contain multiple models.
3. **Read your existing chats.** Choose **Bring my old chats here** on first launch or import a DeepSeek or FreeSeek ZIP under Settings → Data management. Importing and reading existing conversations requires no API key.

Your model provider handles top-ups and billing. FreeSeek shows estimates. The developer does not collect API fees.

[Connect a model](docs/guides/user-guide.en.md#connect-a-model) · [Back up and restore](docs/guides/user-guide.en.md#backup-import-and-restore) · [Device sync](docs/guides/user-guide.en.md#device-sync) · [Android phone assistance](docs/guides/user-guide.en.md#android-phone-assistance)

## Features

| What you can do | Where to find it |
| --- | --- |
| **Change models, thinking, and search** | Configure DeepSeek or a custom provider in API service. Enable model and thinking controls in Chat preferences. With Smart search enabled, compatible models can search when needed and cite sources. |
| **Search and organize chats** | Search titles and messages in the sidebar, expand multiple matches in a conversation, and jump to each one. Pin chats, sort by date or type, edit prompts, and switch reply versions. |
| **Select and share messages** | Press and hold a message to select text. Drag the handles across paragraphs and keep your selection while scrolling. Choose messages to share as text or a long image. |
| **Work with long conversations** | The ring beside the composer shows estimated context use. Compress older turns from a conversation's menu, or enable automatic compression in Chat preferences. |
| **Read attachments and results** | Use the composer’s plus button to attach files or photos. Supported inputs depend on the model. Zoom into images and preview supported PDF, Word, Excel, PowerPoint, and 3D results. |
| **Listen to replies** | Transcribe microphone input. Choose DeepSeek or Google Gemini for single-voice reading, or assign separate voices to characters and narration with Xiaomi MiMo or Gemini. |
| **Use personas and memory** | Apply a persona to one chat or set a default for new chats. Automatic memory starts off. Review and undo saved preferences at any time. |
| **Work with Agent** | On Android and mobile browsers, review a plan before execution and preview files by turn. Android also offers an optional Python and Node.js environment and separately authorized assistance in other apps. |
| **Continue on another device** | Android and Windows support automatic cloud sync and local pairing. The web app supports manual sync with a WebDAV service that allows cross-origin requests. Sync starts off. |
| **Review usage and time** | Usage & cost shows tokens, cache hit rates, and estimated charges by chat and model. Screen time shows activity and conversation rankings. |
| **Change the theme, font, and icon** | Choose Classic Blue, Morning Clay, Dusk Terracotta, or Firefly Moss in Appearance & language. Switch from the system font to MiSans or from the two whales to the classic icon. |
| **Move chats and report issues** | Back up or merge chat history in Data management. Choose which copy to keep when a conversation is duplicated. Save or share diagnostics from About FreeSeek. |

On Android, choose **Share installer** in About FreeSeek to send the installed standalone APK through the system share sheet.

## Screenshots

Screenshots show the FreeSeek 3.3.1 Android and Windows release builds in English with sample conversations. Open an image for the full-resolution view.

| Android chat | Message search | Character voices |
| :---: | :---: | :---: |
| <a href="docs/screenshots/current/en-US/android-chat.png"><img src="docs/screenshots/current/en-US/android-chat.png" alt="Android chat with a table in the reply" width="240" /></a> | <a href="docs/screenshots/current/en-US/android-history-search.png"><img src="docs/screenshots/current/en-US/android-history-search.png" alt="Multiple search results grouped by conversation" width="240" /></a> | <a href="docs/screenshots/current/en-US/android-role-voices.png"><img src="docs/screenshots/current/en-US/android-role-voices.png" alt="Character list and voice settings" width="240" /></a> |

| API service | Agent results | Merge import |
| :---: | :---: | :---: |
| <a href="docs/screenshots/current/en-US/android-api-service.png"><img src="docs/screenshots/current/en-US/android-api-service.png" alt="DeepSeek API key and model settings" width="240" /></a> | <a href="docs/screenshots/current/en-US/android-agent-results.png"><img src="docs/screenshots/current/en-US/android-agent-results.png" alt="Agent artifact preview with round and save controls" width="240" /></a> | <a href="docs/screenshots/current/en-US/android-backup-duplicates.png"><img src="docs/screenshots/current/en-US/android-backup-duplicates.png" alt="Choosing a version of a duplicate chat during import" width="240" /></a> |

| Theme styles | Share conversation |
| :---: | :---: |
| <a href="docs/screenshots/current/en-US/android-appearance.png"><img src="docs/screenshots/current/en-US/android-appearance.png" alt="The four theme choices" width="240" /></a> | <a href="docs/screenshots/current/en-US/android-share-conversation.png"><img src="docs/screenshots/current/en-US/android-share-conversation.png" alt="Selecting messages to share as text or a long image" width="240" /></a> |

<a href="docs/screenshots/current/en-US/windows-chat.png"><img src="docs/screenshots/current/en-US/windows-chat.png" alt="FreeSeek for Windows with the conversation sidebar open" width="840" /></a>

*Conversation and sidebar on Windows*

## Documentation and feedback

- The [user guide](docs/guides/user-guide.en.md) covers setup, chat, speech, backups, sync, and troubleshooting. See [where your data goes](docs/guides/user-guide.en.md#where-your-data-goes) before enabling search, speech, or phone assistance.
- [Documentation index](docs/README.md) links to guides in both languages. [Build and development](docs/guides/development.md) covers build commands, tests, and upgrade checks in Chinese.
- [Changelog](CHANGELOG.en.md) records release changes. You can also read the current release notes under About FreeSeek.
- [Report an issue](https://github.com/WikG1018/FreeSeekApp/issues/new) with your platform, version, and reproduction steps. Review any diagnostic bundle before sharing it.

## License

FreeSeek is an independent client based on [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo), released under the [MIT license](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) and [MiSans font license](docs/fonts/MiSans-License.pdf).
