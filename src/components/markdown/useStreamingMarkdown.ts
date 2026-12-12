import { useEffect, useRef, useState } from 'react'
import type { Root } from 'mdast'
import type { toMdAst } from '../../services/markdown/parse.js'

export type MarkdownRequest = {
  content: string
  options: Parameters<typeof toMdAst>[1]
}

export type MarkdownPatch = { retained: number; suffix: Root }

const WORKER_MIN_CHARS = 2_400
const WORKER_TIMEOUT_MS = 8_000

type Parser = { key: string; submit: (request: MarkdownRequest) => void }
type Parsed = { key: string; request: MarkdownRequest; ast: Root }

/** Keep one parse running, and replace waiting snapshots with the newest text. */
export const useStreamingMarkdown = (key: string, request: MarkdownRequest, streaming: boolean) => {
  const [parsed, setParsed] = useState<Parsed>()
  const [failedKey, setFailedKey] = useState<string>()
  const parser = useRef<Parser>()
  const result = parsed?.key === key ? parsed : undefined
  const complete = result?.request === request
  const asynchronous = failedKey !== key && (complete || parser.current?.key === key ||
    (streaming && request.content.length >= WORKER_MIN_CHARS))
  const working = asynchronous && (streaming || !complete)

  useEffect(() => {
    if (!working) {
      return
    }
    let worker: Worker
    try {
      worker = new Worker(new URL('./parseMarkdown.worker.ts', import.meta.url))
    } catch {
      setFailedKey(key)
      return
    }

    let current: MarkdownRequest | undefined
    let pending: MarkdownRequest | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    const fail = () => {
      clearTimeout(timeout)
      worker.terminate()
      setFailedKey(key)
    }
    const advance = () => {
      if (!current && pending) {
        current = pending
        pending = undefined
        try {
          worker.postMessage(current)
          timeout = setTimeout(fail, WORKER_TIMEOUT_MS)
        } catch {
          fail()
        }
      }
    }
    // Only one request is in flight. A patch always refers to this worker's last result,
    // including when React has not yet painted it or the waiting snapshot was replaced.
    let previous: Root['children'] = []
    worker.onmessage = ({ data }: MessageEvent<MarkdownPatch | null>) => {
      clearTimeout(timeout)
      if (!current || !data || !data.suffix || data.retained > previous.length) {
        fail()
        return
      }
      const children = data.retained
        ? previous.slice(0, data.retained).concat(data.suffix.children)
        : data.suffix.children
      previous = children
      setParsed({ key, request: current, ast: { ...data.suffix, children } })
      current = undefined
      advance()
    }
    worker.onerror = (event) => {
      event.preventDefault()
      fail()
    }
    worker.onmessageerror = fail
    parser.current = {
      key,
      submit: (next) => {
        pending = next
        advance()
      },
    }
    return () => {
      parser.current = undefined
      clearTimeout(timeout)
      worker.terminate()
    }
  }, [key, working])

  useEffect(() => {
    if (working && parser.current?.key === key) {
      parser.current.submit(request)
    }
  }, [key, request, working])

  return { asynchronous, pending: !complete, ast: result?.ast, content: result?.request.content }
}
