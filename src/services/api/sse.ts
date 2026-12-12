/**
 * SSE（text/event-stream）解析，按 WHATWG 规范实现：
 * https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation
 *
 * 字节流 → UTF-8 解码 → 按 CRLF / LF / CR 切行 → 字段累积 → 空行派发事件。
 * 注释行（如服务端保活的 `: keep-alive`）直接忽略；`retry` 只对 EventSource 重连有意义，这里不处理。
 */

import { abortReason } from '../../utils/abort.js'

export type ServerSentEvent = {
  /** `event` 字段，缺省为 `message` */
  event: string
  /** 多行 `data` 以 `\n` 连接 */
  data: string
  /** 最近一次 `id` 字段 */
  lastEventId: string
}

const LINE_BREAK = /\r\n|\r|\n/g

export class ServerSentEventDecoder {
  private buffer = ''
  private data = ''
  private hasData = false
  private eventType = ''
  private lastEventId = ''

  constructor(private readonly maxEventChars = 2 * 1024 * 1024) {}

  get hasPendingData() {
    return this.hasData || Boolean(this.buffer && !this.buffer.startsWith(':'))
  }

  /** 输入一段已解码的文本，返回其中完整的事件 */
  push(text: string): ServerSentEvent[] {
    this.buffer += text
    const events: ServerSentEvent[] = []
    let lineStart = 0
    LINE_BREAK.lastIndex = 0
    for (let match = LINE_BREAK.exec(this.buffer); match; match = LINE_BREAK.exec(this.buffer)) {
      // 结尾的 CR 可能是 CRLF 的前半，等下一段再判断
      if (match[0] === '\r' && LINE_BREAK.lastIndex === this.buffer.length) {
        break
      }
      const event = this.processLine(this.buffer.slice(lineStart, match.index))
      if (event) {
        events.push(event)
      }
      lineStart = LINE_BREAK.lastIndex
    }
    this.buffer = this.buffer.slice(lineStart)
    if (this.buffer.length > this.maxEventChars) {
      throw new Error('SSE line exceeds size limit')
    }
    return events
  }

  /** 流结束：结尾的 CR 是完整的换行，其余未以空行结尾的事件按规范丢弃 */
  end(onDiscardedData?: () => void): ServerSentEvent[] {
    const event = this.buffer.endsWith('\r') ? this.processLine(this.buffer.slice(0, -1)) : null
    if (!event && (this.hasData || (this.buffer && !this.buffer.startsWith(':')))) {
      onDiscardedData?.()
    }
    this.buffer = ''
    this.data = ''
    this.hasData = false
    this.eventType = ''
    return event ? [event] : []
  }

  private processLine(line: string): ServerSentEvent | null {
    if (line === '') {
      return this.dispatch()
    }
    if (line.startsWith(':')) {
      return null
    }
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) {
      value = value.slice(1)
    }
    switch (field) {
      case 'data':
        this.data = this.hasData ? `${this.data}\n${value}` : value
        if (this.data.length > this.maxEventChars) {
          throw new Error('SSE event exceeds size limit')
        }
        this.hasData = true
        break
      case 'event':
        this.eventType = value
        break
      case 'id':
        if (!value.includes('\0')) {
          this.lastEventId = value
        }
        break
      default:
        break
    }
    return null
  }

  private dispatch(): ServerSentEvent | null {
    const event: ServerSentEvent | null = this.hasData
      ? { event: this.eventType || 'message', data: this.data, lastEventId: this.lastEventId }
      : null
    this.data = ''
    this.hasData = false
    this.eventType = ''
    return event
  }
}

/**
 * 逐个产出字节流中的 SSE 事件；流读完即结束。
 * 中止或调用方提前退出时取消读取以释放连接，不依赖底层网络把中止传到响应体。
 *
 * idleTimeoutMs：连接「静默看门狗」。移动网络下连接可能被悄悄挂起——
 * 不报错、不关闭、也永远不再来数据，界面就会一直转圈。
 * 超过该时长没有任何字节到达时取消读取并抛 StreamIdleTimeoutError。
 * progress：聊天协议提供有效进度和结束信号，保活分片沿用当前进度的期限。
 */
export const streamIdle = {
  /** 测试可注入较小的值；生产用 120 秒（搜索等服务器端工具可能让事件间隔较长） */
  timeoutMs: 120_000,
  longTimeoutMs: 300_000,
  progressTimeoutMs: 300_000,
  finishGraceMs: 5_000,
  reconnectGraceMs: 8_000,
  reconnectWaitMs: 30_000,
}

export const chatIdleTimeout = (extended: boolean) =>
  extended ? streamIdle.longTimeoutMs : streamIdle.timeoutMs

/** Chat protocols decide which events advance a reply and which explicitly end it. */
export class ChatStreamProgress {
  private deadline = performance.now() + streamIdle.progressTimeoutMs
  private finishing = false

  constructor(readonly recoverAfterOffline = false) {}

