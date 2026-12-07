import { registerPlugin } from '@capacitor/core'
import { blobBase64 } from '../utils/blobBase64.js'
import { beginDiagnosticOperation, diagnosticError } from './diagnostics/log.js'

const Native = registerPlugin<{
  create(options: {
    fileName: string
    size: number
    artifact: boolean
    open: boolean
  }): Promise<{ id: string }>
  write(options: { id: string; data: string }): Promise<void>
  finish(options: { id: string }): Promise<{ launched: boolean }>
  cancel(options: { id: string }): Promise<void>
  stageImage(options: { id: string }): Promise<void>
  shareImages(options: { ids: string[] }): Promise<{ launched: boolean }>
  galleryAvailable(): Promise<{ available: boolean }>
  saveImagesToGallery(options: { ids: string[] }): Promise<{ saved: boolean }>
  shareText(options: { text: string }): Promise<{ launched: boolean }>
  shareInstalledApk(): Promise<{ launched: boolean }>
}>('DiagnosticShare')

export const shareInstalledApk = () => Native.shareInstalledApk()

const writeShareBlob = async (id: string, blob: Blob, onChunk: (bytes: number) => void) => {
  for (let start = 0; start < blob.size; start += 256 * 1024) {
    const part = blob.slice(start, start + 256 * 1024)
    await Native.write({ id, data: await blobBase64(part) })
    onChunk(part.size)
  }
}

export const shareAndroidFile = async (
  name: string,
  blob: Blob,
  artifact: boolean,
  open = false
) => {
  const finish = beginDiagnosticOperation(artifact ? 'chat' : 'diagnostics', 'share', {
    bytes: blob.size,
    native: true,
  })
  let stage = 'prepare'
  let id: string | undefined
  let writtenBytes = 0
  try {
    id = (await Native.create({ fileName: name, size: blob.size, artifact, open })).id
    stage = 'write'
    await writeShareBlob(id, blob, (bytes) => {
      writtenBytes += bytes
    })
    stage = 'chooser'
    const { launched } = await Native.finish({ id })
    finish(launched ? 'completed' : 'cancelled', { stage, writtenBytes })
    return launched
  } catch (error) {
    if (id) {
      await Native.cancel({ id }).catch(() => {})
    }
    finish('failed', { stage, writtenBytes, ...diagnosticError(error) })
    throw error
  }
}

export const shareAndroidText = async (text: string) => {
  const finish = beginDiagnosticOperation('chat', 'conversation.share-text', {
    characters: text.length,
  })
  try {
    const { launched } = await Native.shareText({ text })
    finish(launched ? 'completed' : 'cancelled')
    return launched
  } catch (error) {
    finish('failed', diagnosticError(error))
    throw error
  }
}

const exportAndroidImages = async (files: readonly File[], destination: 'share' | 'gallery') => {
  const event = destination === 'share' ? 'conversation.share-images' : 'conversation.save-images'
  const finish = beginDiagnosticOperation('chat', event, {
    count: files.length,
    bytes: files.reduce((total, file) => total + file.size, 0),
  })
  const ids: string[] = []
  let writtenBytes = 0
  try {
    for (const file of files) {
      const { id } = await Native.create({
        fileName: file.name,
        size: file.size,
        artifact: true,
        open: false,
      })
      ids.push(id)
      await writeShareBlob(id, file, (bytes) => {
        writtenBytes += bytes
      })
      await Native.stageImage({ id })
    }
    const completed =
      destination === 'share'
        ? (await Native.shareImages({ ids })).launched
        : (await Native.saveImagesToGallery({ ids })).saved
    finish(completed ? 'completed' : 'cancelled', { writtenBytes })
    return completed
  } catch (error) {
    await Promise.all(ids.map((id) => Native.cancel({ id }).catch(() => {})))
    finish('failed', { writtenBytes, ...diagnosticError(error) })
    throw error
  }
}

export const shareAndroidImages = (files: readonly File[]) =>
  files.length === 1
    ? shareAndroidFile(files[0].name, files[0], true)
    : exportAndroidImages(files, 'share')

export const androidGalleryAvailable = async () =>
  (await Native.galleryAvailable().catch(() => ({ available: false }))).available

export const saveAndroidImagesToGallery = (files: readonly File[]) =>
  exportAndroidImages(files, 'gallery')
