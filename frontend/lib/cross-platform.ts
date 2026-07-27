/**
 * Cross-platform twin helpers for Divergence (client-aligned).
 *
 * Client formula (unchanged):
 *   divergence = |polyProb − kalshiProb| / ((polyProb + kalshiProb) / 2)
 *
 * Client match rule (masquantitative): find_similar_markets with
 * match_threshold ≈ 0.88 — only the same market on the other venue.
 * No asset-class / live-API fallbacks.
 *
 * Venue titles differ (nicknames, "Winner?", close_time buffers). We normalize
 * tokens toward the same semantic gate without lowering the 0.88 threshold.
 */

export const CROSS_MATCH_THRESHOLD = 0.88;

/** Venue close_time often differs by days for the same game — keep a wide gate. */
export const CROSS_CLOSE_MAX_MS = 14 * 24 * 60 * 60 * 1000;

const STOP = new Set([
  'will',
  'the',
  'vs',
  'versus',
  'win',
  'wins',
  'winner',
  'winners',
  'and',
  'for',
  'on',
  'at',
  'in',
  'of',
  'a',
  'an',
  'to',
  'be',
  'or',
  'up',
  'down',
  'price',
  'match',
  'game',
  'july',
  'june',
  'august',
  'september',
  'october',
  'november',
  'december',
  'january',
  'february',
  'march',
  'april',
  'may',
  'et',
  'am',
  'pm',
]);

/** Prop / derivative markets — must not twin with moneyline/winner markets. */
const PROP_TITLE_RE =
  /\b(o\s*\/\s*u|over\s*\/\s*under|spread|handicap|innings|nrfi|run scored|extra innings|map\s*\d|totals?)\b/i;

export function isPropMarketTitle(title: string | null | undefined): boolean {
  if (!title) return false;
  return PROP_TITLE_RE.test(title);
}

/** Reject moneyline↔prop pairs that share team tokens after normalization. */
export function sameMarketKind(
  aTitle: string | null | undefined,
  bTitle: string | null | undefined
): boolean {
  return isPropMarketTitle(aTitle) === isPropMarketTitle(bTitle);
}
const TEAM_ALIASES: Record<string, string> = {
  rockies: 'colorado',
  brewers: 'milwaukee',
  yankees: 'newyork',
  mets: 'newyork',
  dodgers: 'losangeles',
  giants: 'sanfrancisco',
  cubs: 'chicago',
  whitesox: 'chicago',
  redsox: 'boston',
  angels: 'losangeles',
  athletics: 'oakland',
  padres: 'sandiego',
  rangers: 'texas',
  astros: 'houston',
  mariners: 'seattle',
  rays: 'tampabay',
  orioles: 'baltimore',
  nationals: 'washington',
  phillies: 'philadelphia',
  braves: 'atlanta',
  marlins: 'miami',
  cardinals: 'stlouis',
  pirates: 'pittsburgh',
  reds: 'cincinnati',
  guardians: 'cleveland',
  tigers: 'detroit',
  twins: 'minnesota',
  royals: 'kansascity',
  diamondbacks: 'arizona',
  dbacks: 'arizona',
  bluejays: 'toronto',
  jays: 'toronto',
};

/** Significant title tokens for Jaccard-style similarity. */
export function titleTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .map((t) => t.trim())
    .map((t) => TEAM_ALIASES[t] ?? t)
    .filter((t) => t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t));
}

/**
 * Jaccard similarity of significant title tokens.
 * Mirrors the client's high-threshold similar-market gate (0.88).
 */
