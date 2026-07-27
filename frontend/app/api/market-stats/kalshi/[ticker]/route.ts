import { NextRequest, NextResponse } from 'next/server';
import { buildKalshiAuthHeaders } from '@/lib/kalshi-auth';
import { extractKalshiStats } from '@/lib/market-stats';

const KALSHI_API_BASE = 'https://api.elections.kalshi.com/trade-api/v2';

export async function GET(
  _req: NextRequest,
  { params }: { params: { ticker: string } }
) {
  const ticker = decodeURIComponent(params.ticker ?? '').trim();
  if (!ticker) {
    return NextResponse.json({ error: 'ticker required' }, { status: 400 });
  }

  const endpoint = `/markets/${encodeURIComponent(ticker)}`;

  try {
    const res = await fetch(`${KALSHI_API_BASE}${endpoint}`, {
      headers: buildKalshiAuthHeaders('GET', endpoint),
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text();
      return NextResponse.json(
        { error: `Kalshi ${res.status}: ${text.slice(0, 300)}` },
        { status: res.status }
      );
    }

    const data = await res.json();
    const market = (data.market ?? data) as Record<string, unknown>;
    const stats = extractKalshiStats(market);
    return NextResponse.json({ ticker, ...stats });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
