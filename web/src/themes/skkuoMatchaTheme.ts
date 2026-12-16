import { defineTheme } from '@astryxdesign/core/theme';
import { matchaTheme } from '@astryxdesign/theme-matcha';

/**
 * SKKUO Heritage Matcha Theme
 *
 * Meta Astryx의 Matcha 테마를 확장하여 성균관대 오케스트라 회계 장부에 맞춘
 * 고밀도 핀테크·에디토리얼 디자인 시스템을 정의한다.
 * - SKKU 딥그린(#14452F / 다크 #5EC48F) 브랜드 액센트
 * - 한국어 가독성 최적화 Pretendard 타이포그래피 & 14px 기반 정밀 스케일
 * - 42px 버블 카드 대신 정돈된 12px 컨테이너 라운딩과 컴팩트한 컨트롤 높이
 */
export const skkuoMatchaTheme = defineTheme({
  name: 'skkuo-matcha',
  extends: matchaTheme,

  typography: {
    scale: { base: 14, ratio: 1.2 },
    body: {
      family: 'Pretendard',
      fallbacks:
        '"DM Sans", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
    },
    heading: {
      family: 'Pretendard',
      fallbacks:
        '"DM Sans", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
    },
    code: {
      family: 'JetBrains Mono',
      fallbacks: '"Pretendard", "SF Mono", Monaco, Consolas, monospace',
    },
  },

  tokens: {
    // SKKU Heritage Deep Green accent & high-contrast inks
    '--color-accent': ['#14452F', '#56C288'],
    '--color-accent-muted': ['#14452F14', '#56C28824'],
    '--color-text-accent': ['#14452F', '#6ED49D'],
    '--color-icon-accent': ['#14452F', '#6ED49D'],
    '--color-on-accent': ['#FFFFFF', '#0B1D14'],

    // Refined sage paper canvas & crisp card surfaces
    '--color-background-body': ['#F4F6F3', '#0F1411'],
    '--color-background-surface': ['#FFFFFF', '#161C18'],
    '--color-background-card': ['#FFFFFF', '#1A211D'],
    '--color-background-muted': ['#ECEFE9', '#131916'],
    '--color-background-popover': ['#FFFFFF', '#1E2722'],

    // Clean borders
    '--color-border': ['#DCE2DA', '#2A342E'],
    '--color-border-emphasized': ['#C3CEC0', '#3C4A42'],
    '--color-border-control': ['#B5C2B2', '#47574E'],

    // Sharp inks
    '--color-text-primary': ['#13201A', '#EDF3EE'],
    '--color-text-secondary': ['#4A5B52', '#A4B5AA'],

    // Architectural radius (replaces Matcha's 42px bubble cards)
    '--radius-inner': '6px',
    '--radius-element': '8px',
    '--radius-container': '12px',
    '--radius-page': '16px',

    // Compact enterprise spacing scale
    '--spacing-0-5': '0.125rem',
    '--spacing-1': '0.25rem',
    '--spacing-1-5': '0.375rem',
    '--spacing-2': '0.5rem',
    '--spacing-3': '0.75rem',
    '--spacing-4': '1rem',
    '--spacing-5': '1.25rem',
    '--spacing-6': '1.5rem',
    '--spacing-7': '1.75rem',
    '--spacing-8': '2rem',
    '--spacing-9': '2.25rem',
    '--spacing-10': '2.5rem',
    '--spacing-11': '2.75rem',
    '--spacing-12': '3rem',

    // Crisp control heights
    '--size-element-sm': '32px',
    '--size-element-md': '36px',
    '--size-element-lg': '42px',
  },

  components: {
    button: {
      base: {
        borderRadius: 'var(--radius-element)',
      },
    },
    card: {
      base: {
        borderRadius: 'var(--radius-container)',
        padding: 'var(--spacing-4)',
      },
    },
    section: {
      base: {
        padding: 'var(--spacing-4)',
      },
    },
  },
});
