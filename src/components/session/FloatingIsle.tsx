import { memo } from 'react'
import styles from './FloatingIsle.module.css'

/**
 * 悬浮微缩浮岛：欢迎页的背景插画。
 *
 * 全部用纯代码 SVG（66 path / 29 circle / 23 rect / 14 ellipse），零外部依赖，
 * 颜色全部走 var(--fs-isle-*) —— 三套主题各自一套配色，换主题零成本。
 *
 * ⚠️ 带动画的元素必须用嵌套 <g>：外层 translate 定位，内层 class 动画。
 * SVG 元素的 CSS transform 动画会覆盖 transform 属性，写在同一层会让所有树挤到原点。
 *
 * 只在欢迎页 / 空状态启用：对话页正文密度高，背景会干扰阅读。
 */
export const FloatingIsle = memo(function FloatingIsle({ active }: { active: boolean }) {
  return (
  <div className={styles.isle} aria-hidden="true" data-paused={!active || undefined}>
    <svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMax slice" focusable="false">
      <defs>
          <linearGradient id="fsIsle-skyG" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--fs-isle-sky-1)"/><stop offset=".55" stopColor="var(--fs-isle-sky-2)"/><stop offset="1" stopColor="var(--fs-isle-sky-3)"/>
          </linearGradient>
          <radialGradient id="fsIsle-sunH" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="var(--fs-isle-sun)" stopOpacity=".5"/><stop offset=".5" stopColor="var(--fs-isle-sun)" stopOpacity=".16"/><stop offset="1" stopColor="var(--fs-isle-sun)" stopOpacity="0"/>
          </radialGradient>
          <radialGradient id="fsIsle-shadowG" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="rgb(var(--fs-isle-shadow))" stopOpacity=".18"/><stop offset=".58" stopColor="rgb(var(--fs-isle-shadow))" stopOpacity=".08"/><stop offset="1" stopColor="rgb(var(--fs-isle-shadow))" stopOpacity="0"/>
          </radialGradient>
          <radialGradient id="fsIsle-mistG" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="#fff" stopOpacity=".32"/><stop offset=".55" stopColor="#fff" stopOpacity=".12"/><stop offset="1" stopColor="#fff" stopOpacity="0"/>
          </radialGradient>
          <radialGradient id="fsIsle-winGlowG" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="var(--fs-isle-window)" stopOpacity=".42"/><stop offset=".5" stopColor="var(--fs-isle-window)" stopOpacity=".16"/><stop offset="1" stopColor="var(--fs-isle-window)" stopOpacity="0"/>
          </radialGradient>
          <radialGradient id="fsIsle-flyGlowG" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="var(--fs-isle-window)" stopOpacity=".4"/><stop offset=".45" stopColor="var(--fs-isle-window)" stopOpacity=".14"/><stop offset="1" stopColor="var(--fs-isle-window)" stopOpacity="0"/>
          </radialGradient>
          <linearGradient id="fsIsle-lawnG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--fs-isle-near)"/><stop offset="1" stopColor="var(--fs-isle-near-2)"/></linearGradient>
          <linearGradient id="fsIsle-soilG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--fs-isle-soil-1)"/><stop offset="1" stopColor="var(--fs-isle-soil-3)"/></linearGradient>
          <linearGradient id="fsIsle-rockG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--fs-isle-rock-1)"/><stop offset="1" stopColor="var(--fs-isle-rock-3)"/></linearGradient>
          <linearGradient id="fsIsle-fallG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--fs-isle-water-1)" stopOpacity=".9"/><stop offset="1" stopColor="var(--fs-isle-water-2)" stopOpacity=".25"/></linearGradient>
        </defs>
        <rect width="1440" height="900" fill="url(#fsIsle-skyG)"/>
        <g opacity="var(--fs-isle-sun-op)">
          <circle cx="1130" cy="300" r="180" fill="url(#fsIsle-sunH)"/>
          <circle cx="1130" cy="300" r="50" fill="var(--fs-isle-sun)"/>
          <circle cx="1130" cy="300" r="50" fill="var(--fs-isle-sun-2)" opacity=".35" transform="translate(8 10)"/>
          <circle cx="1158" cy="282" r="44" fill="var(--fs-isle-sky-1)" style={{ display: 'var(--fs-isle-moon)' }}/>
        </g>
        <g className={styles.cloud} opacity="var(--fs-isle-cloud-op)">
          <ellipse cx="196" cy="300" rx="78" ry="26" fill="var(--fs-isle-cloud)"/><ellipse cx="246" cy="278" rx="52" ry="24" fill="var(--fs-isle-cloud)"/>
          <ellipse cx="146" cy="284" rx="44" ry="20" fill="var(--fs-isle-cloud)"/><ellipse cx="210" cy="318" rx="56" ry="16" fill="var(--fs-isle-cloud)" opacity=".7"/>
        </g>
        <g className={`${styles.cloud} ${styles.c2}`} opacity="var(--fs-isle-cloud-op)">
          <ellipse cx="820" cy="250" rx="64" ry="22" fill="var(--fs-isle-cloud)"/><ellipse cx="866" cy="234" rx="44" ry="19" fill="var(--fs-isle-cloud)"/><ellipse cx="776" cy="240" rx="36" ry="16" fill="var(--fs-isle-cloud)"/>
        </g>
        <g className={`${styles.cloud} ${styles.c3}`} opacity="var(--fs-isle-cloud-op)">
          <ellipse cx="560" cy="332" rx="48" ry="17" fill="var(--fs-isle-cloud)"/><ellipse cx="596" cy="320" rx="34" ry="14" fill="var(--fs-isle-cloud)"/>
        </g>
        <path d="M0 596 Q200 508 420 566 T860 528 T1240 574 T1440 520 V900 H0Z" fill="var(--fs-isle-far)" opacity=".62"/>
        <path d="M0 664 Q260 592 520 646 T1010 612 T1440 654 V900 H0Z" fill="var(--fs-isle-mid)" opacity=".78"/>
        <g transform="translate(232, 742)" opacity=".7">
          <path d="M-84 6 L84 6 L54 62 L8 86 L-38 66 Z" fill="url(#fsIsle-rockG)"/>
          <path d="M-84 6 L-38 66 L-38 6 Z" fill="var(--fs-isle-rock-3)" opacity=".5"/>
          <path d="M-92 -2 Q0 -18 92 -2 L92 10 L-92 10 Z" fill="var(--fs-isle-mid)"/>
          <path d="M-92 -2 Q0 -18 92 -2 L92 4 Q0 -8 -92 4 Z" fill="var(--fs-isle-near)"/>
          <g transform="translate(-18, -8)"><g className={`${styles.tree} ${styles.t3}`}>
            <rect x="-2.5" y="6" width="5" height="16" rx="2" fill="var(--fs-isle-trunk)"/>
            <path d="M0 -26 L14 8 L-14 8 Z" fill="var(--fs-isle-tree-2)"/><path d="M0 -26 L14 8 L0 8 Z" fill="var(--fs-isle-tree-3)" opacity=".55"/>
          </g></g>
        </g>
        <g transform="translate(1216, 706)" opacity=".82">
          <path d="M-70 6 L70 6 L44 56 L6 78 L-30 60 Z" fill="url(#fsIsle-rockG)"/>
          <path d="M-70 6 L-30 60 L-30 6 Z" fill="var(--fs-isle-rock-3)" opacity=".5"/>
          <path d="M-78 -2 Q0 -16 78 -2 L78 10 L-78 10 Z" fill="var(--fs-isle-near)"/>
          <g transform="translate(10, -10)"><g className={`${styles.tree} ${styles.t2}`}>
            <rect x="-3" y="8" width="6" height="18" rx="2" fill="var(--fs-isle-trunk)"/>
            <circle cx="0" cy="-6" r="17" fill="var(--fs-isle-tree-1)"/><path d="M0 -23 A17 17 0 0 1 0 11 Z" fill="var(--fs-isle-tree-3)" opacity=".5"/>
          </g></g>
        </g>
        <g transform="translate(720, 640)">
          <ellipse cx="0" cy="238" rx="276" ry="44" fill="url(#fsIsle-shadowG)"/>
          <path d="M-330 34 L330 34 L262 118 L120 196 L-6 236 L-150 176 L-262 104 Z" fill="url(#fsIsle-rockG)"/>
          <path d="M120 196 L262 118 L330 34 L196 34 L120 120 Z" fill="var(--fs-isle-rock-3)" opacity=".45"/>
          <path d="M-6 236 L120 196 L196 34 L60 34 Z" fill="var(--fs-isle-rock-3)" opacity=".28"/>
          <path d="M-330 34 L-262 104 L-150 176 L-190 34 Z" fill="var(--fs-isle-rock-1)" opacity=".5"/>
          <path d="M-286 74 L-150 96 L20 82 L176 100 L286 70" fill="none" stroke="var(--fs-isle-rock-3)" strokeWidth="2" opacity=".3"/>
          <path d="M-208 128 L-60 146 L96 130 L212 142" fill="none" stroke="var(--fs-isle-rock-3)" strokeWidth="2" opacity=".24"/>
          <path d="M-340 -2 L340 -2 L330 40 L-330 40 Z" fill="url(#fsIsle-soilG)"/>
          <path d="M-340 18 L340 18 L330 40 L-330 40 Z" fill="var(--fs-isle-soil-2)" opacity=".6"/>
          <path d="M-320 12 L-200 20 L-60 12 L90 22 L220 12 L326 20" fill="none" stroke="var(--fs-isle-soil-3)" strokeWidth="2" opacity=".35"/>
          <g fill="var(--fs-isle-near-2)" opacity=".75">
            <path d="M-300 -2 L-292 14 L-284 -2 Z"/><path d="M-230 -2 L-222 18 L-214 -2 Z"/><path d="M-150 -2 L-143 12 L-136 -2 Z"/>
            <path d="M-50 -2 L-42 16 L-34 -2 Z"/><path d="M70 -2 L78 14 L86 -2 Z"/><path d="M180 -2 L187 18 L194 -2 Z"/><path d="M270 -2 L277 12 L284 -2 Z"/>
          </g>
          <path d="M-350 -10 Q-175 -28 0 -14 T350 -12 L350 8 L-350 8 Z" fill="url(#fsIsle-lawnG)"/>
          <path d="M-350 -10 Q-175 -28 0 -14 T350 -12 L350 -4 Q175 -12 0 -2 T-350 -4 Z" fill="var(--fs-isle-near)" opacity=".85"/>
          <path d="M-330 -8 Q-170 -24 -10 -12" fill="none" stroke="#fff" strokeWidth="3" opacity=".22" strokeLinecap="round"/>
          <path d="M-140 -12 Q-84 -6 -30 -14 Q36 -8 92 -16 Q150 -10 198 -14 L214 -4 Q156 2 96 -6 Q34 0 -28 -6 Q-86 2 -146 -4 Z" fill="var(--fs-isle-water-1)" opacity=".9"/>
          <path className={styles.water} d="M-120 -10 Q-66 -5 -14 -12" fill="none" stroke="#fff" strokeWidth="2.2" opacity=".55" strokeLinecap="round"/>
          <path className={`${styles.water} ${styles.w2}`} d="M-6 -10 Q44 -5 96 -12" fill="none" stroke="#fff" strokeWidth="2.2" opacity=".5" strokeLinecap="round"/>
          <path d="M196 -12 L224 -12 L216 168 L190 168 Z" fill="url(#fsIsle-fallG)"/>
          <path className={styles.water} d="M202 -10 L208 -10 L205 150 L199 150 Z" fill="#fff" opacity=".35"/>
          <ellipse cx="203" cy="176" rx="46" ry="22" fill="url(#fsIsle-mistG)"/>
          <g transform="translate(-10, -22)">
            <ellipse cx="0" cy="18" rx="52" ry="7" fill="rgb(var(--fs-isle-shadow))" opacity=".2"/>
            <path d="M-48 16 Q0 -22 48 16 L48 26 Q0 -8 -48 26 Z" fill="var(--fs-isle-rock-1)"/>
            <path d="M-48 16 Q0 -22 48 16 L48 20 Q0 -14 -48 20 Z" fill="var(--fs-isle-rock-2)" opacity=".55"/>
            <path d="M-40 8 Q0 -20 40 8" fill="none" stroke="#fff" strokeWidth="2" opacity=".3" strokeLinecap="round"/>
            <path d="M-46 12 Q0 -24 46 12" fill="none" stroke="var(--fs-isle-house-1)" strokeWidth="4" strokeLinecap="round" opacity=".9"/>
            <path d="M-32 2 L-32 14 M-17 -6 L-17 7 M0 -10 L0 4 M17 -6 L17 7 M32 2 L32 14" stroke="var(--fs-isle-house-1)" strokeWidth="3" strokeLinecap="round" opacity=".8"/>
          </g>
          <g transform="translate(-236, -66)">
            <ellipse cx="44" cy="72" rx="52" ry="8" fill="rgb(var(--fs-isle-shadow))" opacity=".2"/>
            <rect x="0" y="24" width="88" height="48" rx="10" fill="var(--fs-isle-house-1)"/>
            <path d="M44 24 L88 24 L88 62 Q88 72 78 72 L44 72 Z" fill="var(--fs-isle-house-2)" opacity=".55"/>
            <path d="M-12 30 L44 -12 L100 30 Z" fill="var(--fs-isle-roof-1)"/><path d="M44 -12 L100 30 L44 30 Z" fill="var(--fs-isle-roof-2)" opacity=".5"/>
            <path d="M-12 30 L44 -12 L100 30 L96 34 L44 -4 L-8 34 Z" fill="var(--fs-isle-roof-2)" opacity=".35"/>
            <rect x="64" y="-4" width="13" height="22" rx="3" fill="var(--fs-isle-house-2)"/><rect x="61" y="-8" width="19" height="7" rx="3" fill="var(--fs-isle-roof-2)"/>
            <path d="M34 46 Q34 40 40 40 L50 40 Q56 40 56 46 L56 72 L34 72 Z" fill="var(--fs-isle-door)"/>
            <circle cx="51" cy="58" r="2" fill="var(--fs-isle-window)" opacity=".8"/>
            <rect className={styles.win} x="8" y="38" width="18" height="18" rx="4" fill="var(--fs-isle-window)"/>
            <rect className={`${styles.win} ${styles.w2}`} x="62" y="38" width="18" height="18" rx="4" fill="var(--fs-isle-window)"/>
            <path d="M17 38 L17 56 M8 47 L26 47" stroke="var(--fs-isle-house-2)" strokeWidth="2" opacity=".7"/>
            <path d="M71 38 L71 56 M62 47 L80 47" stroke="var(--fs-isle-house-2)" strokeWidth="2" opacity=".7"/>
            <circle cx="17" cy="47" r="32" fill="url(#fsIsle-winGlowG)" style={{ opacity: 'var(--fs-isle-window-glow)' }}/>
            <circle cx="71" cy="47" r="32" fill="url(#fsIsle-winGlowG)" style={{ opacity: 'var(--fs-isle-window-glow)' }}/>
          </g>
          <g transform="translate(176, -92)">
            <ellipse cx="0" cy="96" rx="26" ry="6" fill="rgb(var(--fs-isle-shadow))" opacity=".18"/>
            <path d="M-13 96 L-8 20 L8 20 L13 96 Z" fill="var(--fs-isle-house-1)"/><path d="M0 20 L8 20 L13 96 L0 96 Z" fill="var(--fs-isle-house-2)" opacity=".6"/>
            <rect x="-4" y="52" width="8" height="11" rx="3" fill="var(--fs-isle-door)" opacity=".8"/>
            <path d="M-13 22 L0 2 L13 22 Z" fill="var(--fs-isle-roof-1)"/><path d="M0 2 L13 22 L0 22 Z" fill="var(--fs-isle-roof-2)" opacity=".5"/>
            <g transform="translate(0, 20)"><g className={styles.blade}>
              <path d="M0 0 L-7 -52 L7 -52 Z" fill="var(--fs-isle-roof-1)"/><path d="M0 0 L-7 52 L7 52 Z" fill="var(--fs-isle-roof-1)"/>
              <path d="M0 0 L52 -7 L52 7 Z" fill="var(--fs-isle-roof-1)"/><path d="M0 0 L-52 -7 L-52 7 Z" fill="var(--fs-isle-roof-1)"/>
              <path d="M0 0 L0 -52 L7 -52 Z" fill="var(--fs-isle-roof-2)" opacity=".45"/><path d="M0 0 L0 52 L7 52 Z" fill="var(--fs-isle-roof-2)" opacity=".45"/>
              <path d="M0 0 L52 0 L52 7 Z" fill="var(--fs-isle-roof-2)" opacity=".45"/><path d="M0 0 L-52 0 L-52 7 Z" fill="var(--fs-isle-roof-2)" opacity=".45"/>
              <circle r="6.5" fill="var(--fs-isle-door)"/><circle r="3" fill="var(--fs-isle-window)" opacity=".7"/>
            </g></g>
          </g>
          <g transform="translate(-306, -44)"><g className={styles.tree}>
            <rect x="-4" y="8" width="8" height="28" rx="3" fill="var(--fs-isle-trunk)"/>
            <circle cx="0" cy="-10" r="26" fill="var(--fs-isle-tree-1)"/><path d="M0 -36 A26 26 0 0 1 0 16 Z" fill="var(--fs-isle-tree-3)" opacity=".45"/>
            <circle cx="-8" cy="-18" r="9" fill="var(--fs-isle-tree-1)" opacity=".5"/>
          </g></g>
          <g transform="translate(-86, -40)"><g className={`${styles.tree} ${styles.t2}`}>
            <rect x="-3.5" y="6" width="7" height="24" rx="3" fill="var(--fs-isle-trunk)"/>
            <circle cx="0" cy="-8" r="22" fill="var(--fs-isle-tree-2)"/><path d="M0 -30 A22 22 0 0 1 0 14 Z" fill="var(--fs-isle-tree-3)" opacity=".5"/>
            <circle cx="-7" cy="-15" r="8" fill="var(--fs-isle-tree-1)" opacity=".55"/>
          </g></g>
          <g transform="translate(110, -36)"><g className={`${styles.tree} ${styles.t3}`}>
            <rect x="-3" y="4" width="6" height="22" rx="2.5" fill="var(--fs-isle-trunk)"/>
            <path d="M0 -46 L21 6 L-21 6 Z" fill="var(--fs-isle-tree-1)"/><path d="M0 -46 L21 6 L0 6 Z" fill="var(--fs-isle-tree-3)" opacity=".5"/>
          </g></g>
          <g transform="translate(276, -38)"><g className={styles.tree}>
            <rect x="-3" y="4" width="6" height="22" rx="2.5" fill="var(--fs-isle-trunk)"/>
            <path d="M0 -40 L19 6 L-19 6 Z" fill="var(--fs-isle-tree-2)"/><path d="M0 -40 L19 6 L0 6 Z" fill="var(--fs-isle-tree-3)" opacity=".5"/>
          </g></g>
          <g transform="translate(-340, -22)" fill="var(--fs-isle-trunk)">
            <rect x="0" y="0" width="4" height="20" rx="2"/><rect x="16" y="0" width="4" height="20" rx="2"/><rect x="32" y="0" width="4" height="20" rx="2"/>
            <rect x="-3" y="6" width="42" height="3" rx="1.5" opacity=".85"/><rect x="-3" y="13" width="42" height="3" rx="1.5" opacity=".7"/>
          </g>
          <g transform="translate(298, -22)" fill="var(--fs-isle-trunk)">
            <rect x="0" y="0" width="4" height="20" rx="2"/><rect x="16" y="0" width="4" height="20" rx="2"/><rect x="32" y="0" width="4" height="20" rx="2"/>
            <rect x="-3" y="6" width="42" height="3" rx="1.5" opacity=".85"/><rect x="-3" y="13" width="42" height="3" rx="1.5" opacity=".7"/>
          </g>
          <g>
            <circle cx="-262" cy="-8" r="3.4" fill="var(--fs-isle-sun)"/><circle cx="-252" cy="-4" r="2.6" fill="#fff" opacity=".9"/>
            <circle cx="46" cy="-6" r="3" fill="var(--fs-isle-sun)"/><circle cx="240" cy="-8" r="3.2" fill="var(--fs-isle-sun)"/><circle cx="252" cy="-3" r="2.4" fill="#fff" opacity=".9"/>
          </g>
          <g style={{ display: 'var(--fs-isle-firefly)' }}>
            <g className={styles.fly}><circle cx="-286" cy="-112" r="14" fill="url(#fsIsle-flyGlowG)"/><circle cx="-286" cy="-112" r="3" fill="var(--fs-isle-window)"/></g>
            <g className={`${styles.fly} ${styles.f2}`}><circle cx="-146" cy="-142" r="12" fill="url(#fsIsle-flyGlowG)"/><circle cx="-146" cy="-142" r="2.6" fill="var(--fs-isle-window)"/></g>
            <g className={`${styles.fly} ${styles.f3}`}><circle cx="34" cy="-124" r="14" fill="url(#fsIsle-flyGlowG)"/><circle cx="34" cy="-124" r="3" fill="var(--fs-isle-window)"/></g>
            <g className={`${styles.fly} ${styles.f4}`}><circle cx="150" cy="-156" r="12" fill="url(#fsIsle-flyGlowG)"/><circle cx="150" cy="-156" r="2.6" fill="var(--fs-isle-window)"/></g>
            <g className={`${styles.fly} ${styles.f5}`}><circle cx="268" cy="-104" r="14" fill="url(#fsIsle-flyGlowG)"/><circle cx="268" cy="-104" r="3" fill="var(--fs-isle-window)"/></g>
          </g>
        </g>
    </svg>
  </div>
  )
})
