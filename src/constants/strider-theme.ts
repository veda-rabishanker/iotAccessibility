// Strider v4 (Shaurya's high-fidelity design, strider-v4-screens): dark teal surfaces,
// mint/cyan accents, amber for pause and alerts, coral for stop and danger.
export const colors = {
  base: '#050D0F', card: '#0E2326', raised: '#153337', logoInner: '#07161A', primary: '#6CF2D2',
  cyan: '#5CDFFF', ink: '#04201C', text: '#EAFBF8', textSecondary: '#B4D8D2', pause: '#FFD23F',
  stop: '#FF7A6B', divider: '#1B4044', ring: '#5FB3A8', white: '#FFFFFF',
  pauseInk: '#1F1700', stopInk: '#2A0A06', warnSurface: '#2B2509', badSurface: '#2E1815',
} as const;

/** The primary button and selected-card fill. */
export const primaryGradient = 'linear-gradient(135deg, #6CF2D2, #5CDFFF)';
/** Screen background glow at the top (design `.screen`). */
export const screenGlow =
  'radial-gradient(95% 36% at 10% -6%, rgba(47,230,210,0.30), transparent 62%), linear-gradient(180deg, #06151A 0%, #050D10 55%, #050B0D 100%)';

export const spacing = { xs: 6, sm: 10, md: 16, lg: 20, xl: 28, xxl: 36 } as const;
export const radii = { sm: 12, md: 22, lg: 28, pill: 999 } as const;
export const type = { display: 34, title: 28, cardTitle: 22, body: 18, caption: 17 } as const;
