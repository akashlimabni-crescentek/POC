'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createBrowserClient } from '@/lib/supabase/client';
import {
  findCrossPlatformPrice,
  getCandles,
  getMarketOrderbook,
} from '@/lib/queries';
import {
  fetchProviderMarketStats,
  invalidateProviderMarketStatsCache,
  type MarketProviderStats,
} from '@/lib/market-stats';
import {
  subscribeMarketOrderbook,
  subscribeMarketPrices,
} from '@/lib/realtime';
import {
  kalshiToYesBook,
  normalizeKalshiNoBids,
  parseBookLevels,
  polyToBook,
} from '@/lib/orderbook';
import {
  RATIO_KEYS,
  RATIO_META,
  RATIO_TOOLTIPS,
  closeNearTimestamp,
  closesInWindow,
  computeRatios,
  daysUntilClose,
  deriveMarketState,
  fmtRatio,
  fmtVol,
  ratioColor,
  type MarketRatios,
  type RatioKey,
} from '@/lib/ratios';
import { isPropMarketTitle } from '@/lib/cross-platform';
import type {
  CandleRow,
  MarketOrderbookLatest,
  MarketPriceLatest,
  MarketRow,
} from '@/lib/types';
import { pickProvider, pickRelation } from '@/lib/utils';

const CANDLE_REFRESH_MS = 60_000;
const STATS_REFRESH_MS = 60_000;
const LOG = '[RatioPanel]';

type CrossMatch = {
  marketId: number;
  providerSlug: string;
  price: number;
  label?: string | null;
  score?: number;
};

type RatioLogSource =
  | 'bootstrap'
  | 'api:stats'
  | 'realtime:orderbook'
  | 'realtime:livePrice'
  | 'realtime:crossPrice'
  | 'candles:refresh'
  | 'computed';

function summarizeRatios(ratios: MarketRatios) {
  return Object.fromEntries(
    RATIO_KEYS.map((key) => [key, { raw: ratios[key], display: fmtRatio(ratios[key], RATIO_META[key].format) }])
  );
}

function logRatioEvent(
  source: RatioLogSource,
  marketId: number,
  provider: string,
  payload: Record<string, unknown>
) {
  console.log(LOG, {
    source,
    marketId,
    provider,
    receivedAt: new Date().toISOString(),
    ...payload,
  });
}

type RatioPanelProps = {
  market: MarketRow;
  /** Live price from MarketView (already realtime-subscribed). */
  livePrice: MarketPriceLatest | null;
};

function bestBidAskFromOrderbook(
  book: MarketOrderbookLatest | null,
  providerSlug: string
): { bid: number | null; ask: number | null } {
  if (!book) return { bid: null, ask: null };

  if (providerSlug === 'kalshi') {
    const yesBids = parseBookLevels(book.yes_bids);
    const noBids = parseBookLevels(book.no_bids);
    const normalized = kalshiToYesBook(yesBids, noBids);
    return {
      bid: normalized.bids[0]?.price ?? null,
      ask: normalized.asks[0]?.price ?? null,
    };
  }

  const normalized = polyToBook(parseBookLevels(book.bids), parseBookLevels(book.asks));
  return {
    bid: normalized.bids[0]?.price ?? null,
    ask: normalized.asks[0]?.price ?? null,
  };
}

/**
 * Kalshi API liquidity_dollars is deprecated (always "0.0000").
 * Dollar resting notional from yes/no bids — same book as OrderBook (no-leg normalized).
 */
function estimateKalshiLiquidityFromOrderbook(
  book: MarketOrderbookLatest | null
): number | null {
  if (!book) return null;
  const { yes_bids, no_bids } = normalizeKalshiNoBids(
    parseBookLevels(book.yes_bids),
    parseBookLevels(book.no_bids)
  );
  const levels = [...yes_bids, ...no_bids];
  if (levels.length === 0) return null;
  const notional = levels.reduce((sum, l) => sum + l.price * l.qty, 0);
  return notional > 0 ? notional : null;
}

