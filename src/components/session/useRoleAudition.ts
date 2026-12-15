import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import type { SpeechProfile } from '../../services/api/speech.js'
import type { VoiceRole, VoiceGender, MiMoPresetVoice } from '../../services/speech/roleMarkers.js'
import { styleInstruction } from '../../services/speech/roleTable.js'
import {
  describeReadAloudError, prepareSpeechOutput, previewRoleVoice, previewRoleVoiceSample,
  stopReadAloud, useReadAloud,
} from '../../services/speech/readAloud.js'
import { generateRoleVoiceSample, loadRoleVoiceSample } from '../../services/speech/voiceSample.js'
import { hasActiveRecording } from '../../services/speech/recorder.js'

type Trial = { id: string; blob: Blob; description: string; gender?: VoiceGender }
type Trials = { latest: Trial; previous?: Trial; usePrevious: boolean }
type Request = { controller: AbortController; output?: AudioContext }

const dispose = (request?: Request) => {
  request?.controller.abort()
  void request?.output?.close().catch(() => {})
}

const stopOwnedAudio = (id: string) => {
  if (useReadAloud.getState().messageId === id) {
    stopReadAloud()
  }
}

/** A trial lives in this editor only. Commit its WAV and reference together on Save. */
export const useRoleAudition = (
  original: VoiceRole, draft: VoiceRole, profile: SpeechProfile | null,
  described: boolean, extraVoice: MiMoPresetVoice
) => {
  const t = useTranslate()
  const id = 'audition-' + original.id
  const [trials, setTrials] = useState<Trials>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState<'generate' | 'load'>()
  const request = useRef<Request>()
  const status = useReadAloud((s) => s.messageId === id ? s.status : 'idle')
  const active = status !== 'idle'
  const matching = described && trials && trials.latest.description === draft.description &&
    trials.latest.gender === draft.voiceGender ? trials : undefined
  const candidate = matching?.usePrevious ? matching.previous : matching?.latest
  const saved = described && draft.description === original.description &&
    draft.voiceGender === original.voiceGender ? original.voiceSample : undefined
  const reference = candidate ? { id: candidate.id, size: candidate.blob.size } : saved

  useEffect(() => () => {
    const activeRequest = request.current
    request.current = undefined
    dispose(activeRequest)
    stopOwnedAudio(id)
  }, [id])

  const stop = () => {
    const activeRequest = request.current
    request.current = undefined
    dispose(activeRequest)
    stopOwnedAudio(id)
    setPending(undefined)
    setError('')
  }

  const report = (reason: unknown) => {
    const message = describeReadAloudError(reason)
    setError(t(message.key, message.params))
  }

  const sample = async (generate: boolean, local = candidate) => {
    if (request.current || (generate && (!profile || !draft.description))) {
      return
    }
    if (hasActiveRecording()) {
      setError(t('ttsRecordingActive'))
      return
    }
    stopReadAloud()
    setError('')
    const job: Request = { controller: new AbortController() }
    request.current = job
    setPending(generate ? 'generate' : 'load')
    try {
      // Keep the tap's user activation while waiting for the sample or local file.
      job.output = prepareSpeechOutput()
      const signal = job.controller.signal
      let blob: Blob
      if (generate && profile && draft.description) {
        blob = await generateRoleVoiceSample(
          profile, t('roleVoiceSampleText'), draft.description, styleInstruction(draft, ''), signal
        )
        signal.throwIfAborted()
        // Only retain the last choice and its replacement, regardless of how often the user tries again.
        setTrials({
          latest: { id: createId(), blob, description: draft.description, gender: draft.voiceGender },
          previous: candidate, usePrevious: false,
        })
      } else if (local) {
        blob = local.blob
      } else if (saved) {
        blob = await loadRoleVoiceSample(saved)
      } else {
        return
      }
      signal.throwIfAborted()
      const output = job.output
      job.output = undefined
      previewRoleVoiceSample(id, draft.name, blob, output, report)
    } catch (reason) {
      if (!job.controller.signal.aborted) {
        report(reason)
      }
    } finally {
      void job.output?.close().catch(() => {})
      if (request.current === job) {
        request.current = undefined
        setPending(undefined)
      }
    }
  }

  const play = () => {
    if (active || pending) {
      stop()
    } else if (described) {
      void sample(!reference)
    } else if (profile) {
      setError('')
      previewRoleVoice({
        role: draft, messageId: id, profile, extrasShareVoice: false, extraVoice,
        text: t('roleVoicePreviewText', { name: draft.name }),
      }, report)
    }
  }

  return {
    status, active, pending, candidate, saved, reference, error, stop, play,
    regenerate: () => void sample(true),
    comparing: matching?.previous ? (matching.usePrevious ? 'previous' : 'latest') : undefined,
    compare: () => {
      if (hasActiveRecording()) {
        setError(t('ttsRecordingActive'))
      } else if (matching?.previous && !request.current) {
        const other = matching.usePrevious ? matching.latest : matching.previous
        setTrials({ ...matching, usePrevious: !matching.usePrevious })
        void sample(false, other)
      }
    },
    discard: () => {
      stop()
      setTrials(undefined)
    },
  }
}
