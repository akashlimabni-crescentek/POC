/**
 * Market Intelligence ratio formulas (client-confirmed).
 *
 * pressure            = vol24h / liquidity
 * churn               = (vol24h / openInterest) / ln(1 + daysToClose)
 * support             = liquidity / openInterest
 * executionCost       = (bestAsk − bestBid) / midPrice   // mid = (bid + ask) / 2
 * divergence          = |polyProb − kalshiProb| / ((polyProb + kalshiProb) / 2)
 * probabilityMomentum = currentProb − prob_24h_ago
 * resolutionTension   = stddev(7d candle closes) × daysToClose  // population (÷N)
 */

export type MarketRatios = {
  pressure: number | null;
  churn: number | null;
  support: number | null;
  executionCost: number | null;
  divergence: number | null;
  probabilityMomentum: number | null;
  resolutionTension: number | null;
  _vol24h: number | null;
  _liquidity: number | null;
  _openInterest: number | null;
  _daysToClose: number | null;
  _currentProb: number | null;
  _prob24hAgo: number | null;
  _polyProb: number | null;
  _kalshiProb: number | null;
};

export type RatioKey =
  | 'pressure'
  | 'churn'
  | 'support'
  | 'executionCost'
  | 'divergence'
  | 'probabilityMomentum'
  | 'resolutionTension';

export const RATIO_KEYS: RatioKey[] = [
  'pressure',
  'churn',
  'support',
  'executionCost',
  'divergence',
  'probabilityMomentum',
  'resolutionTension',
];

export const RATIO_META: Record<
  RatioKey,
  {
    label: string;
    format: 'multiplier' | 'percent' | 'pp' | 'raw';
    description: string;
    formula: string;
    highIsGood: boolean;
  }
> = {
  pressure: {
    label: 'Pressure',
    format: 'multiplier',
    highIsGood: false,
    description: '24h volume ÷ liquidity — how hard is it being traded?',
    formula: 'pressure = vol24h / liquidity',
  },
  churn: {
    label: 'Churn',
    format: 'multiplier',
    highIsGood: false,
    description: '24h volume ÷ open interest, weighted by days to resolution',
    formula: 'churn = (vol24h / openInterest) / ln(1 + daysToClose)',
  },
  support: {
    label: 'Support',
    format: 'multiplier',
    highIsGood: true,
    description: 'Liquidity ÷ open interest — can people get out?',
    formula: 'support = liquidity / openInterest',
  },
  executionCost: {
    label: 'Execution Cost',
    format: 'percent',
    highIsGood: false,
    description: '(Ask − Bid) ÷ mid price — what does it cost to trade?',
    formula: 'executionCost = (bestAsk − bestBid) / midPrice',
  },
  divergence: {
    label: 'Divergence',
    format: 'percent',
    highIsGood: false,
    description: 'Platform price gap — do Polymarket and Kalshi agree?',
    formula: 'divergence = |polyProb − kalshiProb| / ((polyProb + kalshiProb) / 2)',
  },
  probabilityMomentum: {
    label: 'Prob. Momentum',
    format: 'pp',
    highIsGood: false,
    description: 'Current probability minus 24h ago — which direction is it moving?',
    formula: 'probabilityMomentum = currentProb − prob_24h_ago',
  },
  resolutionTension: {
    label: 'Resolution Tension',
    format: 'raw',
    highIsGood: false,
    description: '7d price std dev × days to resolution — how much uncertainty remains?',
    formula: 'resolutionTension = stddev(7d candle closes) × daysToClose',
  },
};

export const RATIO_TOOLTIPS: Record<
  RatioKey,
  { ranges: { label: string; color: string }[]; note?: string }
