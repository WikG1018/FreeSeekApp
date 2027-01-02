# FreeSeek user guide

[Project home](../../README.en.md) · [简体中文](user-guide.md) · [All languages](../README.md#languages)

For a walkthrough with screenshots, start with [importing chats](https://wikg1018.github.io/FreeSeekApp/en/guides/import-deepseek/), [giving a story voices](https://wikg1018.github.io/FreeSeekApp/en/guides/mimo-tts/), or [all five guides](https://wikg1018.github.io/FreeSeekApp/en/#guides).

This guide describes the main branch. Check the [latest release notes](https://github.com/WikG1018/FreeSeekApp/releases/latest) for the features available in the Android and Windows installers.

- [Install and update](#install-and-update)
- [Change the app language](#change-the-app-language)
- [Connect a model](#connect-a-model)
- [Chats, search, and context](#chats-search-and-context)
- [Find images by text or photo](#find-images-by-text-or-photo)
- [Voice and character voices](#voice-and-character-voices)
- [Personas, memory, and Agent](#personas-memory-and-agent)
- [Android phone assistance](#android-phone-assistance)
- [Backup, import, and restore](#backup-import-and-restore)
- [Device sync](#device-sync)
- [Usage and preferences](#usage-and-preferences)
- [Where your data goes](#where-your-data-goes)
- [Troubleshooting and diagnostics](#troubleshooting-and-diagnostics)

## Install and update

| Platform | What to do |
| --- | --- |
| Android | Download `freeseek-v…-release.apk` from [Releases](https://github.com/WikG1018/FreeSeekApp/releases/latest). Open the APK, then follow Android's prompts to allow your installer to install it. An update with the same signing certificate can be installed over your existing copy. |
| Windows | Run `freeseek-v…-windows-x64-setup.exe` from the same release and open FreeSeek from Start. Windows may label the unsigned installer as an unknown publisher. |
| Web | Open the [web app](https://wikg1018.github.io/FreeSeekApp/). Your browser profile and the site's address determine where your data is stored. |
| iPhone / iPad | Open the web app in Safari. Open Share, tap **Add to Home Screen**, and enable **Open as Web App** if shown. Open FreeSeek from the new icon. |

Compare the installer hash against the release's `SHA256SUMS` file. In PowerShell, use `Get-FileHash -Algorithm SHA256 -LiteralPath 'your installer path'`.

On Android, choose **Settings → About FreeSeek → Share installer**, then choose an app from the system share sheet. If FreeSeek says the installation uses multiple files, download the complete APK from the release page and share that file.

On first launch, read the notice and choose to set up chat or import your history. When upgrading on Android, keep the app open while the [database upgrade](#android-upgrades-and-recovery) runs.

Installed apps can prepare downloads when an update is available. Open the version button in the sidebar to read the notes and confirm installation. **Settings → About FreeSeek → Check for updates** also checks manually.

When the web update is ready, finish any reply in progress and send or remove draft attachments before choosing **Reload to update**. Text drafts are kept. In browsers that support offline access, you can reopen the fully loaded app offline and read local chats.

## Change the app language

Open **Settings → Appearance & language → App language**. FreeSeek follows the system by default and keeps a previously selected Chinese or English interface. Select **Use system language** to switch back to automatic selection.

Choose 简体中文, 繁體中文, English, 日本語, 한국어, Español, Русский, Português (Brasil), Français, Deutsch, Bahasa Indonesia, Tiếng Việt, or العربية. Search the list by a language’s native, English, or Chinese name. In Arabic, swipe left to open the sidebar on the right.

- On the web, connect to the internet the first time you select an additional language. If a language file fails to load, you can still read saved chats. Try again when connected.
- Changing the interface leaves existing messages, custom persona instructions and model choices intact. Ask for a specific response language in your message. Try a short voice sample first. Speech providers differ in language support.
- Your choice applies only to this device. FreeSeek supports 13 languages on Android, Windows, and the web.

## Connect a model

### Official DeepSeek

[Walkthrough · Create and verify a DeepSeek API key](https://wikg1018.github.io/FreeSeekApp/en/guides/deepseek-api-key/)

1. Open **Settings → API service** and follow the setup guide to create an API key at the [DeepSeek platform](https://platform.deepseek.com/).
2. Paste the key, then verify and save it.
3. Select Flash (`deepseek-flash`) or V4 Pro (`deepseek-v4-pro`). The model row shows supported inputs. Use a model with image support to send images.

Model access, balance, and billing are managed by the provider. [DeepSeek models and pricing](https://api-docs.deepseek.com/quick_start/pricing/)

### Other providers and self-hosted services

1. Open **API service → Advanced API configuration** and add a connection. For providers with separate API and subscription endpoints, pick the option that issued your key.
2. Enter the service URL, protocol, and API key. Available protocol families include OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and Gemini.
3. Fetch the model list or enter the exact model ID. Configure the model's context, maximum output, default reasoning, and image or PDF inputs according to its documented capabilities.
4. Test the model, then save and select it for chat. Testing sends a short request that can use your plan's allowance or incur a charge.

Web endpoints need to accept cross-origin requests from the FreeSeek website. Use HTTPS for self-hosted services to protect requests and keys in transit.

## Chats, search, and context

- Tap the conversation title to go to the top. Press and hold it to open the chat assistant. Editing a prompt or regenerating an answer creates versions you can switch between.
- When a long draft no longer fits, tap the expand icon at the top right of the composer. Tap the icon to the left of Send to collapse it.
- If a connection drops, check where the reply stopped. Send “continue” to resume with the previous question and the partial reply in context. Regenerating sends a new request and may incur another charge.
- Press and hold a message and choose **Select text**. Pressing the space beside a line starts at a nearby word. Drag either handle to adjust the selection, or hold it at a screen edge to select more. You can scroll away, come back and copy the selected text.
- Press and hold a message and choose **Share conversation**. Check the questions and replies you want to send. Choose **Share text** or **Create long image**. After previewing the image, you can share it or save it to your gallery on Android. [Message selection example](../screenshots/current/en-US/android-share-conversation.png)
- Sidebar search matches titles and text in the visible conversation branch. Expand a chat to see more results and choose a match to jump to it. Reopening the sidebar restores the query and page. Switching reply versions refreshes the results. Scroll to load adjacent older or newer messages. Tap **Latest** to return to the newest messages.
- Pin conversations from their menu. Use the sidebar sort control to group chats by time or type. Enable model and reasoning controls in Chat preferences to change them above the composer.
- In an ordinary Flash chat, Smart search uses DeepSeek's server-side tools. For V4 Pro or a compatible custom model, configure a search service under Advanced API configuration. The model calls search when needed and can cite its sources.
- Use the plus button to attach files, select photos, or take a photo where supported. Image and PDF support depends on the selected model and endpoint. FreeSeek can extract text from supported documents locally. Tap a photo or document in the composer to check it before sending. Closing the preview keeps your draft. You can also zoom in on photos and read supported documents in chat. On the web, other files download as originals.
- When reusing older images with DeepSeek, FreeSeek checks their dimensions and resizes the upload copy if needed. Your original stays on the device.
- To refer to an earlier attachment, include the file name, for example, “Check the number of names in Sign-up.csv.” If the chat only has a file name, attach the original again. Check the notice under the message if some files did not fit.

### Find images by text or photo

In a regular chat, turn on **Search** above the message box. Official Flash uses your DeepSeek key. For V4 Pro or a custom connection, open **Settings → API service → Advanced API configuration → Chat web search**, enable search, and select a DeepSeek key.

1. **Describe an image.** Try “Find 4 Hokusai images. Compare them for a poster.” Include a word such as “images” or “photos” when you want pictures.
2. **Find a match.** Attach a photo and ask “Find similar designs.” To focus on a detail, open the photo, choose **Crop**, and check the selection in your draft before sending.
3. **Use a result.** Open an image to view the source page, save it, or share it. Choose **Ask** to put it in your draft, then type a question and send it.

DeepSeek processes image searches. You are asked separately the first time you search by text and the first time you use a photo. A photo search sends the selected photo or cropped area to DeepSeek. Choose **Revoke image search access** in **Chat web search** to reset permission. The search and the model reply can incur separate charges.

If an image expires, you can still try the source page. Repeating the search requires confirmation and may cost extra. Save images you want to keep before choosing **Settings → Data management → Storage used → Clear image previews**.

[Image results](../screenshots/current/en-US/android-image-search.png) · [Viewer and controls](../screenshots/current/en-US/android-image-viewer.png)

### When a conversation gets long

Tap the ring above the composer and choose **Quick compress** to summarize earlier exchanges. Choose **Custom…** to pick a range or keep a set number of recent exchanges in full. For a story, you could keep the last ten exchanges and ask the model to preserve character relationships and unresolved clues. Save a template to reuse your instructions.

The ring above the composer estimates how much of the model window the current request may use, including historical context and space reserved for the reply. DeepSeek lists a 1M-token window for Flash and V4 Pro. A custom model uses its configured or known limit. Conversation usage totals sum requests over time. [DeepSeek context limits](https://api-docs.deepseek.com/quick_start/pricing/)

Under **Settings → Chat preferences → Long chats & compression**, choose when automatic summaries start, how many recent exchanges to keep, and how detailed the summary should be. FreeSeek uses your chat model by default. If you select a different model, its provider receives the messages to summarize and may charge for them.

Open the summary in the conversation to check progress, edit it, or undo compression. The original chat and attachments stay on your device. Undoing compression puts the full history back into the next request, which can exceed the model’s limit.

If a section cannot be summarized, FreeSeek keeps the original text for that section and continues with later sections in the same run. Connection or service problems can pause the job. Completed summaries remain available.

If the request is still too large, **Continue with recent messages** limits which earlier messages the model can see. To bring those messages back, choose **Restore full context** from the conversation’s compression menu.

If the official Flash service reports its 32K limit for one message, FreeSeek reads the input in parts and answers using the conversation history. It extracts PDF text locally and includes page images for charts and scans. Press Send once. Reading parts uses your model allowance. The original message and attachment stay in the chat.

## Voice and character voices

- **Voice input** uses the microphone in the composer and requires a DeepSeek API key. Review the transcribed draft before sending. Switching playback services leaves voice input unchanged.
- **Single voice** reads replies with DeepSeek or Google Gemini. Open **Settings → Chat preferences → Read-aloud mode**, choose **Single voice**, then select a **Read-aloud service**. Tap the speaker beside a reply to listen.
- **Character voices** gives narration and each character a voice. Select **Character voices** under **Read-aloud mode**, then open **Speech service** to choose Xiaomi MiMo or Google Gemini.

**Google Gemini.** For one voice, open **Gemini read-aloud**. For characters, select **Google Gemini** under **Speech service → Connection method**. Choose a saved Google connection or enter a Google AI Studio key. Pick a speech model and voice, preview it, then save. Both modes share the Gemini key and model. Previews and playback send text and delivery instructions to Google and may use your quota.

**Xiaomi MiMo.** Use an existing connection or set one up separately. Choose **Pay-as-you-go API** for keys created from the guide's API link and for narration or other non-coding use. **Token Plan subscription** is for coding tools. Preview the narrator and lead voices, then save. [MiMo speech synthesis](https://mimo.mi.com/docs/en-US/quick-start/usage-guide/audio/speech-synthesis-v2.5)

Open the character button at the top of a chat to audition voices and edit roles, aliases, descriptions, and role importance. Stories can have multiple leads. Manually assigned voices take priority. Use the live reading control to listen while a reply is being generated, or pause, resume, and stop playback in place. Regenerating a reply also changes the version used for voice playback.

## Personas, memory, and Agent

[Walkthrough · Prepare event materials with Agent on your phone](https://wikg1018.github.io/FreeSeekApp/en/guides/mobile-agent/)

Create or import personas under **Settings → Personas & prompts** and apply them to a chat or set a default.

Automatic memory starts off. Turn it on under **Memory & Agents** on mobile or **Memory (experimental)** on a computer to save long-term preferences. Relevant memories can be sent to the active model. New custom connections need separate permission in **Memory details**. Review or undo entries and view their source under **Recent memory**. To pause memory for a chat, open the chat assistant from the conversation title.

For example, “From now on, use tables for my weekly reports” saves a preference on your device. When you express a similar preference across several messages in the same chat, FreeSeek can ask the model to organize it. **Automatic memory usage** counts those model requests. You can also see preferences saved directly in **Manage memory**.

To save a specific message yourself, open **Manage memory → Add from chats**. Select a message you wrote, review it, and confirm. This step runs locally. You can search, pin, correct, and delete saved memories. [Manage memory example](../screenshots/current/en-US/android-memory.png)

Agent starts off. In the Android app or a mobile browser, open **Settings → Memory & Agents** and turn on **Enable Agent mode choice**. Select **Agent** when starting a chat. Windows and desktop browsers do not offer new Agent tasks.

| Mode | How it works |
| --- | --- |
| Task | Carry out a defined request in the current turn. |
| Plan | Research and draft steps. Review the plan, request changes, or confirm execution. |
| Goal | Work toward completion criteria. View progress and pause or resume the run. |

Open the plan above the composer to see its steps. File reads and tool activity appear in the reply for that turn. Find outputs by turn in **Files** in the header, then preview, save, or share an original. Android 10 and later can open HTML files in the app. On earlier Android versions, save the file and open it in a browser. Automatic animation checks require Android 9 or later.

Configure network, file, calculation, and project tools in Agent settings. Tool calling depends on the model. Browser restrictions affect web tools and background work. Windows can open Agent history and artifacts restored from backups. Use **Chat preferences → Background and notifications** on Android to enable completion notices. Background work depends on system policy and notification permissions.

**Run code on Android.** Check compatibility and available space under **Settings → Memory & Agents → Tool settings → On-device development environment**. Select **Install** if you need Python or Node.js. Confirm installation in Android when the download finishes. Ordinary chats work without this download.

If a task cannot connect, select **Check setup → Test connection**. This checks startup without running your script. Return to the task and choose **Reconnect** after a successful test. If the test fails, use **Open app info** to check startup restrictions. Review existing outputs before repeating a script that changes files.

## Android phone assistance

For example, ask “Search Bookshop for science fiction and find volume 15.” Use the exact app name shown on your phone and include the search words.

1. Go to **Settings → Memory & Agents → Tool settings → Phone actions**. Basic phone actions can open maps, set alarms, or draft texts. Searching and scrolling inside another app requires separate permission for **In-app assistance**.
2. Read the disclosure, enable the FreeSeek accessibility service in Android settings, and return to FreeSeek. Allow notifications to see progress and stop a task from the notification shade.
3. By default, you confirm once per chat. Review any updated permission notice after upgrading. **Skip confirmation in all chats** affects existing and new chats. Turn it off to return to per-chat approval. Use **Revoke chat approvals** to clear existing approvals when available.
4. To open a result or expand an article, ask for that explicitly. For several articles, specify the app, the search terms, and how many to read in one message. Review the request before FreeSeek sends titles, excerpts, and available screenshots to your model. Article reading requires separate approval even if you skip chat confirmations.
5. FreeSeek tries to skip recognizable launch ads. It pauses for sign-in, permissions, and payment, waits up to two minutes for you to act, and checks the page again. The overall time limit including waits is three minutes for regular operations and fifteen minutes for reading. Tap **Stop** to end an operation at any time.

**Check what is visible first.** On Android 14 or later with a vision model, FreeSeek sends screenshots of the target app window to your selected model. They can contain personal information and use your quota. Other configurations use local screen controls. Leave in-app assistance off to avoid sending screenshots.

## Backup, import, and restore

| What you need | Which option to use |
| --- | --- |
| Find missing chats or attachments on this Android phone | Check **On-device chat backup** first. Keep the app installed and its data intact. |
| Move to another phone, reinstall, or keep a separate copy | Export a ZIP outside the app and check it first. |
| Switch between a phone and a computer | Set up [device sync](#device-sync) on both. |

### Android upgrades and recovery

When moving from older storage, Android upgrades the chat database on your phone. Keep the app open. If interrupted, FreeSeek checks progress and resumes the next time it opens. If storage is low, free space elsewhere and reopen the app. If FreeSeek cannot verify that your chats are safe, choose **Retry** and keep the app data intact.

FreeSeek also keeps a separate on-device backup of chats and available originals. It checks for missing conversations at startup. For a manual check, open **Settings → Data management → On-device chat backup**.

- Choose **Recover chats and attachments** if chats are missing or attachments will not open. Recovery adds available missing items and keeps your current chats.
- Choose **View missing attachments** to review the list. With more than 10 entries, search by filename or conversation title. Older imports may contain filenames alone. **Check backup** adds originals still available on the phone. Look on the original device or in the source ZIP for the rest.
- Export a ZIP before uninstalling or clearing app data. Both actions remove the local backup too. Deleting a conversation removes its backup but keeps attachments shared with other chats.

### Export and import ZIP files

If Android restarts FreeSeek while the file picker is open, choose **Review backup** to check the selected ZIP before starting the import, or choose **Cancel**. If the phone can no longer open that file, select it again.

Save image results you want to keep. A backup can retain the source page, but remote pictures can expire.

For a single conversation, open its sidebar menu and choose **Back up this chat**. The ZIP contains that chat and its associated files. Restore it on a version of FreeSeek that supports single-chat backups. If the same conversation exists, you can choose which copy to keep.

1. **Back up.** Open **Settings → Data management → Export all chats**. Save the ZIP and keep the original file. FreeSeek backups can preserve reply branches, pinned chats, available attachments and artifacts, usage, and personas. Partial backups identify skipped chats and missing originals.
2. **Move from DeepSeek.** Export chats in the DeepSeek app's data management settings. Select that ZIP from **Import chat history** in FreeSeek. Reading imported history requires no model key.
3. **Restore or merge.** Choose a FreeSeek ZIP from the same import entry. New chats are added alongside existing history. When a conversation ID is duplicated, choose to keep the local copy or use the backup. Two separate chats with the same title remain separate.
4. **Check before committing.** Review the counts and conflicts. Cancelling before the commit or an import validation failure preserves the existing records. If a supported archive contains some unrecoverable chats, review the skip count before importing the rest.

Choose **Hide** during import to collapse the panel. Select **View progress** above the composer or in **Settings → Data management** to reopen it. Keep the app in the foreground and review any duplicate chats before merging.

Supported ZIP64 archives can contain large backups. Individual decoded sessions have a 256 MiB read limit and are also subject to complexity and available space. Keep the app in the foreground while importing a large ZIP. A missing original can be supplied again from your device. Set up API keys and endpoints separately on the new device.

## Device sync

[Walkthrough · Continue a chat between Android and Windows](https://wikg1018.github.io/FreeSeekApp/en/guides/sync-android-windows/)

Open **Settings → Data management → Device sync**. Both methods start off. Before the first sync, consider exporting a ZIP on each device.

Sync includes chats, branches, saved attachments and outputs, character voices, and voice samples. API keys, project folders, and general settings stay local. If both devices edited a chat, both versions are kept. Deleting a chat on one device leaves the other copy in place.

**Want the same preferences on both devices?** Enable memory on each device, then turn on **Sync shared memories** in **Device sync** on both. This option starts off. It syncs shared memories and their deletions. Assistant-specific memories, source excerpts, and permissions stay local. If you edit the same memory on both devices, FreeSeek waits for you to choose a version before using it. [Sync options](../screenshots/current/en-US/android-sync.png)

### Devices on different networks

1. Open **My cloud drive** and turn on **Enable cloud sync**. Pick Nutstore or **Custom WebDAV**. For WebDAV, enter the full HTTPS endpoint from your provider. For a home NAS, make sure the endpoint is reachable from your current network. Login pages, remote management links, and file sharing URLs do not work as WebDAV endpoints.
2. Enter the drive account and access password. For Nutstore, create an app password in its third-party app settings. Choose a separate sync password of at least 10 characters. Keep it safe. Without it, you cannot decrypt the cloud copy.
3. Choose **Sync now** and confirm the sync password if creating the encrypted copy. On the other device, use the same endpoint, account, and sync password. Choose **Sync now**, then check the chats and last sync time.
4. On Android and Windows, enable **Automatic sync** and complete one manual sync. FreeSeek saves the settings and tries to sync when you open the app, return to it, or finish a reply. It retries after a disconnection. **Forget saved settings** clears the local configuration and leaves both the cloud copy and local chats intact.

Browsers support manual sync with WebDAV drives that allow cross-origin requests. Enter your passwords again when you return to the page.

Automatic sync pauses while you edit the drive settings. Sync manually after saving. To remove the memories this device uploaded, use **Clear memories this device uploaded** in the drive settings when available. Chats, copies from other devices, and older versions on your drive remain. Turning memory sync back on can upload the entries again.

### Devices on the same network

On Android or Windows, open **Local network sync** and turn on **Enable local network sync** on both devices. Choose **Start sync** on one and **Join sync** on the other. Scan or paste the one-time pairing code within two minutes. Compare the digits and confirm **Numbers match** on each device only if they agree.

For a single transfer, leave trust unchecked. If both devices choose **Trust this device for automatic sync**, they can sync when both apps are open on the same network. Choose **Remove trust** under **Trusted devices** to stop automatic pairing and keep existing chats.

## Usage and preferences

- **Usage & cost** shows totals by date, chat, and model. Expand the time and usage under a reply to see generation speed, reported cache hits, and estimated cost. Regenerated versions have separate totals. Updating prices recalculates estimates. Your provider handles billing.
- **Time-based pricing.** Go to **Usage & cost → Estimate rates**, choose a custom model, and enable **Peak and off-peak rates**. Enter peak periods in Beijing time. For an overnight period, enter a start such as 22:00 and an end such as 02:00. Other times use the off-peak rate. These settings only affect local estimates.
- **Screen time** shows local usage and conversation rankings.
- **Chat preferences** controls the startup page, the chat composer's Enter behavior, automatic compression, model controls, and usage labels.
- **Appearance & language** offers Classic Blue, Morning Clay, Dusk Terracotta, and Firefly Moss. Choose the system font or MiSans and switch **App icon** between **Whales** and **Classic**. Android launchers may update later. You may need to pin Windows shortcuts again. [Theme selection example](../screenshots/current/en-US/android-appearance.png)

## Where your data goes

Chats, attachments, and app settings are stored on the current device or in the selected site's browser storage. A chat request and inputs go to the model provider you choose. Search, web access, and speech send the related inputs to the corresponding service. Memory can send relevant entries when enabled. App update checks contact GitHub or configured download mirrors.

Image search sends the query, selected photo, or cropped area to DeepSeek. Loading a result contacts the image host. Approved article reading can send titles and excerpts to your model.

Cloud sync sends an encrypted copy to your drive. Local network sync transfers data directly to the paired device. Android phone assistance can send screenshots to the active model as described [above](#android-phone-assistance).

Export a ZIP before clearing app or site storage, reinstalling, changing browsers, or moving devices. Keep exported ZIPs private. They contain the conversations and available files you chose to export.

## Troubleshooting and diagnostics

| Issue | What to check |
| --- | --- |
| Requests fail after entering a key | Confirm the provider balance, supported model ID, and matching endpoint for the key. Test a custom model from its configuration. For web use, check the provider's cross-origin policy. |
| No response for a long time | If the model service is unresponsive, try again later. If the device is offline, reconnect first. Check for a partial reply before retrying, as a new request may incur a charge. |
| An iPhone shows “Upload failed” and 2/2 | 2/2 identifies the second reply. If you also see a warning about unsaved chats, choose **Back up unsaved chats** and save the ZIP before leaving the page. Keep Safari website data. Reattach the photo with **+** if the original is unreadable, or check the provider’s file allowance and permissions. |
| A photo or document will not send | Check the selected model's supported inputs. Reattach the original if an imported record has only its name or metadata. Consider sending a section of a large document. |
| A long chat exceeds its context | Open the context ring details. Try compressing older turns or continuing with recent messages. Split an oversized attachment if needed. |
| The sidebar appears empty | Keep app data intact and export what you can read. On Android, follow [recovery steps](#android-upgrades-and-recovery). On the web, check the original browser, profile, and site address. |
| The drive reports an invalid address or incompatible format | Check the WebDAV URL, remote access, and app versions. Keep the existing encrypted copy. |
| The accessibility service is still connecting | Re-enable FreeSeek in Android accessibility settings and return to check the connection. See [phone assistance](#android-phone-assistance). |
| Estimated cost differs from the bill | Check the model's pricing, reported cache data, and separately billed service calls. |

In **Settings → About FreeSeek**, save the diagnostic bundle to a file or use the share option. Include the version, device or browser, approximate time, and steps in your [issue report](https://github.com/WikG1018/FreeSeekApp/issues). A diagnostic bundle contains device and runtime details and redacted logs. Standard bundles exclude credentials, chat and persona text, original attachments, and recordings. Review the ZIP before sharing. If startup fails, the startup screen can save basic diagnostic details.