  get waitingForUsage() {
    return this.finishing
  }

  get remainingMs() {
    return Math.max(0, this.deadline - performance.now())
  }

  advance() {
    if (!this.finishing) {
      this.deadline = performance.now() + streamIdle.progressTimeoutMs
    }
  }

  finish() {
    if (!this.finishing) {
      this.finishing = true
      this.deadline = performance.now() + streamIdle.finishGraceMs
    }
  }
}

export class StreamIdleTimeoutError extends Error {
  constructor(
    readonly waitingFor: 'bytes' | 'progress',
    readonly receivedBytes: number
  ) {
    super(waitingFor === 'progress' ? 'Stream progress timeout' : 'Stream idle timeout')
    this.name = 'StreamIdleTimeoutError'
  }
}

/** Response headers arrived, but the transport could not read the body to completion. */
export class StreamReadError extends Error {
  constructor(readonly receivedBytes: number, override readonly cause?: unknown) {
    super('Response body stream disconnected')
    this.name = 'StreamReadError'
  }
}

export async function* readServerSentEvents(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
  idleTimeoutMs: number | null = streamIdle.timeoutMs,
  maxEventChars?: number,
  progress?: ChatStreamProgress,
  onDiscardedData?: () => void
): AsyncGenerator<ServerSentEvent> {
  const reader = stream.getReader()
  const onAbort = () => {
    reader.cancel(signal?.reason).catch(() => {})
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  // TextDecoder 默认会去掉开头的 BOM；stream: true 保证多字节字符跨分片时不被截断
  const textDecoder = new TextDecoder()
  const decoder = new ServerSentEventDecoder(maxEventChars)
  let finished = false
  let receivedBytes = 0
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let rejectRead: ((error: StreamReadError) => void) | undefined
  let offline = typeof navigator !== 'undefined' && navigator.onLine === false
  let waitingAfterReconnect = false
  const watchConnection = progress?.recoverAfterOffline && typeof window !== 'undefined'
  const clearReconnect = () => {
    clearTimeout(reconnectTimer)
    reconnectTimer = undefined
  }
  const onOffline = () => {
    offline = true
    waitingAfterReconnect = false
    clearReconnect()
  }
  const watchRecoveredRead = () => {
    if (!waitingAfterReconnect || !rejectRead || reconnectTimer !== undefined || progress?.waitingForUsage) {
      return
    }
    reconnectTimer = setTimeout(() => {
      const error = new StreamReadError(receivedBytes)
      rejectRead?.(error)
      void reader.cancel(error).catch(() => {})
    }, streamIdle.reconnectGraceMs)
  }
  const onOnline = () => {
    if (!offline) {
      return
    }
    offline = false
    waitingAfterReconnect = true
    watchRecoveredRead()
  }
  if (watchConnection) {
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
  }
  const clearIdle = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }
  }
  try {
    if (signal?.aborted) {
      throw abortReason(signal)
    }
    for (;;) {
      const byteWait = idleTimeoutMs ?? Infinity
      const progressWait = progress?.remainingMs ?? Infinity
      const wait = Math.min(byteWait, progressWait)
      const chunk = await new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
        rejectRead = reject
        watchRecoveredRead()
        if (wait < Infinity) {
          idleTimer = setTimeout(() => {
            if (progress?.waitingForUsage) {
              // A terminal reason arrived. Give trailing usage a bounded window before closing.
              resolve({ done: true })
              void reader.cancel().catch(() => {})
              return
            }
            const error = new StreamIdleTimeoutError(
              progressWait <= byteWait ? 'progress' : 'bytes',
              receivedBytes
            )
            reject(error)
            void reader.cancel(error).catch(() => {})
          }, wait)
        }
        reader.read().then(
          ({ done, value }) => resolve({ done, value }),
          (cause: unknown) => reject(signal?.aborted ? abortReason(signal) : new StreamReadError(receivedBytes, cause))
        )
      })
      rejectRead = undefined
      clearIdle()
      if (chunk.done) {
        if (signal?.aborted) {
          throw abortReason(signal)
        }
        finished = true
        yield* decoder.push(textDecoder.decode())
        yield* decoder.end(onDiscardedData)
        return
      }
      if (signal?.aborted) {
        throw abortReason(signal)
      }
      if (waitingAfterReconnect && chunk.value?.byteLength) {
        waitingAfterReconnect = false
        clearReconnect()
      }
      receivedBytes += chunk.value?.byteLength ?? 0
      yield* decoder.push(textDecoder.decode(chunk.value, { stream: true }))
    }
  } catch (error) {
    if (error instanceof StreamReadError && (decoder.hasPendingData || textDecoder.decode())) {
      onDiscardedData?.()
    }
    throw error
  } finally {
    clearIdle()
    clearReconnect()
    if (watchConnection) {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
    signal?.removeEventListener('abort', onAbort)
    if (!finished) {
      reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }
}
