// 测试入口替代了 src/bootstrap.ts，这里直接引入全套补丁：
// 生产构建按能力按需加载（见 bootstrap.ts），测试要覆盖「老 WebView 缺 API」的场景。
import '../../src/polyfills.js'
import { readNativeBrowser } from '../../src/services/tasks/nativeBrowser.js'
import '../../src/compatibility.js'
import { createId } from '../../src/utils/id.js'
import { readJsonEntry } from '../../src/services/chat/history/readJson.js'
import { writeArchive } from '../../src/services/chat/history/zipWriter.js'
import { toIndexEntry } from '../../src/services/chat/history/toArchive.js'
import * as personas from '../../src/services/personas.js'
import * as assistantLibrary from '../../src/services/assistants/library.js'
import * as assistantMemory from '../../src/services/assistants/memory.js'
import * as preferenceRules from '../../src/services/assistants/automaticRules.js'
import * as goalKernel from '../../src/services/tasks/goalKernel.js'
import { createTaskTools } from '../../src/services/tasks/tools.js'
import { streamWithTaskTools } from '../../src/services/api/searchTool.js'
import { compactTaskResults } from '../../src/services/api/toolProtocols.js'
import * as taskArtifacts from '../../src/services/tasks/artifacts.js'
import * as agentExtensions from '../../src/services/tasks/extensions.js'
import * as deviceRuntime from '../../src/services/tasks/deviceRuntime.js'
import * as workspaces from '../../src/services/tasks/workspaces.js'
import { normalizeProviderUsage } from '../../src/services/api/providerUsage.js'
import { en } from '../../src/i18n/en.js'
import { zh } from '../../src/i18n/zh.js'
import * as taskAttachments from '../../src/services/tasks/attachments.js'
import * as branches from '../../src/services/chat/branches.js'
import * as diagnostics from '../../src/services/diagnostics/log.js'
import * as multipart from '../../src/services/api/multipart.js'
import * as diagnosticBundle from '../../src/services/diagnostics/export.js'
import * as image from '../../src/services/image.js'
import * as speech from '../../src/services/api/speech.js'
import { sumMessageUsage } from '../../src/services/chat/usage.js'
import type { Session, UserMessage, AssistantMessage } from '../../src/services/chat/types.js'
import type { MessageUsage, StopReason } from '../../src/services/api/types.js'
import { readCompressionInput } from './compression-payload.mjs'

