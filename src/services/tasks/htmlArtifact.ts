import { parse } from 'acorn'
import { taskFileMime, taskFileName } from './artifacts.js'
import { htmlEntry, type SourceProject } from './projectFiles.js'
import { checkHtmlStartup } from './workspacePlatform.js'

const executableScript = (type: string) =>
  !type || type === 'module' || /^(?:application|text)\/(?:java|ecma)script$/.test(type)

/** Parse in an inert template. Executable content belongs only in the isolated preview. */
export const prepareHtmlArtifact = async (
  input: Record<string, unknown>,
  files: SourceProject,
  signal: AbortSignal,
  inspectMotion = false,
  embeddedPhotos = false
) => {
  if (input.path !== undefined && input.content !== undefined) {
    throw new Error('Choose either path or content.')
  }
  const entry =
    typeof input.path === 'string'
      ? files.find((file) => file.path === input.path)
      : htmlEntry(files)
  const source = input.content ?? entry?.text
  if (
    typeof source !== 'string' ||
    !source.trim() ||
    !/<(?:!doctype\s+html|html\b|body\b)/i.test(source)
  ) {
    throw new Error('Supply a complete HTML document or choose an existing .html project entry.')
  }
  const blob = new Blob([source], { type: taskFileMime.html })
  if (blob.size > (embeddedPhotos ? 4 * 1024 * 1024 : 256 * 1024)) {
    throw new Error(
      'The standalone HTML exceeds 256 KiB. Reduce embedded assets or deliver a project ZIP.'
    )
  }
  const template = document.createElement('template')
  template.innerHTML = source
  const root = template.content
  const scripts = Array.from(root.querySelectorAll('script'))
  for (const node of root.querySelectorAll(
    'script[src], link[rel~="stylesheet"][href], img[src], image[href], source[src], video[src], audio[src]'
  )) {
    const ref = (node.getAttribute('src') ?? node.getAttribute('href') ?? '').trim()
    if (ref && !/^(?:data:|#)/i.test(ref)) {
      throw new Error(
        'Embed this resource in the standalone HTML or export a project ZIP: ' + ref.slice(0, 120)
      )
    }
  }
  let runnableScript = false
  for (const [index, script] of scripts.entries()) {
    const type = (script.getAttribute('type') ?? '').split(';')[0].trim().toLowerCase()
    if (!executableScript(type)) {
      continue
    }
    const js = script.textContent?.trim()
    if (!js) {
      continue
    }
    try {
      parse(js, { ecmaVersion: 'latest', sourceType: type === 'module' ? 'module' : 'script' })
      runnableScript = true
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid JavaScript'
      throw new Error('Fix inline script ' + (index + 1) + ': ' + message)
    }
  }
  if (!runnableScript) {
    root.querySelectorAll('title,style,script,template').forEach((node) => node.remove())
    if (
      !root.textContent?.trim() &&
      !root.querySelector('svg,canvas,img,video,audio,input,button,div,section,main')
    ) {
      throw new Error(
        'The HTML has no page content. Add the requested visible content before publishing.'
      )
    }
  }
  signal.throwIfAborted()
  const result = await checkHtmlStartup(source, signal, inspectMotion)
  signal.throwIfAborted()
  if (result.status === 'error') {
    throw new Error(
      'Fix the page startup error and publish again: ' +
        (result.detail || 'Uncaught script exception.')
    )
  }
  const opened = result.status === 'opened'
  return { name: taskFileName(input.file_name, 'html'), blob, opened, htmlFacts: {
    opened, motion: result.observed?.motion === true, paused: result.observed?.paused === true,
    resumed: result.observed?.resumed === true,
  } }
}
