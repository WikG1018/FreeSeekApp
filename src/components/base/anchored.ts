import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react'

/** 浮层与视口边缘的最小间距 */
export const VIEWPORT_PADDING = 8

export type Side = 'top' | 'bottom'
export type Align = 'start' | 'center' | 'end'

export type AnchoredPosition = {
  top: number
  left?: number
  right?: number
  maxHeight?: number
  width?: number
  '--fs-panel-anchor-x'?: string
  '--fs-panel-pointer-edge'?: 'top' | 'bottom'
}

export type AnchoredOptions = {
  /** 优先出现的一侧，放不下时翻到另一侧 */
  side?: Side
  /** 相对触发元素的水平对齐方式 */
  align?: Align
  /** 水平方向的额外偏移，在按视口边缘收口之前叠加 */
  alignOffset?: number
  /** 与触发元素之间的间距 */
  offset?: number
  /**
   * 浮层纵向可用高度的上限。给出时按视口剩余空间收缩并允许滚动，
   * 未给出时按浮层自身高度整体摆放。
   */
  maxHeight?: number
  /** 判定「空间不足、需要翻面」的最小纵向空间 */
  minSpace?: number
  /**
   * 用触发元素的第一个子元素作为测量与对齐基准。触发元素自身不产生盒子时
   * （如 display: contents），它的 getBoundingClientRect 是空矩形。
   */
  measureFirstChild?: boolean
  /**
   * 浮层内容标识，变化时在绘制前同步重新测量。内容变化交给 ResizeObserver 会先按
   * 旧位置绘制一帧再回弹，所以需要这个同步入口。
   */
  measureKey?: unknown
  matchAnchorWidth?: boolean
  /** 贴近触发项时标记箭头位置。字符串指定可在两侧显示的箭头对齐。 */
  pointToAnchor?: boolean | 'center' | 'end'
}

const safeViewport = () => {
  const css = getComputedStyle(document.documentElement)
  const edge = (name: string) => Number.parseFloat(css.getPropertyValue('--fs-safe-' + name)) || 0
  const viewport = window.visualViewport
  const x = viewport?.offsetLeft ?? 0,
    y = viewport?.offsetTop ?? 0
  return {
    left: x + edge('left') + VIEWPORT_PADDING,
    right: x + (viewport?.width ?? innerWidth) - edge('right') - VIEWPORT_PADDING,
    top: y + edge('top') + VIEWPORT_PADDING,
    bottom: y + (viewport?.height ?? innerHeight) - edge('bottom') - VIEWPORT_PADDING,
  }
}

const alignLeft = (
  anchor: DOMRect,
  width: number,
  align: Align,
  alignOffset: number,
  bounds: ReturnType<typeof safeViewport>
) => {
  const rtl = document.documentElement.dir === 'rtl'
  const natural =
    align === 'center'
      ? anchor.left + (anchor.width - width) / 2
      : (align === 'end') !== rtl
        ? anchor.right - width
        : anchor.left
  return Math.max(bounds.left, Math.min(natural + (rtl ? -alignOffset : alignOffset), bounds.right - width))
}

/** 只有一侧放得下时用那一侧；两侧都放得下用优先侧；都放不下时退到空间更大的一侧 */
const resolveSide = (spaceAbove: number, spaceBelow: number, preferred: Side, needed: number) => {
  const fitsAbove = spaceAbove >= needed
  const fitsBelow = spaceBelow >= needed
  if (fitsAbove && !fitsBelow) {
    return 'top'
  }
  if (fitsBelow && !fitsAbove) {
    return 'bottom'
  }
  if (fitsAbove) {
    return preferred
  }
  return spaceAbove > spaceBelow ? 'top' : 'bottom'
}

/**
 * Dialog transitions and the inner settings page animation both move an anchor
 * without resizing it. Follow only those two surfaces, never animated descendants.
 */
