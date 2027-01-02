# Release notes

## v3.5.11 — 2027-01-02

Choose what matters in a long conversation

- Tap the usage ring above the composer to summarize a conversation, select a range, or keep recent exchanges in full. Ask for characters and plot clues in a story, or decisions and next steps in a work chat.
- Save instructions as templates and choose which model writes the summary. You can edit the summary, add details or undo compression. The original conversation stays on your device.

Faster navigation and smoother typing

- On Android, the home screen composer moves with the keyboard. Smaller screens leave more room for the composer and assistant picker.
- Settings, search, long conversations and usage reports reuse data to reduce loading. The web app now updates usage when the same chat changes in another tab.
- Greetings change throughout the day. Tap for a new one, or preview all four color themes in Settings.

Memory and everyday tasks

- Check how many memory suggestions are pending, process them now or clear them. Fewer questions and quotations are mistaken for preferences. Changing your DeepSeek key clears pending hints tied to the previous key.
- Android, Windows, and the web now support all 13 interface languages, including Traditional Chinese, Japanese, Korean and Arabic.
- Settings recover more reliably after a connection loss. Android update downloads, saving on Windows exit and local network sync have been improved. The mobile Agent can keep text it already read when other parts of a page load slowly.

## v3.5.6 — 2026-12-27

Find images right in a chat

- Turn on Search and describe what you want, or attach a photo and ask for a match. Crop the photo first to search for just one item.
- Open a result to see the source, save it, share it, or ask a follow-up question. If the image has expired, FreeSeek asks before running another search that could cost extra.

Smoother long conversations

- Open a search result as soon as it appears. Typing, pasting, and reading long replies feel smoother.
- Refer to an earlier file by name or say “the first image.” Fixed a problem where sending a short message after switching models could trigger an attachment size error.
- If the model cannot summarize one section, FreeSeek keeps its original text and continues with the rest in the same pass.

Memory and mobile Agent

- FreeSeek can recall your preferences even if you phrase a question differently. Enable Sync shared memories on both devices to sync those preferences. This option starts off.
- Mobile Agent can create documents, slides, and web pages with illustrations. It can search and compare results in apps you authorize and waits for you to sign in or pay.

Other improvements

- Set peak and off-peak rates to estimate costs for custom models. Better safeguards help prevent accidental loss of edits to cloud drive settings, prices, and memories.
- Clearer messages distinguish a lost connection, a busy service, and a model that has not responded. Fixed problems opening or saving some attachments and a menu that could cover the persona button when tapped quickly.

## v3.5.2 — 2026-12-19

Smoother typing and reading in long chats

- Typing, adding lines, and opening long messages cause fewer pauses and jumps. Paging through history keeps the line you're reading in place.
- Chat search is faster. Open a result to jump to the matching text, even in a collapsed message. Cancel search to return to your previous spot in the sidebar.
- In a 720-turn conversation, opening a search result took about 72% less time and loading the next page about 86% less time. These are medians of three runs per version on a computer simulating a slower phone. Performance varies by device and content.

Clearer chat summaries

- Progress and results appear in the conversation and collapse when complete. Expand them for details. Your automatic summary setting stays the same.

Android Agent

- Name an app to open it, skip clearly identified launch ads, search, or scroll. By default, FreeSeek asks once per conversation and pauses when you need to sign in or grant access.
- FreeSeek reconnects when the development environment becomes temporarily unavailable. You can resume unfinished tasks, and Agent checks that output files were saved correctly.

Other improvements

- The settings header hides as you scroll down and returns when you scroll up. Scrolling feels more natural in Usage and costs. Text and the caret stay steady when you reach the end of a long draft.

## v3.5.0 — 2026-12-15

Better protection for your chats

- On Android, the first launch upgrades the chat database on your phone. Keep FreeSeek open. If you exit early, the upgrade checks its progress and resumes next time.
- If chats are missing from your list, FreeSeek tries to restore them from the backup on your phone. If the upgrade pauses or chats need recovery, feature introductions wait until the next normal launch.
- Large chat imports are faster. You can preview attachments before sending. Removing an attachment or canceling file selection keeps your keyboard and cursor in place.

Read aloud and personas

- Use a Gemini API key from Google AI Studio for reading aloud and character voices. The redesigned character editor makes it easier to preview and change voices.
- Choose a persona for just this chat or set a default for new chats. You can also import and export custom personas.

More ways to use Agent on your phone

- Agent can read multiple files at once and check how webpages and generated work look in a preview.
- Cross-app assistance is off by default. With your permission, Agent can search, find text and scroll in the apps you select. Stop it at any time.