export function titleSimilarity(a: string, b: string): number {
  const ta = new Set(titleTokens(a));
  const tb = new Set(titleTokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;

  let inter = 0;
  for (const t of ta) {
    if (tb.has(t)) inter += 1;
  }
  const union = ta.size + tb.size - inter;
  return union > 0 ? inter / union : 0;
}

/** Build comparison text: market title + outcome label (Kalshi yes side / Poly outcomes). */
export function matchText(
  title: string | null | undefined,
  outcomeLabel?: string | null
): string {
  return [title?.trim(), outcomeLabel?.trim()].filter(Boolean).join(' ');
}

function sideTokens(side: string): Set<string> {
  return new Set(titleTokens(side));
}

function sideOverlaps(a: string, b: string): boolean {
  const ta = sideTokens(a);
  const tb = sideTokens(b);
  if (ta.size === 0 || tb.size === 0) return false;
  for (const t of ta) {
    if (tb.has(t)) return true;
  }
  return false;
}

/** Parse "A / B" outcome labels or "A vs B" titles into [primary, secondary]. */
export function parseBinarySides(
  title: string | null | undefined,
  outcomeLabel?: string | null
): [string, string] | null {
  if (outcomeLabel) {
    const parts = outcomeLabel
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length >= 2) return [parts[0], parts[1]];
  }
  if (title) {
    const vs = title.split(/\s+vs\.?\s+/i).map((s) => s.trim()).filter(Boolean);
    if (vs.length === 2) {
      // Strip trailing "Winner?" etc. from Kalshi-style titles
      const left = vs[0].replace(/\s+winner\??$/i, '').trim();
      const right = vs[1].replace(/\s+winner\??$/i, '').trim();
      if (left && right) return [left, right];
    }
  }
  return null;
}

/**
 * Align twin price to the source outcome.
 * Poly moneyline stores one outcome's price; Kalshi stores one market per side.
 * Prefer the orientation (p or 1−p) closest to the source probability when known;
 * otherwise use outcome-label / title side detection.
 */
export function alignTwinPrice(
  sourceTitle: string | null | undefined,
  sourceOutcome: string | null | undefined,
  twinTitle: string | null | undefined,
  twinOutcome: string | null | undefined,
  twinPrice: number,
  sourceProb?: number | null
): number {
  if (!Number.isFinite(twinPrice)) return twinPrice;

  if (sourceProb != null && Number.isFinite(sourceProb)) {
    const inv = 1 - twinPrice;
    return Math.abs(sourceProb - twinPrice) <= Math.abs(sourceProb - inv)
      ? twinPrice
      : inv;
  }

  const sourceSide = (sourceOutcome || '').trim();
  if (!sourceSide) return twinPrice;

  const twinSides = parseBinarySides(twinTitle, twinOutcome);
  if (!twinSides) return twinPrice;

  const [primary, secondary] = twinSides;
  const matchesPrimary = sideOverlaps(sourceSide, primary);
  const matchesSecondary = sideOverlaps(sourceSide, secondary);

  if (matchesSecondary && !matchesPrimary) {
    return 1 - twinPrice;
  }
  return twinPrice;
}

export function pickProb(...vals: Array<number | null | undefined>): number | null {
  for (const v of vals) {
    if (v == null) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0 && n <= 1) return n;
  }
  return null;
}

/**
 * Prefer a trustworthy top-of-book mid; if the book is a placeholder wide
 * spread (common on quiet CLOB seeds), fall back to last trade.
 */
export function pickReliableProb(latest: {
  mid?: number | null;
  last_price?: number | null;
  bid?: number | null;
  ask?: number | null;
} | null | undefined): number | null {
  if (!latest) return null;
  const bid = latest.bid != null ? Number(latest.bid) : null;
  const ask = latest.ask != null ? Number(latest.ask) : null;
  const wide =
    bid != null &&
    ask != null &&
    Number.isFinite(bid) &&
    Number.isFinite(ask) &&
    ask - bid > 0.5;
  if (wide) {
    return pickProb(latest.last_price);
  }
  return pickProb(latest.mid, latest.last_price, latest.bid, latest.ask);
}

/** Same resolution window — rejects unrelated markets that share a few words. */
export function closeTimesAligned(
  a: string | null | undefined,
  b: string | null | undefined,
  maxDeltaMs = CROSS_CLOSE_MAX_MS
): boolean {
  if (!a || !b) return true; // if either missing, don't block on time
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return true;
  return Math.abs(ta - tb) <= maxDeltaMs;
}
