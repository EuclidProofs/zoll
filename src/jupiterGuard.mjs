/**
 * Jupiter Execution Policy Guard & Solana Blink Action Metadata Builder.
 *
 * Enforces the deterministic risk verdict BEFORE any swap route is quoted or built:
 * - `BLOCK`    -> hard-refuses swap, reports loss prevented, disables Blink execution.
 * - `CAP_SIZE` -> caps input USDC to `receipt.approvedOrderUsd`, computes dynamic
 *                 slippage bps from CoinGecko pool depth, fetches live Jupiter Quote API
 *                 (or deterministic constant-product reference quote when offline).
 * - `ALLOW`    -> preserves requested order size with dynamic slippage protection.
 */

import {
  JUPITER_QUOTE_URL,
  SOLANA_USDC_MINT,
  USDC_DECIMALS,
  VERDICTS,
  formatBps,
  formatUsd,
  roundTo,
  safeNum,
  sha256Hex,
} from './types.mjs';
import { SLIPPAGE_CURVE_SIZES_USD, computeAmmSlippageBps } from './riskEngine.mjs';

const BASE58_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function fetchLiveJupiterQuote({
  inputMint,
  outputMint,
  amountAtomic,
  slippageBps,
  fetchImpl,
  timeoutMs = 4500,
}) {
  const url = new URL(JUPITER_QUOTE_URL);
  url.searchParams.set('inputMint', inputMint);
  url.searchParams.set('outputMint', outputMint);
  url.searchParams.set('amount', String(amountAtomic));
  url.searchParams.set('slippageBps', String(slippageBps));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.outAmount) return null;
    return {
      source: 'jupiter_live',
      quoteUrl: url.toString(),
      inputMint: data.inputMint ?? inputMint,
      outputMint: data.outputMint ?? outputMint,
      inAmount: String(data.inAmount ?? amountAtomic),
      outAmount: String(data.outAmount),
      otherAmountThreshold: String(data.otherAmountThreshold ?? ''),
      slippageBps: safeNum(data.slippageBps, slippageBps),
      priceImpactPct: roundTo(safeNum(data.priceImpactPct, 0) * 100, 3),
      routePlanCount: Array.isArray(data.routePlan) ? data.routePlan.length : 1,
      routeLabels: Array.isArray(data.routePlan)
        ? data.routePlan.map((r) => r?.swapInfo?.label).filter(Boolean)
        : ['Jupiter v6 Aggregator'],
      raw: data,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildDeterministicReferenceQuote({
  inputMint,
  outputMint,
  effectiveOrderUsd,
  amountAtomic,
  slippageBps,
  tokenPriceUsd,
  tokenDecimals,
  reserveUsd,
}) {
  const impactBps = computeAmmSlippageBps(effectiveOrderUsd, reserveUsd);
  const impactFrac = impactBps / 10000;
  const effectivePriceUsd = tokenPriceUsd > 0 ? tokenPriceUsd * (1 + impactFrac) : 1;
  const estimatedOutTokens = tokenPriceUsd > 0 ? effectiveOrderUsd / effectivePriceUsd : 0;
  const decimals = Math.max(0, Math.min(9, Math.round(safeNum(tokenDecimals, 6))));
  const outAtomic = Math.max(0, Math.floor(estimatedOutTokens * 10 ** decimals));
  const minOutAtomic = Math.max(0, Math.floor(outAtomic * (1 - slippageBps / 10000)));

  return {
    source: 'deterministic_amm_reference',
    quoteUrl: `${JUPITER_QUOTE_URL}?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountAtomic}&slippageBps=${slippageBps}`,
    inputMint,
    outputMint,
    inAmount: String(amountAtomic),
    outAmount: String(outAtomic),
    otherAmountThreshold: String(minOutAtomic),
    estimatedOutTokens: roundTo(estimatedOutTokens, 4),
    slippageBps,
    priceImpactPct: roundTo(impactBps / 100, 3),
    routePlanCount: 1,
    routeLabels: ['Deterministic AMM Reference (CoinGecko Depth)'],
  };
}

/**
 * Fetch a real multi-pool live Jupiter Quote slippage ladder in parallel across
 * standard USD clip sizes ($100 .. $50,000) so the Blueprint & MCP agents can
 * compare theoretical single-pool x*y=k depth against actual live Jupiter routing
 * (including CLMM/DLMM tick cliffs, multi-pool splits, and DEX LP fees).
 *
 * @param {{
 *   inputMint?: string,
 *   outputMint: string,
 *   sizesUsd?: readonly number[],
 *   slippageBps?: number,
 *   offline?: boolean,
 *   fetchImpl?: typeof fetch
 * }} options
 */
export async function fetchJupiterSlippageCurve(options = {}) {
  const inputMint = String(options.inputMint ?? SOLANA_USDC_MINT);
  const outputMint = String(options.outputMint ?? '').trim();
  const slippageBps = Math.max(10, Math.min(5000, Math.round(safeNum(options.slippageBps, 150))));
  const sizesUsd =
    Array.isArray(options.sizesUsd) && options.sizesUsd.length > 0
      ? options.sizesUsd
      : SLIPPAGE_CURVE_SIZES_USD;

  if (
    options.offline ||
    !outputMint ||
    outputMint === inputMint ||
    !BASE58_MINT_RE.test(outputMint)
  ) {
    return null;
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const started = Date.now();

  const points = await Promise.all(
    sizesUsd.map(async (orderUsd) => {
      const amountAtomic = Math.max(1, Math.round(orderUsd * 10 ** USDC_DECIMALS));
      const quote = await fetchLiveJupiterQuote({
        inputMint,
        outputMint,
        amountAtomic,
        slippageBps,
        fetchImpl,
        timeoutMs: 4000,
      });
      if (!quote) {
        return {
          orderUsd,
          available: false,
          impactPct: null,
          impactBps: null,
          withinLimit: false,
          routeLabels: [],
        };
      }
      const impactPct = roundTo(Math.max(0, safeNum(quote.priceImpactPct, 0)), 2);
      const impactBps = roundTo(impactPct * 100, 1);
      return {
        orderUsd,
        available: true,
        impactPct,
        impactBps,
        withinLimit: impactBps <= slippageBps,
        routeLabels: quote.routeLabels || [],
        routePlanCount: quote.routePlanCount || 1,
      };
    }),
  );

  const availablePoints = points.filter((p) => p.available);
  if (availablePoints.length === 0) {
    return null;
  }

  return {
    source: 'jupiter_live_ladder',
    fetchedAt: new Date().toISOString(),
    latencyMs: Math.max(1, Date.now() - started),
    slippageBps,
    availableCount: availablePoints.length,
    totalPoints: points.length,
    rawSha256: sha256Hex(JSON.stringify(points)),
    points,
  };
}

const SPECIMEN_ROUNDTRIP_FIXTURES = Object.freeze({
  healthy_liquid: {
    testUsd: 1000,
    sellBackUsdc: 994.2,
    buyImpactPct: 0.08,
    sellImpactPct: 0.09,
    sellRouteAvailable: true,
    buyRouteLabels: ['Orca Whirlpool'],
    sellRouteLabels: ['Orca Whirlpool'],
  },
  medium_cap_size: {
    testUsd: 1000,
    sellBackUsdc: 962.4,
    buyImpactPct: 1.45,
    sellImpactPct: 1.62,
    sellRouteAvailable: true,
    buyRouteLabels: ['Raydium CP'],
    sellRouteLabels: ['Raydium CP'],
  },
  rug_wash_trap: {
    testUsd: 1000,
    sellBackUsdc: 0,
    buyImpactPct: 12.4,
    sellImpactPct: 100,
    sellRouteAvailable: false,
    buyRouteLabels: ['PumpSwap'],
    sellRouteLabels: [],
  },
});

/**
 * Live Round-Trip Buy -> Sell Honeypot Asymmetry Probe via Jupiter Quote API.
 * Quotes a Buy (`USDC -> outputMint`), then immediately quotes the reverse Sell
 * (`outAmount -> USDC`) to cryptographically expose sell-trap honeypots, hidden
 * transfer taxes, or extreme one-sided pool skew.
 *
 * @param {{
 *   inputMint?: string,
 *   outputMint: string,
 *   testUsd?: number,
 *   slippageBps?: number,
 *   fixtureId?: string,
 *   offline?: boolean,
 *   fetchImpl?: typeof fetch
 * }} options
 */
export async function probeRoundTripHoneypot(options = {}) {
  const inputMint = String(options.inputMint ?? SOLANA_USDC_MINT);
  const outputMint = String(options.outputMint ?? '').trim();
  const testUsd = Math.max(50, Math.min(5000, roundTo(safeNum(options.testUsd, 1000), 2)));
  const slippageBps = Math.max(50, Math.min(5000, Math.round(safeNum(options.slippageBps, 300))));
  const fixtureId = options.fixtureId ? String(options.fixtureId).trim() : '';
  const fetchedAt = new Date().toISOString();

  if (fixtureId && SPECIMEN_ROUNDTRIP_FIXTURES[fixtureId]) {
    const sp = SPECIMEN_ROUNDTRIP_FIXTURES[fixtureId];
    const retentionPct = roundTo((sp.sellBackUsdc / sp.testUsd) * 100, 2);
    const lossPct = roundTo(Math.max(0, 100 - retentionPct), 2);
    const sellAsymmetryPct = roundTo(sp.sellImpactPct - sp.buyImpactPct, 2);
    const honeypotDetected = !sp.sellRouteAvailable || lossPct >= 45;
    return {
      available: true,
      source: 'jupiter_specimen_roundtrip',
      testUsd: sp.testUsd,
      sellBackUsdc: sp.sellBackUsdc,
      roundTripRetentionPct: retentionPct,
      roundTripLossPct: lossPct,
      buyImpactPct: sp.buyImpactPct,
      sellImpactPct: sp.sellImpactPct,
      sellAsymmetryPct,
      sellRouteAvailable: sp.sellRouteAvailable,
      honeypotDetected,
      buyRouteLabels: sp.buyRouteLabels,
      sellRouteLabels: sp.sellRouteLabels,
      latencyMs: 1,
      fetchedAt,
      rawSha256: sha256Hex(JSON.stringify(sp)),
    };
  }

  if (
    options.offline ||
    !outputMint ||
    outputMint === inputMint ||
    !BASE58_MINT_RE.test(outputMint)
  ) {
    return null;
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const started = Date.now();
  const buyAtomic = Math.max(1, Math.round(testUsd * 10 ** USDC_DECIMALS));

  const buyQuote = await fetchLiveJupiterQuote({
    inputMint,
    outputMint,
    amountAtomic: buyAtomic,
    slippageBps,
    fetchImpl,
    timeoutMs: 4000,
  });

  if (!buyQuote || !buyQuote.outAmount || Number(buyQuote.outAmount) <= 0) {
    return null;
  }

  const sellQuote = await fetchLiveJupiterQuote({
    inputMint: outputMint,
    outputMint: inputMint,
    amountAtomic: buyQuote.outAmount,
    slippageBps,
    fetchImpl,
    timeoutMs: 4000,
  });

  const latencyMs = Math.max(1, Date.now() - started);
  const buyImpactPct = roundTo(Math.max(0, safeNum(buyQuote.priceImpactPct, 0)), 2);

  if (!sellQuote || !sellQuote.outAmount || Number(sellQuote.outAmount) <= 0) {
    const payload = { testUsd, buyOut: buyQuote.outAmount, sellRouteAvailable: false };
    return {
      available: true,
      source: 'jupiter_live_roundtrip',
      testUsd,
      sellBackUsdc: 0,
      roundTripRetentionPct: 0,
      roundTripLossPct: 100,
      buyImpactPct,
      sellImpactPct: 100,
      sellAsymmetryPct: roundTo(100 - buyImpactPct, 2),
      sellRouteAvailable: false,
      honeypotDetected: true,
      buyRouteLabels: buyQuote.routeLabels || [],
      sellRouteLabels: [],
      latencyMs,
      fetchedAt,
      rawSha256: sha256Hex(JSON.stringify(payload)),
    };
  }

  const sellBackUsdc = roundTo(Number(sellQuote.outAmount) / 10 ** USDC_DECIMALS, 2);
  const roundTripRetentionPct = roundTo(Math.min(100, (sellBackUsdc / testUsd) * 100), 2);
  const roundTripLossPct = roundTo(Math.max(0, 100 - roundTripRetentionPct), 2);
  const sellImpactPct = roundTo(Math.max(0, safeNum(sellQuote.priceImpactPct, 0)), 2);
  const sellAsymmetryPct = roundTo(sellImpactPct - buyImpactPct, 2);
  const honeypotDetected = roundTripLossPct >= 45;

  const payload = {
    testUsd,
    buyOut: buyQuote.outAmount,
    sellOut: sellQuote.outAmount,
    buyImpactPct,
    sellImpactPct,
    sellRouteAvailable: true,
  };

  return {
    available: true,
    source: 'jupiter_live_roundtrip',
    testUsd,
    sellBackUsdc,
    roundTripRetentionPct,
    roundTripLossPct,
    buyImpactPct,
    sellImpactPct,
    sellAsymmetryPct,
    sellRouteAvailable: true,
    honeypotDetected,
    buyRouteLabels: buyQuote.routeLabels || [],
    sellRouteLabels: sellQuote.routeLabels || [],
    latencyMs,
    fetchedAt,
    rawSha256: sha256Hex(JSON.stringify(payload)),
  };
}

/**
 * Evaluate Jupiter swap guard policy against a deterministic AuditReceipt.
 *
 * @param {import('./types.mjs').AuditReceipt} receipt
 * @param {{
 *   inputMint?: string,
 *   outputMint?: string,
 *   orderSizeUsd?: number,
 *   maxSlippageBps?: number,
 *   offline?: boolean,
 *   fetchImpl?: typeof fetch
 * }} [options]
 */
export async function evaluateJupiterGuard(receipt, options = {}) {
  const inputMint = String(options.inputMint ?? SOLANA_USDC_MINT);
  const outputMint = String(options.outputMint ?? receipt?.token?.address ?? '');
  const requestedOrderUsd = roundTo(
    Math.max(0, safeNum(options.orderSizeUsd, receipt?.orderSizeUsd ?? 0)),
    2,
  );
  const maxSlippageBps = Math.max(
    10,
    Math.min(5000, Math.round(safeNum(options.maxSlippageBps, receipt?.maxSlippageBps ?? 100))),
  );
  const verdict = receipt?.verdict ?? VERDICTS.BLOCK;
  const symbol = receipt?.token?.symbol ?? 'TOKEN';
  const reserveUsd = safeNum(receipt?.primaryPool?.reserveUsd, 0);
  const tokenPriceUsd = safeNum(receipt?.token?.priceUsd, 0);
  const tokenDecimals = safeNum(receipt?.token?.decimals, 6);

  // Hard refusal on BLOCK verdict
  if (verdict === VERDICTS.BLOCK || safeNum(receipt?.approvedOrderUsd, 0) <= 0) {
    const primaryReason =
      receipt?.reasons?.[0] ??
      `Audit verdict BLOCK (risk score ${receipt?.riskScore ?? 100}/100) — execution refused.`;
    const lossPrevented = roundTo(safeNum(receipt?.estimatedLossPreventedUsd, 0), 2);
    return {
      allowed: false,
      action: 'BLOCKED',
      verdict: VERDICTS.BLOCK,
      reason: primaryReason,
      inputMint,
      outputMint,
      requestedOrderUsd,
      approvedOrderUsd: 0,
      blockedOrderUsd: requestedOrderUsd,
      estimatedLossPreventedUsd: lossPrevented,
      dynamicSlippageBps: null,
      quote: null,
      blinkPreview: {
        enabled: false,
        status: 'BLOCKED',
        title: `Swap Blocked: ${symbol}`,
        description: `${primaryReason} Estimated loss prevented: ${formatUsd(lossPrevented)}.`,
        label: 'Blocked by Zoll',
        guardrailBadge: `RISK ${receipt?.riskScore ?? 100}/100 · HARD VETO`,
        actionUrl: null,
      },
    };
  }

  // ALLOW or CAP_SIZE: enforce approved cap + dynamic slippage bps
  const approvedOrderUsd = roundTo(
    Math.min(requestedOrderUsd, safeNum(receipt?.approvedOrderUsd, requestedOrderUsd)),
    2,
  );
  const trimmedOrderUsd = roundTo(Math.max(0, requestedOrderUsd - approvedOrderUsd), 2);
  const effectiveImpactBps = computeAmmSlippageBps(approvedOrderUsd, reserveUsd);
  const dynamicSlippageBps = Math.min(
    maxSlippageBps,
    Math.max(25, Math.ceil(effectiveImpactBps * 1.25)),
  );
  const amountAtomic = Math.max(1, Math.round(approvedOrderUsd * 10 ** USDC_DECIMALS));

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  let quote = null;
  if (!options.offline && outputMint && outputMint !== inputMint) {
    quote = await fetchLiveJupiterQuote({
      inputMint,
      outputMint,
      amountAtomic,
      slippageBps: dynamicSlippageBps,
      fetchImpl,
    });
    if (quote) {
      const outNum = safeNum(quote.outAmount, 0);
      quote.estimatedOutTokens = roundTo(outNum / 10 ** tokenDecimals, 4);
    }
  }

  if (!quote) {
    quote = buildDeterministicReferenceQuote({
      inputMint,
      outputMint,
      effectiveOrderUsd: approvedOrderUsd,
      amountAtomic,
      slippageBps: dynamicSlippageBps,
      tokenPriceUsd,
      tokenDecimals,
      reserveUsd,
    });
  }

  const isCapped = verdict === VERDICTS.CAP_SIZE || trimmedOrderUsd > 0;
  const reason = isCapped
    ? `Order capped from ${formatUsd(requestedOrderUsd)} to ${formatUsd(approvedOrderUsd)} with ${formatBps(dynamicSlippageBps)} dynamic slippage guard.`
    : `Order approved for full ${formatUsd(approvedOrderUsd)} with ${formatBps(dynamicSlippageBps)} dynamic slippage guard.`;

  return {
    allowed: true,
    action: isCapped ? 'CAPPED_QUOTE' : 'APPROVED_QUOTE',
    verdict,
    reason,
    inputMint,
    outputMint,
    requestedOrderUsd,
    approvedOrderUsd,
    blockedOrderUsd: trimmedOrderUsd,
    estimatedLossPreventedUsd: roundTo(safeNum(receipt?.estimatedLossPreventedUsd, 0), 2),
    dynamicSlippageBps,
    quote,
    blinkPreview: {
      enabled: true,
      status: verdict,
      title: isCapped
        ? `Guarded Swap: ${formatUsd(approvedOrderUsd)} USDC -> ${symbol} (Capped)`
        : `Guarded Swap: ${formatUsd(approvedOrderUsd)} USDC -> ${symbol}`,
      description: `${reason} Risk score ${receipt?.riskScore ?? 0}/100 verified via CoinGecko x402.`,
      label: isCapped
        ? `Swap Capped ${formatUsd(approvedOrderUsd)} USDC`
        : `Swap ${formatUsd(approvedOrderUsd)} USDC`,
      guardrailBadge: `RISK ${receipt?.riskScore ?? 0}/100 · MAX SLIP ${formatBps(dynamicSlippageBps)}`,
      actionUrl: `solana-action:https://zoll.local/api/actions/swap?outputMint=${encodeURIComponent(outputMint)}&amountUsdc=${approvedOrderUsd}&slippageBps=${dynamicSlippageBps}&auditId=${encodeURIComponent(receipt?.auditId ?? '')}`,
      parameters: {
        inputMint,
        outputMint,
        amountUsdc: approvedOrderUsd,
        amountAtomic,
        slippageBps: dynamicSlippageBps,
      },
    },
  };
}