Everyday improvements

- Usage & cost opens faster and recalculates estimates when you change a price.
- Smoother bounce at the top and bottom of pages. Scrolling vertically over the usage chart keeps the selected date.

## v3.4.4 — 2026-12-13

- Improved the startup experience.

## v3.4.3 — 2026-12-12

- Improved the startup experience.

## v3.4.2 — 2026-12-12

Return to your chat from the home screen

- On Android, tapping the app icon now takes you back to your previous screen without replaying the whale animation.
- FreeSeek uses your selected theme from the start. Opening the app in dark mode no longer flashes white when your phone uses light mode.
- If Android stops the app in the background, FreeSeek skips the animation when it can restore the previous screen. Longer restores show a brief “Restoring…” message.

## v3.4.1 — 2026-12-12

Smoother startup on Android

- Fixed a brief blue silhouette and white flash before the full-color whales appeared.
- The classic whales now keep a consistent size as the app opens.

## v3.4.0 — 2026-12-12

### Most of my time on this release went into making chat feel smoother.

I spent a lot of time revisiting small delays when typing, sending a message and looking through long conversations. Here’s what changed compared with v3.3.2, using the same 420-turn conversation.

- Opening a long conversation took about 61% less time, down from 594 ms to 229 ms.
- Switching to another long conversation took about 74% less time, down from 485 ms to 128 ms.
- The wait between tapping Send and seeing your message fell by about 80%, from 211 ms to 42 ms.

These are the median times from 10 runs per version on the same computer emulating a phone. Results vary by device. Response time also depends on your network and model provider.

### Pick up a conversation on your phone or computer

- In Settings → Data management → Multi-device sync, use your own cloud drive or transfer directly between devices on the same Wi-Fi network. Both options are off by default.
- On Android and Windows, automatic cloud sync can run when you open or return to FreeSeek and after a reply finishes. It retries after a connection loss. Settings shows when you last synced. If both devices choose to trust each other, they can sync automatically when both are open on the same network.
- Conversations, branches, attachments, character voices and generated files travel together. If both devices edited a chat, both copies are kept. Deleting a chat on one device leaves it on the other. Keep your sync password safe. You need it to unlock your cloud copy.

### Easier reading and better recovery

- Thinking and answers appear gradually. Long replies stay at the beginning so you can start reading. Links, usage and controls appear more smoothly, and switching reply versions keeps your place where possible.
- If you lose your connection, FreeSeek keeps the text received so far. Send “continue” to include the unanswered question and partial response.
- The app tries to recover unreadable chats from its local backup. If one draft fails to save, other drafts can still be saved.

### Everyday improvements

- Two illustrated whales on white are the new default app icon. Choose Classic in Settings → Appearance and language → App icon to bring back the blue silhouettes.
- The keyboard no longer pushes up the chat during sidebar searches on phones. The Windows title bar matches your theme. Large text works better in the composer, dialogs and file previews.
- Corrected inconsistent usage totals. Cost figures are estimates. Top-ups and charges are handled by your model provider.
- Share the FreeSeek poster from A note from the developer. On Android, you can also send the installer directly to a friend.

## v3.3.2 — 2026-12-08

- Fixed a legacy upgrade issue that could hide chats in the sidebar while their messages and attachments were still on the device. FreeSeek now checks the chat list at startup and verifies unexpected read failures.
- Android can restore missing conversations and available attachments from its on-device backup while keeping newer local edits. Recovery shows separate progress for reading chats, checking attachments, and updating the list.
- Improved Android backup imports from file managers, cloud drives, and other apps. File preparation shows progress and can be cancelled. If the file cannot be read, choose it again.
- DeepSeek and FreeSeek backups can be read even when their ZIP entries are in a different order. Import errors now distinguish unreadable files, unsupported formats, and local storage failures.

## v3.3.1 — 2026-12-07

- Keep **Classic Blue** or try **Morning Clay, Dusk Terracotta or Firefly Moss**. Returning users see a one-time theme preview. Reply details, cache hit rates, usage charts and chat controls follow the selected theme.
- New and upgraded installations use the **system font** by default. Choose MiSans again under Settings → Appearance & language to save it as your preference.
- Press and hold a message to **select text or share the conversation**. Long-press beside a line to start at a nearby word. Drag across paragraphs and hold a handle at the edge to select more. Scrolling keeps the selection so you can return and copy it.
- On Android, tap **Share installer** in About FreeSeek to send the installed APK through the system share sheet.

## v3.2.0 — 2026-12-05

