import { displayLocale } from '../../i18n/numbers.js'
import { isTranslationKey, translate, type TranslationMessage } from '../../i18n/index.js'
import { classifyStatus, describeKnownApiError } from '../api/errors.js'
import { contextWasRejected, isCompressionFailure } from './contextCompression.js'
import type { AssistantMessage } from './types.js'
import { supportsOfficialChatExtensions } from '../api/types.js'

export type Notice = {
  text: string
  /** 模板答复使用正文样式；其余统一为红色错误提示。 */
  presentation?: 'response'
  /** 需要用户处理的问题附带的操作 */
  action?: 'apiKey' | 'searchKey' | 'topUp' | 'openCodeConsole' | 'newChat' | 'compression'
}

export const contextReplyWasRejected = (message?: TranslationMessage) =>
  contextWasRejected(message) ||
  (message?.key === 'compressionRefusalTooLong' && message.params?.recoverContext === 1)

/** Old releases saved the official single-turn rejection as a full context-window error. */
export const previousOfficialTurnLimit = (reply: AssistantMessage) => {
  const local = reply.error?.localMessage
  const params = local?.params
  return reply.status === 'error' && (!reply.connection || reply.connection.providerId === 'deepseek') &&
    supportsOfficialChatExtensions(reply.model ?? reply.responseModel ?? '') &&
    (local?.key === 'compressionStillTooLong' || local?.key === 'compressionInputLarge' || local?.key === 'replyContextTooLong') &&
    (local?.key === 'replyContextTooLong' || params?.rejectionKey === 'replyContextTooLong') &&
    Number(params?.contextLimitTokens) === 32768 && Number(params?.requestedTokens) > 32768
}

// 导入的历史可能来自旧版本，计数不一定是数字；非数字原样展示，避免出现 NaN。
const formatCount = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString(displayLocale()) : String(value)

const getTemplateText = (reply: AssistantMessage) =>
  reply.blocks
    .map((block) => (block.type === 'text' && block.isTemplate ? block.text : ''))
    .join('')

const localizeErrorText = (text: string) => {
  const local = describeKnownApiError(text)
  return local ? translate(local.key, local.params) : text
}

// Use the same explanation in the conversation and the paused send queue.
// Never infer the cause of an old error from the device's current network.
export const replyFailureDetail = (reply: AssistantMessage): TranslationMessage | undefined => {
  const error = reply.error
  if (!error) {
    return
  }
  const { kind, status, localMessage: local } = error
  if (kind === 'network' || kind === 'interrupted') {
    if (error.offline && (!local || [
      'streamIdleTimeout', 'streamProgressTimeout', 'streamConnectionLost',
      'providerNetworkError', 'providerInterrupted',
    ].includes(local.key))) {
      return { key: 'replyDeviceOffline' }
    }
    if (local?.key === 'streamProgressTimeout' && !reply.blocks.some((block) =>
      block.type === 'text' ? block.text.trim() :
        block.type === 'thinking' ? block.thinking.trim() : true
    )) {
      return { key: 'replyNoContentTimeout' }
    }
    if (kind === 'network' && (!local || local.key === 'providerNetworkError')) {
      return { key: 'replyConnectionFailed' }
    }
  }
  if (kind === 'http' && local?.key !== 'replyInsufficientBalance') {
    if (status === 504 || status === 524) {
      return { key: 'replyServiceTimeout' }
    }
    if (status === 408) {
      return { key: 'replyRequestTimeout' }
    }
    if (status === 429) {
      return { key: 'replyRateLimited' }
    }
    if (status && status >= 500) {
      if (local?.key === 'replyServiceTimeout' || local?.key === 'completionServerBusyToast') {
        return local
      }
      return { key: status === 529 ? 'completionServerBusyToast' : 'replyServiceUnavailable' }
    }
  }
  return local
}

