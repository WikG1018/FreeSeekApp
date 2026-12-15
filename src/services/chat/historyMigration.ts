import { create } from 'zustand'

export const useHistoryMigration = create<{
  phase: 'idle' | 'copying' | 'legacy' | 'blocked'
  processed: number
  total: number
  resumed: number
  rechecking: boolean
  verified: boolean
  lowSpace: boolean
  awaitingRestore: boolean
}>(() => ({
  phase: 'idle',
  processed: 0,
  total: 0,
  resumed: 0,
  rechecking: false,
  verified: false,
  lowSpace: false,
  awaitingRestore: false,
}))
