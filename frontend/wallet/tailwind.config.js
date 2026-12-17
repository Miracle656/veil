/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './app/**/*.{ts,tsx,js,jsx}',
    './components/**/*.{ts,tsx,js,jsx}',
  ],
  theme: {
    extend: {
      colors: {
        /* Stellar Brand Manual 2025 — Primary */
        gold:          '#FDDA24',
        'near-black':  '#0F0F0F',
        'off-white':   '#F6F7F8',

        /* Stellar Brand Manual 2025 — Secondary */
        lilac:         '#B7ACE8',
        teal:          '#00A7B5',
        'warm-grey':   '#D6D2C4',
        navy:          '#002E5D',

        /* Veil's grounds (app/globals.css) */
        ink:           '#0F0F0F',
        paper:         '#F6F7F8',
        sand:          '#E7E3D6',
        coral:         '#FF8589',

        /* Set by the ground something stands on, so they work on all of them.
           They take no opacity: `text-muted`, never `text-fg/60`. */
        page:          'var(--page)',
        raised:        'var(--surface-raised)',
        fg:            'var(--fg)',
        muted:         'var(--muted)',
        faint:         'var(--faint)',
        line:          'var(--line)',
        edge:          'var(--edge)',
        card:          'var(--card)',
        field:         'var(--field)',
        accent:        'var(--accent)',
        'accent-on':   'var(--accent-on)',
        chosen:        'var(--chosen)',
        'chosen-on':   'var(--chosen-on)',
        up:            'var(--up)',
        down:          'var(--down)',
      },
      fontFamily: {
        lora:  ['var(--font-lora)', 'Lora', 'Georgia', 'serif'],
        inter: ['var(--font-inter)', 'Inter', 'system-ui', 'sans-serif'],
        anton: ['var(--font-anton)', 'Anton', 'Impact', 'sans-serif'],
        sans:  ['var(--font-inter)', 'Inter', 'system-ui', 'sans-serif'],
        mono:  ['var(--font-inconsolata)', 'Inconsolata', 'Courier New', 'monospace'],
      },
      fontSize: {
        'display-xl': ['5rem',    { lineHeight: '1.04', letterSpacing: '-0.025em' }],
        'display-lg': ['4rem',    { lineHeight: '1.06', letterSpacing: '-0.02em'  }],
        'display':    ['3rem',    { lineHeight: '1.08', letterSpacing: '-0.018em' }],
        'display-sm': ['2.25rem', { lineHeight: '1.1',  letterSpacing: '-0.015em' }],
      },
      borderRadius: {
        pill: '100px',
      },
      transitionTimingFunction: {
        stellar: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
    },
  },
  plugins: [],
}