- The Agent checks that requested files were saved locally in the right format. It can play a web animation and test its pause and resume controls. Checks use the latest export when files share a name.
- Type “Continue” or tap “Resume task” to pick up an interrupted task with its saved files and error details. If file creation is off, the reply opens the relevant tool setting so you can turn it on before resuming.
- Plans ask for deliverables and acceptance checks before approval. When working on a project, the Agent reads the instructions for that project and the directory being edited.
- Improved connection handling during long reasoning and tool calls to avoid interrupting requests that are still making progress. Agent replies group execution steps, and supported Android devices can show live task progress in the foreground and background.

## v3.1.31 — 2026-12-05

- On Android, expand the execution plan above the composer to see completed and parallel steps or jump to an active step. Plans support up to 32 steps. Give feedback on a draft and approve it when it is ready to run.
- Agent replies show the current file, tool, or check. Failures explain what went wrong, and earlier actions can be expanded.
- Preview HTML outputs in the app. Checks identify script errors and missing page resources.
- Smoother transition from the Android splash screen to chat. Fixed an intermittent crash when the screen is recreated and added more diagnostics for the on-device development environment.

## v3.1.30 — 2026-12-05

- Larger touch targets for copying, editing, reading aloud, and switching replies. The share picker shows the chat title and selected reply version.
- Consistent progress and feedback animations, better narrow and large-text layouts, and accurate context usage below 1%.
- Screen readers receive a single announcement when a reply completes. Refined screen-time empty states and dark-mode spreadsheet previews.
- Windows remembers window size, placement, and maximized state. The app menu provides shortcuts for new chats, search, settings, and regeneration.

## v3.1.29 — 2026-12-04

- Improved chat recovery, exports across windows, and draft saving. Interrupted imports preserve records that require a decision, and one unreadable chat no longer blocks recovery of others.
- Fixed a spurious retry screen during startup. On Android, the local development environment shows download progress, network waits, and installation status.
- Text chats can continue after switching models when older attachments are unavailable or unsupported. Queued messages also work with custom connections that use no API key.
- Completed replies are saved and incomplete streams show an interruption message. Resumed Agent tasks check current memory permissions, and conflicting dependency archives show a reason.
- Each request records the connection and model that handled it. OpenCode Go quota errors now link to the console.

## v3.1.28 — 2026-12-02

- The Android development environment downloads on demand, reducing the main APK size. Tap Install to view progress, then confirm installation in Android after verification.
- See whether the download has paused or failed, whether verification failed, or whether more storage is needed. Retry installation with the verified file after declining permission.

## v3.1.26 — 2026-12-02

- On Android, Agent questions appear above the composer. Choose one or more options, or write your own answer. The task resumes after you submit. Long option lists scroll independently.
- The optional on-device environment runs Python and Node.js for Android Agent tasks and can produce previewable 3D models from projects. It requires Android 10 or later.
- Reconcile spreadsheets into Excel, Word, PDF, and PowerPoint reports with source locations and checked amounts. Acceptance checks compare the requested amounts with the report's actual values.
- Fixed leftover temporary files when Android rejects a job because the runtime is busy. Improved Agent attachment access and kept recalled memories within chat requests.

## v3.1.25 — 2026-12-01

- Fixed a launch icon crash on Android 7.0 and 7.1 and improved on-device chat recovery on older Android versions.
- Drafts survive chat save failures. Sending an unchanged draft again retries the save and avoids an extra model request. A damaged recovery index can be rebuilt from readable chats while the old copy is kept for manual cleanup.
- Improved context compression retries for rate limits and interrupted connections. An independent DeepSeek connection can retry an oversized turn with the original input intact.
- Project backups support larger revision histories. You can remove older revisions while keeping the current files and latest 60 changes, or delete a project separately.
- Automatic memory usage is attributed to its conversation and model. Improved the context indicator during generation, sidebar search, and Word document navigation.
- Fixed opening some attachments on Android and Windows. Windows reports offline, domain lookup, and TLS connection errors more accurately.
- Android keeps partial updates through a disconnect, resumes when online, and verifies the completed package before handing it to the installer.

## v3.1.24 — 2026-12-01

- Redesigned reply usage details. The collapsed row shows reply time, token usage and estimated cost. Expand it to see generation speed, input and output totals, and cache hit rate. Estimated costs use five decimal places.
- Reply timing and generation speed are saved per reply version and available after regeneration, continuation and backup restore.
- Refined conversation long images with high-resolution pagination, a public download address and QR code. Android can save images directly to photos.
- Added storage usage to Data management, with a refresh action for local estimates.

## v3.1.23

