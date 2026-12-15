import { Capacitor } from '@capacitor/core'
import { isWindowsDesktop } from '../api/windowsTransport.js'

// Use the device screen, not the keyboard-sized viewport, so a resize cannot
// change an active conversation from ordinary chat into an Agent session.
export const isAgentDesktop = () =>
  isWindowsDesktop() ||
  (!Capacitor.isNativePlatform() &&
    !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) &&
    !(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) &&
    window.screen.width >= 768)
