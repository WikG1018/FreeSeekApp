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
  action?: 'apiKey' | 'topUp' | 'openCodeConsole' | 'newChat' | 'compression'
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
  typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : String(value)

const getTemplateText = (reply: AssistantMessage) =>
  reply.blocks
    .map((block) => (block.type === 'text' && block.isTemplate ? block.text : ''))
    .join('')

const localizeErrorText = (text: string) => {
  const local = describeKnownApiError(text)
  return local ? translate(local.key, local.params) : text
}

/** 回复出错或未正常结束时展示的提示 */
export const describeReply = (reply: AssistantMessage): Notice | null => {
  if (reply.status === 'error' && reply.error) {
    const { kind, status, localMessage } = reply.error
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
      return { text: localMessage ? message : translate('commonNetworkErrorToast') }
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
        return { text: translate('completionServerBusyToast') }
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