> = {
  pressure: {
    ranges: [
      { label: '< 0.5 — Quiet, low trading activity', color: '#3fb950' },
      { label: '0.5 – 3 — Active, normal flow', color: '#e6edf3' },
      { label: '> 3 — Overheated, heavy pressure', color: '#f85149' },
    ],
  },
  churn: {
    ranges: [
      { label: '< 0.3 — Positions holding steady', color: '#3fb950' },
      { label: '0.3 – 2 — Normal turnover', color: '#e6edf3' },
      { label: '> 2 — High speculation or exit activity', color: '#f85149' },
    ],
    note: 'Weighted by days to resolution — high churn near close is expected.',
  },
  support: {
    ranges: [
      { label: '< 0.4 — Fragile, hard to exit', color: '#f85149' },
      { label: '0.4 – 1.5 — Moderate liquidity support', color: '#e6edf3' },
      { label: '> 1.5 — Healthy, positions well backed', color: '#3fb950' },
    ],
  },
  executionCost: {
    ranges: [
      { label: '< 1% — Tight spread, cheap to trade', color: '#3fb950' },
      { label: '1 – 8% — Moderate cost', color: '#e6edf3' },
      { label: '> 8% — Wide spread, expensive', color: '#f85149' },
    ],
  },
  divergence: {
    ranges: [
      { label: '< 2% — Platforms aligned', color: '#3fb950' },
      { label: '2 – 10% — Meaningful gap', color: '#d29922' },
      { label: '> 10% — Potential arb opportunity', color: '#f85149' },
    ],
    note: 'Requires a matched market on both platforms.',
  },
  probabilityMomentum: {
    ranges: [
      { label: 'Negative — Probability falling', color: '#f85149' },
      { label: '≈ 0 — Stable, no directional move', color: '#e6edf3' },
      { label: 'Positive — Probability rising', color: '#3fb950' },
    ],
  },
  resolutionTension: {
    ranges: [
      { label: 'Near 0 — Market has settled', color: '#3fb950' },
      { label: 'Rising — Increasing uncertainty', color: '#d29922' },
      { label: 'High — Volatile, unresolved outcome', color: '#f85149' },
    ],
    note: '7-day price stddev × days to close. Higher = more uncertainty.',
  },
};

export type MarketState = {
  label: string;
  color: string;
  detail: string;
};

export type RatioInputs = {
  vol24h: number | null;
  liquidity: number | null;
  openInterest: number | null;
  bestBid: number | null;
  bestAsk: number | null;
  currentProb: number | null;
  prob24hAgo: number | null;
  polyProb: number | null;
  kalshiProb: number | null;
  daysToClose: number | null;
  closes7d: number[];
};

export function safeDiv(
  a: number | null | undefined,
  b: number | null | undefined
): number | null {
  if (a == null || b == null || b === 0) return null;
  return a / b;
}

/** Days until close_time (fractional). Null if missing/expired. */
export function daysUntilClose(closeTime: string | null | undefined, nowMs = Date.now()): number | null {
  if (!closeTime) return null;
  const ms = Date.parse(closeTime);
  if (!Number.isFinite(ms)) return null;
  const days = (ms - nowMs) / (24 * 60 * 60 * 1000);
  return days > 0 ? days : null;
}

/** Population standard deviation (÷ N), not sample (÷ N−1). */
export function populationStddev(values: number[]): number | null {
  const xs = values.filter((v) => Number.isFinite(v));
  if (xs.length === 0) return null;
  const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
  const variance = xs.reduce((s, v) => s + (v - mean) ** 2, 0) / xs.length;
  return Math.sqrt(variance);
}

/**
 * Pick candle close nearest to targetMs (prefer at-or-before).
 * Rejects matches farther than maxDistMs unless the series started after
 * the target (young market) — then uses the earliest close as "since open".
 */
export function closeNearTimestamp(
  candles: { ts: string; close: number | null }[],
  targetMs: number,
  maxDistMs = 3 * 60 * 60 * 1000
): number | null {
  let best: number | null = null;
  let bestDist = Infinity;
  let earliest: { t: number; close: number } | null = null;

  for (const c of candles) {
    if (c.close == null || !Number.isFinite(Number(c.close))) continue;
    const t = Date.parse(c.ts);
    if (!Number.isFinite(t)) continue;
    const close = Number(c.close);

    if (!earliest || t < earliest.t) {
      earliest = { t, close };
    }

    const dist = Math.abs(t - targetMs);
    const preferBefore = t <= targetMs ? 0 : 1_000_000_000;
    const score = dist + preferBefore;
    if (score < bestDist) {
      bestDist = score;
      best = close;
    }
  }

  if (best != null && bestDist <= maxDistMs) {
    return best;
  }

  // Market younger than the lookback window — momentum since first candle.
  if (earliest && earliest.t > targetMs) {
    return earliest.close;
  }

  return null;
}

export function closesInWindow(
  candles: { ts: string; close: number | null }[],
  fromMs: number,
  toMs: number
): number[] {
  const out: number[] = [];
  for (const c of candles) {
    if (c.close == null || !Number.isFinite(Number(c.close))) continue;
    const t = Date.parse(c.ts);
    if (!Number.isFinite(t)) continue;
    if (t >= fromMs && t <= toMs) out.push(Number(c.close));
  }
  return out;
}

