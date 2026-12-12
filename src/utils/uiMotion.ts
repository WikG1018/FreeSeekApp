import { listenMediaQuery } from './mediaQuery.js'

/** Do not leave controls mid-transition while the WebView is suspended. */
export const onMotionInterrupted = (finish: () => void) => {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const check = () => {
    if (document.hidden || reduced.matches) {
      finish()
    }
  }
  const unlisten = listenMediaQuery(reduced, check)
  document.addEventListener('visibilitychange', check)
  return () => {
    unlisten()
    document.removeEventListener('visibilitychange', check)
  }
}

/** The returned cleanup cancels an obsolete transition without settling its old state. */
export const watchUiMotion = (motion: Animation, settled?: () => void) => {
  const unlisten = onMotionInterrupted(() => {
    // An exiting element with fill: forwards must stay collapsed until React unmounts it.
    motion.finish()
    finish()
  })
  function release() {
    unlisten()
    motion.onfinish = null
    motion.oncancel = null
  }
  function finish() {
    release()
    settled?.()
  }
  motion.onfinish = finish
  motion.oncancel = finish
  return () => {
    release()
    motion.cancel()
  }
}