function RatioRow({
  ratioKey,
  value,
}: {
  ratioKey: RatioKey;
  value: number | null;
}) {
  const [showTip, setShowTip] = useState(false);
  const meta = RATIO_META[ratioKey];
  const tip = RATIO_TOOLTIPS[ratioKey];
  const formatted = fmtRatio(value, meta.format);
  const color = ratioColor(value, meta.highIsGood);

  return (
    <div className="ratio-row">
      <div className="ratio-row-main">
        <div className="ratio-row-label-block">
          <button
            type="button"
            className="ratio-row-label"
            onClick={() => setShowTip((v) => !v)}
            aria-expanded={showTip}
          >
            {meta.label}
            <span className="ratio-info">ⓘ</span>
          </button>
          <div className="ratio-formula">{meta.formula}</div>
          <div className="ratio-desc muted">{meta.description}</div>
        </div>
        <div className="ratio-value" style={{ color }}>
          {formatted}
        </div>
      </div>
      {showTip && (
        <div className="ratio-tooltip">
          {tip.ranges.map((r) => (
            <div key={r.label} className="ratio-tooltip-range" style={{ color: r.color }}>
              {r.label}
            </div>
          ))}
          {tip.note ? <div className="ratio-tooltip-note muted">{tip.note}</div> : null}
        </div>
      )}
    </div>
  );
}

