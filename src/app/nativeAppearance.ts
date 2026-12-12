/** CSS emits rgb() in development and may shorten #rrggbb to #rgb in production. */
export const nativeHexColor = (value: string): string | undefined => {
  const color = value.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(color)) {
    return color
  }
  if (/^#[0-9a-f]{3}$/.test(color)) {
    return color.replace(/[0-9a-f]/g, '$&$&')
  }
  const rgb =
    /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(color) ??
    /^rgb\(\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\s*\)$/.exec(color)
  if (!rgb) {
    return undefined
  }
  const channels = rgb.slice(1).map(Number)
  if (channels.some((channel) => channel > 255)) {
    return undefined
  }
  return '#' + channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')
}

export const nativeColors = (css = getComputedStyle(document.body)) => ({
  background: nativeHexColor(css.getPropertyValue('--dsw-alias-bg-base')),
  foreground: nativeHexColor(css.getPropertyValue('--dsw-alias-label-primary')),
  mark: nativeHexColor(css.getPropertyValue('--fs-launch-mark')),
})

export type NativeAppearance = { key: string; ready: Promise<void> }

/** Share an in-flight update with overlays, but a failed write must not block either system bar. */
export const prepareNativeAppearance = async (
  cache: { current: NativeAppearance | undefined },
  key: string,
  apply: () => Promise<void>
) => {
  if (cache.current?.key !== key) {
    cache.current = { key, ready: Promise.resolve().then(apply) }
  }
  const pending = cache.current
  try {
    await pending.ready
  } catch {
    if (cache.current === pending) {
      cache.current = undefined
    }
  }
}
