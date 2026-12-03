/**
 * CoinGecko RWA / Derivatives + Hyperliquid Deep Intelligence Engine
 * (Zero External Dependencies, Node 24).
 *
 * Cross-references Solana spot assets, tokenized equities/RWAs, pre-IPO perps,
 * macro perps, and crypto perpetuals across institutional data feeds:
 *  1. CoinGecko `/rwas/markets` & `/rwas/{id}/tickers` (100+ tokenized stocks/ETFs/commodities & CEX/DEX venues)
 *  2. CoinGecko `/derivatives/underlyings` (150+ global CEX+DEX single-sided OI, 1h/24h OI deltas & funding)
 *  3. Hyperliquid Free Public API (`POST https://api.hyperliquid.xyz/info`, zero auth):
 *     - Main Crypto Perps (`metaAndAssetCtxs`: 235+ markets)
 *     - Multi-DEX HIP-3 Perps (`xyz` TradeXYZ equities, `flx` Felix, `vntl` Ventuals pre-IPO OpenAI/Anthropic/SpaceX,
 *       `hyna` HyENA, `km` Kinetiq macro/FX/bonds)
 *     - `predictedFundings` (live 3-venue next funding APR: Hyperliquid vs Binance vs Bybit)
 *     - `l2Book` (20-level CLOB bid/ask depth, spread bps, imbalance & exact $10k-$1M market-order slippage)
 *     - `fundingHistory` (7-day hourly funding regime, mean/vol/spike APR & cumulative carry)
 *     - `candleSnapshot` (24h realized volatility, VWAP & intraday range)
 *
 * Security: CoinGecko API key is strictly redacted from all wire entries and errors.
 * Hyperliquid's `/info` API is 100% public and requires zero credentials.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roundTo, safeNum, sha256Hex } from './types.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';
export const COINGECKO_PRO_API_BASE = 'https://pro-api.coingecko.com/api/v3';
export const COINGECKO_DEMO_API_BASE = 'https://api.coingecko.com/api/v3';
export const HIP3_DEX_NAMES = Object.freeze(['xyz', 'flx', 'vntl', 'hyna', 'km']);
export const DEFAULT_L2_SLIPPAGE_SIZES_USD = Object.freeze([10_000, 50_000, 250_000, 1_000_000]);
const DEFAULT_CACHE_TTL_MS = 30_000;

const SYMBOL_ALIASES = Object.freeze({
  WSOL: 'SOL',
  MSOL: 'SOL',
  JITOSOL: 'SOL',
  WBTC: 'BTC',
  CBBTC: 'BTC',
  TBTC: 'BTC',
  WETH: 'ETH',
  XAUT: 'GOLD',
  PAXG: 'GOLD',
  GLDX: 'GOLD',
  SLVX: 'SILVER',
  SPCX: 'SPACEX',
  KBONK: 'BONK',
  '1000BONK': 'BONK',
  KPEPE: 'PEPE',
  '1000PEPE': 'PEPE',
  KSHIB: 'SHIB',
  KFLOKI: 'FLOKI',
  '1000SHIB': 'SHIB',
});

const RWA_NAME_HINT_RE = /\b(xstock|xstocks|bstock|bstocks|backed|ondo|tokenized|stock|equity|etf|remora|pre-?ipo)\b/i;

const OFFLINE_RWA_PERP_FIXTURES = Object.freeze({
  JUP: {
    matched: true,
    isRwaToken: false,
    underlyingSymbol: 'JUP',
    rwa: null,
    coingeckoDerivatives: {
      id: 'jupiter-exchange-solana',
      symbol: 'JUP',
      name: 'Jupiter',
      underlyingType: 'coin',
      currentPriceUsd: 0.8424,
      priceChange24hPct: 4.12,
      openInterestUsd: 164_500_000,
      oiChange1hPct: 0.85,
      oiChange24hPct: 3.42,
      fundingRate8hPct: 0.0085,
      fundingAprPct: 9.31,
      volume24hUsd: 295_000_000,
    },
    hyperliquid: {
      dex: 'main',
      market: 'JUP',
      ticker: 'JUP',
      isHip3Rwa: false,
      markPx: 0.8422,
      oraclePx: 0.8424,
      midPx: 0.8423,
      funding1hPct: 0.00125,
      fundingAprPct: 10.95,
      basisPct: -0.024,
      openInterestTokens: 44_720_000,
      openInterestUsd: 37_663_184,
      volume24hUsd: 42_150_000,
      maxLeverage: 10,
    },
    predictedFunding: {
      coin: 'JUP',
      hlAprPct: 10.95,
      binanceAprPct: 9.12,
      bybitAprPct: 8.76,
      bestLongVenue: 'BybitPerp',
      bestShortVenue: 'HlPerp',
      maxVenueSpreadAprPct: 2.19,
    },
  },
  NVDA: {
    matched: true,
    isRwaToken: true,
    underlyingSymbol: 'NVDA',
    rwa: {
      id: 'nvidia',
      symbol: 'NVDA',
      name: 'Nvidia',
      assetType: 'stock',
      referencePriceUsd: 150.39,
      marketCapUsd: 431_149_289,
      volume24hUsd: 126_224_562,
      priceChange24hPct: -3.7,
      lastUpdated: '2026-12-02T23:54:10Z',
    },
    coingeckoDerivatives: {
      id: 'nvidia',
      symbol: 'NVDA',
      name: 'Nvidia',
      underlyingType: 'rwa',
      currentPriceUsd: 150.25,
      priceChange24hPct: -3.65,
      openInterestUsd: 1_255_187_407,
      oiChange1hPct: -0.45,
      oiChange24hPct: 2.1,
      fundingRate8hPct: 0.00287,
      fundingAprPct: 3.14,
      volume24hUsd: 6_361_083_500,
    },
    hyperliquid: {
      dex: 'xyz',
      market: 'xyz:NVDA',
      ticker: 'NVDA',
      isHip3Rwa: true,
      markPx: 150.19,
      oraclePx: 150.21,
      midPx: 150.15,
      funding1hPct: 0.000625,
      fundingAprPct: 5.48,
      basisPct: -0.013,
      openInterestTokens: 2_156_953,
      openInterestUsd: 323_952_771,
      volume24hUsd: 193_722_786,
      maxLeverage: 20,
    },
    predictedFunding: null,
  },
});

function readCgKeyFromEnvFile() {
  const candidates = [
    path.join(PROJECT_ROOT, '.env'),
    path.resolve(process.cwd(), '.env'),
  ];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    try {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq === -1) continue;
        if (line.slice(0, eq).trim() !== 'COINGECKO_API_KEY') continue;
        let v = line.slice(eq + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        if (v) return v;
      }
    } catch {
      // Ignore unreadable env file
    }
  }
  return '';
}

function redactSecret(text, secret) {
  let out = String(text ?? '');
  if (secret) out = out.split(secret).join('<redacted>');
  return out.replace(/x-cg-(pro|demo)-api-key=[^&\s"']+/gi, 'x-cg-api-key=<redacted>');
}

/**
 * Normalize a Solana token symbol or Hyperliquid market name (`xyz:NVDA`, `vntl:OPENAI`,
 * `NVDAx`, `TSLAon`, `bNVDA`, `wSOL`, `BONK`) into candidate underlying tickers.
 *
 * @param {string} rawSymbol
 * @param {string} [rawName]
 */
export function normalizeUnderlyingCandidates(rawSymbol, rawName = '') {
  const trimmed = String(rawSymbol || '').trim().replace(/^\$/, '');
  let explicitDex = null;
  let coreRaw = trimmed;
  if (trimmed.includes(':')) {
    const [dexPart, tickerPart] = trimmed.split(':');
    explicitDex = dexPart.trim().toLowerCase() || null;
    coreRaw = (tickerPart || '').trim();
  }

  const cleaned = coreRaw.replace(/[^A-Za-z0-9]/g, '');
  const upper = cleaned.toUpperCase();
  const nameStr = String(rawName || '');
  const candidates = [];
  const push = (v) => {
    const s = String(v || '').toUpperCase().trim();
    if (s && !candidates.includes(s)) candidates.push(s);
  };

  if (!upper) {
    return { raw: '', primary: '', explicitDex, candidates: [], looksLikeRwaWrapper: false };
  }

  let looksLikeRwaWrapper = Boolean(
    RWA_NAME_HINT_RE.test(nameStr) ||
      (explicitDex && ['xyz', 'flx', 'vntl', 'km'].includes(explicitDex)),
  );
  push(upper);

  if (SYMBOL_ALIASES[upper]) {
    push(SYMBOL_ALIASES[upper]);
    if (upper === 'XAUT' || upper === 'PAXG' || upper === 'GLDX' || upper === 'SLVX' || upper === 'SPCX') {
      looksLikeRwaWrapper = true;
    }
  }

  // xStocks suffix: NVDAx, TSLAx, AAPLx, CRCLx, SPYx, QQQx, MSTRx, HOODx, COINx
  if (/^[A-Z]{2,6}x$/.test(cleaned)) {
    looksLikeRwaWrapper = true;
    push(cleaned.slice(0, -1).toUpperCase());
  }
  // Backed bStocks suffix/prefix: NVDAb or bNVDA
  if (/^[A-Z]{2,6}b$/.test(cleaned) || /^b[A-Z]{2,6}$/.test(cleaned)) {
    looksLikeRwaWrapper = true;
    push((cleaned.startsWith('b') ? cleaned.slice(1) : cleaned.slice(0, -1)).toUpperCase());
  }
  // Ondo tokenized equity suffix: NVDAon, AAPLon, TSLAon
  if (/^[A-Z]{2,6}on$/i.test(cleaned) && cleaned.length >= 4 && !/^(MOON|IRON|NEON|LION|TRUMP|SOLON)$/i.test(cleaned)) {
    looksLikeRwaWrapper = true;
    push(cleaned.slice(0, -2).toUpperCase());
  }
  // Remora prefix: rNVDA
  if (/^r[A-Z]{2,5}$/.test(cleaned)) {
    looksLikeRwaWrapper = true;
    push(cleaned.slice(1).toUpperCase());
  }
  // Hyperliquid k-prefixed meme perps (BONK -> kBONK, PEPE -> kPEPE)
  if (upper.length >= 3 && upper.length <= 6 && !upper.startsWith('K')) {
    push(`K${upper}`);
    push(`1000${upper}`);
  }
  if (upper.startsWith('K') && upper.length >= 4) {
    push(upper.slice(1));
  }

  const primary = looksLikeRwaWrapper && !explicitDex && candidates.length > 1
    ? candidates[1]
    : SYMBOL_ALIASES[upper] || upper;

  return {
    raw: trimmed,
    primary,
    explicitDex,
    candidates,
    looksLikeRwaWrapper,
  };
}

/**
 * Parse Hyperliquid `metaAndAssetCtxs` tuple `[meta, assetCtxs]` into structured markets.
 *
 * @param {any} payload
 * @param {string} [dexName='main']
 */
