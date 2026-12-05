// Shaurya's v4 icon set (Lucide-style, 24x24, stroke 2.25), copied from strider-v4-screens_1.html.

export type IconEl =
  | { t: 'path'; d: string; fill?: boolean; sw?: number }
  | { t: 'circle'; cx: number; cy: number; r: number; fill?: boolean }
  | { t: 'rect'; x: number; y: number; w: number; h: number; rx?: number; fill?: boolean };

export const ICONS = {
  home: [{ t: 'path', d: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z' }],
  check: [{ t: 'path', d: 'M20 6 9 17l-5-5' }],
  chev: [{ t: 'path', d: 'm9 18 6-6-6-6' }],
  back: [{ t: 'path', d: 'M19 12H5' }, { t: 'path', d: 'm12 19-7-7 7-7' }],
  mic: [{ t: 'rect', x: 9, y: 2, w: 6, h: 12, rx: 3 }, { t: 'path', d: 'M19 10v2a7 7 0 0 1-14 0v-2' }, { t: 'path', d: 'M12 19v3' }],
  search: [{ t: 'circle', cx: 11, cy: 11, r: 8 }, { t: 'path', d: 'm21 21-4.3-4.3' }],
  play: [{ t: 'path', d: 'M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z', fill: true }],
  pause: [{ t: 'rect', x: 5.5, y: 4, w: 4.5, h: 16, rx: 1.2, fill: true }, { t: 'rect', x: 14, y: 4, w: 4.5, h: 16, rx: 1.2, fill: true }],
  stop: [{ t: 'rect', x: 5, y: 5, w: 14, h: 14, rx: 2.5, fill: true }],
  alert: [{ t: 'path', d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' }, { t: 'path', d: 'M12 9v4' }, { t: 'path', d: 'M12 17h.01' }],
  camera: [{ t: 'path', d: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z' }, { t: 'circle', cx: 12, cy: 13, r: 3 }],
  battery: [{ t: 'rect', x: 2, y: 7, w: 16, h: 10, rx: 2 }, { t: 'path', d: 'M22 11v2' }],
  x: [{ t: 'path', d: 'M18 6 6 18' }, { t: 'path', d: 'm6 6 12 12' }],
  volume: [{ t: 'path', d: 'M11 5 6 9H2v6h4l5 4V5z' }, { t: 'path', d: 'M15.54 8.46a5 5 0 0 1 0 7.07' }, { t: 'path', d: 'M19.07 4.93a10 10 0 0 1 0 14.14' }],
  lock: [{ t: 'rect', x: 3, y: 11, w: 18, h: 11, rx: 2 }, { t: 'path', d: 'M7 11V7a5 5 0 0 1 10 0v4' }],
  faceid: [{ t: 'path', d: 'M3 8V5a2 2 0 0 1 2-2h3' }, { t: 'path', d: 'M16 3h3a2 2 0 0 1 2 2v3' }, { t: 'path', d: 'M21 16v3a2 2 0 0 1-2 2h-3' }, { t: 'path', d: 'M8 21H5a2 2 0 0 1-2-2v-3' }, { t: 'path', d: 'M9 9v1.5' }, { t: 'path', d: 'M15 9v1.5' }, { t: 'path', d: 'M12 9v4h-1' }, { t: 'path', d: 'M9.5 16a3.5 3.5 0 0 0 5 0' }],
  pin: [{ t: 'path', d: 'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z' }, { t: 'circle', cx: 12, cy: 10, r: 3 }],
  bell: [{ t: 'path', d: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9' }, { t: 'path', d: 'M10.3 21a1.94 1.94 0 0 0 3.4 0' }],
  keyboard: [{ t: 'rect', x: 2, y: 4, w: 20, h: 16, rx: 2 }, { t: 'path', d: 'M6 8h.01' }, { t: 'path', d: 'M10 8h.01' }, { t: 'path', d: 'M14 8h.01' }, { t: 'path', d: 'M18 8h.01' }, { t: 'path', d: 'M7 12h.01' }, { t: 'path', d: 'M11 12h.01' }, { t: 'path', d: 'M15 12h.01' }, { t: 'path', d: 'M7 16h10' }],
  plus: [{ t: 'path', d: 'M5 12h14' }, { t: 'path', d: 'M12 5v14' }],
  info: [{ t: 'circle', cx: 12, cy: 12, r: 10 }, { t: 'path', d: 'M12 16v-4' }, { t: 'path', d: 'M12 8h.01' }],
  edit: [{ t: 'path', d: 'M12 20h9' }, { t: 'path', d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z' }],
  trash: [{ t: 'path', d: 'M3 6h18' }, { t: 'path', d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' }, { t: 'path', d: 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }],
  undo: [{ t: 'path', d: 'M3 7v6h6' }, { t: 'path', d: 'M21 17a9 9 0 0 0-15-6.7L3 13' }],
  delete: [{ t: 'path', d: 'M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z' }, { t: 'path', d: 'm18 9-6 6' }, { t: 'path', d: 'm12 9 6 6' }],
  space: [{ t: 'path', d: 'M3 10v4a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-4' }],
  braille: [{ t: 'circle', cx: 8, cy: 5.5, r: 2.4, fill: true }, { t: 'circle', cx: 8, cy: 12, r: 2.4, fill: true }, { t: 'circle', cx: 8, cy: 18.5, r: 2.4, fill: true }, { t: 'circle', cx: 16, cy: 5.5, r: 2.4, fill: true }, { t: 'circle', cx: 16, cy: 12, r: 2.4, fill: true }, { t: 'circle', cx: 16, cy: 18.5, r: 2.4, fill: true }],
  nav: [{ t: 'path', d: 'm3 11 19-9-9 19-2-8z' }],
  bars: [{ t: 'path', d: 'M9.5 4h5', sw: 3 }, { t: 'path', d: 'M8 9h8', sw: 3 }, { t: 'path', d: 'M6.5 14.5h11', sw: 3 }, { t: 'path', d: 'M4.5 20h15', sw: 3 }],
  wave: [{ t: 'path', d: 'M4 9v6' }, { t: 'path', d: 'M8 5v14' }, { t: 'path', d: 'M12 8v8' }, { t: 'path', d: 'M16 3v18' }, { t: 'path', d: 'M20 9v6' }],
  refresh: [{ t: 'path', d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' }, { t: 'path', d: 'M21 3v5h-5' }, { t: 'path', d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' }, { t: 'path', d: 'M8 16H3v5' }],
  signal: [{ t: 'path', d: 'M5 12.55a11 11 0 0 1 14 0' }, { t: 'path', d: 'M1.42 9a16 16 0 0 1 21.16 0' }, { t: 'path', d: 'M8.53 16.11a6 6 0 0 1 6.95 0' }, { t: 'path', d: 'M12 20h.01' }],
  overhead: [{ t: 'path', d: 'M4 4h16' }, { t: 'path', d: 'M12 4v11' }, { t: 'path', d: 'm7.5 11 4.5 4.5 4.5-4.5' }, { t: 'path', d: 'M5 20h14' }],
  curb: [{ t: 'path', d: 'M3 17h7v-5h11' }, { t: 'path', d: 'M3 21h18' }],
  cone: [{ t: 'path', d: 'M9 21 12 4l3 17' }, { t: 'path', d: 'M5 21h14' }, { t: 'path', d: 'M8 14h8' }],
  ban: [{ t: 'circle', cx: 12, cy: 12, r: 10 }, { t: 'path', d: 'm4.9 4.9 14.2 14.2' }],
} satisfies Record<string, IconEl[]>;

export type IconName = keyof typeof ICONS;