const user = (id: string, content: string, patch: Partial<UserMessage> = {}): UserMessage => ({
  id,
  role: 'user',
  content,
  files: [],
  createdAt: Date.now(),
  ...patch,
})
const assistant = (
  id: string,
  text: string,
  patch: Partial<AssistantMessage> = {}
): AssistantMessage => ({
  id,
  role: 'assistant',
  blocks: [{ type: 'text', text }],
  status: 'done',
  prefix: true,
  model: 'deepseek-flash',
  createdAt: Date.now(),
  ...patch,
})
const session = (patch: Partial<Session> = {}): Session => ({
  id: createId(),
  title: 'Regression',
  createdAt: Date.now(),
  updatedAt: Date.now(),
  messages: [],
  ...patch,
})
const seed = async (sessions: Session[], files: db.StoredFile[] = []) => {
  for (const session of sessions) {
    await db.saveSession(session)
  }
  await db.saveFiles(files)
  store.useChatStore.setState({
    sessions: sessions.map((s) => ({
      id: s.id,
      title: s.title,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    })),
    sessionCache: Object.fromEntries(sessions.map((s) => [s.id, s])),
    activeId: sessions[0]?.id ?? null,
  })
}
const waitIdle = async () => {
  const deadline = Date.now() + 10000
  while (Object.keys(store.useChatStore.getState().streaming).length) {
    if (Date.now() > deadline) {
      throw new Error('Reply did not settle')
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
const response = (
  text = 'Mock answer',
  usage: MessageUsage = {
    input_tokens: 2,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    output_tokens: 2,
  },
  stopReason: StopReason = 'end_turn'
) =>
  new Response(
    [
      { type: 'message_start', message: { usage: { ...usage, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: stopReason }, usage },
      { type: 'message_stop' },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(''),
    { headers: { 'Content-Type': 'text/event-stream' } }
  )
import * as taskReaderWeb from '../../src/services/tasks/web.js'
import * as taskReaderBrowser from '../../src/services/tasks/browser.js'
import * as db from '../../src/services/chat/db.js'
import * as historyVault from '../../src/services/chat/historyVault.js'
import * as store from '../../src/services/chat/store.js'
import * as settings from '../../src/services/settings.js'
import * as providers from '../../src/services/providers.js'
import * as providerClient from '../../src/services/api/providerClient.js'
import { testProviderTools } from './toolProbe.js'
import * as providerContent from '../../src/services/api/providerContent.js'
import { requestedHistoryFiles } from '../../src/services/chat/attachmentRecall.js'
import * as providerTransport from '../../src/services/api/providerTransport.js'
import * as diagnosticShare from '../../src/services/shareDiagnostics.js'
import * as drafts from '../../src/services/chat/drafts.js'
import * as uploads from '../../src/services/attachments.js'
import * as reply from '../../src/services/chat/reply.js'
import * as compression from '../../src/services/chat/contextCompression.js'
import * as compressionBudget from '../../src/services/chat/compressionBudget.js'
import * as backup from '../../src/services/chat/backup.js'
import * as usage from '../../src/services/usage.js'
import * as screenTime from '../../src/services/screenTime.js'
import * as update from '../../src/services/update.js'
import * as client from '../../src/services/api/client.js'
import * as sse from '../../src/services/api/sse.js'
import * as readAloud from '../../src/services/speech/readAloud.js'
import * as roleMarkers from '../../src/services/speech/roleMarkers.js'
import * as roleTable from '../../src/services/speech/roleTable.js'
import * as roleVoiceBridge from '../../src/services/speech/roleVoiceBridge.js'
import * as chatView from '../../src/services/chat/view.js'
import * as roleVoiceProfile from '../../src/services/speech/roleVoiceProfile.js'
import * as historyCheckpoint from '../../src/services/chat/historyCheckpoint.js'
import { readNativeSession } from '../../src/services/chat/history/nativeSchema.js'
import * as searchPanel from '../../src/components/search/searchPanelState.js'
import { openContextSummary } from '../../src/components/messages/ContextSummary.js'
import * as mobileSider from '../../src/components/sider/mobileSiderState.js'
import * as syncArchive from '../../src/services/sync/archive.js'
import * as sync from '../../src/services/sync/index.js'
import * as settingsDialog from '../../src/components/settings/settingsDialogState.js'
import { toSessionFile } from '../../src/services/chat/history/toArchive.js'
import { toLocalSession } from '../../src/services/chat/history/toLocal.js'
import { exportArchive } from '../../src/services/chat/history/exportArchive.js'
import { importArchive } from '../../src/services/chat/history/importArchive.js'
import {
  stageArchiveFile,
  useDiskForArchive,
} from '../../src/services/chat/history/stageArchiveFile.js'
import { readArchive, readEntry } from '../../src/services/chat/history/zipReader.js'
import { renderMermaid } from '../../src/services/markdown/mermaid.js'
import { createSearchTextDecoder, searchText } from '../../src/components/sider/searchText.js'

Object.assign(window, {
  __audit: {
    createSearchTextDecoder,
    searchText,
    taskReaderWeb,
    taskReaderBrowser,
    readNativeBrowser,
    db,
    store,
    settings,
    providers,
    providerClient: { ...providerClient, testProviderTools },
    providerContent,
    requestedHistoryFiles,
    providerTransport,
    diagnosticShare,
    drafts,
    uploads,
    reply,
    compression,
    compressionBudget,
    readCompressionInput,
    backup,
    usage,
    screenTime,
    update,
    client,
    sse,
    readAloud,
    roleMarkers,
    roleTable,
    roleVoiceBridge,
    chatView,
    roleVoiceProfile,
    historyCheckpoint,
    readNativeSession,
    settingsDialog,
    searchPanel,
    openContextSummary,
    mobileSider,
    syncArchive,
    sync,
    toSessionFile,
    toLocalSession,
    exportArchive,
    importArchive,
    stageArchiveFile,
    useDiskForArchive,
    readArchive,
    readEntry,
    renderMermaid,
    writeArchive,
    toIndexEntry,
    personas,
    localization: async () => ({
      ...(await import('../../src/i18n/locales.js')),
      ...(await import('../../src/i18n/catalog.js')),
      ...(await import('../../src/components/personas/PersonaIdentity.js')),
      ...(await import('../../src/i18n/numbers.js')),
      ...(await import('../../src/services/speech/geminiVoices.js')),
      ...(await import('../../src/services/speech/roleVoicePrompt.js')),
      ...(await import('../../src/services/chat/latestReminder.js')),
      ...(await import('../../src/services/language/commands.js')),
      ...(await import('../../src/i18n/zh.js')),
      ...(await import('../../src/i18n/en.js')),
    }),
    assistantLibrary,
    historyVault,
    assistantMemory,
    preferenceRules,
    taskArtifacts,
    photoSearch:()=>import('../../src/services/api/search.js'),
    photoShare:()=>import('../../src/services/chat/conversationShare.js'),
    pictureMedia:()=>import('../../src/services/api/pictureMedia.js'),
    pictureIntent:()=>import('../../src/services/api/imageSearch.js'),
    photoPreview:()=>import('../../src/services/tasks/documentPreview.js'),
    photoWord:()=>import('docx-preview'),
    goalKernel, createTaskTools, streamWithTaskTools, compactTaskResults,
    animation: () => import('../../src/services/tasks/animation.js'),
    model3d: () => import('../../src/services/tasks/model3d.js'),
    agentExtensions,
    deviceRuntime,
    workspaces,
    normalizeProviderUsage,
    messages: { en, zh },
    taskAttachments,
    sumMessageUsage,
    fixtures: { user, assistant, session },
    seed,
    waitIdle,
    response,
    branches,
    diagnostics,
    multipart,
    diagnosticBundle,
    image,
    speech,
    readJsonEntry,
  },
})
await (window as Window & { __seedReady?: Promise<void> }).__seedReady
await import('../../src/main.tsx')
