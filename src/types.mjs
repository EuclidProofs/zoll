/**
 * Shared protocol constants, error classes, JSDoc typedefs, and deterministic
 * formatting helpers for x402 Alpha Guard.
 */

import crypto from 'node:crypto';

export const SOLANA_CAIP2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
export const SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOL_MINT = 'So11111111111111111111111111111111111111112';

export const COINGECKO_X402_BASE = 'https://pro-api.coingecko.com/api/v3';
export const COINGECKO_PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
export const COINGECKO_DEMO_BASE = 'https://api.coingecko.com/api/v3';
export const GECKOTERMINAL_BASE = 'https://api.geckoterminal.com/api/v2';
export const JUPITER_QUOTE_URL = 'https://lite-api.jup.ag/swap/v1/quote';

export const DEFAULT_MAX_PER_AUDIT_USDC = 0.025;
export const DEFAULT_MAX_SESSION_USDC = 0.5;
export const STANDARD_X402_CALL_COST_USDC = 0.005;
export const USDC_DECIMALS = 6;

export const VERDICTS = Object.freeze({
  ALLOW: 'ALLOW',
  CAP_SIZE: 'CAP_SIZE',
  BLOCK: 'BLOCK',
});

export const CHECK_STATUS = Object.freeze({
  PASS: 'PASS',
  WARN: 'WARN',
  FAIL: 'FAIL',
});

export const X402_MODES = Object.freeze({
  AUTO: 'auto',
  X402: 'x402',
  API_KEY: 'api_key',
  PUBLIC_HYBRID: 'public_hybrid',
  FIXTURE: 'fixture',
});

/**
 * Thrown by BudgetGuard BEFORE any x402 payment signature or request is sent.
 */
export class BudgetExceededError extends Error {
  /**
   * @param {string} message
   * @param {{ scope: 'audit'|'session', requestedUsdc: number, spentUsdc: number, capUsdc: number, remainingUsdc: number, context?: string }} details
   */
  constructor(message, details) {
    super(message);
    this.name = 'BudgetExceededError';
    this.code = 'BUDGET_EXCEEDED';
    this.scope = details.scope;
    this.requestedUsdc = details.requestedUsdc;
    this.spentUsdc = details.spentUsdc;
    this.capUsdc = details.capUsdc;
    this.remainingUsdc = details.remainingUsdc;
    this.context = details.context ?? '';
  }
}

/**
 * Thrown when an x402 payment challenge or payment settlement fails.
 */
export class X402ProtocolError extends Error {
  /**
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(message, details = {}) {
    super(message);
    this.name = 'X402ProtocolError';
    this.code = 'X402_PROTOCOL_ERROR';
    this.details = details;
  }
}

/**
 * Thrown when an upstream CoinGecko / GeckoTerminal request fails.
 */
export class UpstreamDataError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, url?: string, bodyPreview?: string }} [details]
   */
  constructor(message, details = {}) {
    super(message);
    this.name = 'UpstreamDataError';
    this.code = 'UPSTREAM_DATA_ERROR';
    this.status = details.status ?? 0;
    this.url = details.url ?? '';
    this.bodyPreview = details.bodyPreview ?? '';
  }
}

/**
 * Compute lowercase hex SHA-256 hash of a UTF-8 string or Buffer.
 * @param {string|Buffer|Uint8Array} payload
 * @returns {string}
 */
export function sha256Hex(payload) {
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Safely parse any numeric string or number to a finite number, falling back to `fallback`.
 * @param {unknown} value
 * @param {number} [fallback=0]
 * @returns {number}
 */
export function safeNum(value, fallback = 0) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.replace(/,/g, '').trim());
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

/**
 * Round a number cleanly to `decimals` fractional digits.
 * @param {number} value
 * @param {number} [decimals=2]
 * @returns {number}
 */
export function roundTo(value, decimals = 2) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Format a USD figure deterministically (exact commas, never ambiguous).
 * @param {number} value
 * @returns {string}
 */
export function formatUsd(value) {
  const n = safeNum(value, 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 100) {
    return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
  }
  if (abs >= 1) {
    return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (abs >= 0.01) {
    return `${sign}$${abs.toFixed(4)}`;
  }
  if (abs === 0) return '$0.00';
  return `${sign}$${abs.toFixed(6)}`;
}

/**
 * Format a percentage value deterministically.
 * @param {number} value
 * @param {number} [decimals=2]
 * @param {boolean} [signed=false]
 * @returns {string}
 */
export function formatPct(value, decimals = 2, signed = false) {
  const n = roundTo(safeNum(value, 0), decimals);
  const prefix = signed && n > 0 ? '+' : '';
  return `${prefix}${n.toFixed(decimals)}%`;
}

/**
 * Format a ratio value deterministically (e.g. 2.45x).
 * @param {number} value
 * @param {number} [decimals=2]
 * @returns {string}
 */
export function formatRatio(value, decimals = 2) {
  const n = roundTo(safeNum(value, 0), decimals);
  return `${n.toFixed(decimals)}x`;
}

/**
 * Format basis points deterministically.
 * @param {number} value
 * @returns {string}
 */
export function formatBps(value) {
  const n = roundTo(safeNum(value, 0), 1);
  return `${n % 1 === 0 ? n.toFixed(0) : n.toFixed(1)} bps`;
}

/**
 * Check if a string looks like a base58 Solana address (32-44 chars).
 * @param {string} value
 * @returns {boolean}
 */
export function isSolanaAddress(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed);
}

/**
 * Extract the base token mint address from a CoinGecko/GeckoTerminal JSON:API pool item.
 * @param {any} poolItem
 * @returns {string}
 */
