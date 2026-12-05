import type { SourceProject } from './projectFiles.js'
import observer from '../../pwa/static/html-observer.js.txt?agent-guest'
import type { HtmlFacts } from './delivery.js'

export type HtmlCheck = { status: 'opened' | 'error' | 'unavailable'; detail?: string; observed?: Omit<HtmlFacts, 'opened'> }
export const previewShell = './static/artifact-preview.html'

// The trusted local shell can load from the offline cache. Only its opaque child renders user HTML.
export const connectHtmlFrame = (
  frame: HTMLIFrameElement,
  files: SourceProject,
  entry: string,
  report: (result: HtmlCheck) => void,
  inspectMotion = false
) => {
  const channel = new MessageChannel()
  channel.port1.onmessage = ({ data }) => {
    if (data === 'ready') {
      channel.port1.postMessage({ files, entry, ...(inspectMotion && { observer }) })
    } else if (data?.status === 'error' || data?.status === 'opened') {
      report({
        status: data.status,
        detail: typeof data.detail === 'string' ? data.detail.slice(0, 240) : undefined,
        ...(inspectMotion && data.observed && { observed: {
          motion: data.observed.motion === true, paused: data.observed.paused === true, resumed: data.observed.resumed === true,
        } }),
      })
    }
  }
  const origin = new URL(frame.src).origin
  frame.contentWindow?.postMessage('freeseek-preview-connect', origin === 'null' ? '*' : origin, [channel.port2])
  return () => channel.port1.close()
}

export const checkBrowserHtml = (source: string, signal: AbortSignal, inspectMotion = false) =>
  new Promise<HtmlCheck>((resolve) => {
    signal.throwIfAborted()
    const frame = document.createElement('iframe')
    frame.setAttribute('aria-hidden', 'true')
    frame.tabIndex = -1
    frame.style.cssText = 'position:fixed;left:0;top:0;width:390px;height:640px;opacity:0;pointer-events:none;border:0;z-index:-1'
    frame.referrerPolicy = 'no-referrer'
    frame.src = previewShell
    let disconnect: (() => void) | undefined
    const finish = (result: HtmlCheck) => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      disconnect?.()
      frame.remove()
      resolve(result)
    }
    const abort = () => finish({ status: 'unavailable' })
    const timer = window.setTimeout(abort, 3500)
    signal.addEventListener('abort', abort, { once: true })
    frame.onload = () => {
      disconnect = connectHtmlFrame(
        frame,
        [{ path: 'index.html', text: source }],
        'index.html',
        finish,
        inspectMotion
      )
    }
    frame.onerror = abort
    document.body.append(frame)
  })
