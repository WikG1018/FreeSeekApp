import { create } from 'zustand'
import { closeTransientPanel } from '../base/transientPanel.js'

type CustomCompressionModalState = {
  sessionId: string | null
}

export const useCustomCompressionModal = create<CustomCompressionModalState>(() => ({
  sessionId: null,
}))

export const openCustomCompression = (sessionId: string) => {
  closeTransientPanel()
  useCustomCompressionModal.setState({ sessionId })
}

export const closeCustomCompression = () => {
  useCustomCompressionModal.setState({ sessionId: null })
}
