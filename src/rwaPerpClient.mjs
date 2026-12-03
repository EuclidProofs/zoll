/**
 * CoinGecko RWA / Derivatives + Hyperliquid Free Public API Oracle Client
 * (Zero External Dependencies, Node 24).
 *
 * Cross-references any Solana token (native crypto or tokenized stock/RWA like
 * NVDAx, TSLAx, AAPLx, CRCLx, SPYx, XAUT) against three institutional feeds:
 *  1. CoinGecko `/rwas/markets` (tokenized equities, commodities & ETFs)
 *  2. CoinGecko `/derivatives/underlyings` (global CEX+DEX OI, 1h/24h OI delta, funding)
 *  3. Hyperliquid Free Public API (`POST https://api.hyperliquid.xyz/info`) —
 *     BOTH Main Crypto Perps (235+ markets) AND HIP-3 `xyz` Equity/RWA Perps (150+ markets)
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
const DEFAULT_CACHE_TTL_MS = 30_000;

// Common Solana wrapped / tokenized-stock / k-prefixed symbol aliases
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
  KBONK: 'BONK',
  '1000BONK': 'BONK',
  KPEPE: 'PEPE',
  '1000PEPE': 'PEPE',
  KSHIB: 'SHIB',
  KFLOKI: 'FLOKI',
  '1000SHIB': 'SHIB',
});

// Known tokenized-stock / RWA wrapper indicators (xStocks, Backed bStocks, Ondo GM, Remora)
const RWA_NAME_HINT_RE = /\b(xstock|xstocks|bstock|bstocks|backed|ondo|tokenized|stock|equity|etf|remora)\b/i;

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
      openInterestUsd: 412_000_000,
      oiChange1hPct: -0.45,
      oiChange24hPct: 2.1,
      fundingRate8hPct: 0.005,
      fundingAprPct: 5.48,
      volume24hUsd: 268_000_000,
    },
    hyperliquid: {
      dex: 'xyz',
      market: 'xyz:NVDA',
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
 * Normalize a Solana token symbol into candidate underlying tickers for RWA & Perp lookup.
 * Examples:
 *  - "NVDAx" -> { primary: "NVDA", candidates: ["NVDAX", "NVDA"], looksLikeRwaWrapper: true }
 *  - "bNVDA" -> { primary: "NVDA", candidates: ["BNVDA", "NVDA"], looksLikeRwaWrapper: true }
 *  - "TSLAon" -> { primary: "TSLA", candidates: ["TSLAON", "TSLA"], looksLikeRwaWrapper: true }
 *  - "wSOL" -> { primary: "SOL", candidates: ["WSOL", "SOL"], looksLikeRwaWrapper: false }
 *  - "BONK" -> { primary: "BONK", candidates: ["BONK", "KBONK", "1000BONK"], looksLikeRwaWrapper: false }
 *
 * @param {string} rawSymbol
 * @param {string} [rawName]
 */