export function computeRatios(input: RatioInputs): MarketRatios {
  const {
    vol24h,
    liquidity,
    openInterest,
    bestBid,
    bestAsk,
    currentProb,
    prob24hAgo,
    polyProb,
    kalshiProb,
    daysToClose,
    closes7d,
  } = input;

  const midPrice =
    bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : null;

  const rawChurn = safeDiv(vol24h, openInterest);
  // A.4: any null/invalid input (including daysToClose) → null; never fall back to raw vol/OI.
  const churn =
    rawChurn != null && daysToClose != null && daysToClose > 0
      ? rawChurn / Math.log1p(daysToClose)
      : null;

  const stddev7d = populationStddev(closes7d);
  const resolutionTension =
    stddev7d != null && daysToClose != null ? stddev7d * daysToClose : null;

  const divergence =
    polyProb != null && kalshiProb != null
      ? safeDiv(Math.abs(polyProb - kalshiProb), (polyProb + kalshiProb) / 2)
      : null;

  const probabilityMomentum =
    currentProb != null && prob24hAgo != null ? currentProb - prob24hAgo : null;

  const executionCost =
    bestAsk != null && bestBid != null && midPrice != null && midPrice > 0
      ? safeDiv(bestAsk - bestBid, midPrice)
      : null;

  return {
    pressure: safeDiv(vol24h, liquidity),
    churn,
    support: safeDiv(liquidity, openInterest),
    executionCost,
    divergence,
    probabilityMomentum,
    resolutionTension,
    _vol24h: vol24h,
    _liquidity: liquidity,
    _openInterest: openInterest,
    _daysToClose: daysToClose,
    _currentProb: currentProb,
    _prob24hAgo: prob24hAgo,
    _polyProb: polyProb,
    _kalshiProb: kalshiProb,
  };
}

export function fmtRatio(
  v: number | null,
  type: 'multiplier' | 'percent' | 'pp' | 'raw'
): string {
  if (v == null) return '—';
  if (type === 'percent') return `${(v * 100).toFixed(1)}%`;
  if (type === 'pp') return `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}pp`;
  if (type === 'multiplier') {
    const abs = Math.abs(v);
    if (abs > 0 && abs < 0.01) return `${v.toFixed(4)}×`;
    if (abs < 1) return `${v.toFixed(3)}×`;
    return `${v.toFixed(2)}×`;
  }
  if (Math.abs(v) > 0 && Math.abs(v) < 0.001) return v.toFixed(6);
  return v.toFixed(4);
}

export function ratioColor(v: number | null, highIsGood: boolean): string {
  if (v == null) return '#8b949e';
  if (highIsGood) return v > 2 ? '#3fb950' : v > 0.5 ? '#e6edf3' : '#f85149';
  return v > 0.1 ? '#f85149' : v > 0.03 ? '#d29922' : '#3fb950';
}

export function deriveMarketState(r: MarketRatios): MarketState {
  const { pressure, churn, support, executionCost } = r;
  if (pressure == null || support == null) {
    return {
      label: 'Insufficient Data',
      color: '#8b949e',
      detail: 'Not enough market data to classify conditions.',
    };
  }

  const highPressure = pressure > 3;
  const lowPressure = pressure < 0.5;
  const highChurn = churn != null && churn > 2;
  const lowChurn = churn != null && churn < 0.3;
  const highSupport = support > 1.5;
  const lowSupport = support < 0.4;
  const highExecCost = executionCost != null && executionCost > 0.08;

  if (highPressure && highChurn && !highSupport) {
    return {
      label: 'Overheated',
      color: '#f85149',
      detail: 'Heavy trading pressure with elevated speculation — market may be unstable.',
    };
  }
  if (lowPressure && lowChurn && lowSupport) {
    return {
      label: 'Fragile',
      color: '#d29922',
      detail: 'Low activity with weak liquidity support — positions may be difficult to exit.',
    };
  }
  if (highPressure && highSupport) {
    return {
      label: 'Conviction Move',
      color: '#3fb950',
      detail: 'Heavy trading but well-backed — market is making a strong directional move.',
    };
  }
  if (lowPressure && lowChurn && highSupport) {
    return {
      label: 'Dormant',
      color: '#e6edf3',
      detail: "Low activity but stable — market hasn't woken up yet.",
    };
  }
  if (highChurn && lowSupport) {
    return {
      label: 'Exit Scramble',
      color: '#f85149',
      detail: 'Speculation unwinding with limited exit depth — elevated risk.',
    };
  }
  if (!highPressure && !lowPressure && !highExecCost && highSupport) {
    return {
      label: 'Healthy',
      color: '#3fb950',
      detail: 'Balanced activity with solid liquidity support — stable trading conditions.',
    };
  }
  if (highPressure) {
    return {
      label: 'Active',
      color: '#58a6ff',
      detail: 'Above-average trading activity — monitor for directional move.',
    };
  }
  if (lowSupport && highExecCost) {
    return {
      label: 'Thin Market',
      color: '#d29922',
      detail: 'Limited liquidity with elevated trading costs — entry and exit may be costly.',
    };
  }
  return {
    label: 'Neutral',
    color: '#e6edf3',
    detail: 'No dominant market condition detected.',
  };
}

export function fmtVol(v: number | null): string {
  if (v == null) return '—';
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}