const followDialog = (anchor: HTMLElement | null, update: () => void) => {
  const surface = anchor?.closest<HTMLElement>('[role="dialog"][aria-modal="true"]')
  if (!surface) {
    return
  }
  const page = anchor?.closest<HTMLElement>('[data-settings-page]')
  let frame: number | undefined
  const measure = () => {
    frame = undefined
    update()
    if (surface.getAnimations?.().some((motion) =>
      'transitionProperty' in motion && motion.transitionProperty === 'transform' &&
      motion.playState === 'running'
    ) || page?.getAnimations?.().some(motion => motion.playState === 'running')) {
      frame = requestAnimationFrame(measure)
    }
  }
  const onTransition = (event: TransitionEvent) => {
    if (event.target === surface && event.propertyName === 'transform' && frame === undefined) {
      measure()
    }
  }
  const onAnimation = (event: AnimationEvent) => {
    if (event.target === page && frame === undefined) {
      measure()
    }
  }
  frame = requestAnimationFrame(measure)
  page?.addEventListener('animationstart', onAnimation)
  page?.addEventListener('animationend', onAnimation)
  page?.addEventListener('animationcancel', onAnimation)
  surface.addEventListener('transitionrun', onTransition)
  surface.addEventListener('transitionend', onTransition)
  surface.addEventListener('transitioncancel', onTransition)
  return () => {
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
    }
    page?.removeEventListener('animationstart', onAnimation)
    page?.removeEventListener('animationend', onAnimation)
    page?.removeEventListener('animationcancel', onAnimation)
    surface.removeEventListener('transitionrun', onTransition)
    surface.removeEventListener('transitionend', onTransition)
    surface.removeEventListener('transitioncancel', onTransition)
  }
}

/**
 * 相对触发元素给浮层定位。浮层挂在 body 上并用 position: fixed 按视口坐标摆放，
 * 因此需要在挂载后测量自身尺寸：未测量到之前位置为 null。
 */
export const useAnchoredPosition = <T extends HTMLElement, F extends HTMLElement>(
  open: boolean,
  {
    side = 'bottom',
    align = 'start',
    alignOffset = 0,
    offset = 4,
    maxHeight,
    minSpace = 160,
    measureFirstChild = false,
    matchAnchorWidth = false,
    pointToAnchor = false,
    measureKey,
  }: AnchoredOptions = {},
  sourceRef?: MutableRefObject<T | null>
) => {
  const defaultRef = useRef<T | null>(null) as MutableRefObject<T | null>
  const anchorRef = sourceRef ?? defaultRef
  const floatingRef = useRef<F | null>(null) as MutableRefObject<F | null>
  const [position, setPosition] = useState<AnchoredPosition | null>(null)

  /** 位置没有实际变化时不更新状态，避免重新测量引起多余渲染 */
  const applyPosition = useCallback((next: AnchoredPosition) => {
    setPosition((previous) =>
      previous &&
      previous.top === next.top &&
      previous.left === next.left &&
      previous.right === next.right &&
      previous.maxHeight === next.maxHeight &&
      previous.width === next.width &&
      previous['--fs-panel-anchor-x'] === next['--fs-panel-anchor-x'] &&
      previous['--fs-panel-pointer-edge'] === next['--fs-panel-pointer-edge']
        ? previous
        : next
    )
  }, [])

  /** 触发元素自身不产生盒子时（如 display: contents），用它第一个子元素测量 */
  const getAnchor = useCallback(
    () =>
      measureFirstChild
        ? (anchorRef.current?.firstElementChild as HTMLElement | null)
        : anchorRef.current,
    [anchorRef, measureFirstChild]
  )

  // 测量只在浮层打开且已挂载后进行，ref 对象稳定，回调不随渲染重建
  const update = useCallback(() => {
    const anchor = getAnchor()
    const floating = floatingRef.current
    if (!anchor || !floating) {
      return
    }
    const rect = anchor.getBoundingClientRect()
    const bounds = safeViewport()
    // Portal surfaces zoom independently of the app root. Measure in the viewport,
    // then convert the final geometry to the floating element's layout space.
    const scale = Number.parseFloat(getComputedStyle(floating).getPropertyValue('zoom')) || 1
    const spaceAbove = rect.top - offset - bounds.top
    const spaceBelow = bounds.bottom - rect.bottom - offset

    if (maxHeight === undefined) {
      const { width, height } = floating.getBoundingClientRect()
      const resolved = resolveSide(spaceAbove, spaceBelow, side, height)
      applyPosition({
        top: Math.max(
          bounds.top,
          Math.min(
            resolved === 'top' ? rect.top - offset - height : rect.bottom + offset,
            bounds.bottom - height
          )
        ) / scale,
        left: alignLeft(rect, width, align, alignOffset, bounds) / scale,
      })
      return
    }

    const resolved = resolveSide(
      spaceAbove,
      spaceBelow,
      side,
      Math.min(minSpace, floating.scrollHeight + 2) * scale
    )
    const overlap = Math.max(spaceAbove, spaceBelow) < Math.min(116, floating.scrollHeight + 2) * scale
    const available = overlap
      ? bounds.bottom - bounds.top
      : resolved === 'top'
        ? spaceAbove
        : spaceBelow
    const limit = Math.max(0, Math.min(maxHeight * scale, available))
    const height = Math.min(floating.offsetHeight * scale, limit)
    const width = matchAnchorWidth
      ? Math.min(rect.width, Math.max(0, bounds.right - bounds.left))
      : undefined
    const natural = resolved === 'top' ? rect.top - offset - height : rect.bottom + offset
    const panelWidth = width ?? floating.offsetWidth * scale
    const left = alignLeft(rect, panelWidth, align, alignOffset, bounds)
    const pointer =
      pointToAnchor && !overlap && (resolved === 'top' || typeof pointToAnchor === 'string')
    const pointerTarget = pointToAnchor === 'end'
      ? document.documentElement.dir === 'rtl' ? rect.left + 20 : rect.right - 20
      : rect.left + rect.width / 2
    applyPosition({
      top: Math.max(bounds.top, Math.min(natural, bounds.bottom - height)) / scale,
      left: left / scale,
      width: width === undefined ? undefined : width / scale,
      maxHeight: limit / scale,
      '--fs-panel-anchor-x': pointer
        ? `${Math.max(16, Math.min((pointerTarget - left) / scale, panelWidth / scale - 16))}px`
        : undefined,
      '--fs-panel-pointer-edge': pointer ? (resolved === 'top' ? 'bottom' : 'top') : undefined,
    })
  }, [
    align,
    alignOffset,
    applyPosition,
    floatingRef,
    getAnchor,
    maxHeight,
    minSpace,
    offset,
    pointToAnchor,
    side,
    matchAnchorWidth,
  ])

  // 打开时与内容变化时同步测量，必须在绘制前完成
  useLayoutEffect(() => {
    if (open) {
      update()
    }
  }, [measureKey, open, update])

  /*
   * 打开期间跟踪渲染时无法预知的位置来源：浮层或触发元素尺寸变化、窗口尺寸变化、
   * 任意滚动容器滚动。对应 @floating-ui 的 autoUpdate，避免浮层停在旧位置。
   */
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const floating = floatingRef.current
    if (!floating) {
      return
    }
    const anchor = getAnchor()
    const stopFollowing = followDialog(anchor, update)
    const observer = new ResizeObserver(() => update())
    observer.observe(floating)
    if (anchor) {
      observer.observe(anchor)
      // The composer can move the anchor when its editor grows without resizing the button.
      if (pointToAnchor && anchor.offsetParent) {
        observer.observe(anchor.offsetParent)
      }
    }
    window.addEventListener('scroll', update, { capture: true, passive: true })
    window.addEventListener('resize', update, { passive: true })
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    return () => {
      stopFollowing?.()
      observer.disconnect()
      window.removeEventListener('scroll', update, { capture: true })
      window.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('scroll', update)
    }
  }, [floatingRef, getAnchor, open, pointToAnchor, update])

  useEffect(() => {
    if (!open) {
      setPosition(null)
    }
  }, [open])

  return { anchorRef, floatingRef, position }
}

