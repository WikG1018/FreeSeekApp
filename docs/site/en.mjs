export const en = {
  lang: 'en',
  alt: '简体中文',
  app: 'FreeSeek',
  headline: ['Pick up the story.', 'Hear every voice.'],
  title: 'FreeSeek – Open-source DeepSeek & AI Chat Client',
  description:
    'Import DeepSeek chats, keep writing with your own API key, and give every character a voice with MiMo or Gemini. Available on Android, Windows, and the web.',
  intro:
    'Bring your DeepSeek conversations into FreeSeek, an open-source AI chat client. Continue a chapter with your own API key, then hear the narrator and each character in a different voice.',
  appTitle: 'FreeSeek Web – Chat with your own API key',
  appDescription:
    'Read imported DeepSeek or FreeSeek chats in your browser. Bring your own API key to send messages. Chats stay in this browser by default.',
  noScript:
    'Chat requires JavaScript. You can still explore FreeSeek, download the app or read the guides.',
  demo: 'See it in action',
  guides: 'Guides',
  home: 'Overview',
  skip: 'Skip to content',
  open: 'Try online',
  android: 'Get Android',
  windows: 'Get Windows',
  release: 'All releases and checksums',
  price: 'Free and open source. Read imports without a key. Your provider bills you for API use.',
  label: 'Choose a feature',
  scenes: [
    [
      'Find a chat',
      'Find a chapter with a single line.',
      'Search your conversations for a name or a line of dialogue. Open the matching message, then branch from a reply to try a new ending without changing the original.',
      'android-history-search',
      'Searching past chats and opening a matching message',
      'import-deepseek',
    ],
    [
      'Character voices',
      'Give the narrator and cast different voices.',
      'Try a bright voice for June and a gravelly one for Captain Reed. Choose Xiaomi MiMo or Google Gemini, audition each character, and listen while the next scene takes shape.',
      'android-role-voices',
      'Character voices for June, Theo and Captain Reed in Letters by the sea',
      'mimo-tts',
    ],
    [
      'Mobile Agent',
      'Plan a book club. Leave with three files.',
      'Ask Agent for an invitation, an agenda and a sign-up sheet. Preview the files on your phone before saving or sharing them. You’ll need a model that supports tools.',
      'android-agent-results',
      'HTML invitation, Markdown agenda and CSV sign-up sheet in the book club chat',
      'mobile-agent',
    ],
  ],
  demoTitle: 'A closer look at FreeSeek',
  zoom: 'Open the example at full size.',
  guideHeading: 'What would you like to do?',
  instructions: 'See the steps',
  availability:
    'FreeSeek supports 13 languages on Android, Windows, and the web. Follow your system language or choose a different one in the app.',
  handbook: 'Full user guide',
  downloads: 'Get FreeSeek',
  next: 'Read next',
  fee: 'Costs and permissions',
  sample: 'Try this prompt',
  pricing: 'https://mimo.mi.com/docs/en-US/price/pay-as-you-go',
  scopeTitle: 'Where do my chats go?',
  scope:
    'Chats and attachments stay on this device by default. Sending a request shares the relevant messages and attachments with your provider. Export a ZIP or opt in to cloud or local network sync. Memory and Agent are off by default.',
  billTitle: 'What does FreeSeek cost?',
  bill: 'FreeSeek is free. Pay your model provider directly for API use. In-app costs are estimates. Xiaomi currently offers MiMo V2.5 speech synthesis at no charge for a limited time. Chat models have separate rates.',
  offer: 'Check Xiaomi’s current terms',
  install:
    'Choose the APK for Android or the x64 installer for Windows. Web access depends on your provider’s browser policy.',
  disclaimer:
    'FreeSeek is an independent client based on DeepSeek chat-demo. It is not affiliated with DeepSeek.',
  stories: [
    {
      slug: 'import-deepseek',
      title: 'Hit a DeepSeek usage limit? Bring your chats to FreeSeek',
      description:
        'Export a DeepSeek chat as a ZIP, merge it with local conversations and continue the same story using your own API key.',
      lead: 'You can move the conversation even if the app has stopped taking new messages. DeepSeek’s app limits and API billing are separate. Importing history leaves the original account limit in place.',
      shot: 'android-backup-duplicates',
      alt: 'Choose Keep local or Use backup for each duplicate before merging chats',
      steps: [
        [
          'Export from DeepSeek',
          'In the official DeepSeek app, open Settings → Data management and request a chat export. Keep the ZIP intact. There’s no need to extract it or send a JSON file to a model.',
        ],
        [
          'Open the ZIP in FreeSeek',
          'Choose the import option on first launch, or go to Settings → Data management → Import chat history. Keep FreeSeek in the foreground for large archives. You can reopen progress from Data management.',
        ],
        [
          'Decide which version to keep',
          'New chats join the existing list. Different chats with the same title can coexist. If IDs match, compare timestamps and choose Keep local or Use backup for each duplicate, then Merge and import. When in doubt, keep the local version.',
        ],
        [
          'Continue in the original thread',
          'Search the sidebar for a character’s name or a line from the last scene. Check the last exchange, verify your key in Settings → API service, then return to that chat. If the export didn’t include an original attachment, attach it again when needed.',
        ],
      ],
      exampleAt: 3,
      example:
        'Which two clues from the previous chapter are still unresolved? Wait for me to pick one before writing the next scene.',
      note: 'Selecting the ZIP and reading your old chats are local actions. Sending a message shares the relevant context with your model provider and uses its API allowance. A long thread may need a summary first.',
      links: [['DeepSeek API pricing', 'https://api-docs.deepseek.com/quick_start/pricing/']],
      next: 'deepseek-api-key',
    },
    {
      slug: 'mimo-tts',
      title: 'Read a DeepSeek story aloud with Xiaomi MiMo TTS',
      description:
        'Set up character voices in FreeSeek, test the narrator and two speakers, and keep a character’s voice consistent across nicknames.',
      lead: 'Start with a short exchange. You should be able to tell June and Captain Reed apart before you ask the model for a full chapter.',
      shot: 'android-role-voices',
      alt: 'The character list and Read aloud as it writes switch at the top of a chat',
      steps: [
        [
          'Choose Character voices',
          'Open Settings → Chat preferences → Read-aloud mode. Choose Character voices, then open Speech service. You can keep DeepSeek as the chat model and use Xiaomi MiMo for speech.',
        ],
        [
          'Connect your MiMo key',
          'Reuse a saved MiMo connection or create a key from Xiaomi’s link below. For story narration, choose Pay-as-you-go API with a key from that link. Token Plan is for coding tools. Start with the default speech models.',
        ],
        [
          'Listen to a short scene',
          'Use Preview narrator and Preview lead character before saving. Send the sample prompt below, then choose Read aloud on the new reply. Enable Read aloud as it writes to listen during generation.',
        ],
        [
          'Keep a character’s voice consistent',
          'Open the character list at the top of the chat. Add “the captain” as an alias for Captain Reed, then edit the voice description and listen again. A manually chosen voice takes priority. You can have several leads.',
        ],
      ],
      exampleAt: 2,
      example:
        'Write a scene at a lighthouse. June asks Captain Reed who wrote the letter. Give them two lines each, identify each speaker and include a short line of narration.',
      note: 'Voice previews and playback send the text and voice instructions to the speech provider. Xiaomi currently offers MiMo V2.5 speech synthesis free for a limited time. Writing a scene or rewriting a description can still incur chat model charges.',
      links: [
        ['Create a Xiaomi API key', 'https://platform.xiaomimimo.com/#/console/api-keys'],
        ['Xiaomi MiMo pricing', 'https://mimo.mi.com/docs/en-US/price/pay-as-you-go'],
      ],
      next: 'import-deepseek',
    },
    {
      slug: 'sync-android-windows',
      title: 'Sync AI chats between Android and Windows',
      description:
        'Pair nearby devices directly or use an encrypted copy on your WebDAV drive. Verify the latest reply and attachments on the second device.',
      lead: 'For a one-time move, export a ZIP. To keep using both devices, open Settings → Data management → Device sync on each. Back up both devices first, then pick one of the two methods below.',
      shot: 'android-sync',
      alt: 'Device sync with My cloud drive, Local network sync and optional shared memories',
      steps: [
        [
          'Nearby devices on the same network',
          'Enable Local network sync on both devices. Choose Start sync on one and Join sync on the other. Scan or paste the pairing code within two minutes. Compare the digits before choosing Numbers match on both.',
        ],
        [
          'Different networks or different schedules',
          'Open My cloud drive and turn on Enable cloud sync. Choose Nutstore or Custom WebDAV. Enter the HTTPS WebDAV endpoint, account and app password. A NAS dashboard or file sharing URL won’t work as an endpoint.',
        ],
        [
          'For cloud sync, use a separate password',
          'Choose a sync password of at least 10 characters to encrypt your copy. Keep it safe. You need it to decrypt the data. Choose Sync now on the phone and confirm the password, then repeat on Windows using the same drive and sync password.',
        ],
        [
          'Verify the transfer',
          'Check the latest reply and attachments on the second device. Automatic cloud sync needs a successful first sync. For automatic local sync, trust each device on the other and open both apps on the same network. Skip trust for a one-time transfer.',
        ],
      ],
      note: 'Sync is opt-in. You can paste a code instead of granting camera access. Your storage provider may charge for storage. Conflicting edits keep both versions. Deleting a chat on one device leaves the other copy. Configure API keys separately and enable shared memories on both devices if wanted.',
      links: [],
      next: 'deepseek-api-key',
    },
    {
      slug: 'deepseek-api-key',
      title: 'Set up a DeepSeek API key in a third-party chat client',
      description:
        'Create a key on the DeepSeek platform, verify it in FreeSeek and test a short reply. Check invalid credentials, balance and browser access.',
      lead: 'An API key lets FreeSeek use your model account. If you just want to read a chat archive, you can skip this step until you’re ready to send a message.',
      shot: 'android-api-service',
      alt: 'The DeepSeek API key field and Verify and save button in API service',
      steps: [
        [
          'Create the key on DeepSeek’s platform',
          'Sign in with the official link below. Open API Keys, create a key and store it securely. Complete any account checks or top-ups on the provider’s website.',
        ],
        [
          'Paste it into FreeSeek',
          'Go to Settings → API service. Paste the key in the DeepSeek field and choose Verify and save. Keep the key out of messages and screenshots.',
        ],
        [
          'Send a short test',
          'Select an available model such as DeepSeek Flash. Start a new chat and ask it to reply with just “Connected”. Expand the usage line below the reply to inspect this request.',
        ],
        [
          'If the connection fails',
          'For an invalid key, check for missing characters or a revoked key. For insufficient funds, check your API balance. If it fails only in the browser, check cross-origin access or try the installed app.',
        ],
      ],
      note: 'The provider uses the key to authenticate your requests. Revoke a leaked key immediately and issue a new one. Your provider handles billing directly. FreeSeek displays estimates and never collects API payments.',
      links: [
        ['Create a DeepSeek key', 'https://platform.deepseek.com/api_keys'],
        ['Official usage dashboard', 'https://platform.deepseek.com/usage'],
        ['DeepSeek pricing', 'https://api-docs.deepseek.com/quick_start/pricing/'],
      ],
      next: 'mimo-tts',
    },
    {
      slug: 'mobile-agent',
      title: 'Complete a task with FreeSeek Agent on your phone',
      description:
        'Use an Android phone to prepare an invitation, an agenda and a sign-up sheet. Review the plan before running it and inspect the finished files.',
      lead: 'Suppose you’re hosting a book club on Saturday. Define what each guest and the host will need, then let Agent prepare the files for your review.',
      shot: 'android-agent-results',
      alt: 'A book club chat with an HTML invitation, Markdown agenda and CSV sign-up sheet',
      steps: [
        [
          'Start an Agent chat on Android',
          'Go to Settings → Memory & Agents and turn on Enable Agent mode choice. Start a new chat, select Agent and use a model that supports tool calls. Check that the tools you need for file creation are enabled.',
        ],
        [
          'Review the plan',
          'Choose Plan and send the prompt below. Check the time, file formats and sign-up fields. Choose Request changes to shorten the event to 45 minutes, for example. Check the revised steps, then select Execute this plan.',
        ],
        [
          'Follow the work',
          'The plan control above the composer shows the checklist. Open steps in the reply for details. If Agent asks a question, select your answer and submit it. You can pause the task.',
        ],
        [
          'Check the files before sharing',
          'Open the files at the top of the chat. Check that the invitation gives the right time and place, the agenda fits the session and the sign-up sheet has the right columns. Save the originals before sharing.',
        ],
      ],
      exampleAt: 1,
      example:
        'Plan a book club at the riverside bookstore on Saturday at 4 pm. Make an HTML invitation, a 60-minute agenda and a CSV sign-up sheet with nickname and book title only. Show me the plan before starting.',
      note: 'Agent is off by default. One task may use several model requests. This example needs no cross-app access. Install the runtime only if a task needs Python or Node.js. Windows can display past Agent conversations and files. Start new tasks on a phone.',
      links: [],
      next: 'sync-android-windows',
    },
  ],
}
