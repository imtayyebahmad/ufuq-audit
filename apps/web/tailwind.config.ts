import type { Config } from 'tailwindcss';

export default {
  darkMode: 'media',
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        severity: {
          critical: '#DC2626',
          error: '#F97316',
          warning: '#EAB308',
          opportunity: '#2563EB',
        },
      },
    },
  },
  plugins: [],
} satisfies Config;
