import { create } from 'zustand'
import type { MemoryNote } from '../../services/assistants/library.js'

export type MemoryDraft = Pick<MemoryNote, 'text' | 'agentId' | 'source' | 'pinned'>

export const useMemoryEditor = create(() => ({
  entry: null as { draft: MemoryDraft; old?: MemoryNote } | null,
}))

export const openMemoryEditor = (draft: Partial<MemoryDraft> = {}, old?: MemoryNote) =>
  useMemoryEditor.setState({
    entry: { draft: { text: '', pinned: false, ...draft }, old },
  })

export const closeMemoryEditor = () => useMemoryEditor.setState({ entry: null })
