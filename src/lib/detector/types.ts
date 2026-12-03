/** Shared shapes for the on-phone detector port (mirrors `policy.py`'s Box and Cue). */

export type Box = {
  className: string;
  rank: number;
  confidence: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  mover: boolean;
};

export type Cue = {
  kind: 'obstacle' | 'quiet';
  speech: string;
  reason: string;
  side: string | null;
  className: string | null;
  confidence: number | null;
  distance: string | null;
  source: string | null;
  timestamp: number;
};

export function quiet(reason: string, side: string | null = null, className: string | null = null): Cue {
  return {
    kind: 'quiet',
    speech: '',
    reason,
    side,
    className,
    confidence: null,
    distance: null,
    source: null,
    timestamp: 0,
  };
}