/** 回复出错或未正常结束时展示的提示 */
export const describeReply = (reply: AssistantMessage): Notice | null => {
  if (reply.status === 'error' && reply.error) {
    const { kind, status } = reply.error
    const localMessage = replyFailureDetail(reply)
    if (previousOfficialTurnLimit(reply)) {
      return { text: translate('replyTurnLegacy') }
    }
    // 导入的历史可能来自不同版本；不识别的文案沿用保存时的原文。
    const message =
      localMessage && isTranslationKey(localMessage.key)
        ? translate(localMessage.key, localMessage.params)
        : localizeErrorText(reply.error.message)
    // 历史补传错误刷新后仍需说明原因，恢复沿用附件卡片或重新生成。
    if (kind === 'upload') {
      return {
        text: message || translate('uploadFileStatusFailed'),
        action: status === 401 ? 'apiKey' : status === 402 ? 'topUp' : undefined,
      }
    }
    if (kind === 'network') {
      return { text: localMessage && isTranslationKey(localMessage.key) ? message : translate('replyConnectionFailed') }
    }
    if (kind === 'interrupted' && !message) {
      return { text: translate('providerInterrupted') }
    }
    if (localMessage?.key === 'providerOpenCodeGoQuota' ||
      localMessage?.key === 'providerOpenCodeGoForbidden' ||
      localMessage?.key === 'providerOpenCodeGoUnauthorized') {
      return { text: message, action: 'openCodeConsole' }
    }
    if (
      localMessage &&
      (['compressionSuggested', 'compressionUnavailable'].includes(localMessage.key) ||
        isCompressionFailure(localMessage.key))
    ) {
      return { text: message, action: 'compression' }
    }
    // 单条消息/附件本身超限时压缩帮不上忙，但仍要把服务端计数说清楚。
    const rejectedContext = contextReplyWasRejected(localMessage)
    const lengthWithoutRecovery = localMessage?.key === 'compressionInputLarge' ||
      (localMessage?.key === 'compressionRefusalTooLong' && !rejectedContext)
    if (rejectedContext || lengthWithoutRecovery) {
      const { requestedTokens, contextLimitTokens, requestDocumentCount, documentLimit } =
        localMessage?.params ?? {}
      const detail =
        requestedTokens && contextLimitTokens
          ? translate('contextUsageReportedCounts', {
              count: formatCount(requestedTokens),
              limit: formatCount(contextLimitTokens),
            })
          : requestDocumentCount && documentLimit
            ? translate('contextUsageDocumentCount', {
                count: requestDocumentCount,
                limit: documentLimit,
              })
            : localMessage?.key === 'replyContextTooLong'
              ? translate('contextUsageMissingRequest')
              : ''
      return {
        text: detail ? message + ' ' + detail : message,
        action: lengthWithoutRecovery ? undefined : 'newChat',
      }
    }
    if (localMessage && /^(?:photo|thirdPartySearch)/.test(localMessage.key)) {
      if (localMessage.key === 'photoKey' || localMessage.key === 'thirdPartySearchMissingKey') {
        const official = reply.connection?.providerId === 'deepseek' && supportsOfficialChatExtensions(reply.model ?? '')
        return { text: message, action: official ? 'apiKey' : 'searchKey' }
      }
      if (localMessage.key === 'photoBalance') { return { text: message, action: 'topUp' } }
      return { text: message }
    }
    switch (localMessage?.key === 'replyInsufficientBalance' ? 'insufficientBalance' : classifyStatus(status)) {
      case 'unauthorized':
        return { text: translate('replyInvalidApiKey'), action: 'apiKey' }
      case 'insufficientBalance':
        return reply.connection && reply.connection.providerId !== 'deepseek'
          ? { text: translate('providerInsufficientBalance') }
          : { text: translate('replyInsufficientBalance'), action: 'topUp' }
      case 'rateLimited':
        return { text: translate('replyRateLimited') }
      case 'serverBusy':
        return { text: kind === 'http' ? message : translate('completionServerBusyToast') }
      default:
        return message ? { text: message } : null
    }
  }
  const template = getTemplateText(reply)
  // 归档不带结构化错误，错误文案保存在模板中，仍按错误提示展示。
  if (reply.status === 'error' && template) {
    return { text: localizeErrorText(template) }
  }
  if (reply.stopReason === 'refusal') {
    // 导入的拒绝回复优先展示归档中的模板，普通正文仍不可展示。
    return { text: template || translate('replyRefused'), presentation: 'response' }
  }
  if (template) {
    return { text: template, presentation: 'response' }
  }
  return null
}
