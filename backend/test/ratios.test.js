'use strict';

/**
 * Node-side sanity check of client-confirmed ratio formulas.
 * Run: node backend/test/ratios.test.js
 */

const assert = require('assert');

function safeDiv(a, b) {
  if (a == null || b == null || b === 0) return null;
  return a / b;
}

function populationStddev(values) {
  const xs = values.filter((v) => Number.isFinite(v));
  if (xs.length === 0) return null;
  const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
  const variance = xs.reduce((s, v) => s + (v - mean) ** 2, 0) / xs.length;
  return Math.sqrt(variance);
}

function compute(input) {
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

  return {
    pressure: safeDiv(vol24h, liquidity),
    churn,
    support: safeDiv(liquidity, openInterest),
    executionCost:
      bestAsk != null && bestBid != null && midPrice != null && midPrice > 0
        ? safeDiv(bestAsk - bestBid, midPrice)
        : null,
    divergence:
      polyProb != null && kalshiProb != null
        ? safeDiv(Math.abs(polyProb - kalshiProb), (polyProb + kalshiProb) / 2)
        : null,
    probabilityMomentum:
      currentProb != null && prob24hAgo != null ? currentProb - prob24hAgo : null,
    resolutionTension:
      stddev7d != null && daysToClose != null ? stddev7d * daysToClose : null,
  };
}

// Client example (decimals)
const closes = [0.4, 0.42, 0.45, 0.44, 0.5, 0.55, 0.58, 0.6];
const r = compute({
  vol24h: 50_000,
  liquidity: 20_000,
  openInterest: 40_000,
  bestBid: 0.59,
  bestAsk: 0.61,
  currentProb: 0.6,
  prob24hAgo: 0.58,
  polyProb: 0.6,
  kalshiProb: 0.57,
  daysToClose: 30,
  closes7d: closes,
});

assert.ok(Math.abs(r.pressure - 2.5) < 1e-9, `pressure ${r.pressure}`);
assert.ok(Math.abs(r.support - 0.5) < 1e-9, `support ${r.support}`);
assert.ok(Math.abs(r.churn - 0.3642) < 0.01, `churn ${r.churn}`);
assert.ok(Math.abs(r.executionCost - 0.033333) < 1e-4, `exec ${r.executionCost}`);
assert.ok(Math.abs(r.probabilityMomentum - 0.02) < 1e-9, `mom ${r.probabilityMomentum}`);
assert.ok(Math.abs(r.divergence - 0.051282) < 1e-4, `div ${r.divergence}`);
assert.ok(Math.abs(r.resolutionTension - 2.145) < 0.05, `tension ${r.resolutionTension}`);

// A.4: churn must be null when daysToClose is missing/invalid (no raw vol/OI fallback).
const churnNullDays = compute({
  vol24h: 50_000,
  liquidity: 20_000,
  openInterest: 40_000,
  bestBid: 0.59,
  bestAsk: 0.61,
  currentProb: 0.6,
  prob24hAgo: 0.58,
  polyProb: 0.6,
  kalshiProb: 0.57,
  daysToClose: null,
  closes7d: closes,
});
assert.strictEqual(churnNullDays.churn, null, 'churn must be null when daysToClose is null');
assert.ok(Math.abs(churnNullDays.pressure - 2.5) < 1e-9, 'pressure unchanged when daysToClose null');
assert.ok(Math.abs(churnNullDays.support - 0.5) < 1e-9, 'support unchanged when daysToClose null');
assert.strictEqual(
  compute({
    vol24h: 50_000,
    liquidity: 20_000,
    openInterest: 0,
    bestBid: 0.59,
    bestAsk: 0.61,
    currentProb: 0.6,
    prob24hAgo: 0.58,
    polyProb: 0.6,
    kalshiProb: 0.57,
    daysToClose: 30,
    closes7d: closes,
  }).churn,
  null,
  'churn must be null when openInterest is zero'
);

console.log('ratios.test.js OK', {
  pressure: r.pressure,
  churn: Number(r.churn.toFixed(4)),
  support: r.support,
  executionCost: Number((r.executionCost * 100).toFixed(2)) + '%',
  divergence: Number((r.divergence * 100).toFixed(2)) + '%',
  probabilityMomentum: Number((r.probabilityMomentum * 100).toFixed(1)) + 'pp',
  resolutionTension: Number(r.resolutionTension.toFixed(2)),
});