export function parseHyperliquidMetaAndCtxs(payload, dexName = 'main') {
  const list = Array.isArray(payload) ? payload : [];
  const universe = Array.isArray(list[0]?.universe) ? list[0].universe : [];
  const ctxs = Array.isArray(list[1]) ? list[1] : [];
  const isHip3 = dexName !== 'main';
  const markets = [];

  for (let i = 0; i < universe.length; i += 1) {
    const meta = universe[i];
    const ctx = ctxs[i];
    if (!meta || !ctx) continue;

    const fullName = String(meta.name || '');
    const ticker = fullName.includes(':') ? fullName.split(':').pop().toUpperCase() : fullName.toUpperCase();
    if (!ticker) continue;

    const markPx = safeNum(ctx.markPx, 0);
    const oraclePx = safeNum(ctx.oraclePx, 0);
    const midPx = safeNum(ctx.midPx, markPx);
    const prevDayPx = safeNum(ctx.prevDayPx, 0);
    const priceChange24hPct =
      prevDayPx > 0 ? roundTo(((markPx - prevDayPx) / prevDayPx) * 100, 2) : 0;
    const fundingPerHr = safeNum(ctx.funding, 0);
    const funding1hPct = roundTo(fundingPerHr * 100, 6);
    const fundingAprPct = roundTo(fundingPerHr * 24 * 365 * 100, 2);
    const openInterestTokens = safeNum(ctx.openInterest, 0);
    const openInterestUsd = roundTo(openInterestTokens * (markPx || oraclePx), 2);
    const volume24hUsd = roundTo(safeNum(ctx.dayNtlVlm, 0), 2);
    const basisPct =
      oraclePx > 0
        ? roundTo(((markPx - oraclePx) / oraclePx) * 100, 4)
        : roundTo(safeNum(ctx.premium, 0) * 100, 4);
    const impactBuyPx = Array.isArray(ctx.impactPxs) ? safeNum(ctx.impactPxs[1], 0) : 0;
    const impactSellPx = Array.isArray(ctx.impactPxs) ? safeNum(ctx.impactPxs[0], 0) : 0;

    markets.push({
      dex: dexName,
      market: fullName,
      ticker,
      isHip3Rwa: isHip3,
      markPx: roundTo(markPx, markPx >= 1 ? 4 : 6),
      oraclePx: roundTo(oraclePx, oraclePx >= 1 ? 4 : 6),
      midPx: roundTo(midPx, midPx >= 1 ? 4 : 6),
      priceChange24hPct,
      funding1hPct,
      fundingAprPct,
      basisPct,
      openInterestTokens: roundTo(openInterestTokens, 2),
      openInterestUsd,
      volume24hUsd,
      impactBidPx: impactSellPx > 0 ? roundTo(impactSellPx, impactSellPx >= 1 ? 4 : 6) : null,
      impactAskPx: impactBuyPx > 0 ? roundTo(impactBuyPx, impactBuyPx >= 1 ? 4 : 6) : null,
      maxLeverage: Math.round(safeNum(meta.maxLeverage, 0)) || null,
    });
  }

  return markets;
}

/**
 * Parse Hyperliquid `predictedFundings` (cross-venue next funding: Hyperliquid vs Binance vs Bybit).
 * Returns a Map keyed by uppercase coin ticker.
 *
 * @param {any} payload
 */
export function parsePredictedFundings(payload) {
  const out = new Map();
  if (!Array.isArray(payload)) return out;

  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const coin = String(row[0] || '').toUpperCase().trim();
    const venuesRaw = Array.isArray(row[1]) ? row[1] : [];
    if (!coin) continue;

    const venues = {};
    const venueList = [];
    for (const v of venuesRaw) {
      if (!Array.isArray(v) || v.length < 2 || !v[1]) continue;
      const venueName = String(v[0] || '');
      const info = v[1];
      const rate = safeNum(info.fundingRate, NaN);
      const intervalHrs = Math.max(1, safeNum(info.fundingIntervalHours, 1));
      if (!Number.isFinite(rate)) continue;
      const aprPct = roundTo(rate * (24 / intervalHrs) * 365 * 100, 2);
      const item = {
        venue: venueName,
        fundingRate: rate,
        fundingIntervalHours: intervalHrs,
        aprPct,
        nextFundingTime: safeNum(info.nextFundingTime, 0) || null,
      };
      venues[venueName] = item;
      venueList.push(item);
    }

    if (venueList.length === 0) continue;
    venueList.sort((a, b) => a.aprPct - b.aprPct);
    const lowest = venueList[0];
    const highest = venueList[venueList.length - 1];
    const maxVenueSpreadAprPct = roundTo(highest.aprPct - lowest.aprPct, 2);

    out.set(coin, {
      coin,
      hlAprPct: venues.HlPerp?.aprPct ?? null,
      binanceAprPct: venues.BinPerp?.aprPct ?? null,
      bybitAprPct: venues.BybitPerp?.aprPct ?? null,
      bestLongVenue: lowest.venue,
      bestLongAprPct: lowest.aprPct,
      bestShortVenue: highest.venue,
      bestShortAprPct: highest.aprPct,
      maxVenueSpreadAprPct,
      venues,
    });
  }

  return out;
}

/**
 * Deterministic L2 Orderbook Depth, Imbalance & Market-Order Slippage Analyzer
 * for Hyperliquid `l2Book` responses (20 bid / 20 ask levels).
 *
 * @param {any} book
 * @param {number[]} [orderSizesUsd]
 */
export function analyzeL2Book(book, orderSizesUsd = DEFAULT_L2_SLIPPAGE_SIZES_USD) {
  const rawBids = Array.isArray(book?.levels?.[0]) ? book.levels[0] : [];
  const rawAsks = Array.isArray(book?.levels?.[1]) ? book.levels[1] : [];

  const bids = rawBids
    .map((l) => ({ px: safeNum(l?.px, 0), sz: safeNum(l?.sz, 0), n: Math.round(safeNum(l?.n, 0)) }))
    .filter((l) => l.px > 0 && l.sz > 0)
    .sort((a, b) => b.px - a.px);

  const asks = rawAsks
    .map((l) => ({ px: safeNum(l?.px, 0), sz: safeNum(l?.sz, 0), n: Math.round(safeNum(l?.n, 0)) }))
    .filter((l) => l.px > 0 && l.sz > 0)
    .sort((a, b) => a.px - b.px);

  if (bids.length === 0 || asks.length === 0) {
    return {
      available: false,
      bidLevels: bids.length,
      askLevels: asks.length,
      bestBid: null,
      bestAsk: null,
      midPx: null,
      spreadBps: null,
      depthUsd: null,
      imbalance50bps: null,
      imbalanceSignal: 'UNAVAILABLE',
      slippageLadder: [],
    };
  }

  const bestBid = bids[0].px;
  const bestAsk = asks[0].px;
  const midPx = (bestBid + bestAsk) / 2;
  const spreadBps = midPx > 0 ? roundTo(((bestAsk - bestBid) / midPx) * 10_000, 2) : 0;

  const sumDepthWithinBps = (levels, side, bps) => {
    const frac = bps / 10_000;
    let totalUsd = 0;
    for (const lv of levels) {
      const within = side === 'bid' ? lv.px >= midPx * (1 - frac) : lv.px <= midPx * (1 + frac);
      if (within) totalUsd += lv.px * lv.sz;
    }
    return roundTo(totalUsd, 2);
  };

  const totalBidUsd = roundTo(bids.reduce((s, l) => s + l.px * l.sz, 0), 2);
  const totalAskUsd = roundTo(asks.reduce((s, l) => s + l.px * l.sz, 0), 2);
  const bid50 = sumDepthWithinBps(bids, 'bid', 50);
  const ask50 = sumDepthWithinBps(asks, 'ask', 50);
  const imbalance50bps =
    bid50 + ask50 > 0 ? roundTo((bid50 - ask50) / (bid50 + ask50), 3) : 0;
  const imbalanceSignal =
    imbalance50bps >= 0.25
      ? 'BID_HEAVY'
      : imbalance50bps <= -0.25
        ? 'ASK_HEAVY'
        : 'BALANCED';

  const simulateSideFill = (levels, targetUsd, side) => {
    let remUsd = targetUsd;
    let totalBase = 0;
    let filledUsd = 0;
    for (const lv of levels) {
      const lvUsd = lv.px * lv.sz;
      const takeUsd = Math.min(remUsd, lvUsd);
      totalBase += takeUsd / lv.px;
      filledUsd += takeUsd;
      remUsd -= takeUsd;
      if (remUsd <= 1e-6) break;
    }
    const fullyFilled = remUsd <= 1e-2;
    const vwapPx = totalBase > 0 ? filledUsd / totalBase : midPx;
    const impactBps =
      midPx > 0
        ? roundTo(
            Math.max(0, (side === 'buy' ? (vwapPx - midPx) / midPx : (midPx - vwapPx) / midPx) * 10_000),
            2,
          )
        : 0;
    return {
      fullyFilled,
      filledPct: roundTo((filledUsd / targetUsd) * 100, 1),
      vwapPx: roundTo(vwapPx, vwapPx >= 1 ? 4 : 6),
      impactBps,
    };
  };

  const slippageLadder = orderSizesUsd.map((sizeUsd) => {
    const buy = simulateSideFill(asks, sizeUsd, 'buy');
    const sell = simulateSideFill(bids, sizeUsd, 'sell');
    return {
      orderSizeUsd: sizeUsd,
      buyImpactBps: buy.impactBps,
      buyFullyFilled: buy.fullyFilled,
      buyFilledPct: buy.filledPct,
      sellImpactBps: sell.impactBps,
      sellFullyFilled: sell.fullyFilled,
      sellFilledPct: sell.filledPct,
    };
  });

  return {
    available: true,
    coin: String(book?.coin || ''),
    time: safeNum(book?.time, 0) || null,
    bidLevels: bids.length,
    askLevels: asks.length,
    bestBid: roundTo(bestBid, bestBid >= 1 ? 4 : 6),
    bestAsk: roundTo(bestAsk, bestAsk >= 1 ? 4 : 6),
    midPx: roundTo(midPx, midPx >= 1 ? 4 : 6),
    spreadBps,
    depthUsd: {
      bid10bps: sumDepthWithinBps(bids, 'bid', 10),
      ask10bps: sumDepthWithinBps(asks, 'ask', 10),
      bid25bps: sumDepthWithinBps(bids, 'bid', 25),
      ask25bps: sumDepthWithinBps(asks, 'ask', 25),
      bid50bps: bid50,
      ask50bps: ask50,
      bid100bps: sumDepthWithinBps(bids, 'bid', 100),
      ask100bps: sumDepthWithinBps(asks, 'ask', 100),
      top20BidTotalUsd: totalBidUsd,
      top20AskTotalUsd: totalAskUsd,
    },
    imbalance50bps,
    imbalanceSignal,
    slippageLadder,
  };
}

/**
 * Deterministic 7-Day Hourly Funding History & Regime Analyzer for Hyperliquid.
 *
 * @param {any[]} history
 */
export function analyzeFundingHistory(history) {
  const rows = Array.isArray(history) ? history : [];
  if (rows.length === 0) {
    return {
      available: false,
      samples: 0,
      regime: 'UNAVAILABLE',
    };
  }

  const rates = rows.map((r) => safeNum(r?.fundingRate, 0));
  const aprs = rates.map((r) => r * 24 * 365 * 100);
  const last24 = aprs.slice(-24);

  const mean = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0);
  const meanAllApr = mean(aprs);
  const mean24hApr = mean(last24);
  const variance = aprs.reduce((s, v) => s + (v - meanAllApr) ** 2, 0) / aprs.length;
  const stdDevApr = Math.sqrt(variance);
  const minApr = Math.min(...aprs);
  const maxApr = Math.max(...aprs);
  const latestApr = aprs[aprs.length - 1];
  const positiveHoursPct = roundTo((rates.filter((r) => r > 0).length / rates.length) * 100, 1);
  const cumulativeCarryPct = roundTo(rates.reduce((s, r) => s + r, 0) * 100, 4);

  let regime = 'NEUTRAL';
  if (mean24hApr >= 80 || latestApr >= 120) regime = 'EXTREME_LONG_CROWD';
  else if (mean24hApr >= 20) regime = 'LONG_CROWDED';
  else if (mean24hApr <= -60 || latestApr <= -100) regime = 'EXTREME_SHORT_SQUEEZE';
  else if (mean24hApr <= -15) regime = 'SHORT_CROWDED';

  return {
    available: true,
    samples: rows.length,
    latestAprPct: roundTo(latestApr, 2),
    avg24hAprPct: roundTo(mean24hApr, 2),
    avgPeriodAprPct: roundTo(meanAllApr, 2),
    stdDevAprPct: roundTo(stdDevApr, 2),
    minAprPct: roundTo(minApr, 2),
    maxAprPct: roundTo(maxApr, 2),
    positiveHoursPct,
    cumulativePeriodCarryPct: cumulativeCarryPct,
    regime,
  };
}

