import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        stadium: {
          950: '#050b14',
          900: '#091220',
          800: '#0f1c30',
          700: '#172944',
          600: '#223a5e',
        },
        pitch: {
          400: '#34d399',
          500: '#10b981',
          600: '#059669',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
      },
      keyframes: {
        popIn: {
          '0%': { opacity: '0', transform: 'translateY(-6px) scale(0.98)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        pulseLive: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.35' },
        },
      },
      animation: {
        'pop-in': 'popIn 240ms ease-out',
        'pulse-live': 'pulseLive 1.6s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};

export default config;
