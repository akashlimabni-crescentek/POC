export type ProviderMarketStats = {
  volume_24h: number | null;
  liquidity: number | null;
  open_interest: number | null;
  updated_at: string;
};

export type MarketProviderStats = ProviderMarketStats & { market_id: number };

/** Coalesce concurrent fetches (React Strict Mode) and skip repeat hits within TTL. */
const STATS_CACHE_MS = 8_000;
const inflight = new Map<string, Promise<MarketProviderStats | null>>();
const cache = new Map<string, { result: MarketProviderStats | null; expires: number }>();

function parsePositiveNumber(raw: unknown): number | null {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return n === 0 ? null : n;
}

function firstPositive(...candidates: unknown[]): number | null {
  for (const c of candidates) {
    const n = parsePositiveNumber(c);
    if (n != null) return n;
  }
  return null;
}

function statsCacheKey(
  providerSlug: string,
  externalId: string,
  eventSlug?: string | null
): string {
  return `${providerSlug}:${externalId}:${eventSlug ?? ''}`;
}

/** Kalshi REST market → stats for ratio panel API routes. */
export function extractKalshiStats(market: Record<string, unknown>): ProviderMarketStats {
  const now = new Date().toISOString();
  return {
    volume_24h: firstPositive(
      market.volume_24h_fp,
      market.volume_24h,
      market.volume24h,
      market.volume_fp,
      market.volume
    ),
    liquidity: firstPositive(
      market.liquidity_dollars,
      market.liquidity_fp,
      market.liquidity
    ),
    open_interest: firstPositive(
      market.open_interest_fp,
      market.open_interest,
      market.openInterest
    ),
    updated_at: now,
  };
}

/** Polymarket Gamma market (+ optional parent event) → stats. */
export function extractPolymarketStats(
  market: Record<string, unknown>,
  event: Record<string, unknown> | null = null
): ProviderMarketStats {
  const now = new Date().toISOString();
  return {
    volume_24h: firstPositive(
      market.volume24hrClob,
      market.volume_24hr_clob,
      market.volume24hr,
      market.volume_24hr,
      market.volumeClob,
      event?.volume24hr,
      event?.volume_24hr
    ),
    liquidity: firstPositive(
      market.liquidityClob,
      market.liquidity_clob,
      market.liquidity,
      market.liquidityNum,
      event?.liquidityClob,
      event?.liquidity
    ),
    open_interest: firstPositive(
      market.openInterest,
      market.open_interest,
      event?.openInterest,
      event?.open_interest
    ),
    updated_at: now,
  };
}

async function fetchProviderMarketStatsOnce(
  providerSlug: string,
  externalId: string,
  marketId: number,
  eventSlug?: string | null
): Promise<MarketProviderStats | null> {
  if (providerSlug === 'kalshi') {
    const res = await fetch(
      `/api/market-stats/kalshi/${encodeURIComponent(externalId)}`,
      { cache: 'no-store' }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(
        typeof data.error === 'string' ? data.error : `Kalshi stats HTTP ${res.status}`
      );
    }
    const data = (await res.json()) as ProviderMarketStats;
    console.log('kalshi data ==>', data);
    return { market_id: marketId, ...data };
  }

  if (providerSlug === 'polymarket') {
    const url = new URL(
      `/api/market-stats/poly/${encodeURIComponent(externalId)}`,
      window.location.origin
    );
    if (eventSlug) {
      url.searchParams.set('eventSlug', eventSlug);
    }
    const res = await fetch(url.toString(), { cache: 'no-store' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(
        typeof data.error === 'string' ? data.error : `Polymarket stats HTTP ${res.status}`
      );
    }
    const data = (await res.json()) as ProviderMarketStats;
    console.log('polymarket data ==>', data);
    return { market_id: marketId, ...data };
  }

  return null;
}

/** Fetch provider stats via Next.js API routes. Deduped in-flight + short cache. */
export async function fetchProviderMarketStats(
  providerSlug: string,
  externalId: string,
  opts?: { eventSlug?: string | null; marketId?: number }
): Promise<MarketProviderStats | null> {
  const marketId = opts?.marketId ?? 0;
  if (!externalId) return null;

  const key = statsCacheKey(providerSlug, externalId, opts?.eventSlug);
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) {
    return hit.result;
  }

  const pending = inflight.get(key);
  if (pending) {
    return pending;
  }

  const promise = fetchProviderMarketStatsOnce(
    providerSlug,
    externalId,
    marketId,
    opts?.eventSlug
  )
    .then((result) => {
      cache.set(key, { result, expires: Date.now() + STATS_CACHE_MS });
      inflight.delete(key);
      return result;
    })
    .catch((err) => {
      inflight.delete(key);
      throw err;
    });

  inflight.set(key, promise);
  return promise;
}

/** Clear cache when navigating to a different market (optional). */
export function invalidateProviderMarketStatsCache(
  providerSlug?: string,
  externalId?: string,
  eventSlug?: string | null
): void {
  if (providerSlug && externalId) {
    cache.delete(statsCacheKey(providerSlug, externalId, eventSlug));
    inflight.delete(statsCacheKey(providerSlug, externalId, eventSlug));
    return;
  }
  cache.clear();
  inflight.clear();
}