/**
 * Deterministic Hourly Candle Realized Volatility, Range & VWAP Analyzer.
 *
 * @param {any[]} candles
 */
export function analyzeCandles(candles) {
  const rows = Array.isArray(candles) ? candles : [];
  if (rows.length < 2) {
    return { available: false, candles: rows.length };
  }

  let high = -Infinity;
  let low = Infinity;
  let volSum = 0;
  let pvSum = 0;
  let tradesSum = 0;
  const logReturns = [];

  for (let i = 0; i < rows.length; i += 1) {
    const c = rows[i];
    const h = safeNum(c?.h, 0);
    const l = safeNum(c?.l, 0);
    const cl = safeNum(c?.c, 0);
    const v = safeNum(c?.v, 0);
    if (h > high) high = h;
    if (l > 0 && l < low) low = l;
    const typical = h > 0 && l > 0 && cl > 0 ? (h + l + cl) / 3 : cl;
    volSum += v;
    pvSum += typical * v;
    tradesSum += Math.round(safeNum(c?.n, 0));

    if (i > 0) {
      const prevCl = safeNum(rows[i - 1]?.c, 0);
      if (prevCl > 0 && cl > 0) {
        logReturns.push(Math.log(cl / prevCl));
      }
    }
  }

  const meanRet =
    logReturns.length > 0 ? logReturns.reduce((s, r) => s + r, 0) / logReturns.length : 0;
  const varRet =
    logReturns.length > 1
      ? logReturns.reduce((s, r) => s + (r - meanRet) ** 2, 0) / (logReturns.length - 1)
      : 0;
  const realizedVolAprPct = roundTo(Math.sqrt(varRet) * Math.sqrt(24 * 365) * 100, 2);
  const lastClose = safeNum(rows[rows.length - 1]?.c, 0);
  const vwap = volSum > 0 ? pvSum / volSum : lastClose;
  const rangePct = low > 0 && Number.isFinite(high) ? roundTo(((high - low) / low) * 100, 2) : 0;
  const priceVsVwapPct = vwap > 0 ? roundTo(((lastClose - vwap) / vwap) * 100, 3) : 0;

  return {
    available: true,
    candles: rows.length,
    highPx: roundTo(high, high >= 1 ? 4 : 6),
    lowPx: roundTo(low, low >= 1 ? 4 : 6),
    lastClosePx: roundTo(lastClose, lastClose >= 1 ? 4 : 6),
    vwapPx: roundTo(vwap, vwap >= 1 ? 4 : 6),
    priceVsVwapPct,
    rangePct,
    realizedVolAprPct,
    totalBaseVolume: roundTo(volSum, 2),
    totalTrades: tradesSum,
  };
}

/**
 * Compute deterministic cross-venue divergence metrics for Check #11.
 */
export function computeCrossVenueOracleMetrics({
  spotPriceUsd = 0,
  rwa = null,
  coingeckoDerivatives = null,
  hyperliquid = null,
  looksLikeRwaWrapper = false,
}) {
  const spot = safeNum(spotPriceUsd, 0);
  const hlOracle = safeNum(hyperliquid?.oraclePx, 0);
  const hlMark = safeNum(hyperliquid?.markPx, 0);
  const rwaRef = safeNum(rwa?.referencePriceUsd, 0);
  const cgDerivPrice = safeNum(coingeckoDerivatives?.currentPriceUsd, 0);

  const referencePriceUsd = looksLikeRwaWrapper
    ? rwaRef || hlOracle || cgDerivPrice || 0
    : hlOracle || rwaRef || cgDerivPrice || 0;

  let spotVsOracleDiffPct = null;
  let priceScaleCompatible = false;

  if (spot > 0 && referencePriceUsd > 0) {
    const ratio = spot / referencePriceUsd;
    priceScaleCompatible = looksLikeRwaWrapper || (ratio >= 0.35 && ratio <= 3.0);
    if (priceScaleCompatible) {
      spotVsOracleDiffPct = roundTo(((spot - referencePriceUsd) / referencePriceUsd) * 100, 3);
    }
  }

  const hlFundingAprPct =
    hyperliquid && typeof hyperliquid.fundingAprPct === 'number'
      ? hyperliquid.fundingAprPct
      : null;
  const cgFundingAprPct =
    coingeckoDerivatives && typeof coingeckoDerivatives.fundingAprPct === 'number'
      ? coingeckoDerivatives.fundingAprPct
      : null;
  const fundingSpreadAprPct =
    hlFundingAprPct !== null && cgFundingAprPct !== null
      ? roundTo(hlFundingAprPct - cgFundingAprPct, 2)
      : null;

  const hlMarkVsOracleBasisPct =
    hyperliquid && typeof hyperliquid.basisPct === 'number' ? hyperliquid.basisPct : null;
  const rwaVsHlOracleDiffPct =
    rwaRef > 0 && hlOracle > 0 ? roundTo(((rwaRef - hlOracle) / hlOracle) * 100, 3) : null;

  return {
    referencePriceUsd: referencePriceUsd > 0 ? roundTo(referencePriceUsd, referencePriceUsd >= 1 ? 4 : 6) : null,
    priceScaleCompatible,
    spotVsOracleDiffPct,
    absSpotVsOracleDiffPct: spotVsOracleDiffPct !== null ? roundTo(Math.abs(spotVsOracleDiffPct), 3) : null,
    hlFundingAprPct,
    cgFundingAprPct,
    fundingSpreadAprPct,
    absFundingSpreadAprPct: fundingSpreadAprPct !== null ? roundTo(Math.abs(fundingSpreadAprPct), 2) : null,
    hlMarkVsOracleBasisPct,
    rwaVsHlOracleDiffPct,
    hlMarkPx: hlMark > 0 ? hlMark : null,
  };
}

export class RwaPerpOracleClient {
  /**
   * @param {{
   *   cgApiKey?: string,
   *   cgKeyType?: 'pro' | 'demo' | 'none',
   *   hyperliquidUrl?: string,
   *   cacheTtlMs?: number,
   *   timeoutMs?: number,
   *   fetchImpl?: typeof fetch,
   * }} [options]
   */
  constructor(options = {}) {
    const rawKey = options.cgApiKey ?? process.env.COINGECKO_API_KEY ?? readCgKeyFromEnvFile() ?? '';
    this.cgApiKey = String(rawKey).trim();
    const envTier = String(process.env.COINGECKO_API_TIER || '').trim().toLowerCase();
    this.cgKeyType =
      options.cgKeyType && options.cgKeyType !== 'none'
        ? options.cgKeyType
        : envTier === 'pro' || envTier === 'demo'
          ? envTier
          : this.cgApiKey
            ? 'pro'
            : 'none';
    this.cgBase =
      this.cgKeyType === 'pro' ? COINGECKO_PRO_API_BASE : COINGECKO_DEMO_API_BASE;
    this.hyperliquidUrl = options.hyperliquidUrl ?? HYPERLIQUID_INFO_URL;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? 6500;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;

    this._cache = {
      rwaMarkets: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
      cgDerivatives: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
      hlMain: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
      hlPredicted: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
      hlXyz: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
      hlFlx: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
      hlVntl: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
      hlHyna: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
      hlKm: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
    };
  }

