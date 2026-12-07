import type { FsTheme } from '../../services/settings.js'
import styles from './ThemeSwatch.module.css'

export const ThemeSwatch = ({ theme, preview = false }: { theme: FsTheme; preview?: boolean }) => (
  <span aria-hidden="true" data-theme={theme} className={preview ? styles.preview : styles.dot} />
)