export function extractBaseTokenAddress(poolItem) {
  const relId = poolItem?.relationships?.base_token?.data?.id ?? '';
  if (typeof relId === 'string' && relId.includes('_')) {
    return relId.split('_').slice(1).join('_');
  }
  return poolItem?.attributes?.base_token_address ?? poolItem?.attributes?.address ?? '';
}

/**
 * Normalize a CoinGecko/GeckoTerminal JSON:API pool entry into a clean summary card
 * ready for the Mission UI trending table or search results.
 * @param {any} poolItem
 * @param {Map<string, any>} [includedTokens]
 * @returns {object}
 */
export function normalizePoolSummary(poolItem, includedTokens = new Map()) {
  const attrs = poolItem?.attributes ?? {};
  const baseRelId = poolItem?.relationships?.base_token?.data?.id ?? '';
  const baseToken = includedTokens.get(baseRelId)?.attributes ?? {};
  const mintAddress = extractBaseTokenAddress(poolItem);
  const txH24 = attrs.transactions?.h24 ?? {};
  const buys24 = safeNum(txH24.buys, 0);
  const sells24 = safeNum(txH24.sells, 0);
  const buyers24 = safeNum(txH24.buyers, 0);
  const sellers24 = safeNum(txH24.sellers, 0);
  const traders24 = buyers24 + sellers24;
  const churn24 = traders24 > 0 ? roundTo((buys24 + sells24) / traders24, 2) : 0;

  return {
    poolId: poolItem?.id ?? '',
    poolAddress: attrs.address ?? '',
    name: attrs.name ?? baseToken.symbol ?? 'Unknown Pool',
    symbol: (baseToken.symbol ?? String(attrs.name ?? '').split('/')[0].trim()) || 'TOKEN',
    tokenName: baseToken.name ?? attrs.name ?? 'Solana Token',
    mintAddress,
    dexId: poolItem?.relationships?.dex?.data?.id ?? attrs.dex_id ?? 'solana-dex',
    priceUsd: safeNum(attrs.base_token_price_usd, 0),
    reserveUsd: safeNum(attrs.reserve_in_usd, 0),
    fdvUsd: safeNum(attrs.fdv_usd, safeNum(attrs.market_cap_usd, 0)),
    volume24hUsd: safeNum(attrs.volume_usd?.h24, 0),
    priceChangeH1Pct: safeNum(attrs.price_change_percentage?.h1, 0),
    priceChangeH24Pct: safeNum(attrs.price_change_percentage?.h24, 0),
    botChurnRatioH24: churn24,
    poolCreatedAt: attrs.pool_created_at ?? null,
    communitySusReport: safeNum(attrs.community_sus_report, 0),
    sentimentPositivePct: safeNum(attrs.sentiment_vote_positive_percentage, 50),
    sentimentNegativePct: safeNum(attrs.sentiment_vote_negative_percentage, 50),
    fixtureId: poolItem?.meta?.fixtureId ?? null,
  };
}

/**
 * @typedef {Object} PaymentChallenge
 * @property {number} x402Version
 * @property {{ url?: string, description?: string, mimeType?: string }} resource
 * @property {string} scheme
 * @property {string} network
 * @property {string} asset
 * @property {string} amountMicroUsdc
 * @property {number} amountUsdc
 * @property {string} payTo
 * @property {string} feePayer
 * @property {number} maxTimeoutSeconds
 * @property {number} allAcceptsCount
 * @property {boolean} probedLive
 */

/**
 * @typedef {Object} WireEntry
 * @property {string} id
 * @property {string} method
 * @property {string} url
 * @property {string} x402Path
 * @property {string} x402Url
 * @property {string} mode
 * @property {string} fulfillmentSource
 * @property {number} status
 * @property {number} latencyMs
 * @property {string} rawSha256
 * @property {number} costUsdc
 * @property {number} simulatedX402CostUsdc
 * @property {PaymentChallenge|null} challenge
 * @property {object|null} paymentProof
 * @property {string} fetchedAt
 */

/**
 * @typedef {Object} ProvenanceEntry
 * @property {string} key
 * @property {string} label
 * @property {number} value
 * @property {string} formatted
 * @property {string} unit
 * @property {string} endpoint
 * @property {string} jsonPointer
 * @property {string} rawSha256
 * @property {string} fetchedAt
 * @property {string} wireId
 * @property {string} paymentMode
 */

/**
 * @typedef {Object} RiskCheckResult
 * @property {string} id
 * @property {string} name
 * @property {'PASS'|'WARN'|'FAIL'} status
 * @property {number} score
 * @property {number} weight
 * @property {string} summary
 * @property {Record<string, number|string|boolean>} metrics
 * @property {string[]} metricKeys
 */

/**
 * @typedef {Object} SlippagePoint
 * @property {number} orderUsd
 * @property {number} impactBps
 * @property {number} impactPct
 * @property {boolean} withinLimit
 */

/**
 * @typedef {Object} AuditReceipt
 * @property {string} auditId
 * @property {string} auditedAt
 * @property {'ALLOW'|'CAP_SIZE'|'BLOCK'} verdict
 * @property {number} riskScore
 * @property {string} riskBand
 * @property {number} orderSizeUsd
 * @property {number} maxSlippageBps
 * @property {number} approvedOrderUsd
 * @property {number} maxSafeClipUsd
 * @property {number} estimatedLossPreventedUsd
 * @property {object} token
 * @property {object} primaryPool
 * @property {number} solPriceUsd
 * @property {RiskCheckResult[]} checks
 * @property {SlippagePoint[]} slippageCurve
 * @property {string[]} reasons
 * @property {Record<string, ProvenanceEntry>} provenance
 * @property {WireEntry[]} wireEntries
 * @property {{ totalX402Calls: number, actualUsdcSpent: number, equivalentX402Usdc: number }} costSummary
 */
