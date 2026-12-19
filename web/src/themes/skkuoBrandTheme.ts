import { defineTheme } from '@astryxdesign/core/theme';
import { matchaTheme } from '@astryxdesign/theme-matcha';

/**
 * SKKUO Official Brand CI Theme (`SKKU BRAND-1.pdf`, `SKKU BRAND-2.pdf`)
 *
 * - Primary Teal-Emerald: #00A79D (WCAG AA 텍스트/버튼 대비 확보용 딥 틸 #007C74 병행)
 * - Secondary Lime-Yellow: #D7DF23 (엠블럼 그라데이션·미세 하이라이트 전용)
 * - Ink Charcoal: #231F20 / #3A3A3A
 * - Paper Surface: #FFFFFF / #F6F9F8 (옅은 에메랄드 틴트)
 * - Business Form (AS 02) 모티프: 상단·좌측 에메랄드 바(#00A79D)와 절제된 여백
 */
export const skkuoBrandTheme = defineTheme({
  name: 'skkuo-brand',
  extends: matchaTheme,

  typography: {
    scale: { base: 14, ratio: 1.25 },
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
    // SKKUO Official Teal-Emerald (#00A79D) with WCAG AA accessible interactive tone (#007C74)
    '--color-accent': ['#007C74', '#1FC7BC'],
    '--color-accent-muted': ['#00A79D1A', '#1FC7BC24'],
    '--color-text-accent': ['#006E67', '#38DBD0'],
    '--color-icon-accent': ['#00A79D', '#38DBD0'],
    '--color-on-accent': ['#FFFFFF', '#071F1E'],

    // Success = SKKUO teal (replaces matcha olive-green); AA text tone for light mode
    '--color-success': ['#00A79D', '#1FC7BC'],
    '--color-success-muted': ['#00A79D1F', '#1FC7BC26'],
    '--color-text-success': ['#006E67', '#38DBD0'],

    // Paper Surface (#EEF3F2 canvas vs crisp #FFFFFF cards) & deep teal-charcoal dark canvas
    '--color-background-body': ['#EEF3F2', '#0A1010'],
    '--color-background-surface': ['#FFFFFF', '#111B1B'],
    '--color-background-card': ['#FFFFFF', '#152222'],
    '--color-background-muted': ['#E6EFED', '#0F1818'],
    '--color-background-popover': ['#FFFFFF', '#1A2828'],

    // Crisp teal-tinted neutral borders
    '--color-border': ['#D3E1DE', '#233534'],
    '--color-border-emphasized': ['#AEC7C3', '#344E4C'],
    '--color-border-control': ['#9AB8B3', '#42615E'],

    // SKKUO Official Ink Charcoal (#191D1C) with clear secondary step
    '--color-text-primary': ['#181D1C', '#F0F7F6'],
    '--color-text-secondary': ['#5A6A68', '#8FA8A5'],

    // Architectural radius (refined editorial ledger feel)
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
    'top-nav': {
      base: {
        borderTop: '3px solid #00A79D',
        borderImage: 'linear-gradient(90deg, #00A79D 0%, #00A79D 82%, #D7DF23 100%) 1 0 0 0',
      },
    },
    'side-nav-item': {
      selected: {
        backgroundColor: 'var(--color-accent-muted)',
        color: 'var(--color-text-accent)',
        fontWeight: '600',
        boxShadow: 'inset 3px 0 0 var(--color-accent)',
      },
    },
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
