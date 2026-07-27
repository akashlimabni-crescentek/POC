'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { createBrowserClient } from '@/lib/supabase/client';
import { pickLatestPrice } from '@/lib/queries';
import { getMarketDisplayName } from '@/lib/market-label';
import { isPropMarketTitle } from '@/lib/cross-platform';
import {
  subscribeMarketIngestionStateMany,
  subscribeMarketPricesMany,
} from '@/lib/realtime';
import { formatProbability } from '@/lib/chart';
import type { MarketPriceLatest, MarketRow } from '@/lib/types';

type EventMarketsListProps = {
  eventTitle: string | null;
  markets: MarketRow[];
};

function sortMarketsForDisplay(markets: MarketRow[]): MarketRow[] {
  // Moneyline / winner first — those are the ones that can twin for Divergence.
  return [...markets].sort((a, b) => {
    const ap = isPropMarketTitle(a.title) ? 1 : 0;
    const bp = isPropMarketTitle(b.title) ? 1 : 0;
    if (ap !== bp) return ap - bp;
    return a.id - b.id;
  });
}

export default function EventMarketsList({ eventTitle, markets: initialMarkets }: EventMarketsListProps) {
  const [markets, setMarkets] = useState(() => sortMarketsForDisplay(initialMarkets));

  useEffect(() => {
    setMarkets(sortMarketsForDisplay(initialMarkets));
  }, [initialMarkets]);

  const marketIdsKey = useMemo(
    () => initialMarkets.map((market) => market.id).join(','),
    [initialMarkets]
  );

  const marketIds = useMemo(
    () => initialMarkets.map((market) => market.id),
    [marketIdsKey]
  );

  useEffect(() => {
    const supabase = createBrowserClient();
    if (!marketIds.length) {
      return;
    }

    const unsubscribePrices = subscribeMarketPricesMany(
      supabase,
      `event-markets-prices-${marketIds.join('-')}`,
      marketIds,
      (row: MarketPriceLatest) => {
        setMarkets((prev) =>
          sortMarketsForDisplay(
            prev.map((market) =>
              market.id === row.market_id ? { ...market, market_prices_latest: row } : market
            )
          )
        );
      }
    );

    const unsubscribeIngestion = subscribeMarketIngestionStateMany(
      supabase,
      `event-markets-ingestion-${marketIds.join('-')}`,
      marketIds,
      (row) => {
        if (!row.tier) {
          return;
        }
        setMarkets((prev) =>
          prev.map((market) =>
            market.id === row.market_id ? { ...market, ingestion_tier: row.tier! } : market
          )
        );
      }
    );

    return () => {
      unsubscribePrices();
      unsubscribeIngestion();
    };
  }, [marketIdsKey, marketIds]);

  if (!markets.length) {
    return (
      <div className="card">
        <p style={{ margin: 0 }}>No markets linked to this event yet.</p>
      </div>
    );
  }

  return (
    <div className="market-list">
      {markets.map((market) => {
        const latest = pickLatestPrice(market);
        const displayName = getMarketDisplayName(market, eventTitle);

        return (
          <Link key={market.id} href={`/markets/${market.id}`} className="card card-link">
            <div className="market-row">
              <div>
                <div style={{ fontWeight: 600 }}>{displayName}</div>
                <div className="muted" style={{ fontSize: '0.875rem', marginTop: '0.25rem' }}>
                  {market.external_id}
                  {!isPropMarketTitle(market.title) ? (
                    <span title="Can twin with the other venue for Divergence"> · moneyline</span>
                  ) : null}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <span className={`badge badge-${market.ingestion_tier}`}>{market.ingestion_tier}</span>
                <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                  {formatProbability(latest?.last_price ?? latest?.mid)}
                </span>
              </div>
            </div>
          </Link>
        );
      })}
    </div>
  );
}
