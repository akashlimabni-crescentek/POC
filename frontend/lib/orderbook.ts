export type BookLevel = {
  price: number;
  qty: number;
};

export type KalshiBookResponse = {
  ticker: string;
  yes_bids: BookLevel[];
  no_bids: BookLevel[];
};

export type PolyBookResponse = {
  tokenId: string;
  bids: BookLevel[];
  asks: BookLevel[];
};

export type NormalizedBook = {
  bids: BookLevel[];
  asks: BookLevel[];
};

export function parseBookLevels(
  raw: unknown,
  priceKey: 'price' | 0 = 'price',
  qtyKey: 'qty' | 'size' | 1 = 'qty'
): BookLevel[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const levels: BookLevel[] = [];
  for (const item of raw) {
    if (Array.isArray(item)) {
      const price = parseFloat(String(item[0] ?? ''));
      const qty = parseFloat(String(item[1] ?? ''));
      if (Number.isFinite(price) && Number.isFinite(qty) && qty > 0) {
        levels.push({ price, qty });
      }
      continue;
    }
    if (item && typeof item === 'object') {
      const row = item as Record<string, unknown>;
      const price = parseFloat(String(row[priceKey] ?? row.price ?? ''));
      const qty = parseFloat(String(row[qtyKey] ?? row.size ?? row.qty ?? ''));
      if (Number.isFinite(price) && Number.isFinite(qty) && qty > 0) {
        levels.push({ price, qty });
      }
    }
  }
  return levels;
}

/**
 * Kalshi WS with `use_yes_price: true` stores NO bids in yes-leg pricing
 * (e.g. 0.99 instead of 0.01). REST and our UI expect no-leg.
 * Detect crossed books (bestYes + bestNo > 1) and convert no → no-leg.
 */
export function normalizeKalshiNoBids(
  yesBids: BookLevel[],
  noBids: BookLevel[]
): { yes_bids: BookLevel[]; no_bids: BookLevel[]; convertedFromYesLeg: boolean } {
  const yes_bids = [...yesBids].sort((a, b) => b.price - a.price);
  const rawNo = [...noBids].sort((a, b) => b.price - a.price);
  const bestYes = yes_bids[0]?.price ?? null;
  const bestNo = rawNo[0]?.price ?? null;
  const crossed =
    bestYes != null && bestNo != null && bestYes + bestNo > 1.0001;

  if (!crossed) {
    return { yes_bids, no_bids: rawNo, convertedFromYesLeg: false };
  }

  const no_bids = rawNo
    .map((l) => ({
      price: Math.round((1 - l.price) * 1e6) / 1e6,
      qty: l.qty,
    }))
    .filter((l) => l.price > 0 && l.price < 1)
    .sort((a, b) => b.price - a.price);

  return { yes_bids, no_bids, convertedFromYesLeg: true };
}

/** Kalshi: NO bid at p implies YES ask at 1−p. */
export function kalshiToYesBook(yesBids: BookLevel[], noBids: BookLevel[]): NormalizedBook {
  const { yes_bids, no_bids } = normalizeKalshiNoBids(yesBids, noBids);
  const bids = yes_bids;
  const asks = no_bids
    .map((l) => ({ price: 1 - l.price, qty: l.qty }))
    .sort((a, b) => a.price - b.price);
  return { bids, asks };
}

/** NO-side book: invert YES bids to NO asks. */
export function kalshiToNoBook(yesBids: BookLevel[], noBids: BookLevel[]): NormalizedBook {
  const { yes_bids, no_bids } = normalizeKalshiNoBids(yesBids, noBids);
  const bids = no_bids;
  const asks = yes_bids
    .map((l) => ({ price: 1 - l.price, qty: l.qty }))
    .sort((a, b) => a.price - b.price);
  return { bids, asks };
}

export function polyToBook(bids: BookLevel[], asks: BookLevel[]): NormalizedBook {
  return {
    bids: [...bids].sort((a, b) => b.price - a.price),
    asks: [...asks].sort((a, b) => a.price - b.price),
  };
}

export function fmtBookQty(qty: number): string {
  if (qty >= 1_000_000) return `${(qty / 1_000_000).toFixed(1)}M`;
  if (qty >= 1_000) return `${(qty / 1_000).toFixed(1)}K`;
  return qty.toFixed(0);
}

export function fmtBookPrice(price: number): string {
  return `${(price * 100).toFixed(1)}¢`;
}

export function primaryTokenId(tokenIds: unknown): string | null {
  if (!Array.isArray(tokenIds) || tokenIds.length === 0) {
    return null;
  }
  const first = tokenIds[0];
  return first != null ? String(first) : null;
}

export type OrderbookLogSource = 'db' | 'realtime' | 'rest';

/** Compact summary for console verification of order book payloads. */
export function summarizeOrderbookPayload(
  providerSlug: string,
  payload: {
    yes_bids?: unknown;
    no_bids?: unknown;
    bids?: unknown;
    asks?: unknown;
    updated_at?: string | null;
  }
) {
  if (providerSlug === 'kalshi') {
    const yes_bids = parseBookLevels(payload.yes_bids);
    const no_bids = parseBookLevels(payload.no_bids);
    return {
      yes_bid_levels: yes_bids.length,
      no_bid_levels: no_bids.length,
      best_yes_bid: yes_bids[0] ?? null,
      best_no_bid: no_bids[0] ?? null,
      top_yes_bids: yes_bids.slice(0, 3),
      top_no_bids: no_bids.slice(0, 3),
      updated_at: payload.updated_at ?? null,
    };
  }

  const bids = parseBookLevels(payload.bids);
  const asks = parseBookLevels(payload.asks);
  return {
    bid_levels: bids.length,
    ask_levels: asks.length,
    best_bid: bids[0] ?? null,
    best_ask: asks[0] ?? null,
    top_bids: bids.slice(0, 3),
    top_asks: asks.slice(0, 3),
    updated_at: payload.updated_at ?? null,
  };
}

export function logOrderbookEvent(
  source: OrderbookLogSource,
  marketId: number,
  providerSlug: string,
  payload: {
    yes_bids?: unknown;
    no_bids?: unknown;
    bids?: unknown;
    asks?: unknown;
    updated_at?: string | null;
  },
  extra?: Record<string, unknown>
) {
  const table = source === 'rest' ? null : 'market_orderbook_latest';
  console.log('[OrderBook]', {
    source,
    table,
    marketId,
    provider: providerSlug,
    receivedAt: new Date().toISOString(),
    summary: summarizeOrderbookPayload(providerSlug, payload),
    raw: payload,
    ...extra,
  });
}
