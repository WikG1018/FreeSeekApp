import { copyText } from '../../utils/clipboard.js'
import { httpLink, openExternal } from '../../utils/openExternal.js'
import { showToast } from './toastState.js'

/** For user-initiated website buttons without their own failure UI. */
export const openWebsite = async (url: string) => {
  const link = httpLink(url)
  if (!link) {
    showToast({ key: 'aboutOpenFailed', type: 'error' })
    return
  }
  try {
    await openExternal(link)
  } catch {
    showToast({
      key: 'aboutOpenFailed',
      type: 'error',
      action: {
        key: 'copyWebsiteAddress',
        onClick: async () => {
          const copied = await copyText(link)
          showToast(copied ? { key: 'copied' } : { key: 'aboutCopyFailed', type: 'error' })
        },
      },
    })
  }
}