  _cgHeaders() {
    const headers = { Accept: 'application/json' };
    if (this.cgApiKey) {
      headers[this.cgKeyType === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = this.cgApiKey;
    }
    return headers;
  }

  async _hlPost(body, signal) {
    return this.fetchImpl(this.hyperliquidUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  }

  async _fetchJson(fetcher) {
    const started = Date.now();
    const fetchedAt = new Date().toISOString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetcher(controller.signal);
      const rawText = await res.text();
      const latencyMs = Math.max(1, Date.now() - started);
      if (!res.ok) {
        return { data: null, error: `HTTP ${res.status}`, latencyMs, fetchedAt, sha256: null };
      }
      return {
        data: JSON.parse(rawText),
        sha256: sha256Hex(rawText),
        latencyMs,
        fetchedAt,
      };
    } catch (err) {
      return {
        data: null,
        error: redactSecret(err instanceof Error ? err.message : String(err), this.cgApiKey),
        latencyMs: Math.max(1, Date.now() - started),
        fetchedAt,
        sha256: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async _fetchCached(cacheKey, fetcher) {
    const entry = this._cache[cacheKey];
    if (entry.data && Date.now() - entry.ts < this.cacheTtlMs) {
      return { ...entry, cached: true };
    }
    const res = await this._fetchJson(fetcher);
    if (res.data) {
      this._cache[cacheKey] = {
        data: res.data,
        sha256: res.sha256,
        fetchedAt: res.fetchedAt,
        ts: Date.now(),
        latencyMs: res.latencyMs,
      };
    }
    return { ...res, cached: false };
  }

  async _fetchSnapshots({ includeAllHip3 = false } = {}) {
    const baseCalls = [
      this.cgApiKey
        ? this._fetchCached('rwaMarkets', (signal) =>
            this.fetchImpl(`${this.cgBase}/rwas/markets?per_page=100`, {
              headers: this._cgHeaders(),
              signal,
            }),
          )
        : Promise.resolve({ data: null, error: 'no_cg_key', latencyMs: 0, fetchedAt: new Date().toISOString(), sha256: null }),
      this.cgApiKey
        ? this._fetchCached('cgDerivatives', (signal) =>
            this.fetchImpl(`${this.cgBase}/derivatives/underlyings?per_page=150`, {
              headers: this._cgHeaders(),
              signal,
            }),
          )
        : Promise.resolve({ data: null, error: 'no_cg_key', latencyMs: 0, fetchedAt: new Date().toISOString(), sha256: null }),
      this._fetchCached('hlMain', (signal) => this._hlPost({ type: 'metaAndAssetCtxs' }, signal)),
      this._fetchCached('hlXyz', (signal) => this._hlPost({ type: 'metaAndAssetCtxs', dex: 'xyz' }, signal)),
      this._fetchCached('hlPredicted', (signal) => this._hlPost({ type: 'predictedFundings' }, signal)),
    ];

    if (!includeAllHip3) {
      const [rwaRes, cgDerivRes, hlMainRes, hlXyzRes, hlPredRes] = await Promise.all(baseCalls);
      return {
        rwaRes,
        cgDerivRes,
        hlMainRes,
        hlPredRes,
        hip3Res: { xyz: hlXyzRes },
      };
    }

    const extraHip3 = [
      this._fetchCached('hlFlx', (signal) => this._hlPost({ type: 'metaAndAssetCtxs', dex: 'flx' }, signal)),
      this._fetchCached('hlVntl', (signal) => this._hlPost({ type: 'metaAndAssetCtxs', dex: 'vntl' }, signal)),
      this._fetchCached('hlHyna', (signal) => this._hlPost({ type: 'metaAndAssetCtxs', dex: 'hyna' }, signal)),
      this._fetchCached('hlKm', (signal) => this._hlPost({ type: 'metaAndAssetCtxs', dex: 'km' }, signal)),
    ];

    const [rwaRes, cgDerivRes, hlMainRes, hlXyzRes, hlPredRes, hlFlxRes, hlVntlRes, hlHynaRes, hlKmRes] =
      await Promise.all([...baseCalls, ...extraHip3]);

    return {
      rwaRes,
      cgDerivRes,
      hlMainRes,
      hlPredRes,
      hip3Res: {
        xyz: hlXyzRes,
        flx: hlFlxRes,
        vntl: hlVntlRes,
        hyna: hlHynaRes,
        km: hlKmRes,
      },
    };
  }

  /**
   * Look up any Solana token, tokenized stock, pre-IPO perp, or crypto perp across
   * CoinGecko RWAs, CoinGecko Derivatives Underlyings, and Hyperliquid (Main + HIP-3).
   *
   * @param {{ symbol: string, name?: string, spotPriceUsd?: number, includeAllHip3?: boolean, offline?: boolean }} params
   */
  async lookupAsset({
    symbol,
    name = '',
    spotPriceUsd = 0,
    includeAllHip3 = false,
    offline = false,
  } = {}) {
    const fetchedAt = new Date().toISOString();
    const norm = normalizeUnderlyingCandidates(symbol, name);

    if (!norm.primary) {
      return {
        available: false,
        matched: false,
        symbol: '',
        underlyingSymbol: '',
        isRwaToken: false,
        rwa: null,
        coingeckoDerivatives: null,
        hyperliquid: null,
        hyperliquidVenues: [],
        predictedFunding: null,
        metrics: computeCrossVenueOracleMetrics({ spotPriceUsd }),
        wireEntries: [],
        fetchedAt,
      };
    }

    if (offline) {
      const fix =
        OFFLINE_RWA_PERP_FIXTURES[norm.primary] ||
        norm.candidates.map((c) => OFFLINE_RWA_PERP_FIXTURES[c]).find(Boolean) ||
        null;
      if (!fix) {
        return {
          available: true,
          matched: false,
          source: 'offline_fixture',
          symbol: norm.raw,
          underlyingSymbol: norm.primary,
          isRwaToken: norm.looksLikeRwaWrapper,
          rwa: null,
          coingeckoDerivatives: null,
          hyperliquid: null,
          hyperliquidVenues: [],
          predictedFunding: null,
          metrics: computeCrossVenueOracleMetrics({ spotPriceUsd, looksLikeRwaWrapper: norm.looksLikeRwaWrapper }),
          wireEntries: [],
          fetchedAt,
        };
      }
      const metrics = computeCrossVenueOracleMetrics({
        spotPriceUsd,
        rwa: fix.rwa,
        coingeckoDerivatives: fix.coingeckoDerivatives,
        hyperliquid: fix.hyperliquid,
        looksLikeRwaWrapper: fix.isRwaToken || norm.looksLikeRwaWrapper,
      });
      return {
        available: true,
        matched: true,
        source: 'offline_fixture',
        symbol: norm.raw,
        underlyingSymbol: fix.underlyingSymbol,
        isRwaToken: Boolean(fix.isRwaToken || norm.looksLikeRwaWrapper),
        rwa: fix.rwa,
        coingeckoDerivatives: fix.coingeckoDerivatives,
        hyperliquid: fix.hyperliquid,
        hyperliquidVenues: fix.hyperliquid ? [fix.hyperliquid] : [],
        predictedFunding: fix.predictedFunding || null,
        metrics,
        wireEntries: [],
        fetchedAt,
      };
    }

    const needExtraHip3 = Boolean(
      includeAllHip3 || (norm.explicitDex && norm.explicitDex !== 'xyz' && norm.explicitDex !== 'main'),
    );
    const { rwaRes, cgDerivRes, hlMainRes, hlPredRes, hip3Res } = await this._fetchSnapshots({
      includeAllHip3: needExtraHip3,
    });

    const wireEntries = [];
    const addWire = (res, idPrefix, sourceType, x402Path, url, fulfillmentSource) => {
      if (!res?.data || !res?.sha256) return;
      wireEntries.push({
        id: `${idPrefix}_${crypto.randomBytes(4).toString('hex')}`,
        sourceType,
        method: sourceType === 'hyperliquid_api' ? 'POST' : 'GET',
        x402Path,
        url,
        mode: sourceType,
        status: 200,
        latencyMs: res.latencyMs,
        fetchedAt: res.fetchedAt,
        rawSha256: res.sha256,
        costUsdc: 0,
        simulatedX402CostUsdc: 0,
        challenge: null,
        paymentProof: null,
        fulfillmentSource,
        cached: Boolean(res.cached),
      });
    };

    const rwaList = Array.isArray(rwaRes.data) ? rwaRes.data : [];
    const cgDerivList = Array.isArray(cgDerivRes.data) ? cgDerivRes.data : [];
    const hlMainMarkets = parseHyperliquidMetaAndCtxs(hlMainRes.data, 'main');
    const predMap = parsePredictedFundings(hlPredRes.data);

    const hip3MarketsByDex = {};
    for (const [dexName, res] of Object.entries(hip3Res)) {
      hip3MarketsByDex[dexName] = parseHyperliquidMetaAndCtxs(res?.data, dexName);
    }

    // 1. Match CoinGecko RWA
    let rwaMatch = null;
    for (const cand of norm.candidates) {
      const hit = rwaList.find(
        (item) =>
          String(item?.symbol || '').toUpperCase() === cand ||
          String(item?.id || '').toUpperCase() === cand,
      );
      if (hit) {
        const md = hit.tokenized_market_data || {};
        rwaMatch = {
          id: String(hit.id || ''),
          symbol: String(hit.symbol || '').toUpperCase(),
          name: String(hit.name || ''),
          assetType: String(hit.asset_type || 'rwa'),
          referencePriceUsd: roundTo(safeNum(md.current_price, 0), 4),
          marketCapUsd: roundTo(safeNum(md.market_cap, 0), 2),
          volume24hUsd: roundTo(safeNum(md.total_volume, 0), 2),
          priceChange24hPct: roundTo(safeNum(md.price_change_percentage_24h, 0), 2),
          lastUpdated: md.last_updated || null,
        };
        break;
      }
    }

    // 2. Match CoinGecko Derivatives Underlying
    let cgDerivMatch = null;
    for (const cand of norm.candidates) {
      const hit = cgDerivList.find(
        (item) =>
          String(item?.symbol || '').toUpperCase() === cand ||
          String(item?.id || '').toUpperCase() === cand,
      );
      if (hit) {
        const funding8hPct = safeNum(hit.funding_rate, 0);
        cgDerivMatch = {
          id: String(hit.id || ''),
          symbol: String(hit.symbol || '').toUpperCase(),
          name: String(hit.name || ''),
          underlyingType: String(hit.underlying_type || 'coin'),
          currentPriceUsd: roundTo(safeNum(hit.current_price, 0), safeNum(hit.current_price, 0) >= 1 ? 4 : 6),
          priceChange24hPct: roundTo(safeNum(hit.price_change_percentage_24h, 0), 2),
          openInterestUsd: roundTo(safeNum(hit.open_interest, 0), 2),
          oiChange1hPct: roundTo(safeNum(hit.open_interest_change_percentage_1h, 0), 2),
          oiChange24hPct: roundTo(safeNum(hit.open_interest_change_percentage_24h, 0), 2),
          fundingRate8hPct: roundTo(funding8hPct, 5),
          fundingAprPct: roundTo(funding8hPct * 3 * 365, 2),
          volume24hUsd: roundTo(safeNum(hit.total_volume, 0), 2),
        };
        break;
      }
    }

    // 3. Match ALL Hyperliquid venues (Main + HIP-3) and select primary
    const allHlLists = [
      { dex: 'main', markets: hlMainMarkets },
      ...Object.entries(hip3MarketsByDex).map(([dex, markets]) => ({ dex, markets })),
    ];
    const matchedVenues = [];
    for (const { dex, markets } of allHlLists) {
      if (norm.explicitDex && dex !== norm.explicitDex) continue;
      for (const cand of norm.candidates) {
        const hit = markets.find((m) => m.ticker === cand);
        if (hit && !matchedVenues.some((v) => v.market === hit.market)) {
          matchedVenues.push(hit);
          break;
        }
      }
    }

    // Sort primary venue: if RWA wrapper/match, prefer HIP-3 with highest OI; else prefer main then highest OI
    matchedVenues.sort((a, b) => {
      if (rwaMatch || norm.looksLikeRwaWrapper) {
        if (a.isHip3Rwa !== b.isHip3Rwa) return a.isHip3Rwa ? -1 : 1;
      } else {
        if (a.isHip3Rwa !== b.isHip3Rwa) return a.isHip3Rwa ? 1 : -1;
      }
      return b.openInterestUsd - a.openInterestUsd;
    });
    const hlMatch = matchedVenues[0] || null;

    // 4. Match 3-venue predicted funding (HL vs Binance vs Bybit)
    let predictedFunding = null;
    for (const cand of norm.candidates) {
      if (predMap.has(cand)) {
        predictedFunding = predMap.get(cand);
        break;
      }
    }

    const isRwaToken = Boolean(
      norm.looksLikeRwaWrapper ||
        rwaMatch ||
        hlMatch?.isHip3Rwa ||
        cgDerivMatch?.underlyingType === 'rwa',
    );
    const matched = Boolean(rwaMatch || cgDerivMatch || hlMatch);

    if (rwaMatch) {
      addWire(
        rwaRes,
        'cg_rwa',
        'coingecko_rwa',
        '/rwas/markets',
        `${this.cgBase}/rwas/markets?per_page=100`,
        'coingecko_rwa_pro_api',
      );
    }
    if (cgDerivMatch) {
      addWire(
        cgDerivRes,
        'cg_deriv',
        'coingecko_derivatives',
        '/derivatives/underlyings',
        `${this.cgBase}/derivatives/underlyings?per_page=150`,
        'coingecko_derivatives_pro_api',
      );
    }
    if (hlMatch) {
      const srcRes = hlMatch.isHip3Rwa ? hip3Res[hlMatch.dex] : hlMainRes;
      addWire(
        srcRes,
        hlMatch.isHip3Rwa ? `hl_${hlMatch.dex}` : 'hl_perp',
        'hyperliquid_api',
        hlMatch.isHip3Rwa
          ? `/hyperliquid/info/metaAndAssetCtxs?dex=${hlMatch.dex}`
          : '/hyperliquid/info/metaAndAssetCtxs',
        this.hyperliquidUrl,
        hlMatch.isHip3Rwa
          ? `hyperliquid_hip3_${hlMatch.dex}_public_api`
          : 'hyperliquid_perps_public_api',
      );
    }

    const metrics = computeCrossVenueOracleMetrics({
      spotPriceUsd,
      rwa: rwaMatch,
      coingeckoDerivatives: cgDerivMatch,
      hyperliquid: hlMatch,
      looksLikeRwaWrapper: isRwaToken,
    });

    const collisionSuppressed = Boolean(
      matched && !isRwaToken && spotPriceUsd > 0 && !metrics.priceScaleCompatible,
    );

    if (collisionSuppressed) {
      return {
        available: true,
        matched: false,
        collisionSuppressed: true,
        source: 'live_coingecko_hyperliquid',
        symbol: norm.raw,
        underlyingSymbol: norm.primary,
        isRwaToken: false,
        rwa: null,
        coingeckoDerivatives: null,
        hyperliquid: null,
        hyperliquidVenues: [],
        predictedFunding: null,
        metrics: computeCrossVenueOracleMetrics({ spotPriceUsd }),
        wireEntries: [],
        fetchedAt,
      };
    }

    return {
      available: Boolean(rwaRes.data || cgDerivRes.data || hlMainRes.data || hip3Res.xyz?.data),
      matched,
      source: 'live_coingecko_hyperliquid',
      symbol: norm.raw,
      underlyingSymbol:
        rwaMatch?.symbol || hlMatch?.ticker || cgDerivMatch?.symbol || norm.primary,
      candidatesChecked: norm.candidates,
      isRwaToken,
      rwa: rwaMatch,
      coingeckoDerivatives: cgDerivMatch,
      hyperliquid: hlMatch,
      hyperliquidVenues: matchedVenues,
      predictedFunding,
      metrics,
      wireEntries,
      fetchedAt,
    };
  }

  /**
   * Deep Microstructure & Cross-Venue Dossier for any crypto perp, tokenized stock
   * (`NVDAx`, `TSLAx`), pre-IPO perp (`vntl:OPENAI`, `vntl:SPACEX`), or macro perp (`km:US500`).
   *
   * Fetches in parallel:
   *  - Multi-DEX asset lookup (Main + all HIP-3 dexes + CoinGecko RWA & Derivatives)
   *  - Hyperliquid `l2Book` (20-level CLOB depth, spread bps, imbalance & $10k-$1M slippage ladder)
   *  - Hyperliquid `fundingHistory` (up to 7-day hourly regime, avg APR, volatility & carry)
   *  - Hyperliquid `candleSnapshot` (24h hourly realized vol, VWAP & intraday range)
   *  - CoinGecko `/rwas/{id}/tickers` (multi-venue CEX/DEX tokenized equity liquidity & dispersion)
   *
   * @param {{ symbol: string, spotPriceUsd?: number, fundingLookbackHours?: number, orderSizesUsd?: number[], offline?: boolean }} params
   */
  async getDeepAssetIntelligence({
    symbol,
    spotPriceUsd = 0,
    fundingLookbackHours = 168,
    orderSizesUsd = DEFAULT_L2_SLIPPAGE_SIZES_USD,
    offline = false,
  } = {}) {
    const started = Date.now();
    const fetchedAt = new Date().toISOString();
    const hours = Math.max(6, Math.min(336, Math.round(safeNum(fundingLookbackHours, 168))));
    const base = await this.lookupAsset({
      symbol,
      spotPriceUsd,
      includeAllHip3: true,
      offline,
    });

    if (offline) {
      const refPx = base.hyperliquid?.oraclePx || base.rwa?.referencePriceUsd || 100;
      const syntheticBook = base.hyperliquid
        ? analyzeL2Book(
            {
              coin: base.hyperliquid.market,
              time: Date.now(),
              levels: [
                [
                  { px: String(roundTo(refPx * 0.9999, 4)), sz: String(roundTo(120_000 / refPx, 2)), n: 6 },
                  { px: String(roundTo(refPx * 0.9992, 4)), sz: String(roundTo(380_000 / refPx, 2)), n: 14 },
                  { px: String(roundTo(refPx * 0.9975, 4)), sz: String(roundTo(950_000 / refPx, 2)), n: 22 },
                ],
                [
                  { px: String(roundTo(refPx * 1.0001, 4)), sz: String(roundTo(115_000 / refPx, 2)), n: 5 },
                  { px: String(roundTo(refPx * 1.0008, 4)), sz: String(roundTo(410_000 / refPx, 2)), n: 15 },
                  { px: String(roundTo(refPx * 1.0025, 4)), sz: String(roundTo(920_000 / refPx, 2)), n: 20 },
                ],
              ],
            },
            orderSizesUsd,
          )
        : { available: false };
      return {
        ok: true,
        source: 'offline_fixture',
        fetchedAt,
        latencyMs: Math.max(1, Date.now() - started),
        ...base,
        orderbook: syntheticBook,
        fundingHistory: base.hyperliquid
          ? {
              available: true,
              samples: 24,
              latestAprPct: base.hyperliquid.fundingAprPct,
              avg24hAprPct: base.hyperliquid.fundingAprPct,
              avgPeriodAprPct: base.hyperliquid.fundingAprPct,
              stdDevAprPct: 1.2,
              minAprPct: roundTo(base.hyperliquid.fundingAprPct - 2, 2),
              maxAprPct: roundTo(base.hyperliquid.fundingAprPct + 2, 2),
              positiveHoursPct: base.hyperliquid.fundingAprPct >= 0 ? 100 : 0,
              cumulativePeriodCarryPct: roundTo((base.hyperliquid.fundingAprPct / 365) * 7, 4),
              regime: 'NEUTRAL',
            }
          : { available: false, samples: 0, regime: 'UNAVAILABLE' },
        volatility24h: {
          available: Boolean(base.hyperliquid),
          candles: 24,
          realizedVolAprPct: 48.5,
          rangePct: 3.1,
          vwapPx: refPx,
          priceVsVwapPct: 0.04,
        },
        rwaVenues: base.rwa
          ? [
              {
                market: 'Binance',
                pair: `${base.rwa.symbol}B/USDT`,
                lastPriceUsd: base.rwa.referencePriceUsd,
                volume24hUsd: 28_322_609,
                spreadPct: 0.017,
              },
            ]
          : [],
        arbitrage: computeCrossVenueArbitrage({
          symbol: base.symbol || symbol,
          underlyingSymbol: base.underlyingSymbol,
          spotPriceUsd,
          orderSizeUsd: orderSizesUsd[0] || 10_000,
          rwa: base.rwa,
          rwaVenues: base.rwa
            ? [
                {
                  market: 'Binance',
                  pair: `${base.rwa.symbol}B/USDT`,
                  lastPriceUsd: base.rwa.referencePriceUsd,
                  volume24hUsd: 28_322_609,
                  spreadPct: 0.017,
                },
              ]
            : [],
          hyperliquid: base.hyperliquid,
          hyperliquidVenues: base.hyperliquidVenues,
          orderbook: syntheticBook,
          predictedFunding: base.predictedFunding,
          fundingHistory: null,
        }),
        agentInsights: buildAgentInsights(base, syntheticBook, null, null),
      };
    }

    const hlCoin = base.hyperliquid?.market || null;
    const now = Date.now();
    const fundingStart = now - hours * 3600 * 1000;
    const candleStart = now - 24 * 3600 * 1000;

    const [bookRes, histRes, candleRes, rwaTickersRes] = await Promise.all([
      hlCoin
        ? this._fetchJson((signal) => this._hlPost({ type: 'l2Book', coin: hlCoin }, signal))
        : Promise.resolve({ data: null }),
      hlCoin
        ? this._fetchJson((signal) =>
            this._hlPost({ type: 'fundingHistory', coin: hlCoin, startTime: fundingStart }, signal),
          )
        : Promise.resolve({ data: null }),
      hlCoin
        ? this._fetchJson((signal) =>
            this._hlPost(
              {
                type: 'candleSnapshot',
                req: { coin: hlCoin, interval: '1h', startTime: candleStart, endTime: now },
              },
              signal,
            ),
          )
        : Promise.resolve({ data: null }),
      base.rwa?.id && this.cgApiKey
        ? this._fetchJson((signal) =>
            this.fetchImpl(`${this.cgBase}/rwas/${encodeURIComponent(base.rwa.id)}/tickers`, {
              headers: this._cgHeaders(),
              signal,
            }),
          )
        : Promise.resolve({ data: null }),
    ]);

    const orderbook = bookRes.data ? analyzeL2Book(bookRes.data, orderSizesUsd) : { available: false };
    const fundingHistory = histRes.data ? analyzeFundingHistory(histRes.data) : { available: false, samples: 0, regime: 'UNAVAILABLE' };
    const volatility24h = candleRes.data ? analyzeCandles(candleRes.data) : { available: false, candles: 0 };

    const rawTickers = Array.isArray(rwaTickersRes.data?.tickers) ? rwaTickersRes.data.tickers : [];
    const rwaVenues = rawTickers
      .map((t) => ({
        market: String(t?.market?.name || 'Unknown'),
        pair: `${String(t?.base || '').slice(0, 14)}/${String(t?.target || '').slice(0, 10)}`,
        lastPriceUsd: roundTo(safeNum(t?.converted_last?.usd, safeNum(t?.last, 0)), 4),
        volume24hUsd: roundTo(safeNum(t?.converted_volume?.usd, 0), 2),
        spreadPct: t?.bid_ask_spread_percentage != null ? roundTo(safeNum(t.bid_ask_spread_percentage, 0), 3) : null,
      }))
      .filter((v) => v.volume24hUsd > 0 && v.lastPriceUsd > 0)
      .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
      .slice(0, 12);

  const agentInsights = buildAgentInsights(base, orderbook, fundingHistory, volatility24h);
  const arbitrage = computeCrossVenueArbitrage({
    symbol: base.symbol || symbol,
    underlyingSymbol: base.underlyingSymbol,
    spotPriceUsd,
    orderSizeUsd: orderSizesUsd[0] || 10_000,
    rwa: base.rwa,
    rwaVenues,
    hyperliquid: base.hyperliquid,
    hyperliquidVenues: base.hyperliquidVenues,
    orderbook,
    predictedFunding: base.predictedFunding,
    fundingHistory,
  });
  if (arbitrage.summaryInsight) {
    agentInsights.push(arbitrage.summaryInsight);
  }

  return {
    ok: true,
    source: 'live_coingecko_hyperliquid_deep',
    fetchedAt,
    latencyMs: Math.max(1, Date.now() - started),
    ...base,
    orderbook,
    fundingHistory,
    volatility24h,
    rwaVenues,
    arbitrage,
    agentInsights,
  };
}

  /**
   * Autonomous Cross-Venue Alpha & Risk Scanner spanning:
   *  - All ~460+ Hyperliquid Perps (Main + HIP-3 `xyz`, `flx`, `vntl`, `hyna`, `km`)
   *  - Live 3-Venue Predicted Funding Arbitrage (Hyperliquid vs Binance vs Bybit)
   *  - Extreme Funding Squeezes & Mark-Oracle Basis Dislocations
   *  - Pre-IPO Private Equity & Macro Perps (`vntl:OPENAI`, `vntl:ANTHROPIC`, `vntl:SPACEX`, `km:US500`, `km:USBOND`)
   *  - CoinGecko RWA Tokenized Stocks × Hyperliquid HIP-3 spreads
   *  - CoinGecko Global Derivatives 1h/24h Open Interest surges & flushes
   *
   * @param {{ limit?: number, minOiUsd?: number, offline?: boolean }} [options]
   */
  async scanFundingAndBasisSignals({ limit = 12, minOiUsd = 250_000, offline = false } = {}) {
    const cap = Math.max(1, Math.min(30, Math.round(safeNum(limit, 12))));
    const oiFloor = Math.max(0, safeNum(minOiUsd, 250_000));
    const fetchedAt = new Date().toISOString();

    if (offline) {
      return {
        ok: true,
        source: 'offline_fixture',
        fetchedAt,
        counts: {
          coingeckoRwas: 1,
          coingeckoDerivatives: 2,
          hyperliquidMainPerps: 1,
          hyperliquidHip3Perps: 1,
          predictedFundingAssets: 1,
        },
        topFundingArbSpreads: [
          {
            coin: 'JUP',
            ...OFFLINE_RWA_PERP_FIXTURES.JUP.predictedFunding,
            hlOiUsd: OFFLINE_RWA_PERP_FIXTURES.JUP.hyperliquid.openInterestUsd,
          },
        ],
        extremeFundingSqueezes: [OFFLINE_RWA_PERP_FIXTURES.JUP.hyperliquid],
        largestBasisDislocations: [OFFLINE_RWA_PERP_FIXTURES.NVDA.hyperliquid],
        topRwaStocks: [
          {
            ...OFFLINE_RWA_PERP_FIXTURES.NVDA.rwa,
            hyperliquid: OFFLINE_RWA_PERP_FIXTURES.NVDA.hyperliquid,
            rwaVsHlOracleDiffPct: 0.12,
          },
        ],
        hip3PreIpoAndMacro: [],
        oiMomentumLeaders: [OFFLINE_RWA_PERP_FIXTURES.JUP.coingeckoDerivatives],
      };
    }

    const { rwaRes, cgDerivRes, hlMainRes, hlPredRes, hip3Res } = await this._fetchSnapshots({
      includeAllHip3: true,
    });

    const rwaList = Array.isArray(rwaRes.data) ? rwaRes.data : [];
    const cgDerivList = Array.isArray(cgDerivRes.data) ? cgDerivRes.data : [];
    const hlMainMarkets = parseHyperliquidMetaAndCtxs(hlMainRes.data, 'main');
    const predMap = parsePredictedFundings(hlPredRes.data);

    const hip3ByDex = {};
    const allHip3Markets = [];
    for (const [dexName, res] of Object.entries(hip3Res)) {
      const parsed = parseHyperliquidMetaAndCtxs(res?.data, dexName);
      hip3ByDex[dexName] = parsed;
      allHip3Markets.push(...parsed);
    }
    const allHlMarkets = [...hlMainMarkets, ...allHip3Markets];
    const hlMainByTicker = new Map(hlMainMarkets.map((m) => [m.ticker, m]));

    // 1. 3-Venue Predicted Funding Arb Spreads (HL vs Binance vs Bybit)
    const topFundingArbSpreads = [...predMap.values()]
      .map((p) => {
        const hl = hlMainByTicker.get(p.coin);
        return {
          coin: p.coin,
          hlAprPct: p.hlAprPct,
          binanceAprPct: p.binanceAprPct,
          bybitAprPct: p.bybitAprPct,
          bestLongVenue: p.bestLongVenue,
          bestLongAprPct: p.bestLongAprPct,
          bestShortVenue: p.bestShortVenue,
          bestShortAprPct: p.bestShortAprPct,
          maxVenueSpreadAprPct: p.maxVenueSpreadAprPct,
          hlMarkPx: hl?.markPx ?? null,
          hlOiUsd: hl?.openInterestUsd ?? 0,
          hlVol24hUsd: hl?.volume24hUsd ?? 0,
        };
      })
      .filter((x) => x.hlOiUsd >= oiFloor && x.maxVenueSpreadAprPct > 0)
      .sort((a, b) => b.maxVenueSpreadAprPct - a.maxVenueSpreadAprPct)
      .slice(0, cap);

    // 2. Extreme Funding Squeezes across ALL ~460+ Hyperliquid markets (Main + HIP-3)
    const liquidMarkets = allHlMarkets.filter((m) => m.openInterestUsd >= oiFloor);
    const extremeFundingSqueezes = [...liquidMarkets]
      .sort((a, b) => Math.abs(b.fundingAprPct) - Math.abs(a.fundingAprPct))
      .slice(0, cap)
      .map((m) => ({
        market: m.market,
        dex: m.dex,
        isHip3Rwa: m.isHip3Rwa,
        markPx: m.markPx,
        oraclePx: m.oraclePx,
        funding1hPct: m.funding1hPct,
        fundingAprPct: m.fundingAprPct,
        basisPct: m.basisPct,
        openInterestUsd: m.openInterestUsd,
        volume24hUsd: m.volume24hUsd,
        squeezeDirection: m.fundingAprPct >= 0 ? 'LONGS_PAYING_SHORTS' : 'SHORTS_PAYING_LONGS',
      }));

    // 3. Largest Mark-vs-Oracle Basis Dislocations
    const largestBasisDislocations = [...liquidMarkets]
      .sort((a, b) => Math.abs(b.basisPct) - Math.abs(a.basisPct))
      .slice(0, cap)
      .map((m) => ({
        market: m.market,
        dex: m.dex,
        isHip3Rwa: m.isHip3Rwa,
        markPx: m.markPx,
        oraclePx: m.oraclePx,
        basisPct: m.basisPct,
        fundingAprPct: m.fundingAprPct,
        openInterestUsd: m.openInterestUsd,
        volume24hUsd: m.volume24hUsd,
      }));

    // 4. HIP-3 Pre-IPO (Ventuals: OPENAI, ANTHROPIC, SPACEX, MAG7) & Macro (Kinetiq: US500, USBOND, EUR)
    const hip3PreIpoAndMacro = [...(hip3ByDex.vntl || []), ...(hip3ByDex.km || [])]
      .filter((m) => m.openInterestUsd > 0 || m.volume24hUsd > 0)
      .sort((a, b) => b.openInterestUsd - a.openInterestUsd)
      .slice(0, cap);

    // 5. CoinGecko RWA Tokenized Stocks × ALL Hyperliquid HIP-3 venues
    const hip3ByTicker = new Map();
    for (const m of allHip3Markets) {
      const existing = hip3ByTicker.get(m.ticker);
      if (!existing || m.openInterestUsd > existing.openInterestUsd) {
        hip3ByTicker.set(m.ticker, m);
      }
    }
    const topRwaStocks = rwaList
      .filter((r) => String(r?.asset_type || '') === 'stock')
      .slice(0, cap)
      .map((r) => {
        const sym = String(r.symbol || '').toUpperCase();
        const md = r.tokenized_market_data || {};
        const refPx = roundTo(safeNum(md.current_price, 0), 4);
        const hl = hip3ByTicker.get(sym) || hip3ByTicker.get(SYMBOL_ALIASES[sym] || '') || null;
        return {
          id: r.id,
          symbol: sym,
          name: r.name,
          referencePriceUsd: refPx,
          marketCapUsd: roundTo(safeNum(md.market_cap, 0), 2),
          volume24hUsd: roundTo(safeNum(md.total_volume, 0), 2),
          priceChange24hPct: roundTo(safeNum(md.price_change_percentage_24h, 0), 2),
          rwaVsHlOracleDiffPct:
            refPx > 0 && hl?.oraclePx > 0
              ? roundTo(((refPx - hl.oraclePx) / hl.oraclePx) * 100, 3)
              : null,
          hyperliquid: hl,
        };
      });

    // 6. CoinGecko Global Derivatives OI Momentum Leaders (biggest 24h OI surges & flushes)
    const oiMomentumLeaders = cgDerivList
      .filter((d) => safeNum(d?.open_interest, 0) >= 25_000_000)
      .map((d) => ({
        id: d.id,
        symbol: String(d.symbol || '').toUpperCase(),
        name: d.name,
        underlyingType: d.underlying_type,
        currentPriceUsd: roundTo(safeNum(d.current_price, 0), safeNum(d.current_price, 0) >= 1 ? 4 : 6),
        openInterestUsd: roundTo(safeNum(d.open_interest, 0), 2),
        oiChange1hPct: roundTo(safeNum(d.open_interest_change_percentage_1h, 0), 2),
        oiChange24hPct: roundTo(safeNum(d.open_interest_change_percentage_24h, 0), 2),
        fundingAprPct: roundTo(safeNum(d.funding_rate, 0) * 3 * 365, 2),
        volume24hUsd: roundTo(safeNum(d.total_volume, 0), 2),
      }))
      .sort((a, b) => Math.abs(b.oiChange24hPct) - Math.abs(a.oiChange24hPct))
      .slice(0, cap);

    // 7. Cross-Venue Spatial & Cash-and-Carry Arbitrage Radar (CG RWA/CEX vs HL HIP-3 + Cross-HIP-3 DEXs)
    const crossVenueArbOpportunities = [];
    // 7a. RWA vs Hyperliquid HIP-3 equity spreads (fee-adjusted, active OI only)
    for (const s of topRwaStocks) {
      if (!s.hyperliquid || !s.referencePriceUsd || !s.hyperliquid.markPx) continue;
      if (safeNum(s.hyperliquid.openInterestUsd, 0) < 10_000) continue;
      const buyPx = Math.min(s.referencePriceUsd, s.hyperliquid.markPx);
      const sellPx = Math.max(s.referencePriceUsd, s.hyperliquid.markPx);
      const grossBps = roundTo(((sellPx - buyPx) / buyPx) * 10_000, 2);
      const estFrictionBps = 18; // ~10 bps CEX/DEX spot + 3.5 bps HL taker + ~4.5 bps book spread
      const netEdgeBps = roundTo(grossBps - estFrictionBps, 2);
      const buyLeg = s.referencePriceUsd <= s.hyperliquid.markPx ? 'CG_RWA_SPOT' : `HL_${s.hyperliquid.market}`;
      const sellLeg = s.referencePriceUsd <= s.hyperliquid.markPx ? `HL_${s.hyperliquid.market}` : 'CG_RWA_SPOT';
      crossVenueArbOpportunities.push({
        type: 'RWA_SPOT_VS_HIP3_PERP',
        symbol: s.symbol,
        buyVenue: buyLeg,
        buyPriceUsd: buyPx,
        sellVenue: sellLeg,
        sellPriceUsd: sellPx,
        grossSpreadBps: grossBps,
        estimatedFrictionBps: estFrictionBps,
        netEdgeBps,
        actionable: netEdgeBps > 0,
        hlFundingAprPct: s.hyperliquid.fundingAprPct,
        hlOiUsd: s.hyperliquid.openInterestUsd,
      });
    }
    // 7b. Cross-DEX Hyperliquid HIP-3 arbitrage (e.g. xyz:NVDA vs flx:NVDA, xyz:TSLA vs flx:TSLA)
    const hip3Groups = new Map();
    for (const m of allHip3Markets) {
      if (m.markPx <= 0 || m.openInterestUsd < 100_000) continue;
      if (!hip3Groups.has(m.ticker)) hip3Groups.set(m.ticker, []);
      hip3Groups.get(m.ticker).push(m);
    }
    for (const [ticker, venues] of hip3Groups.entries()) {
      if (venues.length < 2) continue;
      venues.sort((a, b) => a.markPx - b.markPx);
      const low = venues[0];
      const high = venues[venues.length - 1];
      const grossBps = roundTo(((high.markPx - low.markPx) / low.markPx) * 10_000, 2);
      const estFrictionBps = 10; // ~3.5 bps x 2 HL taker + ~3 bps spread
      const netEdgeBps = roundTo(grossBps - estFrictionBps, 2);
      crossVenueArbOpportunities.push({
        type: 'HIP3_CROSS_DEX_PERP',
        symbol: ticker,
        buyVenue: `HL_${low.market}`,
        buyPriceUsd: low.markPx,
        sellVenue: `HL_${high.market}`,
        sellPriceUsd: high.markPx,
        grossSpreadBps: grossBps,
        estimatedFrictionBps: estFrictionBps,
        netEdgeBps,
        actionable: netEdgeBps > 0,
        fundingSpreadAprPct: roundTo(high.fundingAprPct - low.fundingAprPct, 2),
        minVenueOiUsd: Math.min(low.openInterestUsd, high.openInterestUsd),
      });
    }
    // 7c. 3-Venue Funding Carry Arbitrage (HL vs Binance vs Bybit) with breakeven hours
    for (const f of topFundingArbSpreads.slice(0, 6)) {
      const roundTripFeeBps = 10; // ~5 bps x 2 taker legs
      const dailyCarryBps = (f.maxVenueSpreadAprPct / 365) * 100;
      const breakevenHours =
        dailyCarryBps > 0 ? roundTo((roundTripFeeBps / dailyCarryBps) * 24, 1) : null;
      crossVenueArbOpportunities.push({
        type: '3_VENUE_FUNDING_CARRY',
        symbol: f.coin,
        buyVenue: f.bestLongVenue,
        sellVenue: f.bestShortVenue,
        spreadAprPct: f.maxVenueSpreadAprPct,
        roundTripFeeBps,
        breakevenHours,
        projected7dCarryBps: roundTo(dailyCarryBps * 7 - roundTripFeeBps, 2),
        actionable: breakevenHours !== null && breakevenHours <= 72,
        hlOiUsd: f.hlOiUsd,
      });
    }
    crossVenueArbOpportunities.sort(
      (a, b) => (b.netEdgeBps ?? b.projected7dCarryBps ?? -999) - (a.netEdgeBps ?? a.projected7dCarryBps ?? -999),
    );

    return {
      ok: true,
      source: 'live_coingecko_hyperliquid_scanner',
      fetchedAt,
      counts: {
        coingeckoRwas: rwaList.length,
        coingeckoDerivatives: cgDerivList.length,
        hyperliquidMainPerps: hlMainMarkets.length,
        hyperliquidHip3Perps: allHip3Markets.length,
        hip3DexBreakdown: Object.fromEntries(
          Object.entries(hip3ByDex).map(([k, v]) => [k, v.length]),
        ),
        predictedFundingAssets: predMap.size,
      },
      crossVenueArbOpportunities: crossVenueArbOpportunities.slice(0, cap),
      topFundingArbSpreads,
      extremeFundingSqueezes,
      largestBasisDislocations,
      topRwaStocks,
      hip3PreIpoAndMacro,
      oiMomentumLeaders,
    };
  }

  /**
   * Fetch the cross-referenced Tokenized Stock + Top Hyperliquid Perp board (used by GET /api/rwa-perp & UI).
   *
   * @param {{ assetType?: 'stock' | 'all', limit?: number, offline?: boolean }} [options]
   */
  async fetchRwaAndPerpBoard({ assetType = 'stock', limit = 15, offline = false } = {}) {
    const cap = Math.max(1, Math.min(30, Math.round(safeNum(limit, 15))));
    const fetchedAt = new Date().toISOString();

    if (offline) {
      return {
        ok: true,
        source: 'offline_fixture',
        fetchedAt,
        rwaStocks: [
          {
            ...OFFLINE_RWA_PERP_FIXTURES.NVDA.rwa,
            hyperliquid: OFFLINE_RWA_PERP_FIXTURES.NVDA.hyperliquid,
            coingeckoDerivatives: OFFLINE_RWA_PERP_FIXTURES.NVDA.coingeckoDerivatives,
            rwaVsHlOracleDiffPct: 0.12,
          },
        ],
        topHyperliquidPerps: [OFFLINE_RWA_PERP_FIXTURES.JUP.hyperliquid],
        hip3PreIpoAndMacro: [],
      };
    }

    const { rwaRes, cgDerivRes, hlMainRes, hlPredRes, hip3Res } = await this._fetchSnapshots({
      includeAllHip3: true,
    });
    const rwaList = Array.isArray(rwaRes.data) ? rwaRes.data : [];
    const cgDerivList = Array.isArray(cgDerivRes.data) ? cgDerivRes.data : [];
    const hlMainMarkets = parseHyperliquidMetaAndCtxs(hlMainRes.data, 'main');
    const predMap = parsePredictedFundings(hlPredRes.data);

    const hip3ByDex = {};
    const allHip3Markets = [];
    for (const [dexName, res] of Object.entries(hip3Res)) {
      const parsed = parseHyperliquidMetaAndCtxs(res?.data, dexName);
      hip3ByDex[dexName] = parsed;
      allHip3Markets.push(...parsed);
    }

    const hip3ByTicker = new Map();
    for (const m of allHip3Markets) {
      const prev = hip3ByTicker.get(m.ticker);
      if (!prev || m.openInterestUsd > prev.openInterestUsd) {
        hip3ByTicker.set(m.ticker, m);
      }
    }
    const cgDerivBySymbol = new Map(
      cgDerivList.map((d) => [String(d?.symbol || '').toUpperCase(), d]),
    );

    const filteredRwas = rwaList
      .filter((r) => assetType === 'all' || String(r?.asset_type || '') === assetType)
      .slice(0, cap)
      .map((r) => {
        const sym = String(r.symbol || '').toUpperCase();
        const md = r.tokenized_market_data || {};
        const refPx = roundTo(safeNum(md.current_price, 0), 4);
        const hl = hip3ByTicker.get(sym) || hip3ByTicker.get(SYMBOL_ALIASES[sym] || '') || null;
        const cgD = cgDerivBySymbol.get(sym) || null;
        const rwaVsHlOracleDiffPct =
          refPx > 0 && hl?.oraclePx > 0
            ? roundTo(((refPx - hl.oraclePx) / hl.oraclePx) * 100, 3)
            : null;
        return {
          id: r.id,
          symbol: sym,
          name: r.name,
          assetType: r.asset_type,
          referencePriceUsd: refPx,
          marketCapUsd: roundTo(safeNum(md.market_cap, 0), 2),
          volume24hUsd: roundTo(safeNum(md.total_volume, 0), 2),
          priceChange24hPct: roundTo(safeNum(md.price_change_percentage_24h, 0), 2),
          rwaVsHlOracleDiffPct,
          hyperliquid: hl,
          coingeckoDerivatives: cgD
            ? {
                openInterestUsd: roundTo(safeNum(cgD.open_interest, 0), 2),
                fundingRate8hPct: roundTo(safeNum(cgD.funding_rate, 0), 5),
                fundingAprPct: roundTo(safeNum(cgD.funding_rate, 0) * 3 * 365, 2),
              }
            : null,
        };
      });

    const topHyperliquidPerps = [...hlMainMarkets]
      .sort((a, b) => b.openInterestUsd - a.openInterestUsd)
      .slice(0, cap)
      .map((m) => ({
        ...m,
        predictedFunding: predMap.get(m.ticker) || null,
      }));

    const hip3PreIpoAndMacro = [...(hip3ByDex.vntl || []), ...(hip3ByDex.km || [])]
      .filter((m) => m.openInterestUsd > 0 || m.volume24hUsd > 0)
      .sort((a, b) => b.openInterestUsd - a.openInterestUsd)
      .slice(0, cap);

    return {
      ok: true,
      source: 'live_coingecko_hyperliquid',
      fetchedAt,
      counts: {
        coingeckoRwas: rwaList.length,
        coingeckoDerivatives: cgDerivList.length,
        hyperliquidMainPerps: hlMainMarkets.length,
        hyperliquidHip3XyzPerps: (hip3ByDex.xyz || []).length,
        hyperliquidHip3TotalPerps: allHip3Markets.length,
        hip3DexBreakdown: Object.fromEntries(
          Object.entries(hip3ByDex).map(([k, v]) => [k, v.length]),
        ),
        predictedFundingAssets: predMap.size,
      },
      rwaStocks: filteredRwas,
      topHyperliquidPerps,
      hip3PreIpoAndMacro,
    };
  }

  /**
   * Fast live autocomplete search across CoinGecko RWAs + ~465 Hyperliquid Perps
   * (Main + HIP-3 xyz/flx/vntl/hyna/km) backed by 30s in-memory snapshots.
   *
   * @param {{ query: string, scope?: 'rwa' | 'perps' | 'all', limit?: number, offline?: boolean }} params
   */
  async searchMarkets({ query = '', scope = 'all', limit = 10, offline = false } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const qClean = q.replace(/^\$/, '').replace(/(x|on)$/i, '');
    const cap = Math.max(1, Math.min(25, Math.round(safeNum(limit, 10))));

    if (offline) {
      const items = [
        {
          kind: 'rwa',
          symbol: 'NVDAx',
          underlying: 'NVDA',
          name: 'Nvidia (xStock · xyz:NVDA)',
          market: 'xyz:NVDA',
          dex: 'xyz',
          priceUsd: 150.39,
          fundingAprPct: 5.48,
          openInterestUsd: 323_952_771,
        },
        {
          kind: 'perp',
          symbol: 'JUP',
          underlying: 'JUP',
          name: 'Jupiter Perp (Hyperliquid)',
          market: 'JUP',
          dex: 'main',
          priceUsd: 0.8424,
          fundingAprPct: 10.95,
          openInterestUsd: 37_663_184,
        },
      ].filter((it) => {
        if (scope === 'rwa' && it.kind !== 'rwa') return false;
        if (scope === 'perps' && it.kind !== 'perp') return false;
        if (!q) return true;
        return `${it.symbol} ${it.underlying} ${it.name} ${it.market}`.toLowerCase().includes(q);
      });
      return { ok: true, scope, query: q, results: items.slice(0, cap) };
    }

    const { rwaRes, hlMainRes, hip3Res } = await this._fetchSnapshots({ includeAllHip3: true });
    const rwaList = Array.isArray(rwaRes.data) ? rwaRes.data : [];
    const hlMain = parseHyperliquidMetaAndCtxs(hlMainRes.data, 'main');
    const allHip3 = [];
    for (const [dexName, res] of Object.entries(hip3Res)) {
      allHip3.push(...parseHyperliquidMetaAndCtxs(res?.data, dexName));
    }

    const hip3ByTicker = new Map();
    for (const m of allHip3) {
      const prev = hip3ByTicker.get(m.ticker);
      if (!prev || m.openInterestUsd > prev.openInterestUsd) hip3ByTicker.set(m.ticker, m);
    }

    const results = [];

    if (scope === 'rwa' || scope === 'all') {
      for (const r of rwaList) {
        const sym = String(r.symbol || '').toUpperCase();
        const name = String(r.name || '');
        const hl = hip3ByTicker.get(sym) || hip3ByTicker.get(SYMBOL_ALIASES[sym] || '') || null;
        const hay = `${sym} ${sym}x ${name} ${r.id || ''} ${hl?.market || ''}`.toLowerCase();
        if (q && !hay.includes(q) && (!qClean || !hay.includes(qClean))) continue;
        const md = r.tokenized_market_data || {};
        const exact = sym.toLowerCase() === q || sym.toLowerCase() === qClean;
        results.push({
          kind: 'rwa',
          symbol: `${sym}x`,
          underlying: sym,
          name,
          assetType: r.asset_type || 'stock',
          market: hl?.market || sym,
          dex: hl?.dex || 'rwa',
          priceUsd: roundTo(safeNum(md.current_price, 0), 4),
          fundingAprPct: hl?.fundingAprPct ?? null,
          openInterestUsd: hl?.openInterestUsd ?? safeNum(md.market_cap, 0),
          _score: (exact ? 1000 : 0) + (hl ? 100 : 0) + Math.log10(Math.max(10, safeNum(md.market_cap, 10))),
        });
      }
    }

    if (scope === 'perps' || scope === 'all') {
      const allPerps = [...hlMain, ...allHip3];
      for (const m of allPerps) {
        const hay = `${m.market} ${m.ticker} ${m.dex}`.toLowerCase();
        if (q && !hay.includes(q) && (!qClean || !hay.includes(qClean))) continue;
        const exact = m.ticker.toLowerCase() === q || m.market.toLowerCase() === q || m.ticker.toLowerCase() === qClean;
        results.push({
          kind: 'perp',
          symbol: m.market,
          underlying: m.ticker,
          name: m.isHip3Rwa ? `Hyperliquid HIP-3 (${m.dex.toUpperCase()})` : 'Hyperliquid Main Perp',
          market: m.market,
          dex: m.dex,
          isHip3Rwa: m.isHip3Rwa,
          priceUsd: m.oraclePx || m.markPx,
          fundingAprPct: m.fundingAprPct,
          basisPct: m.basisPct,
          openInterestUsd: m.openInterestUsd,
          volume24hUsd: m.volume24hUsd,
          _score: (exact ? 1000 : 0) + (!m.isHip3Rwa ? 40 : 0) + Math.log10(Math.max(10, m.openInterestUsd + m.volume24hUsd)),
        });
      }
    }

    results.sort((a, b) => b._score - a._score);
    return {
      ok: true,
      scope,
      query: q,
      results: results.slice(0, cap).map(({ _score, ...rest }) => rest),
    };
  }
}

/**
 * Deterministic Fee- & Slippage-Adjusted Cross-Venue Arbitrage Calculator
 * spanning Solana DEX Spot, CoinGecko CEX/DEX RWA Venues, Hyperliquid CLOB Perps
 * (Main + HIP-3), Cash-and-Carry Basis, and 3-Venue Funding Carry (HL/Binance/Bybit).
 */
export function computeCrossVenueArbitrage({
  symbol = '',
  underlyingSymbol = '',
  spotPriceUsd = 0,
  orderSizeUsd = 10_000,
  rwa = null,
  rwaVenues = [],
  hyperliquid = null,
  hyperliquidVenues = [],
  orderbook = null,
  predictedFunding = null,
  fundingHistory = null,
} = {}) {
  const clipUsd = Math.max(100, safeNum(orderSizeUsd, 10_000));
  const venues = [];

  // Reference anchor to filter out mis-quoted/stablecoin-inverted outlier tickers (e.g. $1.00 wrapped pool)
  const anchorPx =
    safeNum(hyperliquid?.oraclePx, 0) ||
    safeNum(rwa?.referencePriceUsd, 0) ||
    safeNum(spotPriceUsd, 0);

  const isPriceSane = (px) => {
    if (px <= 0) return false;
    if (anchorPx <= 0) return true;
    const ratio = px / anchorPx;
    return ratio >= 0.7 && ratio <= 1.35;
  };

  if (isPriceSane(safeNum(spotPriceUsd, 0))) {
    venues.push({
      venue: `Solana DEX (${symbol || underlyingSymbol})`,
      venueType: 'SOLANA_DEX_SPOT',
      priceUsd: roundTo(safeNum(spotPriceUsd, 0), 4),
      takerFeeBps: 25,
      estSlippageBps: 15,
    });
  }

  // Hyperliquid venues (use exact L2 slippage when available for primary market)
  const hlSlipRow = orderbook?.available
    ? orderbook.slippageLadder?.find((s) => s.orderSizeUsd >= clipUsd) || orderbook.slippageLadder?.[0]
    : null;
  const hlList = Array.isArray(hyperliquidVenues) && hyperliquidVenues.length > 0
    ? hyperliquidVenues
    : hyperliquid
      ? [hyperliquid]
      : [];

  for (const h of hlList) {
    if (!isPriceSane(safeNum(h?.markPx, 0))) continue;
    // Never propose spatial arbitrage against a dormant / zero-OI Hyperliquid perp book
    if (safeNum(h?.openInterestUsd, 0) < 10_000) continue;
    const isPrimary = hyperliquid && h.market === hyperliquid.market;
    venues.push({
      venue: `Hyperliquid (${h.market})`,
      venueType: h.isHip3Rwa ? 'HYPERLIQUID_HIP3_PERP' : 'HYPERLIQUID_MAIN_PERP',
      priceUsd: roundTo(h.markPx, h.markPx >= 1 ? 4 : 6),
      takerFeeBps: 3.5,
      estSlippageBps: isPrimary && hlSlipRow ? roundTo(Math.max(hlSlipRow.buyImpactBps, hlSlipRow.sellImpactBps), 2) : 6,
      openInterestUsd: h.openInterestUsd,
      fundingAprPct: h.fundingAprPct,
    });
  }

  // CoinGecko CEX/DEX RWA tickers
  for (const v of (rwaVenues || []).slice(0, 8)) {
    if (!isPriceSane(safeNum(v?.lastPriceUsd, 0))) continue;
    const isDex = /(uniswap|aero|raydium|orca|meteora|pancake|curve|balancer|sushi)/i.test(v.market);
    const halfSpreadBps = v.spreadPct != null ? roundTo((v.spreadPct * 100) / 2, 2) : isDex ? 15 : 5;
    venues.push({
      venue: `${v.market} (${v.pair})`,
      venueType: isDex ? 'EVM_DEX_SPOT' : 'CEX_SPOT',
      priceUsd: roundTo(v.lastPriceUsd, v.lastPriceUsd >= 1 ? 4 : 6),
      takerFeeBps: isDex ? 25 : 10,
      estSlippageBps: Math.min(120, Math.max(2, halfSpreadBps)),
      volume24hUsd: v.volume24hUsd,
    });
  }

  // 1. Spatial DEX/CEX/Hyperliquid arbitrage pairs
  const spatialOpportunities = [];
  for (let i = 0; i < venues.length; i += 1) {
    for (let j = 0; j < venues.length; j += 1) {
      if (i === j) continue;
      const buy = venues[i];
      const sell = venues[j];
      if (sell.priceUsd <= buy.priceUsd) continue;
      const grossSpreadBps = roundTo(((sell.priceUsd - buy.priceUsd) / buy.priceUsd) * 10_000, 2);
      const estimatedFeesBps = roundTo(buy.takerFeeBps + sell.takerFeeBps, 2);
      const estimatedSlippageBps = roundTo(buy.estSlippageBps + sell.estSlippageBps, 2);
      const totalFrictionBps = roundTo(estimatedFeesBps + estimatedSlippageBps, 2);
      const netEdgeBps = roundTo(grossSpreadBps - totalFrictionBps, 2);
      const estimatedNetProfitUsd = roundTo(clipUsd * (netEdgeBps / 10_000), 2);
      spatialOpportunities.push({
        buyVenue: buy.venue,
        buyVenueType: buy.venueType,
        buyPriceUsd: buy.priceUsd,
        sellVenue: sell.venue,
        sellVenueType: sell.venueType,
        sellPriceUsd: sell.priceUsd,
        grossSpreadBps,
        estimatedFeesBps,
        estimatedSlippageBps,
        totalFrictionBps,
        netEdgeBps,
        orderSizeUsd: clipUsd,
        estimatedNetProfitUsd,
        actionable: netEdgeBps > 0,
        verdict:
          netEdgeBps >= 10
            ? 'ACTIONABLE_NET_EDGE'
            : netEdgeBps > 0
              ? 'THIN_NET_EDGE'
              : 'EATEN_BY_FEES_AND_SLIPPAGE',
      });
    }
  }
  spatialOpportunities.sort((a, b) => b.netEdgeBps - a.netEdgeBps);

  // 2. Spot <-> Perp Cash-and-Carry Basis + Funding Carry
  let cashAndCarry = null;
  const spotLeg =
    venues.find((v) => v.venueType === 'SOLANA_DEX_SPOT') ||
    venues.find((v) => v.venueType === 'CEX_SPOT');
  const perpLeg = venues.find((v) => v.venueType.startsWith('HYPERLIQUID_'));
  if (spotLeg && perpLeg) {
    const fundingApr =
      fundingHistory?.available ? fundingHistory.avg24hAprPct : perpLeg.fundingAprPct ?? 0;
    const isLongSpotShortPerp = fundingApr >= 0;
    const entryBasisBps = isLongSpotShortPerp
      ? roundTo(((perpLeg.priceUsd - spotLeg.priceUsd) / spotLeg.priceUsd) * 10_000, 2)
      : roundTo(((spotLeg.priceUsd - perpLeg.priceUsd) / perpLeg.priceUsd) * 10_000, 2);
    const roundTripFrictionBps = roundTo(
      (spotLeg.takerFeeBps + perpLeg.takerFeeBps) * 2 + spotLeg.estSlippageBps + perpLeg.estSlippageBps,
      2,
    );
    const dailyCarryBps = roundTo((Math.abs(fundingApr) / 365) * 100, 2);
    const netFrictionAfterBasisBps = Math.max(0, roundTripFrictionBps - entryBasisBps);
    const breakevenHoldDays =
      dailyCarryBps > 0 ? roundTo(netFrictionAfterBasisBps / dailyCarryBps, 1) : null;
    const net30dBps = roundTo(entryBasisBps + dailyCarryBps * 30 - roundTripFrictionBps, 2);
    cashAndCarry = {
      strategy: isLongSpotShortPerp ? 'LONG_SPOT_SHORT_PERP' : 'SHORT_SPOT_LONG_PERP',
      spotVenue: spotLeg.venue,
      perpVenue: perpLeg.venue,
      entryBasisBps,
      fundingAprPct: roundTo(fundingApr, 2),
      roundTripFrictionBps,
      breakevenHoldDays,
      projected30dNetBps: net30dBps,
      projected30dNetUsd: roundTo(clipUsd * (net30dBps / 10_000), 2),
      actionable: net30dBps > 0 && (breakevenHoldDays === null || breakevenHoldDays <= 21),
    };
  }

  // 3. 3-Venue Perp <-> Perp Funding Carry Arbitrage (Hyperliquid vs Binance vs Bybit)
  let fundingArb = null;
  if (predictedFunding && predictedFunding.maxVenueSpreadAprPct > 0) {
    const roundTripFeeBps = 10;
    const dailyCarryBps = (predictedFunding.maxVenueSpreadAprPct / 365) * 100;
    const breakevenHours =
      dailyCarryBps > 0 ? roundTo((roundTripFeeBps / dailyCarryBps) * 24, 1) : null;
    const net7dBps = roundTo(dailyCarryBps * 7 - roundTripFeeBps, 2);
    fundingArb = {
      longVenue: predictedFunding.bestLongVenue,
      longAprPct: predictedFunding.bestLongAprPct,
      shortVenue: predictedFunding.bestShortVenue,
      shortAprPct: predictedFunding.bestShortAprPct,
      spreadAprPct: predictedFunding.maxVenueSpreadAprPct,
      roundTripFeeBps,
      breakevenHours,
      projected7dNetBps: net7dBps,
      projected7dNetUsd: roundTo(clipUsd * (net7dBps / 10_000), 2),
      actionable: breakevenHours !== null && breakevenHours <= 72,
    };
  }

  const bestSpatial = spatialOpportunities[0] || null;
  let summaryInsight = null;
  if (bestSpatial && bestSpatial.actionable) {
    summaryInsight = `Spatial Arb (${bestSpatial.verdict}): Buy ${bestSpatial.buyVenue} ($${bestSpatial.buyPriceUsd}) -> Sell ${bestSpatial.sellVenue} ($${bestSpatial.sellPriceUsd}) = +${bestSpatial.grossSpreadBps} bps gross / +${bestSpatial.netEdgeBps} bps net ($${bestSpatial.estimatedNetProfitUsd} on $${clipUsd.toLocaleString('en-US')}).`;
  } else if (bestSpatial) {
    summaryInsight = `Spatial Arb Check: Tightest cross-venue spread is +${bestSpatial.grossSpreadBps} bps gross (${bestSpatial.buyVenue} -> ${bestSpatial.sellVenue}), which is ${bestSpatial.netEdgeBps} bps net after ${bestSpatial.totalFrictionBps} bps fees & slippage (NO FREE ARB).`;
  }

  return {
    orderSizeUsd: clipUsd,
    venuesCompared: venues.length,
    venues,
    bestSpatialOpportunity: bestSpatial,
    spatialOpportunities: spatialOpportunities.slice(0, 8),
    cashAndCarry,
    fundingArb,
    summaryInsight,
  };
}

function buildAgentInsights(base, orderbook, fundingHistory, volatility24h) {
  const insights = [];
  const hl = base?.hyperliquid;
  const pred = base?.predictedFunding;

  if (hl) {
    insights.push(
      `Primary Hyperliquid venue ${hl.market} (${hl.isHip3Rwa ? `HIP-3 ${hl.dex}` : 'Main Perp'}): oracle $${hl.oraclePx}, mark $${hl.markPx} (${hl.basisPct >= 0 ? '+' : ''}${hl.basisPct}% basis), live funding ${hl.fundingAprPct >= 0 ? '+' : ''}${hl.fundingAprPct}% APR, OI $${Math.round(hl.openInterestUsd).toLocaleString('en-US')}.`,
    );
  }
  if (pred && pred.maxVenueSpreadAprPct >= 5) {
    insights.push(
      `3-Venue Funding Arb Signal: Long ${pred.bestLongVenue} (${pred.bestLongAprPct}% APR) vs Short ${pred.bestShortVenue} (${pred.bestShortAprPct}% APR) yields ${pred.maxVenueSpreadAprPct}% annualized funding spread.`,
    );
  }
  if (orderbook?.available) {
    const clip250k = orderbook.slippageLadder?.find((s) => s.orderSizeUsd === 250_000);
    insights.push(
      `Hyperliquid L2 Book: ${orderbook.spreadBps} bps top spread, ${orderbook.imbalanceSignal} (${orderbook.imbalance50bps}) within ±50bps ($${Math.round(orderbook.depthUsd.bid50bps).toLocaleString('en-US')} bid / $${Math.round(orderbook.depthUsd.ask50bps).toLocaleString('en-US')} ask)${clip250k ? `; $250K buy impact ${clip250k.buyImpactBps} bps` : ''}.`,
    );
  }
  if (fundingHistory?.available) {
    insights.push(
      `Funding Regime (${fundingHistory.samples}h): ${fundingHistory.regime} — 24h avg ${fundingHistory.avg24hAprPct}% APR, period avg ${fundingHistory.avgPeriodAprPct}% APR (range ${fundingHistory.minAprPct}%..${fundingHistory.maxAprPct}%), cumulative carry ${fundingHistory.cumulativePeriodCarryPct}%.`,
    );
  }
  if (volatility24h?.available) {
    insights.push(
      `24h Realized Volatility: ${volatility24h.realizedVolAprPct}% annualized (range ${volatility24h.rangePct}%, VWAP $${volatility24h.vwapPx}, spot vs VWAP ${volatility24h.priceVsVwapPct >= 0 ? '+' : ''}${volatility24h.priceVsVwapPct}%).`,
    );
  }
  return insights;
}
