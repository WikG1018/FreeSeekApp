import {
  Component, createContext, useContext, useEffect, useState,
  type FunctionComponent, type ReactNode,
} from 'react'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { useModalStack } from './Modal.js'
import { showToast, useToast } from './toastState.js'

const Opening = createContext<Pick<LazyBoundary, 'dismiss' | 'loadFailed'> | null>(null)

export type PreloadableDialog<P extends object> = FunctionComponent<P> & {
  preload: () => Promise<FunctionComponent<P>>
}

// A failed import can be retried on the next open. Only cache a successful load.
export const lazyDialog = <P extends object>(
  load: () => Promise<FunctionComponent<P>>
): PreloadableDialog<P> => {
  let ready: FunctionComponent<P> | undefined
  let pending: Promise<FunctionComponent<P>> | undefined
  const preload = () => {
    if (ready) {
      return Promise.resolve(ready)
    }
    pending ??= load().then(
      (component) => {
        ready = component
        return component
      },
      (error: unknown) => {
        pending = undefined
        throw error
      }
    )
    return pending
  }
  const DeferredDialog = Object.assign(
    function DeferredDialog(props: P) {
      const opening = useContext(Opening)
      const [View, setView] = useState(() => ready)
      // Back and Escape cancel the pending open without touching the page underneath.
      useModalStack(() => opening?.dismiss(), !View)
      useEffect(() => {
        if (View) {return}
        let active = true
        void preload().then(
          (component) => {
            if (active) {setView(() => component)}
          },
          (error: unknown) => {
            if (active) {opening?.loadFailed(error)}
          }
        )
        return () => {active = false}
      }, [View, opening])
      return View ? <View {...props} /> : null
    },
    { preload }
  )
  return DeferredDialog
}

type Props = {
  children: ReactNode
  name: string
  onDismiss: () => void
}

/** Keep dialog render failures isolated from the conversation. */
export class LazyBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false }
  override componentDidMount() {
    const { message } = useToast.getState()
    if (!this.state.failed && message && typeof message !== 'string' && message.key === 'dialogOpenFailed') {
      useToast.setState({ message: null })
    }
  }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  readonly dismiss = () => this.props.onDismiss()
  readonly loadFailed = (error: unknown) => {
    logEvent('ui', 'lazy.failed', { name: this.props.name, ...diagnosticError(error) }, 'warn')
    showToast({ key: 'dialogOpenFailed', type: 'error' })
    this.dismiss()
  }
  override componentDidCatch(error: Error) {
    this.loadFailed(error)
  }
  override render() {
    if (this.state.failed) {
      return null
    }
    return <Opening.Provider value={this}>{this.props.children}</Opening.Provider>
  }
}
