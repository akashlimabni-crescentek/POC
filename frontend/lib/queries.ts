import type { SupabaseClient } from '@supabase/supabase-js';
import { createBrowserClient } from './supabase/client';
import { logCandleRows, logCandleRowsByInterval } from './candle-debug';
import {
  CROSS_MATCH_THRESHOLD,
  alignTwinPrice,
  closeTimesAligned,
  matchText,
  pickReliableProb,
  sameMarketKind,
  titleSimilarity,
} from './cross-platform';
import { pickRelation } from './utils';
import type {
  CandleInterval,
  CandleRow,
  EventRow,
  MarketOrderbookLatest,
  MarketPriceLatest,
  MarketRow,
  Provider,
} from './types';

const DEFAULT_PAGE_SIZE = 50;

const CANDLE_LOOKBACK_MS: Record<CandleInterval, number> = {
  '1m': 7 * 24 * 60 * 60 * 1000,
  '5m': 30 * 24 * 60 * 60 * 1000,
  '15m': 30 * 24 * 60 * 60 * 1000,
  '1h': 90 * 24 * 60 * 60 * 1000,
  '4h': 90 * 24 * 60 * 60 * 1000,
  '1d': 365 * 24 * 60 * 60 * 1000,
  '1w': 365 * 24 * 60 * 60 * 1000,
};

export async function getProviders(supabase: SupabaseClient): Promise<Provider[]> {
  const { data, error } = await supabase.from('providers').select('id, slug, name').order('id');

  if (error) {
    throw new Error(`getProviders failed: ${error.message}`);
  }

  return data ?? [];
}

export async function getEvents(
  supabase: SupabaseClient,
  providerSlug: string,
  options: { page?: number; limit?: number; search?: string } = {}
): Promise<{ events: EventRow[]; total: number }> {
  const page = Math.max(1, options.page ?? 1);
  const limit = options.limit ?? DEFAULT_PAGE_SIZE;
  const offset = (page - 1) * limit;
  const search = options.search?.trim() ?? '';

  const { data: provider, error: providerError } = await supabase
    .from('providers')
    .select('id')
    .eq('slug', providerSlug)
    .maybeSingle();

  if (providerError) {
    throw new Error(`getEvents provider lookup failed: ${providerError.message}`);
  }

  if (!provider) {
    return { events: [], total: 0 };
  }

  let query = supabase
    .from('events')
    .select('id, provider_id, external_id, title, slug, category, close_time, status, updated_at', {
      count: 'exact',
    })
    .eq('provider_id', provider.id);

  if (search) {
    query = query.ilike('title', `%${search}%`);
  }

  const { data, error, count } = await query
    .order('updated_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    throw new Error(`getEvents failed: ${error.message}`);
  }

  return { events: data ?? [], total: count ?? 0 };
}

export async function getEventById(
  supabase: SupabaseClient,
  eventId: number
): Promise<EventRow | null> {
  const { data, error } = await supabase
    .from('events')
    .select(
      'id, provider_id, external_id, title, slug, category, close_time, status, updated_at, providers(slug, name)'
    )
    .eq('id', eventId)
    .maybeSingle();

  if (error) {
    throw new Error(`getEventById failed: ${error.message}`);
  }

  return data;
}

export async function getEventMarkets(
  supabase: SupabaseClient,
  eventId: number
): Promise<MarketRow[]> {
  const { data, error } = await supabase
    .from('markets')
    .select(
      'id, event_id, provider_id, external_id, title, outcome_label, status, close_time, ingestion_tier, market_prices_latest(*)'
    )
    .eq('event_id', eventId)
    .order('id');

  if (error) {
    throw new Error(`getEventMarkets failed: ${error.message}`);
  }

  return data ?? [];
}

export async function getMarketById(
  supabase: SupabaseClient,
  marketId: number
): Promise<MarketRow | null> {
  const { data, error } = await supabase
    .from('markets')
    .select(
      'id, event_id, provider_id, external_id, title, outcome_label, status, close_time, ingestion_tier, token_ids, market_prices_latest(*), events(id, title, slug), providers(slug, name)'
    )
    .eq('id', marketId)
    .maybeSingle();

  if (error) {
    throw new Error(`getMarketById failed: ${error.message}`);
  }

  return data;
}