- Removed the dimming overlay from the expanded editor. The Android status bar stays immersive while opening, scrolling, and closing the editor.
- Long drafts now expand and collapse smoothly above the keyboard. The Send button stays in place, and the keyboard, caret, and draft are preserved. Fixed brief blank frames and misplaced controls on older Android WebViews.

## v3.1.22

- Expand the composer when a draft no longer fits. Scroll through the draft while editing. Expanding and collapsing preserve the keyboard, caret, draft, and immersive status bar.
- Long-press a message to select questions and replies to share as text or images. Images are generated on-device, can be previewed across pages, and show the model that generated each reply.
- Advanced model settings include a DeepSeek preset with the official endpoint and support multiple independent connections.

## v3.1.21

- FreeSeek now distinguishes DeepSeek Flash's single-message limit from a full conversation window. When one message hits the 32K limit, FreeSeek reads text and attachments in parts and answers with the earlier conversation available. Press Send once.
- If a gateway error or connection interruption prevents a PDF upload, FreeSeek can read the local original and continue the request. Charts and scanned pages are sent as images to models that support them. The upload limit for PDFs, Word documents, and PowerPoint files is now 100 MiB per file.
- Windows upload errors and diagnostic bundles now distinguish a local connection problem from a remote error and record the upload stage, local reading, retry, and outcome.

## v3.1.20

- FreeSeek checks the selected model's capacity with its provider before compressing history. Input and output limits are handled separately. When the provider omits capacity details, completed requests on that connection help size batches.
- Keep composing and add messages with attachments to the queue during compression. Once the summary is saved, messages send in order. While compression is paused, edit queued messages or move them back to a draft.
- Resuming compression manually checks how the provider responds and uses saved summaries and progress. The conversation shows compression status, queued messages, and history retained as original text.

## v3.1.19

- Fixed repeated output-limit errors when compressing long conversations. FreeSeek sizes each batch for the selected DeepSeek or custom model and adjusts the output budget using the service response.
- If one batch cannot be summarized, its messages and attachments are kept while later history is processed. Choose Continue compression to retry unfinished history. Pending messages and attachments are sent after the summary is saved.
- Interrupted compression can resume. Large conversations require fewer full saves, and older compression usage is counted once. Diagnostics now correlate compression requests with the conversation, model and failure reason.
- Backups can restore long summaries and recovered history notes. Fixed the official Anthropic endpoint for Xiaomi MiMo Token Plan.

## v3.1.18

- Fixed long waits after sending or editing messages in large Android conversations. Chats can send and continue as soon as the local conversation is saved. The on-device recovery copy updates in the background and combines rapid changes.
- Improved local saving and recovery copy updates for long conversations. Diagnostics now record timings for each stage to help identify slow saves and requests.
- Branching from a reply now asks for confirmation and explains which messages and attachments will carry over. If saving fails, retry in the same dialog.

## v3.1.17

- Start a separate conversation from a completed reply. The branch keeps the conversation up to that reply, its attachments, and its character voices. The sidebar returns to its previous scroll position.
- Fixed replies and live narration appearing to stop when a regenerated answer contains an unfinished voice marker. An interrupted reply keeps the text received so far, and each reply version retains its own usage.
- Updates prefer a direct download and try an alternate source when the connection is unavailable or persistently slow. Interrupted downloads can resume, and the complete file is verified before installation.
- Android prefers the device file manager for backup import. When chat history is missing, FreeSeek attempts to restore it from the on-device recovery copy. Recovery options are under Data management → On-device recovery copy. Fixed intermittent attachment recovery errors when the copy was updated during recovery.
- About FreeSeek links to the project and author profiles. The live progress setting uses the same typography as the rest of Background & notifications.

## v3.1.16

This release collects the changes since the previous public version, v3.1.11, and covers v3.1.12 through v3.1.16.

### Chat, search, and usage

- Fixed a WebView compatibility issue that showed an upload error even when sending plain text. You can regenerate affected replies in their original chats.
- Fixed the sidebar flicker after opening a search result and added a clear-search control. Improved feedback for long replies, interrupted streams, and output limits.
- Fixed missing cache hit rates and token usage after regenerating a reply. Each version shows its own usage, and totals include recorded requests. A reported zero hit rate appears as `0%`, and missing cache data appears as “—”.

### Long conversations and memory

- If the model declines to summarize a segment, compression preserves that segment's original messages and attachments and continues with the remaining history. The pending message and its attachments are sent after compression. If the request still exceeds the model's limit, FreeSeek explains the cause.
- Automatic memory can recognize long-term preferences expressed in chat. Find saved preferences in **Manage memory** and manage access for saved model connections.

### Chat history, backup, and recovery