/** 点击浮层与触发元素之外、或按 Esc 时关闭 */
export const useDismiss = (
  open: boolean,
  refs: RefObject<HTMLElement | null>[],
  onDismiss: () => void,
  { captureEscape = false, onEscape }: { captureEscape?: boolean; onEscape?: () => void } = {}
) => {
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss
  const escapeRef = useRef(onEscape)
  escapeRef.current = onEscape
  const refsRef = useRef(refs)
  refsRef.current = refs

  useEffect(() => {
    if (!open) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      const inside = refsRef.current.some((ref) => ref.current?.contains(target))
      if (!inside) {
        onDismissRef.current()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) {
        return
      }
      if (captureEscape) {
        event.preventDefault()
        event.stopPropagation()
      }
      ;(escapeRef.current ?? onDismissRef.current)()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, captureEscape)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, captureEscape)
    }
  }, [open, captureEscape])
}

/** 悬停类浮层的进出延迟：同一时间只有一个待执行的切换 */
export const useDelayedOpen = () => {
  const [open, setOpen] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const schedule = useCallback((next: boolean, delay: number) => {
    window.clearTimeout(timer.current)
    if (delay <= 0) {
      setOpen(next)
      return
    }
    timer.current = window.setTimeout(() => setOpen(next), delay)
  }, [])
  const cancel = useCallback(() => window.clearTimeout(timer.current), [])
  return { open, setOpen, schedule, cancel }
}
