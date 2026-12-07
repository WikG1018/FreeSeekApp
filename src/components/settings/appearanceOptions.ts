import type { TranslationKey } from '../../i18n/index.js'
import type { FsTheme, ThemePreference } from '../../services/settings.js'

export const themeStyleLabels: Record<FsTheme, TranslationKey> = {
  classic: 'themeFsClassic',
  dawn: 'themeFsDawn',
  dusk: 'themeFsDusk',
  firefly: 'themeFsFirefly',
}

export const themeModeLabels: Record<ThemePreference, TranslationKey> = {
  system: 'themeSystem',
  light: 'themeLight',
  dark: 'themeDark',
}
