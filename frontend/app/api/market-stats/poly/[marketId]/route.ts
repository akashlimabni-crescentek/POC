import { NextRequest, NextResponse } from 'next/server';
import { extractPolymarketStats } from '@/lib/market-stats';

const GAMMA_API_BASE = 'https://gamma-api.polymarket.com';

export async function GET(
  req: NextRequest,
  { params }: { params: { marketId: string } }
) {
  const marketId = decodeURIComponent(params.marketId ?? '').trim();
  if (!marketId) {
    return NextResponse.json({ error: 'marketId required' }, { status: 400 });
  }

  const eventSlug = req.nextUrl.searchParams.get('eventSlug')?.trim() || null;

  try {
    const marketRes = await fetch(
      `${GAMMA_API_BASE}/markets?id=${encodeURIComponent(marketId)}`,
      { cache: 'no-store', headers: { Accept: 'application/json' } }
    );

    if (!marketRes.ok) {
      const text = await marketRes.text();
      return NextResponse.json(
        { error: `Gamma markets ${marketRes.status}: ${text.slice(0, 300)}` },
        { status: marketRes.status }
      );
    }

    const marketPage = await marketRes.json();
    const market = (Array.isArray(marketPage) ? marketPage[0] : marketPage) as
      | Record<string, unknown>
      | undefined;

    if (!market || typeof market !== 'object') {
      return NextResponse.json({ error: 'Polymarket market not found' }, { status: 404 });
    }

    let event: Record<string, unknown> | null = null;
    const nested = market.events;
    if (Array.isArray(nested) && nested[0] && typeof nested[0] === 'object') {
      event = nested[0] as Record<string, unknown>;
    } else if (eventSlug) {
      const eventRes = await fetch(
        `${GAMMA_API_BASE}/events?slug=${encodeURIComponent(eventSlug)}`,
        { cache: 'no-store', headers: { Accept: 'application/json' } }
      );
      if (eventRes.ok) {
        const eventPage = await eventRes.json();
        const row = Array.isArray(eventPage) ? eventPage[0] : eventPage;
        if (row && typeof row === 'object') {
          event = row as Record<string, unknown>;
        }
      }
    }

    const stats = extractPolymarketStats(market, event);
    return NextResponse.json({ marketId, ...stats });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