- Android creates an on-device recovery copy of messages, branches, and available original attachments in private app storage. Open **Data management** to see coverage and disk use, verify the copy, or restore missing records.
- Back up one chat from its sidebar menu. Imports merge into the current list and let you choose which copy to keep for duplicate chats. Large Android backup exports, system save, and sharing are more reliable.
- Improved conversation restoration after abrupt shutdown and reduced conflicting saves when multiple windows are open.

### Background progress, diagnostics, and compatibility

- Supported Android devices show live progress with the FreeSeek whale icon by default. Progress is submitted as soon as the app moves to the background. Tap the notification to return to the chat, or adjust the setting under **Chat preferences → Background & notifications**. Other devices use standard notifications.
- Android can continue receiving replies from custom models in the background and replay the received content in order when you return. Partial answers are kept if the connection drops.
- Diagnostic packages include more information about background operation, network interruptions, audio failures, and Windows renderer problems. If a log read times out, the export keeps available evidence and records collection status.
- Improved compatibility with older Android WebViews and imported attachments, along with the stability of offline web startup, character voices, and artifact previews. In-app update notes combine skipped public releases.

## v3.1.11

This release brings together the improvements from v3.1.7 through v3.1.11 since the previous public release, v3.1.6.

### Search and reading long conversations

- Sidebar search lists multiple matching messages per conversation, with timestamps and highlighted keywords. Expand and page through results. Reopening the sidebar restores the search and page, and switching reply versions refreshes the matches.
- After jumping to an older message, scroll to a section edge to load adjacent messages and keep your reading position. Tap Latest to jump to the end.
- Tap the conversation title to go to the first message or press and hold to open the chat assistant. Thinking is collapsed by default, with a preview of the latest five lines that clears when the answer starts. Long replies stop auto-scrolling when the opening comes into view.

### Character voices and speech settings

- Listen to character voices while a reply is being generated. Playback, pause, resume, and stop stay in place. Retry an individual line if speech synthesis fails. Regenerated replies use the voices for the new version of the answer.
- Stories can have multiple leads. Lead and supporting characters with speaking parts default to voices generated from their descriptions. Manually selected voices take priority. Models can add aliases and corrected names to existing characters.
- Improved the character list, voice description rewriting, and previews. Save a generated voice sample to reuse the same voice and edit aliases, role importance, and personality under Character details. The list and editor bounce at the scroll edges.
- Chat preferences brings regular read-aloud and character voices together. Xiaomi MiMo speech supports pay-as-you-go API, Token Plan, and separate configuration. A one-time introduction after the update explains character voices. Fixed MiMo V2.6 request parameter compatibility.

### Context compression

- When a model refuses a compression segment, keep the completed summaries and continue using the original text of turns that were only partly summarized. The pending message and attachments are included on retry.
- Continue in the same conversation using recent messages, or restore full context from its sidebar menu. Improved messages for refusals, truncated summaries, and lost connections. Resume from saved progress after an interruption.

## v3.1.6

This stable release brings together changes since public version 3.0.0, covering chat backups and recovery, speech, long conversations, and the web app.

### Chat backups and recovery

- Import new chats alongside existing history and choose which copy to keep when a conversation appears in both places. Cancelling a failed or unfinished import preserves existing chats.
- Recover usable branches from official DeepSeek archives. When a selected branch is missing, a valid endpoint is selected. If some conversations cannot be recovered, review the count before importing what is available.
- Export available conversations and attachment originals when a record cannot be read or validated. Partial backups report skipped chats and missing originals and retain the names and details of missing attachments.
- Retry now checks and repairs a blank history index before reloading available chats. A single unreadable conversation no longer prevents other chats from opening.
- Improved web storage recovery and added history and storage evidence to diagnostic bundles.

### Voice input and character voices

- The composer shows recording time, a waveform, and transcription progress. Retry a failed transcription with the same recording, or discard it. Successful transcription goes into the draft for review.
- Character voices use distinct voices for dialogue and narration and show who is speaking. Long lines are split near sentence boundaries.
- Open the character list from the chat header to preview and edit voices. Aliases, shared walk-on voices, and character settings carry into continued conversations.
- Speech synthesis can reuse an existing Xiaomi MiMo connection or use separately configured preset and described voice models. Errors for lost audio, timeouts, and microphone access are clearer.

### Long conversations

- Improved context compression with compatible third-party endpoints. The app accepts common summary completion signals and retries when an endpoint rejects reasoning parameters.
- Improved estimates for models without a configured context window. Short chats get an earlier explanation, and completed compression work remains available for recovery.

### Web and platform compatibility