/**
 * Index-friendly candle query: market_id + interval + ts range.
 */
export async function getCandles(
  supabase: SupabaseClient,
  marketId: number,
  interval: CandleInterval,
  from?: string,
  to?: string
): Promise<CandleRow[]> {
  const now = Date.now();
  const fromIso =
    from ?? new Date(now - CANDLE_LOOKBACK_MS[interval]).toISOString();
  const toIso = to ?? new Date(now).toISOString();

  console.log('[candle] getCandles → DB query', {
    source: 'history-table',
    fn: 'getCandles',
    market_id: marketId,
    interval,
    from: fromIso,
    to: toIso,
    note: 'Completed historical bars (forming bucket is stripped client-side)',
  });

  const { data, error } = await supabase
    .from('candles')
    .select('market_id, interval, ts, open, high, low, close, volume, trade_count')
    .eq('market_id', marketId)
    .eq('interval', interval)
    .gte('ts', fromIso)
    .lte('ts', toIso)
    .order('ts', { ascending: true });

  if (error) {
    throw new Error(`getCandles failed: ${error.message}`);
  }

  const rows = data ?? [];
  logCandleRows('[candle] getCandles ← DB result', rows, {
    source: 'history-table',
    fn: 'getCandles',
    market_id: marketId,
    interval,
    from: fromIso,
    to: toIso,
  });

  return rows;
}


/**
 * Fetch the finer stored candles that fall inside the current forming bucket,
 * for every interval in `ladder`, in one round-trip. Used to reconstruct the
 * right-edge candle without waiting for its own coarse row to be written.
 * Returns rows grouped by interval so the composer can step down the ladder.
 */
export async function getFinerCandlesForBucket(
  supabase: SupabaseClient,
  marketId: number,
  ladder: CandleInterval[],
  bucketStartIso: string,
  toIso: string,
  meta?: { reason?: string; callSeq?: number }
): Promise<Record<string, CandleRow[]>> {
  const byInterval: Record<string, CandleRow[]> = {};
  for (const iv of ladder) {
    byInterval[iv] = [];
  }

  if (ladder.length === 0) {
    return byInterval;
  }

  console.log('[candle] getFinerCandlesForBucket → DB query', {
    source: 'history-table',
    fn: 'getFinerCandlesForBucket',
    reason: meta?.reason ?? 'unknown',
    callSeq: meta?.callSeq ?? null,
    market_id: marketId,
    intervals: ladder,
    bucketFrom: bucketStartIso,
    bucketTo: toIso,
    note: 'Finer stored candles inside the current forming bucket (not the completed history bars)',
  });

  const { data, error } = await supabase
    .from('candles')
    .select('market_id, interval, ts, open, high, low, close, volume, trade_count')
    .eq('market_id', marketId)
    .in('interval', ladder)
    .gte('ts', bucketStartIso)
    .lte('ts', toIso)
    .order('ts', { ascending: true });

  if (error) {
    throw new Error(`getFinerCandlesForBucket failed: ${error.message}`);
  }

  for (const row of data ?? []) {
    (byInterval[row.interval] ??= []).push(row);
  }

  logCandleRowsByInterval('[candle] getFinerCandlesForBucket ← DB result', byInterval, {
    source: 'history-table',
    fn: 'getFinerCandlesForBucket',
    reason: meta?.reason ?? 'unknown',
    callSeq: meta?.callSeq ?? null,
    market_id: marketId,
    bucketFrom: bucketStartIso,
    bucketTo: toIso,
    totalRows: (data ?? []).length,
  });

  return byInterval;
}

/**
 * Promote all active/open markets for an event to hot tier (browser only).
 */
export async function promoteEventToHot(eventId: number): Promise<void> {
  const supabase = createBrowserClient();
  const { error } = await supabase.rpc('promote_event_to_hot', {
    p_event_id: eventId,
  });

  if (error) {
    throw new Error(`promote_event_to_hot failed: ${error.message}`);
  }
}

