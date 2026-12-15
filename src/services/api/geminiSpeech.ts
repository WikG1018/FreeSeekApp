import { ApiError } from './errorTypes.js'
import { fetchProviderResponse, providerEndpoint, readApiJson } from './providerClient.js'
import { base64ToBytes, TTS_SAMPLE_RATE, type SpeechProfile } from './speech.js'
import { beginDiagnosticOperation, diagnosticError } from '../diagnostics/log.js'
import { GEMINI_SPEECH_URL, type GeminiVoice } from '../speech/geminiVoices.js'
import { maskMarkdownCode } from '../speech/roleMarkers.js'
import { maskSpeechLinks, speakableText } from '../speech/speechText.js'

// A unary response holds the entire waveform. Keep both it and the next prefetched turn bounded.
export const GEMINI_SPEECH_LIMIT = 360
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
export const geminiTranscript = (text: string) => speakableText(maskSpeechLinks(maskMarkdownCode(text, true)))

const invalidAudio = (): never => { throw new ApiError('protocol', { key: 'ttsInvalidAudio' }) }

/** Gemini 3.8 normally returns a RIFF container. Never play the header as samples. */
const wavePcm = (bytes: Uint8Array): Uint8Array => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 44 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645 ||
    view.getUint32(4, true) + 8 !== bytes.length) {
    return invalidAudio()
  }
  let pcm = false
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const type = view.getUint32(offset)
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (start + size > bytes.length) {
      return invalidAudio()
    }
    if (type === 0x666d7420) { // fmt
      pcm = size >= 16 && view.getUint16(start, true) === 1 && view.getUint16(start + 2, true) === 1 &&
        view.getUint32(start + 4, true) === TTS_SAMPLE_RATE && view.getUint16(start + 14, true) === 16
    } else if (type === 0x64617461) { // data
      return pcm && size && !(size % 2) ? bytes.subarray(start, start + size) : invalidAudio()
    }
    offset = start + size + (size % 2)
  }
  return invalidAudio()
}

type GeminiAudio = {
  promptFeedback?: { blockReason?: string }
  candidates?: Array<{
    finishReason?: string
    content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> }
  }>
}

const pcmParts = (result: GeminiAudio) => {
  const choice = result.candidates?.[0]
  if (result.promptFeedback?.blockReason ||
    ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'RECITATION'].includes(choice?.finishReason ?? '')) {
    throw new ApiError('protocol', { key: 'ttsGeminiBlocked' })
  }
  if (choice?.finishReason && choice.finishReason !== 'STOP') {
    throw new ApiError('protocol', { key: 'ttsInterrupted' })
  }
  const chunks: Uint8Array[] = []
  const parts = choice?.content?.parts
  if (Array.isArray(parts)) {
    for (const part of parts) {
      const data = part?.inlineData
      if (!data) {
        continue
      }
      if (typeof data.mimeType !== 'string' || typeof data.data !== 'string') {
        return invalidAudio()
      }
      const bytes = base64ToBytes(data.data)
      const mime = data.mimeType.toLowerCase().replace(/\s/g, '')
      if (/^audio\/(?:x-)?wav(?:;|$)/.test(mime)) {
        chunks.push(wavePcm(bytes))
      } else if (/^audio\/(?:l16|pcm)(?:;|$)/.test(mime) &&
        !/;(?:rate=(?!24000(?:;|$))|channels=(?!1(?:;|$))|codec=(?!pcm(?:;|$)))/.test(mime) &&
        bytes.length && bytes.length % 2 === 0) {
        chunks.push(bytes)
      } else {
        return invalidAudio()
      }
    }
  }
  if (!chunks.length) {
    throw new ApiError('protocol', { key: 'ttsNoAudio' })
  }
  return chunks
}

export const synthesizeGemini = async (
  profile: SpeechProfile, text: string, voice: GeminiVoice, style: string, signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> => {
  signal.throwIfAborted()
  if (!profile.geminiSpeech || profile.protocol !== 'gemini' || profile.url !== GEMINI_SPEECH_URL) {
    throw new ApiError('protocol', { key: 'ttsGeminiNeedsSetup' })
  }
  const url = providerEndpoint(profile, 'chat', profile.model, false)
  const body = {
    contents: [{ role: 'user', parts: [{ text, ...(style && { speechMetadata: { style } }) }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  }
  const finish = beginDiagnosticOperation('speech', 'gemini.synthesis', {
    model: profile.model, characters: text.length, voice,
  })
  let stage = 'request'
  let dispose: (() => void) | undefined
  try {
    const request = await fetchProviderResponse(profile, url, body, signal, { waitForJson: true, operation: 'speech' })
    dispose = request.dispose
    stage = 'response'
    const result = await readApiJson(request.response, signal, MAX_RESPONSE_BYTES, {
      idleMs: 60_000, maxMs: 120_000,
    })
    signal.throwIfAborted()
    stage = 'audio'
    const chunks = pcmParts(result)
    finish('completed', { audioBytes: chunks.reduce((sum, chunk) => sum + chunk.length, 0) })
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk)
        }
        controller.close()
      },
    })
  } catch (error) {
    finish(signal.aborted ? 'cancelled' : 'failed', { stage, ...diagnosticError(error) })
    signal.throwIfAborted()
    if (error instanceof ApiError && error.status === 429) {
      throw new ApiError('http', { key: 'ttsGeminiQuota' }, error.status)
    }
    if (error instanceof ApiError && (error.status === 400 || error.status === 404)) {
      throw new ApiError('http', { key: error.status === 404 ? 'ttsGeminiModel' : 'ttsGeminiRequest' }, error.status)
    }
    throw error
  } finally {
    dispose?.()
  }
}
