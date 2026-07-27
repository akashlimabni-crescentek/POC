import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import {
  CROSS_MATCH_THRESHOLD,
  alignTwinPrice,
  closeTimesAligned,
  matchText,
  pickReliableProb,
  sameMarketKind,
  titleSimilarity,
} from '@/lib/cross-platform';

type MarketRowLite = {
  id: number;
  title: string | null;
  outcome_label?: string | null;
  provider_id: number;
  external_id: string;
  close_time: string | null;
  market_prices_latest?:
    | { mid: number | null; last_price: number | null; bid: number | null; ask: number | null }
    | { mid: number | null; last_price: number | null; bid: number | null; ask: number | null }[]
    | null;
};

function latestPrice(market: MarketRowLite): number | null {
  const latest = Array.isArray(market.market_prices_latest)
    ? market.market_prices_latest[0]
    : market.market_prices_latest;
  return pickReliableProb(latest);
}

/**
 * Client-aligned cross match only:
 * other provider + title similarity ≥ 0.88 + aligned close_time.
 * No live-API / asset-class fallbacks.
 */
export async function GET(req: NextRequest) {
  const marketId = Number(req.nextUrl.searchParams.get('marketId'));
  if (!Number.isFinite(marketId)) {
    return NextResponse.json({ error: 'marketId required' }, { status: 400 });
  }

  try {
    const supabase = await createServerClient();
    const { data: market, error } = await supabase
      .from('markets')
      .select(
        'id, title, outcome_label, provider_id, external_id, close_time, market_prices_latest(mid, last_price, bid, ask)'
      )
      .eq('id', marketId)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!market) {
      return NextResponse.json({ error: 'market not found' }, { status: 404 });
    }

    const row = market as MarketRowLite;
    const { data: providers, error: providerError } = await supabase
      .from('providers')
      .select('id, slug');
    if (providerError) {
      return NextResponse.json({ error: providerError.message }, { status: 500 });
    }

    const other = (providers ?? []).find((p) => p.id !== row.provider_id);
    if (!other) {
      return NextResponse.json({
        source: null,
        message: 'No other provider configured',
      });
    }

    const { data: candidates, error: candError } = await supabase
      .from('markets')
      .select(
        'id, title, outcome_label, external_id, close_time, market_prices_latest(mid, last_price, bid, ask)'
      )
      .eq('provider_id', other.id)
      .eq('status', 'open')
      .limit(200);

    if (candError) {
      return NextResponse.json({ error: candError.message }, { status: 500 });
    }

    const sourceText = matchText(row.title, row.outcome_label);
    const sourceProb = latestPrice(row);

    let best: {
      id: number;
      title: string | null;
      external_id: string;
      outcome_label?: string | null;
      price: number;
      score: number;
      rawDist: number;
      priceDist: number;
    } | null = null;

    for (const cand of candidates ?? []) {
      if (cand.id === row.id) continue;
      if (!closeTimesAligned(row.close_time, cand.close_time)) continue;
      if (!sameMarketKind(row.title, cand.title)) continue;

      const candRow = cand as MarketRowLite;
      const score = titleSimilarity(sourceText, matchText(candRow.title, candRow.outcome_label));
      if (score < CROSS_MATCH_THRESHOLD) continue;

      const rawPrice = latestPrice(candRow);
      if (rawPrice == null) continue;

      const price = alignTwinPrice(
        row.title,
        row.outcome_label,
        candRow.title,
        candRow.outcome_label,
        rawPrice,
        sourceProb
      );

      const rawDist =
        sourceProb != null ? Math.abs(sourceProb - rawPrice) : Number.POSITIVE_INFINITY;
      const priceDist =
        sourceProb != null ? Math.abs(sourceProb - price) : Number.POSITIVE_INFINITY;

      const better =
        !best ||
        score > best.score ||
        (score === best.score && rawDist < best.rawDist) ||
        (score === best.score &&
          rawDist === best.rawDist &&
          priceDist < best.priceDist);

      if (better) {
        best = {
          id: cand.id,
          title: cand.title,
          external_id: cand.external_id,
          outcome_label: candRow.outcome_label,
          price,
          score,
          rawDist,
          priceDist,
        };
      }
    }

    if (!best) {
      return NextResponse.json({
        source: null,
        providerSlug: null,
        price: null,
        marketId: null,
        label: null,
        message:
          'No cross-platform twin (need title similarity ≥ 0.88 on the other venue)',
        threshold: CROSS_MATCH_THRESHOLD,
      });
    }

    return NextResponse.json({
      source: 'db',
      providerSlug: other.slug,
      price: best.price,
      marketId: best.id,
      label: best.outcome_label
        ? `${best.title ?? ''} (${best.outcome_label})`
        : best.title ?? best.external_id,
      externalId: best.external_id,
      score: best.score,
      threshold: CROSS_MATCH_THRESHOLD,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