- Improved web startup on slow networks, offline loading, and cache handling. iPhone and iPad use the system font by default, with a choice under Appearance.
- Updated back navigation in mobile browsers and home-screen apps to follow the active screen or panel and reduce white flashes and accidental exits.
- Fixed a workspace file preview crash on older Android versions. In-app update notes display headings and lists in their correct sections.

## v3.1.5

### Stability fixes
- Fixed a crash when opening a file preview from the workspace on Android 7.0 to 10. The preview screen used several APIs that only exist in Android 9 and 10 (the data directory suffix, status and navigation bar contrast, the render process callback and the animator switch), and calling them on older releases crashed the screen. They are now used only where they exist; the preview itself still opens.

## v3.1.4

### Stability fixes
- Fixed the cases where saved chats were not shown and retrying never helped: records sitting in the other storage bank, an index that no longer matches the conversation bodies, a native checkpoint read that times out, and a single unreadable conversation. Retry now repairs first without changing or deleting any conversation record, then reads again. A conversation that cannot be opened can be deleted on its own while the rest stay usable.
- Fixed context compression failing behind compatible third-party endpoints: a summary that arrives without the standard end event is no longer treated as incomplete, and endpoints that reject thinking or reasoning parameters are retried once without them.
- Custom models without a configured context window are no longer assumed to be 8192 tokens when compressing, which split the history too finely and capped the summary output at 1024. The default is now 32768.
- Short conversations no longer make you wait only to learn that compression cannot save space: the button explains that there is too little to compress, and a compression that saves nothing no longer discards its finished progress.

### Character voices
- The voice list in the prompt is grouped by language, so Chinese-speaking characters are no longer given English voices (four of eight characters in a real ten-turn test).
- Walk-on characters and the narrator no longer default to the same voice: walk-ons now default to a voice of their own.
- Only the eight voices that exist in the app are offered, so the model cannot pick a voice the edit dialog cannot show.

## v3.1.3

### Stability fixes
- Fixed the lead-voice setting doing nothing. It could be switched and saved but was never passed to the model: with "Preset" selected, a lead could still get a described voice and make every line wait for the whole synthesis. "Preset" now keeps every character on preset voices; "Described" has leads described. The setting applies to characters that appear from now on; existing ones are left alone.
- "Aliases: none" from the model no longer creates an alias called "none".
- A voice or nature the model adds to an existing character later is no longer dropped when its importance is unchanged and no alias was added.
- The narrator and walk-on characters are never switched to a described voice.

### Interface
- Relaxed what counts as a lead: the character with the most lines in a scene. It used to require a character who runs through the whole work, so a two-person exchange had no lead at all and the "Described" setting never applied.
- Narration-only stories are now tagged reliably. Text with nobody speaking used to count as "no tags", so a story told entirely by the narrator could skip the narrator's voice.

## v3.1.2

### Interface
- The Character voices switch now appears once, in Chat preferences. The Speech synthesis page shows its state and jumps there, so two switches can no longer disagree.
- The Speech synthesis page gains the lead-voice setting, which previously lived only in Chat preferences.
- The prompt now carries a worked example and tighter rules, so the model reliably uses one tag format, always states importance, and picks voices from the preset list.