export function normalizeUnderlyingCandidates(rawSymbol, rawName = '') {
  const cleaned = String(rawSymbol || '')
    .trim()
    .replace(/^\$/, '')
    .replace(/[^A-Za-z0-9]/g, '');
  const upper = cleaned.toUpperCase();
  const nameStr = String(rawName || '');
  const candidates = [];
  const push = (v) => {
    const s = String(v || '').toUpperCase().trim();
    if (s && !candidates.includes(s)) candidates.push(s);
  };

  if (!upper) {
    return { raw: '', primary: '', candidates: [], looksLikeRwaWrapper: false };
  }

  let looksLikeRwaWrapper = RWA_NAME_HINT_RE.test(nameStr);
  push(upper);

  if (SYMBOL_ALIASES[upper]) {
    push(SYMBOL_ALIASES[upper]);
    if (upper === 'XAUT' || upper === 'PAXG' || upper === 'GLDX' || upper === 'SLVX') {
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
  // Remora / tokenized suffix `.r` stripped or `rNVDA`
  if (/^r[A-Z]{2,5}$/.test(cleaned)) {
    looksLikeRwaWrapper = true;
    push(cleaned.slice(1).toUpperCase());
  }
  // Hyperliquid k-prefixed meme perps (BONK -> kBONK, PEPE -> kPEPE, FLOKI -> kFLOKI, SHIB -> kSHIB)
  if (upper.length >= 3 && upper.length <= 6 && !upper.startsWith('K')) {
    push(`K${upper}`);
    push(`1000${upper}`);
  }
  if (upper.startsWith('K') && upper.length >= 4) {
    push(upper.slice(1));
  }

  // Primary underlying prefers stripped RWA ticker if wrapper detected, else alias, else upper
  const primary = looksLikeRwaWrapper && candidates.length > 1
    ? candidates[1]
    : SYMBOL_ALIASES[upper] || upper;

  return {
    raw: cleaned,
    primary,
    candidates,
    looksLikeRwaWrapper,
  };
}

/**
 * Parse Hyperliquid `metaAndAssetCtxs` tuple `[meta, assetCtxs]` into an indexed map.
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

    markets.push({
      dex: dexName,
      market: fullName,
      ticker,
      isHip3Rwa: isHip3,
      markPx: roundTo(markPx, markPx >= 1 ? 4 : 6),
      oraclePx: roundTo(oraclePx, oraclePx >= 1 ? 4 : 6),
      midPx: roundTo(midPx, midPx >= 1 ? 4 : 6),
      funding1hPct,
      fundingAprPct,
      basisPct,
      openInterestTokens: roundTo(openInterestTokens, 2),
      openInterestUsd,
      volume24hUsd,
      maxLeverage: Math.round(safeNum(meta.maxLeverage, 0)) || null,
    });
  }

  return markets;
}

/**
 * Compute deterministic cross-venue divergence metrics (spot vs RWA/oracle depeg,
 * Hyperliquid vs CoinGecko funding divergence, and OI flush) for Check #11.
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

  // Reference oracle priority: CoinGecko RWA reference (for RWA wrappers) -> Hyperliquid oraclePx -> CoinGecko deriv price
  const referencePriceUsd = looksLikeRwaWrapper
    ? rwaRef || hlOracle || cgDerivPrice || 0
    : hlOracle || rwaRef || cgDerivPrice || 0;

  let spotVsOracleDiffPct = null;
  let priceScaleCompatible = false;

  if (spot > 0 && referencePriceUsd > 0) {
    const ratio = spot / referencePriceUsd;
    // If an obvious RWA wrapper (e.g. NVDAx), ANY deviation is a true depeg/impersonation!
    // Otherwise require 0.35x..3.0x price scale compatibility so colliding-ticker microcaps
    // aren't misread as an oracle match.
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
      hlXyz: { data: null, sha256: null, fetchedAt: null, ts: 0, latencyMs: 0 },
    };
  }

  _cgHeaders() {
    const headers = { Accept: 'application/json' };
    if (this.cgApiKey) {
      headers[this.cgKeyType === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = this.cgApiKey;
    }
    return headers;
  }

  async _fetchCached(cacheKey, fetcher) {
    const entry = this._cache[cacheKey];
    if (entry.data && Date.now() - entry.ts < this.cacheTtlMs) {
      return { ...entry, cached: true };
    }
    const started = Date.now();
    const fetchedAt = new Date().toISOString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetcher(controller.signal);
      const rawText = await res.text();
      const latencyMs = Math.max(1, Date.now() - started);
      if (!res.ok) {
        return { data: null, error: `HTTP ${res.status}`, latencyMs, fetchedAt, sha256: null, cached: false };
      }
      const parsed = JSON.parse(rawText);
      const sha256 = sha256Hex(rawText);
      this._cache[cacheKey] = { data: parsed, sha256, fetchedAt, ts: Date.now(), latencyMs };
      return { data: parsed, sha256, fetchedAt, latencyMs, cached: false };
    } catch (err) {
      return {
        data: null,
        error: redactSecret(err instanceof Error ? err.message : String(err), this.cgApiKey),
        latencyMs: Math.max(1, Date.now() - started),
        fetchedAt,
        sha256: null,
        cached: false,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async _fetchSnapshots() {
    const [rwaRes, cgDerivRes, hlMainRes, hlXyzRes] = await Promise.all([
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
      this._fetchCached('hlMain', (signal) =>
        this.fetchImpl(this.hyperliquidUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
          signal,
        }),
      ),
      this._fetchCached('hlXyz', (signal) =>
        this.fetchImpl(this.hyperliquidUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ type: 'metaAndAssetCtxs', dex: 'xyz' }),
          signal,
        }),
      ),
    ]);

    return { rwaRes, cgDerivRes, hlMainRes, hlXyzRes };
  }

  /**
   * Look up a token across CoinGecko RWAs, CoinGecko Derivatives Underlyings,
   * and Hyperliquid (Main Crypto Perps + HIP-3 `xyz` Equity/RWA Perps).
   *
   * @param {{ symbol: string, name?: string, spotPriceUsd?: number, offline?: boolean }} params
   */
  async lookupAsset({ symbol, name = '', spotPriceUsd = 0, offline = false } = {}) {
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
        metrics,
        wireEntries: [],
        fetchedAt,
      };
    }

    const { rwaRes, cgDerivRes, hlMainRes, hlXyzRes } = await this._fetchSnapshots();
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
    const hlXyzMarkets = parseHyperliquidMetaAndCtxs(hlXyzRes.data, 'xyz');

    const candidateSet = new Set(norm.candidates);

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
        // CoinGecko derivatives/underlyings funding_rate is reported in percentage points per 8h (e.g. 0.00527 = 0.00527%)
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

    // 3. Match Hyperliquid (prefer HIP-3 xyz if RWA match/wrapper, else Main perps first)
    const searchOrder =
      rwaMatch || norm.looksLikeRwaWrapper
        ? [hlXyzMarkets, hlMainMarkets]
        : [hlMainMarkets, hlXyzMarkets];
    let hlMatch = null;
    for (const list of searchOrder) {
      for (const cand of norm.candidates) {
        const hit = list.find((m) => m.ticker === cand);
        if (hit) {
          hlMatch = hit;
          break;
        }
      }
      if (hlMatch) break;
    }

    const isRwaToken = Boolean(
      norm.looksLikeRwaWrapper ||
        rwaMatch ||
        hlMatch?.isHip3Rwa ||
        cgDerivMatch?.underlyingType === 'rwa',
    );
    const matched = Boolean(rwaMatch || cgDerivMatch || hlMatch);

    // Only attach wire entries for feeds that actually returned matched data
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
      addWire(
        hlMatch.isHip3Rwa ? hlXyzRes : hlMainRes,
        hlMatch.isHip3Rwa ? 'hl_hip3' : 'hl_perp',
        'hyperliquid_api',
        hlMatch.isHip3Rwa ? '/hyperliquid/info/metaAndAssetCtxs?dex=xyz' : '/hyperliquid/info/metaAndAssetCtxs',
        this.hyperliquidUrl,
        hlMatch.isHip3Rwa ? 'hyperliquid_hip3_xyz_public_api' : 'hyperliquid_perps_public_api',
      );
    }

    const metrics = computeCrossVenueOracleMetrics({
      spotPriceUsd,
      rwa: rwaMatch,
      coingeckoDerivatives: cgDerivMatch,
      hyperliquid: hlMatch,
      looksLikeRwaWrapper: isRwaToken,
    });

    // If a non-RWA microcap collides on ticker with a major perp (>3x price mismatch),
    // treat as unlinked spot-only microcap rather than falsely attributing SOL/BTC OI to a meme coin.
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
        metrics: computeCrossVenueOracleMetrics({ spotPriceUsd }),
        wireEntries: [],
        fetchedAt,
      };
    }

    return {
      available: Boolean(rwaRes.data || cgDerivRes.data || hlMainRes.data || hlXyzRes.data),
      matched,
      source: 'live_coingecko_hyperliquid',
      symbol: norm.raw,
      underlyingSymbol:
        rwaMatch?.symbol || hlMatch?.ticker || cgDerivMatch?.symbol || norm.primary,
      candidatesChecked: [...candidateSet],
      isRwaToken,
      rwa: rwaMatch,
      coingeckoDerivatives: cgDerivMatch,
      hyperliquid: hlMatch,
      metrics,
      wireEntries,
      fetchedAt,
    };
  }

  /**
   * Fetch a live cross-referenced board of Tokenized Stocks (CoinGecko RWAs) +
   * Hyperliquid HIP-3 `xyz` Equity Perps + Top Crypto Perp Funding/OI.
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
      };
    }

    const { rwaRes, cgDerivRes, hlMainRes, hlXyzRes } = await this._fetchSnapshots();
    const rwaList = Array.isArray(rwaRes.data) ? rwaRes.data : [];
    const cgDerivList = Array.isArray(cgDerivRes.data) ? cgDerivRes.data : [];
    const hlMainMarkets = parseHyperliquidMetaAndCtxs(hlMainRes.data, 'main');
    const hlXyzMarkets = parseHyperliquidMetaAndCtxs(hlXyzRes.data, 'xyz');

    const hlXyzByTicker = new Map(hlXyzMarkets.map((m) => [m.ticker, m]));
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
        const hl = hlXyzByTicker.get(sym) || null;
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
      .slice(0, cap);

    return {
      ok: true,
      source: 'live_coingecko_hyperliquid',
      fetchedAt,
      counts: {
        coingeckoRwas: rwaList.length,
        coingeckoDerivatives: cgDerivList.length,
        hyperliquidMainPerps: hlMainMarkets.length,
        hyperliquidHip3XyzPerps: hlXyzMarkets.length,
      },
      rwaStocks: filteredRwas,
      topHyperliquidPerps,
    };
  }
}