export async function getMarketOrderbook(
  supabase: SupabaseClient,
  marketId: number
): Promise<MarketOrderbookLatest | null> {
  const { data, error } = await supabase
    .from('market_orderbook_latest')
    .select('market_id, yes_bids, no_bids, bids, asks, updated_at')
    .eq('market_id', marketId)
    .maybeSingle();

  if (error) {
    throw new Error(`getMarketOrderbook failed: ${error.message}`);
  }

  return data;
}

/**
 * Client-aligned cross-platform twin for Divergence.
 * Same rule as masquantitative `find_similar_markets` (threshold 0.88):
 * other venue + high title similarity + aligned close_time.
 * Returns null when there is no true twin (Divergence stays —).
 *
 * Formulas are unchanged; this only supplies polyProb / kalshiProb inputs.
 */
export async function findCrossPlatformPrice(
  supabase: SupabaseClient,
  market: Pick<MarketRow, 'id' | 'title' | 'provider_id' | 'close_time' | 'outcome_label'>,
  opts?: { currentProb?: number | null }
): Promise<{
  marketId: number;
  providerSlug: string;
  price: number;
  label: string | null;
  score: number;
} | null> {
  const title = market.title?.trim();
  if (!title || title.length < 8) return null;

  const sourceText = matchText(title, market.outcome_label);
  const sourceProb = opts?.currentProb ?? null;

  const { data: providers, error: providerError } = await supabase
    .from('providers')
    .select('id, slug');

  if (providerError) {
    throw new Error(`findCrossPlatformPrice providers: ${providerError.message}`);
  }

  const other = (providers ?? []).find((p) => p.id !== market.provider_id);
  if (!other) return null;

  const { data: candidates, error } = await supabase
    .from('markets')
    .select(
      'id, title, outcome_label, close_time, market_prices_latest(mid, last_price, bid, ask)'
    )
    .eq('provider_id', other.id)
    .eq('status', 'open')
    .limit(200);

  if (error) {
    throw new Error(`findCrossPlatformPrice markets: ${error.message}`);
  }

  let best: {
    marketId: number;
    providerSlug: string;
    price: number;
    label: string | null;
    score: number;
    rawDist: number;
    priceDist: number;
  } | null = null;

  for (const row of candidates ?? []) {
    if (row.id === market.id) continue;
    if (!closeTimesAligned(market.close_time, row.close_time)) continue;
    if (!sameMarketKind(title, row.title)) continue;

    const candText = matchText(row.title, row.outcome_label);
    const score = titleSimilarity(sourceText, candText);
    if (score < CROSS_MATCH_THRESHOLD) continue;

    const rawPrice = pickReliableProb(
      Array.isArray(row.market_prices_latest)
        ? row.market_prices_latest[0]
        : row.market_prices_latest
    );
    if (rawPrice == null) continue;

    const price = alignTwinPrice(
      title,
      market.outcome_label,
      row.title,
      row.outcome_label,
      rawPrice,
      sourceProb
    );

    const rawDist =
      sourceProb != null && Number.isFinite(sourceProb)
        ? Math.abs(sourceProb - rawPrice)
        : Number.POSITIVE_INFINITY;
    const priceDist =
      sourceProb != null && Number.isFinite(sourceProb)
        ? Math.abs(sourceProb - price)
        : Number.POSITIVE_INFINITY;

    // Prefer higher score; then native-side proximity (avoid inverted opposite);
    // then aligned-price proximity.
    const better =
      !best ||
      score > best.score ||
      (score === best.score && rawDist < best.rawDist) ||
      (score === best.score &&
        rawDist === best.rawDist &&
        priceDist < best.priceDist);

    if (better) {
      best = {
        marketId: row.id,
        providerSlug: other.slug,
        price,
        label: row.outcome_label
          ? `${row.title ?? ''} (${row.outcome_label})`
          : row.title ?? null,
        score,
        rawDist,
        priceDist,
      };
    }
  }

  if (!best) return null;
  return {
    marketId: best.marketId,
    providerSlug: best.providerSlug,
    price: best.price,
    label: best.label,
    score: best.score,
  };
}

export function pickLatestPrice(market: {
  market_prices_latest?: MarketPriceLatest | MarketPriceLatest[] | null;
}): MarketPriceLatest | null {
  return pickRelation(market.market_prices_latest);
}
