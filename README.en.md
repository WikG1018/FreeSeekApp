# FreeSeek – Open-source DeepSeek & AI Chat Client

[简体中文](README.md) · [All languages](docs/README.md#languages) · [About FreeSeek](https://wikg1018.github.io/FreeSeekApp/en/) · [Step-by-step guides](https://wikg1018.github.io/FreeSeekApp/en/#guides)

Bring your old DeepSeek conversations with you and continue chatting with your own API key. FreeSeek supports Android, Windows, and the web, with multi-character voice acting, local chat history, memory, and AI agents on mobile. Your model provider handles API billing directly.

**[Download for Android][android-download]　·　[Download for Windows x64][windows-download]　·　[Try it online](https://wikg1018.github.io/FreeSeekApp/)**

FreeSeek is free and open source. Import and read old chats without a key. [Xiaomi currently offers MiMo V2.5 speech synthesis free for a limited time](https://mimo.mi.com/docs/en-US/news/latest/v2.5-tts-release). Check [current pricing](https://mimo.mi.com/docs/en-US/price/pay-as-you-go) before starting a long chapter.

## What you can do

- **Pick up a story where you left off.** Import a DeepSeek or FreeSeek ZIP, find a line of dialogue, and jump to that message. Branch the conversation to try a different ending while keeping the original.
- **Hear each character in a different voice.** Assign Xiaomi MiMo or Google Gemini voices to the narrator and cast. Give characters aliases and listen as the next scene unfolds. Save personas and opt in to memory for future chats.
- **Switch devices mid-conversation.** Sync Android and Windows through your own WebDAV drive or directly over a local network. Both options are off by default.
- **Turn research into something you can share.** Search the web for images and sources. Ask Agent on your phone to prepare a page, document, or spreadsheet, then review and save the files.

You can also connect an OpenAI-compatible provider, switch models, and adjust reasoning effort. The web app supports [13 languages](docs/guides/user-guide.en.md#change-the-app-language). It can follow your system language or use your choice. The v3.5.6 Android and Windows installers still offer Simplified Chinese and English. [Check platform support](docs/guides/user-guide.en.md)

## Screenshots

<a href="docs/screenshots/current/en-US/android-history-search.png"><img src="docs/screenshots/current/en-US/android-history-search.png" width="30%" alt="Find a message in an old conversation"></a>
<a href="docs/screenshots/current/en-US/android-role-voices.png"><img src="docs/screenshots/current/en-US/android-role-voices.png" width="30%" alt="Assign a different voice to each character"></a>
<a href="docs/screenshots/current/en-US/android-agent-results.png"><img src="docs/screenshots/current/en-US/android-agent-results.png" width="30%" alt="Review files created by Agent for a book club"></a>

[Windows chat](docs/screenshots/current/en-US/windows-chat.png) · [Image search](docs/screenshots/current/en-US/android-image-search.png) · [Themes](docs/screenshots/current/en-US/android-appearance.png) · [More examples](https://wikg1018.github.io/FreeSeekApp/en/#demo)

## Step-by-step guides

1. [Hit a DeepSeek usage limit? Bring your chats to FreeSeek](https://wikg1018.github.io/FreeSeekApp/en/guides/import-deepseek/)
2. [Read a DeepSeek story aloud with Xiaomi MiMo TTS](https://wikg1018.github.io/FreeSeekApp/en/guides/mimo-tts/)
3. [Sync AI chats between Android and Windows](https://wikg1018.github.io/FreeSeekApp/en/guides/sync-android-windows/)
4. [Set up a DeepSeek API key in a third-party chat client](https://wikg1018.github.io/FreeSeekApp/en/guides/deepseek-api-key/)
5. [Complete a task with FreeSeek Agent on your phone](https://wikg1018.github.io/FreeSeekApp/en/guides/mobile-agent/)

## Get FreeSeek

[Latest installers and checksums](https://github.com/WikG1018/FreeSeekApp/releases/latest) · [Installation and updates](docs/guides/user-guide.en.md#install-and-update)

The APK requires Android 7.0 or later. The Windows x64 installer is unsigned, so Windows may show “Unknown publisher.” The web app needs a provider that allows requests from a browser. On iPhone or iPad, open the web app in Safari and add it to your Home Screen.

Install updates over your existing copy. Before switching devices, uninstalling, or clearing storage, [export a backup](docs/guides/user-guide.en.md#backup-import-and-restore) under Settings → Data management.

## Documentation and feedback

[繁體中文](docs/locales/zh-TW/README.md) · [日本語](docs/locales/ja/README.md) · [한국어](docs/locales/ko/README.md) · [Español](docs/locales/es/README.md) · [Русский](docs/locales/ru/README.md) · [Português (Brasil)](docs/locales/pt-BR/README.md) · [Français](docs/locales/fr/README.md) · [Deutsch](docs/locales/de/README.md) · [Bahasa Indonesia](docs/locales/id/README.md) · [Tiếng Việt](docs/locales/vi/README.md) · [العربية](docs/locales/ar/README.md)

- The [user guide](docs/guides/user-guide.en.md) covers setup, chat, speech, backups, sync, and troubleshooting. See [where your data goes](docs/guides/user-guide.en.md#where-your-data-goes) before enabling search, speech, or phone assistance.
- [Documentation index](docs/README.md) lists guides in all 13 languages. [Build and development](docs/guides/development.md) covers build commands, tests, and upgrade checks in Chinese.
- [Changelog](CHANGELOG.en.md) records release changes. You can also read the current release notes under About FreeSeek.
- [Report an issue](https://github.com/WikG1018/FreeSeekApp/issues/new) with your platform, version, and reproduction steps. Review any diagnostic bundle before sharing it.

## License

FreeSeek is an independent client based on [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo), released under the [MIT license](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) and [MiSans font license](docs/fonts/MiSans-License.pdf).

[android-download]: https://github.com/WikG1018/FreeSeekApp/releases/download/v3.5.6/freeseek-v3.5.6-release.apk
[windows-download]: https://github.com/WikG1018/FreeSeekApp/releases/download/v3.5.6/freeseek-v3.5.6-windows-x64-setup.exe
