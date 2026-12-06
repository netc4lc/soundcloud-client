const withOpacity = (cssVar, fallback) =>
  `color-mix(in srgb, var(${cssVar}, ${fallback}) calc(<alpha-value> * 100%), transparent)`;

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        sc: {
          bg: withOpacity('--sc-bg', '#0c0c0e'),
          'bg-elevated': withOpacity('--sc-bg-elevated', '#141418'),
          surface: withOpacity('--sc-surface', '#18181e'),
          'surface-2': withOpacity('--sc-surface-2', '#22222a'),
          'surface-3': withOpacity('--sc-surface-3', '#2a2a34'),
          hover: withOpacity('--sc-hover', '#262630'),
          border: 'var(--sc-border, rgba(255, 255, 255, 0.08))',
          'border-subtle': 'var(--sc-border-subtle, rgba(255, 255, 255, 0.04))',
          'border-strong': 'var(--sc-border-strong, rgba(255, 255, 255, 0.16))',
          'border-hover': 'var(--sc-border-hover, rgba(255, 255, 255, 0.22))',
          accent: withOpacity('--sc-accent', '#ff5500'),
          'accent-hover': withOpacity('--sc-accent-hover', '#ff6a00'),
          'accent-active': withOpacity('--sc-accent-active', '#e64d00'),
          'accent-soft': 'var(--sc-accent-soft, rgba(255, 85, 0, 0.15))',
          'text-primary': withOpacity('--sc-text-primary', '#ffffff'),
          'text-secondary': withOpacity('--sc-text-secondary', '#a3a3b2'),
          'text-tertiary': withOpacity('--sc-text-tertiary', '#71717e'),
          'text-on-accent': withOpacity('--sc-text-on-accent', '#ffffff'),
          'wave-inactive': 'var(--sc-wave-inactive, rgba(255, 255, 255, 0.18))',
          'wave-active': withOpacity('--sc-wave-active', '#ff5500'),
          success: withOpacity('--sc-success', '#10b981'),
          warning: withOpacity('--sc-warning', '#f59e0b'),
          danger: withOpacity('--sc-danger', '#ef4444'),
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
      },
      borderRadius: {
        sc: '8px',
        'sc-card': '14px',
        'sc-modal': '20px',
      },
      boxShadow: {
        'sc-glass': 'var(--sc-shadow-glass)',
        'sc-glow': 'var(--sc-accent-glow)',
        'sc-card': 'var(--sc-shadow-card)',
        'sc-card-hover': 'var(--sc-shadow-card-hover)',
        'sc-hero': 'var(--sc-shadow-hero)',
        'sc-well': 'var(--sc-shadow-well)',
        'sc-artwork': 'var(--sc-shadow-artwork)',
        'sc-bar-top': 'var(--sc-shadow-bar-top)',
        'sc-bar-bottom': 'var(--sc-shadow-bar-bottom)',
      },
      animation: {
        'marquee': 'marquee 15s linear infinite',
        'spin-slow': 'spin 1.2s linear infinite',
      },
      keyframes: {
        marquee: {
          '0%': { transform: 'translateX(100%)' },
          '100%': { transform: 'translateX(-100%)' },
        },
      },
    },
  },
  plugins: [],
};