export default function RatioPanel({ market, livePrice }: RatioPanelProps) {
  const providerSlug = pickProvider(market.providers)?.slug ?? '';
  const eventSlug = pickRelation(market.events)?.slug ?? null;
  const [stats, setStats] = useState<MarketProviderStats | null>(null);
  const [orderbook, setOrderbook] = useState<MarketOrderbookLatest | null>(null);
  const [candles1h, setCandles1h] = useState<CandleRow[]>([]);
  const [crossPrice, setCrossPrice] = useState<CrossMatch | null>(null);
  const [crossLive, setCrossLive] = useState<MarketPriceLatest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const lastRatioSigRef = useRef<string>('');
  const bootstrapOnceRef = useRef(false);
  const lastLivePriceSigRef = useRef<string>('');
  const statsUpdatedAtRef = useRef<number>(0);
  const bookUpdatedAtRef = useRef<number>(0);
  const livePriceRef = useRef(livePrice);
  livePriceRef.current = livePrice;

  const applyStats = useCallback((row: MarketProviderStats | null, source: string) => {
    if (!row) {
      if (source === 'bootstrap') setStats(null);
      return;
    }
    const ts = row.updated_at ? Date.parse(row.updated_at) : Date.now();
    const safeTs = Number.isFinite(ts) ? ts : Date.now();
    if (safeTs >= statsUpdatedAtRef.current) {
      statsUpdatedAtRef.current = safeTs;
      setStats(row);
    }
  }, []);

  const applyOrderbook = useCallback((row: MarketOrderbookLatest | null, source: string) => {
    if (!row) {
      if (source === 'bootstrap') setOrderbook(null);
      return;
    }
    const ts = row.updated_at ? Date.parse(row.updated_at) : Date.now();
    const safeTs = Number.isFinite(ts) ? ts : Date.now();
    if (safeTs >= bookUpdatedAtRef.current) {
      bookUpdatedAtRef.current = safeTs;
      setOrderbook(row);
    }
  }, []);

  const loadStats = useCallback(async () => {
    const statsRow = await fetchProviderMarketStats(providerSlug, market.external_id, {
      eventSlug,
      marketId: market.id,
    });
    applyStats(statsRow, 'api:stats');
    logRatioEvent('api:stats', market.id, providerSlug, {
      source: 'provider-api',
      volume_24h: statsRow?.volume_24h,
      liquidity: statsRow?.liquidity,
      open_interest: statsRow?.open_interest,
      updated_at: statsRow?.updated_at,
      note: 'Provider API stats — Pressure/Churn/Support',
    });
    return statsRow;
  }, [market.id, market.external_id, providerSlug, eventSlug, applyStats]);

  const loadRatioInputs = useCallback(async (source: 'bootstrap' | 'candles:refresh' = 'bootstrap') => {
    const supabase = createBrowserClient();
    const now = Date.now();
    const from7d = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();

    try {
      // Stats: bootstrap + dedicated stats timer only (not on every candle refresh).
      const statsPromise =
        source === 'bootstrap' ? loadStats() : Promise.resolve<MarketProviderStats | null>(null);

      const [statsRow, bookRow, candles, cross] = await Promise.all([
        statsPromise,
        getMarketOrderbook(supabase, market.id),
        getCandles(supabase, market.id, '5m', from7d),
        source === 'bootstrap'
          ? findCrossPlatformPrice(supabase, market, {
              currentProb:
                livePriceRef.current?.mid ??
                livePriceRef.current?.last_price ??
                livePriceRef.current?.bid ??
                livePriceRef.current?.ask ??
                null,
            })
          : Promise.resolve(null),
      ]);

      logRatioEvent(source, market.id, providerSlug, {
        stats: statsRow
          ? {
              volume_24h: statsRow.volume_24h,
              liquidity: statsRow.liquidity,
              open_interest: statsRow.open_interest,
              updated_at: statsRow.updated_at,
            }
          : null,
        orderbook: bookRow
          ? {
              yes_bids: bookRow.yes_bids?.length ?? 0,
              no_bids: bookRow.no_bids?.length ?? 0,
              bids: bookRow.bids?.length ?? 0,
              asks: bookRow.asks?.length ?? 0,
              updated_at: bookRow.updated_at,
            }
          : null,
        candles5m: candles.length,
        crossMatch: cross,
        howToVerify: [
          '1) Open DevTools Console and filter: RatioPanel',
          '2) Watch source=realtime:livePrice / realtime:orderbook / api:stats',
          '3) source=computed should reprint when ratio values change',
          '4) Stats refresh from Kalshi/Polymarket API every 60s (no DB)',
        ],
      });

      if (source === 'bootstrap') {
        applyOrderbook(bookRow, source);
        setCrossPrice(cross);
      } else {
        applyOrderbook(bookRow, source);
      }

      setCandles1h(candles);
      setError(null);
      setUpdatedAt(new Date());
    } catch (err) {
      console.error(`${LOG} ${source} failed:`, err);
      setError(err instanceof Error ? err.message : 'Failed to load ratio inputs');
    } finally {
      setLoading(false);
    }
  }, [market.id, market.external_id, providerSlug, eventSlug, loadStats, applyOrderbook]);

  useEffect(() => {
    invalidateProviderMarketStatsCache(providerSlug, market.external_id, eventSlug);
    setLoading(true);
    bootstrapOnceRef.current = false;
    statsUpdatedAtRef.current = 0;
    bookUpdatedAtRef.current = 0;
    lastLivePriceSigRef.current = '';
    lastRatioSigRef.current = '';
    void loadRatioInputs('bootstrap').then(() => {
      bootstrapOnceRef.current = true;
    });
  }, [market.id, market.external_id, providerSlug, eventSlug, loadRatioInputs]);

  // Refresh candles + orderbook (no provider stats API).
  useEffect(() => {
    const timer = setInterval(() => {
      if (!bootstrapOnceRef.current) return;
      void loadRatioInputs('candles:refresh');
    }, CANDLE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [loadRatioInputs]);

  // Refresh vol/liquidity/OI from provider API on its own interval.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!bootstrapOnceRef.current) return;
      void loadStats()
        .then(() => setUpdatedAt(new Date()))
        .catch((err) => console.error(`${LOG} api:stats refresh failed:`, err));
    }, STATS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [loadStats]);

  useEffect(() => {
    const supabase = createBrowserClient();
    const unsubBook = subscribeMarketOrderbook(supabase, market.id, (row) => {
      logRatioEvent('realtime:orderbook', market.id, providerSlug, {
        table: 'market_orderbook_latest',
        yes_bids: row.yes_bids?.length ?? 0,
        no_bids: row.no_bids?.length ?? 0,
        bids: row.bids?.length ?? 0,
        asks: row.asks?.length ?? 0,
        updated_at: row.updated_at,
        note: 'Realtime orderbook tick — Execution Cost may change',
      });
      applyOrderbook(row, 'realtime:orderbook');
      setUpdatedAt(new Date());
    });

    console.log(LOG, {
      source: 'subscribe',
      marketId: market.id,
      provider: providerSlug,
      channels: ['market_orderbook_latest'],
      receivedAt: new Date().toISOString(),
    });

    return () => {
      unsubBook();
    };
  }, [market.id, providerSlug, applyOrderbook]);

  // Live price for DB twin only (client: same market on other venue).
  useEffect(() => {
    if (!crossPrice?.marketId) {
      setCrossLive(null);
      return;
    }
    const supabase = createBrowserClient();
    const unsub = subscribeMarketPrices(supabase, crossPrice.marketId, (row) => {
      logRatioEvent('realtime:crossPrice', market.id, providerSlug, {
        table: 'market_prices_latest',
        crossMarketId: crossPrice.marketId,
        crossProvider: crossPrice.providerSlug,
        crossScore: crossPrice.score ?? null,
        bid: row.bid,
        ask: row.ask,
        mid: row.mid,
        last_price: row.last_price,
        updated_at: row.updated_at,
        note: 'Realtime twin price — Divergence may change',
      });
      setCrossLive(row);
      setUpdatedAt(new Date());
    });
    return () => unsub();
  }, [crossPrice, market.id, providerSlug]);

  const ratios: MarketRatios = useMemo(() => {
    const now = Date.now();
    const daysToClose = daysUntilClose(market.close_time, now);
    const bookBA = bestBidAskFromOrderbook(orderbook, providerSlug);

    // Prefer live top-of-book; fill any missing side from orderbook.
    const bestBid = livePrice?.bid ?? bookBA.bid;
    const bestAsk = livePrice?.ask ?? bookBA.ask;
    const currentProb =
      livePrice?.mid ??
      livePrice?.last_price ??
      (bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : bestBid ?? bestAsk);

    const prob24hAgo = closeNearTimestamp(candles1h, now - 24 * 60 * 60 * 1000);
    const closes7d = closesInWindow(candles1h, now - 7 * 24 * 60 * 60 * 1000, now);

    const crossLiveProb =
      crossLive?.mid ??
      crossLive?.last_price ??
      crossLive?.bid ??
      crossLive?.ask ??
      crossPrice?.price ??
      null;

    let polyProb: number | null = null;
    let kalshiProb: number | null = null;
    if (providerSlug === 'polymarket') {
      polyProb = currentProb;
      kalshiProb = crossLiveProb;
    } else if (providerSlug === 'kalshi') {
      kalshiProb = currentProb;
      polyProb = crossLiveProb;
    }

    // Candle-volume fallback for 24h volume when provider stats not yet synced.
    let vol24h =
      stats?.volume_24h != null ? Number(stats.volume_24h) : null;
    if (vol24h == null || vol24h === 0) {
      const from24h = now - 24 * 60 * 60 * 1000;
      const sum = candles1h
        .filter((c) => Date.parse(c.ts) >= from24h)
        .reduce((s, c) => s + (Number(c.volume) || 0), 0);
      if (sum > 0) vol24h = sum;
    }

    // Kalshi: never use deprecated API liquidity — derive from live order book only.
    // Polymarket: API liquidity only.
    const liquidity =
      providerSlug === 'kalshi'
        ? estimateKalshiLiquidityFromOrderbook(orderbook)
        : stats?.liquidity != null
          ? Number(stats.liquidity)
          : null;

    return computeRatios({
      vol24h,
      liquidity,
      openInterest: stats?.open_interest != null ? Number(stats.open_interest) : null,
      bestBid,
      bestAsk,
      currentProb,
      prob24hAgo,
      polyProb,
      kalshiProb,
      daysToClose,
      closes7d,
    });
  }, [market.close_time, orderbook, providerSlug, livePrice, candles1h, stats, crossLive, crossPrice]);

  const marketState = useMemo(() => deriveMarketState(ratios), [ratios]);

  useEffect(() => {
    if (!livePrice) return;
    const sig = JSON.stringify({
      bid: livePrice.bid,
      ask: livePrice.ask,
      mid: livePrice.mid,
      last: livePrice.last_price,
    });
    if (sig === lastLivePriceSigRef.current) return;
    lastLivePriceSigRef.current = sig;

    logRatioEvent('realtime:livePrice', market.id, providerSlug, {
      table: 'market_prices_latest',
      bid: livePrice.bid,
      ask: livePrice.ask,
      mid: livePrice.mid,
      last_price: livePrice.last_price,
      updated_at: livePrice.updated_at,
      note: 'Live price from MarketView — Momentum / Execution Cost / Divergence current end',
    });
    setUpdatedAt(new Date());
  }, [livePrice, market.id, providerSlug]);

  useEffect(() => {
    const sig = JSON.stringify(RATIO_KEYS.map((k) => ratios[k]));
    if (sig === lastRatioSigRef.current) return;
    lastRatioSigRef.current = sig;

    const filled = RATIO_KEYS.filter((k) => ratios[k] != null).length;
    logRatioEvent('computed', market.id, providerSlug, {
      marketState: marketState.label,
      filledRatios: `${filled}/${RATIO_KEYS.length}`,
      inputs: {
        vol24h: ratios._vol24h,
        liquidity: ratios._liquidity,
        openInterest: ratios._openInterest,
        daysToClose: ratios._daysToClose,
        currentProb: ratios._currentProb,
        prob24hAgo: ratios._prob24hAgo,
        polyProb: ratios._polyProb,
        kalshiProb: ratios._kalshiProb,
      },
      ratios: summarizeRatios(ratios),
      verdict:
        filled === RATIO_KEYS.length
          ? 'ALL 7 ratios have values'
          : filled === 0
            ? 'NO ratios computed — missing inputs'
            : `PARTIAL — ${RATIO_KEYS.length - filled} ratio(s) still null (Divergence needs a ≥0.88 title twin on the other venue)`,
    });
  }, [ratios, marketState.label, market.id, providerSlug]);

  return (
    <div className="ratio-panel">
      <div className="ratio-toolbar">
        <span className="ratio-title">Market Intelligence</span>
        <span className="ratio-meta muted">
          {loading && !updatedAt ? 'Loading…' : null}
          {!loading && updatedAt ? (
            <span className="ratio-live">
              <span className="ratio-live-dot" />
              Live · {updatedAt.toLocaleTimeString()}
            </span>
          ) : null}
        </span>
      </div>

      {error && <div className="status-banner status-banner-warn">{error}</div>}

      <div
        className="ratio-state"
        style={{
          borderColor: `${marketState.color}55`,
          background: `${marketState.color}14`,
        }}
      >
        <div className="ratio-state-header">
          <span className="ratio-state-dot" style={{ background: marketState.color }} />
          <span className="ratio-state-label" style={{ color: marketState.color }}>
            {marketState.label}
          </span>
        </div>
        <div className="ratio-state-detail muted">{marketState.detail}</div>
      </div>

      <div className="ratio-inputs muted">
        <span>Vol24h {fmtVol(ratios._vol24h)}</span>
        <span>Liq {fmtVol(ratios._liquidity)}</span>
        <span>OI {fmtVol(ratios._openInterest)}</span>
        <span>
          DTE {ratios._daysToClose != null ? `${ratios._daysToClose.toFixed(1)}d` : '—'}
        </span>
        {crossPrice ? (
          <span title={crossPrice.label ?? undefined}>
            Cross {crossPrice.providerSlug} ·{' '}
            {fmtRatio(
              crossLive?.mid ?? crossLive?.last_price ?? crossPrice.price,
              'percent'
            )}
            {crossPrice.label ? (
              <span className="ratio-cross-label">
                {' '}
                ·{' '}
                {crossPrice.label.length > 42
                  ? `${crossPrice.label.slice(0, 40)}…`
                  : crossPrice.label}
              </span>
            ) : null}
          </span>
        ) : (
          <span
            title={
              isPropMarketTitle(market.title)
                ? 'Divergence needs the same market type on the other venue. This looks like a prop/spread; Kalshi only has the moneyline for this game.'
                : 'No other-venue market passed the ≥0.88 same-market match used for Divergence.'
            }
          >
            {isPropMarketTitle(market.title)
              ? 'Cross — (no same-kind twin)'
              : 'Cross — (no match)'}
          </span>
        )}
      </div>

      {!crossPrice && isPropMarketTitle(market.title) ? (
        <div className="status-banner status-banner-info" style={{ marginTop: '0.75rem' }}>
          Divergence needs the same market on both venues. Open the{' '}
          <strong>moneyline</strong> (e.g. “Colorado Rockies vs. Milwaukee Brewers”), not a
          spread / O/U / 1st-5 prop — Kalshi has no twin for this prop.
        </div>
      ) : null}

      <div className="ratio-list">
        {RATIO_KEYS.map((key) => (
          <RatioRow key={key} ratioKey={key} value={ratios[key]} />
        ))}
      </div>
    </div>
  );
}