### Stability fixes
- Eleven dialogue shapes were tested against the real model (plain Q&A, code, one character, several characters, narration only, walk-on roles, one character with three moods, mixed narration and dialogue, English, eight-turn argument, relaying someone else's words). No tags leak into reply text in any of them.
- The English interface no longer contains Chinese sample text.

## v3.1.1

### Stability fixes
- Fixed read-aloud tags leaking into reply text. The prompt asked for one specific bracket pair, but the model writes other brackets or none at all, so tags stayed visible and no character was recognised. Tags are now detected by their structure, independent of brackets.
- Fixed characters like the narrator getting no voice: the model often names a character without a full declaration, and those were skipped. They are now registered and read like any other character.
- Fixed the same character being created twice with mismatched voices: the model uses short names (a given name instead of the full name), which are now resolved to the same role.
- Fixed character importance never updating: a full declaration that arrives later now fills in the role it was guessed from.
- Multi-segment playback no longer stutters between speakers: the next segment starts synthesizing while the current one plays.

### Interface
- Shows "Reading: <character>" while a character is being read.
- The whole row in the character panel opens the editor, not just the small button.
- The editor gains "have the model rewrite it" for the voice description.

## v3.1.0

### Interface
- New "Character voices": with it on, each character in a reply is read in a different voice, like a radio play. The switch lives in Settings → Chat preferences; a mask button appears in the conversation header, and opening it shows every character in this work.
- A character's voice and nature are fixed the first time it appears and kept from then on — chapter one hundred still sounds like the same Daiyu.
- The tone of each line is performed by the model as the story goes: trembling when hurt, lifting when happy. What you edit in the panel is the voice itself (timbre, aliases, nature); the tone is deliberately not yours to set.
- If a voice does not fit, open the panel and pick another; save and you hear it immediately.
- A long novel does not need a voice for every walk-on: shopkeepers and passers-by share one voice by default, folded into a single row in the panel, and the merging can be turned off in settings.
- Continuing a story into a new conversation carries the characters and their voices across, so nothing needs re-configuring.
- With the feature off, nothing extra appears in the interface and no tags show in replies.

### Added
- Xiaomi MiMo-V2.5 TTS: nine preset voices plus one-line voice design. Preset voices stream as they synthesize; designed voices wait for the whole segment.
- Settings → API services → Advanced custom configuration now has "Speech synthesis": follow the chat model and reuse the configured MiMo, or fill in a separate speech service endpoint and key (for TTS-only services, or to bill separately).

### Other
- The read-aloud button now reads a tagged reply segment by segment, one voice per character; untagged replies behave exactly as before.

## v3.0.9

### Stability fixes
- Export no longer fails as a whole when a single conversation cannot be read: it skips those and exports the rest, with a note saying "Skipped N conversations". Previously one unreadable conversation blocked the entire backup.
- The app now asks for persistent storage at startup, so the system is less likely to clear local records when space runs low.
- If the database connection is terminated, the conversation list is re-synced instead of showing conversations that no longer exist.
- If the app had conversations last time but finds none now, diagnostics record a "sessions.lost" event so it is clear whether the system cleared the data.

## v3.0.8

### Stability fixes
- Fixed the iPhone home-screen build flashing a blank white screen when swiping back from Settings: the iOS edge swipe is a Safari history traversal, and it paints the previous entry, while guard entries were never actually displayed. The home-screen build no longer creates those entries, so the flash is gone.
- Settings now has a close button in the top-right corner. The home page used to rely on the back gesture alone, which would have made Settings impossible to leave on iPhone.
- iPad landscape, Android and desktop back behaviour is unchanged.

## v3.0.7

### Interface
- On iPhone and iPad the interface now uses the system font by default, skipping the ~14 MB Chinese webfont download — it opens faster and uses less data. You can switch back to MiSans in Settings → Appearance → Font; the option notes the data cost.

## v3.0.6

### Stability fixes
- Fixed the web build never opening on slow networks: it used to give up after 10 seconds and stay on the error screen, which also meant the cache never filled, so every later launch failed too. A slow network now just shows "Loading…" and keeps waiting, up to 60 seconds.
- Less to download on first load: iPhone and newer Android no longer fetch the full compatibility polyfill set.
- The offline cache is filled earlier, so the second launch is noticeably faster.
- Failure messages are device-aware: iPhone no longer tells you to update Android System WebView.
- Startup diagnostics now record which step it stopped at.

## v3.0.5

### Interface
- On the iPhone home-screen build, "back" is an edge swipe, not a button. Swiping now closes the current layer (settings, dialogs, sidebar, chat); once on the home screen another swipe does nothing — no more "press back again to exit" prompt and no more being thrown out of the app.
- Android and desktop browsers still have a back key, so "press back again on the home screen to exit" stays.

### Stability fixes
- Some Android browsers (e.g. Xiaomi's built-in browser) close the app themselves when they decide there is nothing left to go back to, before any page code runs. On those, use the Android installer; Chrome's "Add to Home screen" is not affected.

## v3.0.4

### Stability fixes
- Fixed the web / add-to-home-screen build leaving the app after two quick back presses. Between a back press and the app being notified there is a short gap (22–650 ms measured); with only one guard entry, a second press inside that gap made the browser think there was nothing left to go back to and close the app. Two guard entries are now kept, so the extra press still lands inside the app. Verified on Android 17: presses 0–150 ms apart no longer exit.
- History length stays constant and no longer grows with use.
- Confirming "press back again to exit" now really leaves instead of being pulled back in.

## v3.0.3

### Stability fixes
- Every back press in the web build now re-arms the history guard first, so a consumed entry can no longer make the next press exit; the outermost level asks for one more press before leaving.
- The guard is also restored when the app returns from the background or the back-forward cache.

## v3.0.2

### Stability fixes
- The web build now restores its back guard when it returns from the background, from the back-forward cache, or after being suspended, so a single back press can no longer make the next one exit.
- Back at the outermost level still needs a second press within two seconds; the version shown in Settings → About FreeSeek tells you whether the web build has updated.

## v3.0.1

### Stability fixes
- Fixed the web build and installed PWA closing as soon as the system back gesture was used: back now closes settings pages, dialogs, search and the sidebar in turn, then returns to the welcome screen, and only asks for one more press at the outermost level instead of leaving the app immediately.
- Back at the outermost level now needs a second press within two seconds, and each back press logs which layer it hit so a stuck sidebar or welcome screen can be diagnosed.

## v3.0.0

### A note from the author
- For the past days I have been working on one thing: making FreeSeek usable on a computer and on an iPhone. Both finally work: Windows now has a real installer, and iPhone needs no signing at all.
- FreeSeek has no paid tier, no membership and no in-app purchases. You bring your own API key, and features and limits depend only on that key. I do not earn anything from your usage.
- One thing to be clear about: the "Top up API" button opens the official DeepSeek top-up page. The money goes to DeepSeek and has nothing to do with me.

### Interface and input
- Sidebar: search and new chat share one row, with the New chat button at the right. Regular chats and Agent chats use different icons, and can be sorted by time or type with pinned chats always first.
- Settings → Chat preferences now has a Start page choice: reopen the last conversation, or go straight to a new chat.
- Settings → Chat preferences now has an Enter key choice: send on Enter, or insert a line break, matching your input method.
- Settings home: phones exit with the back gesture, while the desktop layout keeps only the rail back button. Memory & Agent is marked as experimental.
- Appearance offers the default font or the system font, four text sizes, and the accent colour is now consistent in both themes.

### Desktop release
- New Windows x64 client: local chat history, long conversation compression, third-party models, web search, speech, camera and diagnostic export, matching the phone app. Installer: https://github.com/WikG1018/FreeSeekApp/releases/latest

### iPhone / iPad
- No Apple signing needed: open the web app at https://wikg1018.github.io/FreeSeekApp/ in Safari, tap Share → Add to Home Screen, and it opens full screen from its icon and still loads its shell offline.

### Agent and memory (in testing)
- Agent and memory are still in testing and can behave unreliably: a run may stop early, retry, or return incomplete results. If you hit a problem, export a diagnostic bundle from Settings → About FreeSeek.
- New chats can be a regular chat or an Agent chat. The Agent toolbar offers tasks, plans and goals: plans are approved before running, goals take completion criteria and a budget, and background runs can be watched or stopped from the Android notification or the Windows tray.
- The plan expands above the composer with the current step, what was read and why something failed. Tool calls follow the answer and thinking stays collapsed. Usage accumulates per model request and saved artifacts are kept.
- Automatic memory is off by default. When enabled it saves and updates long-term preferences, which can be inspected, undone or deleted, and paused per conversation; memory usage is reported separately.
- Tool settings manage the search, web, GitHub, attachment, calculation and file generation tools available to the Agent. Skills can be imported, MCP servers connected and sub-agents used for review, and outgoing tool calls show what will be sent before they run.

### Agent files and results
- The Agent can run JavaScript tests and an isolated web preview on the device, edit local projects, inspect and undo changes, and export patches, adjust 3D part sizes, check meshes and save GLB or STL.
- Generated files are grouped by turn under Results and can be previewed, shared, saved, or reused in the next turn.
- Word, Excel, PDF and PPTX handled by the Agent can be viewed in their original layout: pages, zoom, find and formulas. Excel and CSV support filtering, grouping and summaries, and attachments support local text and DOCX parsing.
- On Windows, an installed LibreOffice can render complex Office pages, with the built-in reader used when no engine is available.

### Stability fixes
- Fixed the white screen when the app starts from a notification: a late system splash view is now removed immediately. Before this it could stay above the interface, which looked like a permanent white screen after tapping a notification.
- Tapping a reply-ready notification returns to that conversation. It still works after the process was killed, and tapping the same notification twice no longer breaks the route.
- A long document no longer fails the whole turn: the official API parses documents into text with a 32k cap, so the app now resends that turn with the text parsed on the device while the original attachment stays in the conversation.
- Oversized requests now show a translated explanation with the token counts reported by the model service. The context panel separates compressible history from a message that is itself too large, and suggests splitting the attachment or sending in several messages.
- A missing conversation index is rebuilt from local records. Backups are read and written in chunks, imports show progress and replace data only after validation.
- Diagnostic bundles record the phase and timing of startup, storage, model requests, attachments, updates and sharing, and keep the key evidence.

### Other
- Completed the English interface: built-in personas, provider presets, narrow labels and English release notes.
- Fixed third-party models being unable to send text when continuing an old conversation whose original attachments are missing.
