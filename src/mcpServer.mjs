/**
 * Zoll (x402 Alpha Guard) — Standards-Compliant Model Context Protocol (MCP) Server.
 *
 * Implements JSON-RPC 2.0 over newline-delimited stdio and Streamable HTTP (`POST /mcp`)
 * with zero external dependencies:
 * - `initialize`, `notifications/initialized`, `ping`
 * - `tools/list`, `tools/call` (12 grounded Solana CoinGecko x402 + Helius + Alpenglow tools)
 * - `resources/list`, `resources/read` (7 resources)
 * - `prompts/list`, `prompts/get` (3 playbooks)
 */

import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isSolanaAddress, roundTo, safeNum } from './types.mjs';
import { FIXTURE_IDS } from './fixtures.mjs';
import { verifyMemoGrounding } from './groundingVerifier.mjs';
import {
  CLEARING_CERT_SCHEMA,
  buildSolanaEd25519SwapEnvelope,
  checkPassportFreshness,
  compileSolanaEnvelopeTransaction,
  verifyAuditReceipt,
} from './attestation.mjs';
import { computeAmmSlippageBps, computeMaxSafeClipUsd } from './riskEngine.mjs';
import {
  buildAgentBrief,
  createAppContext,
  fetchSearchPools,
  fetchTrendingPools,
  runFullAudit,
} from './server.mjs';

const __filename = fileURLToPath(import.meta.url);

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = Object.freeze({
  name: 'zoll',
  version: '1.0.0',
});

/**
 * Canonical MCP tool definitions returned by `tools/list`.
 */
export const MCP_TOOLS = Object.freeze([
  {
    name: 'audit_solana_token',
    description:
      'Run a full dual-source CoinGecko x402 + Helius Solana Mainnet RPC + Alpenglow + Jupiter Round-Trip 10-check pre-trade risk audit on a Solana token (mint address, symbol/pool query, or calibration specimen). Returns an unambiguous machine-actionable agentDirective (ALLOW / CAP_SIZE / BLOCK), a slot-bound Ed25519-signed AuditReceipt with SHA-256 provenance, a 100% grounded research memo, grounding report, Alpenglow/vault telemetry, round-trip honeypot proof, execution envelope, and guarded Jupiter execution quote.',
    inputSchema: {
      type: 'object',
      properties: {
        mintOrQuery: {
          type: 'string',
          description: 'Solana token mint address (base58) or token symbol / pool search query.',
        },
        orderSizeUsd: {
          type: 'number',
          description: 'Intended trade size in USD (default 2500).',
          default: 2500,
          minimum: 10,
          maximum: 10000000,
        },
        maxSlippageBps: {
          type: 'number',
          description: 'Maximum acceptable AMM price impact in basis points (default 100 = 1.00%).',
          default: 100,
          minimum: 10,
          maximum: 5000,
        },
        mode: {
          type: 'string',
          enum: ['auto', 'x402', 'api_key', 'public_hybrid', 'fixture'],
          description: 'Optional CoinGecko data fulfillment mode override.',
        },
        fixtureId: {
          type: 'string',
          enum: [...FIXTURE_IDS],
          description: 'Optional deterministic offline fixture ID for testing or demos.',
        },
        offline: {
          type: 'boolean',
          description: 'When true, executes deterministically offline using verified fixtures.',
          default: false,
        },
        compact: {
          type: 'boolean',
          description:
            'When true, trims repeated wire endpoint/SHA-256 metadata from receipt.provenance (referencing wireId in top-level wireEntries) and omits duplicate receipt.wireEntries to reduce context size. Note: verify compact receipts by auditId via verify_signed_receipt({ auditId }) rather than passing the trimmed receiptJson directly.',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'scan_trending_solana_pools',
    description:
      'Fetch trending Solana long-tail DEX pools via CoinGecko x402 / GeckoTerminal, attach deterministic pre-audit risk preview scores, and optionally filter by maxRiskScore.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Maximum number of pools to return (1-25, default 8).',
          default: 8,
          minimum: 1,
          maximum: 25,
        },
        maxRiskScore: {
          type: 'number',
          description: 'Optional upper bound (0-100) on pre-audit previewRiskScore.',
          minimum: 0,
          maximum: 100,
        },
        mode: {
          type: 'string',
          enum: ['auto', 'x402', 'api_key', 'public_hybrid', 'fixture'],
          description: 'Optional CoinGecko data fulfillment mode override.',
        },
        offline: {
          type: 'boolean',
          description: 'When true, returns verified offline trending Solana pool fixtures.',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_solana_pools',
    description:
      'Search Solana DEX pools by ticker, token name, or mint address via CoinGecko x402 / GeckoTerminal, returning ranked pools with liquidity, 24h volume, bot-churn, and pre-audit risk preview.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description: 'Solana token symbol, name, or mint address to search.',
        },
        limit: {
          type: 'number',
          description: 'Maximum pools to return (1-20, default 6).',
          default: 6,
          minimum: 1,
          maximum: 20,
        },
        mode: {
          type: 'string',
          enum: ['auto', 'x402', 'api_key', 'public_hybrid', 'fixture'],
        },
        offline: {
          type: 'boolean',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_spl_contract',
    description:
      'Run a zero-x402-cost live Helius Solana Mainnet RPC forensic inspection on any SPL / Token-2022 mint: checks mintAuthority, freezeAuthority, Token-2022 permanentDelegate, transferFeeBps, transferHook, and Top-1/Top-5/Top-10 holder concentration with SHA-256 response digest. Ideal as a free honeypot pre-check before spending $0.015 on a full CoinGecko x402 audit. Resolve ticker symbols to a base58 mintAddress via search_solana_pools first (or pass fixtureId).',
    inputSchema: {
      type: 'object',
      properties: {
        mintAddress: {
          type: 'string',
          description: 'Solana base58 SPL / Token-2022 mint address (required unless fixtureId is provided).',
        },
        fixtureId: {
          type: 'string',
          enum: [...FIXTURE_IDS],
          description: 'Optional calibration specimen ID for deterministic offline testing.',
        },
        offline: {
          type: 'boolean',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'simulate_slippage_ladder',
    description:
      'Deterministically simulate exact constant-product AMM price impact across custom USD order sizes, calculate Max Safe Clip for a target maxSlippageBps, and recommend TWAP split-order chunking (chunksNeeded & recommendedChunkUsd). Accepts either a known reserveUsd or a stored auditId.',
    inputSchema: {
      type: 'object',
      properties: {
        reserveUsd: {
          type: 'number',
          description: 'Pool liquidity reserve in USD (optional if auditId is provided).',
          minimum: 1,
        },
        auditId: {
          type: 'string',
          description: 'Optional stored auditId whose primary pool reserveUsd will be used.',
        },
        orderSizeUsd: {
          type: 'number',
          description: 'Target total trade size in USD for split-order sizing (default 10000).',
          default: 10000,
          minimum: 10,
        },
        maxSlippageBps: {
          type: 'number',
          description: 'Max acceptable price impact in bps (default 150 = 1.50%).',
          default: 150,
          minimum: 10,
          maximum: 5000,
        },
        sizesUsd: {
          type: 'array',
          items: { type: 'number', minimum: 10 },
          description: 'Custom USD ladder sizes (defaults to [100, 500, 1000, 2500, 5000, 10000, 25000, 50000]).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'compare_solana_candidates',
    description:
      'Audit and rank 2-5 candidate Solana tokens/fixtures side-by-side within BudgetGuard caps, returning a deterministic clearing table sorted by safety (ALLOW > CAP_SIZE > BLOCK, then lowest riskScore and highest maxSafeClipUsd) so an agent can pick the safest alpha play in one call.',
    inputSchema: {
      type: 'object',
      required: ['candidates'],
      properties: {
        candidates: {
          type: 'array',
          minItems: 1,
          maxItems: 5,
          items: { type: 'string' },
          description: 'List of 1-5 Solana mint addresses, tickers, or fixture IDs (healthy_liquid, medium_cap_size, rug_wash_trap).',
        },
        orderSizeUsd: {
          type: 'number',
          default: 2500,
          minimum: 10,
        },
        maxSlippageBps: {
          type: 'number',
          default: 150,
          minimum: 10,
          maximum: 5000,
        },
        mode: {
          type: 'string',
          enum: ['auto', 'x402', 'api_key', 'public_hybrid', 'fixture'],
        },
        offline: {
          type: 'boolean',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sweep_trending_alpha',
    description:
      'Autonomous Top-N Trending Solana Pool Sweep: scans live CoinGecko trending pools, picks the top candidates up to maxAudits (1-5) within BudgetGuard, runs full 10-check CoinGecko + Helius + Alpenglow + Round-Trip audits with Ed25519 certificates, and buckets them into SAFE_TO_TRADE (ALLOW), CAPPED (CAP_SIZE), and REJECTED_TRAPS (BLOCK).',
    inputSchema: {
      type: 'object',
      properties: {
        maxAudits: {
          type: 'number',
          description: 'Maximum pools to run full $0.015 audits on (1-5, default 3).',
          default: 3,
          minimum: 1,
          maximum: 5,
        },
        orderSizeUsd: {
          type: 'number',
          default: 2500,
          minimum: 10,
        },
        maxSlippageBps: {
          type: 'number',
          default: 150,
          minimum: 10,
          maximum: 5000,
        },
        maxPreviewRiskScore: {
          type: 'number',
          description: 'Optional pre-filter cap (0-100) on previewRiskScore before spending full audits.',
          minimum: 0,
          maximum: 100,
        },
        mode: {
          type: 'string',
          enum: ['auto', 'x402', 'api_key', 'public_hybrid', 'fixture'],
        },
        offline: {
          type: 'boolean',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_alpenglow_telemetry',
    description:
      'Fetch live Solana Mainnet Alpenglow (SIMD-0326 Votor) consensus telemetry via Helius RPC: processed/confirmed/finalized slot gap, estimated sub-second finality ms, average slot time, non-vote TPS, 0% on-chain vote share verification, and finalized blockhash.',
    inputSchema: {
      type: 'object',
      properties: {
        offline: {
          type: 'boolean',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'build_verified_swap_envelope',
    description:
      'Construct a ready-to-bundle Solana Execution Envelope for a signed Zoll Clearing Certificate: (1) native Solana Ed25519SigVerify precompile instruction bytes attesting to verdict/cap/slot-TTL, (2) Solana Memo program receipt anchor, (3) guarded Jupiter swap spec, and (4) compiled Solana v0 transaction—with live Alpenglow slot-TTL freshness verification and optional zero-SOL live Solana Mainnet simulateTransaction validator proof.',
    inputSchema: {
      type: 'object',
      properties: {
        auditId: {
          type: 'string',
          description: 'Stored auditId (or "latest") for which to build the Ed25519 Solana execution envelope.',
          default: 'latest',
        },
        simulateOnMainnet: {
          type: 'boolean',
          description:
            'When true, dry-runs the compiled Solana v0 transaction (Ed25519SigVerify + Memo) against live Solana Mainnet validators via Helius simulateTransaction (0 SOL spent) and returns real validator logs & compute units.',
          default: false,
        },
        tamperPrecompileSig: {
          type: 'boolean',
          description:
            'Optional adversarial proof: when true alongside simulateOnMainnet, flips 1 bit in the Ed25519SigVerify precompile signature to verify Solana Mainnet validators reject forged precompile bytes.',
          default: false,
        },
        feePayer: {
          type: 'string',
          description: 'Optional Base58 Solana wallet address to use as the simulation feePayer.',
        },
        offline: {
          type: 'boolean',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_rwa_and_perp_oracle',
    description:
      'Zero-x402-cost ($0) Cross-Venue RWA & Perp Oracle: cross-references any Solana token or tokenized stock (e.g. NVDAx, TSLAx, AAPLx, SOL, JUP, WIF, BONK, XAUT) against CoinGecko /rwas/markets, CoinGecko /derivatives/underlyings, and Hyperliquid Free Public API (Main Crypto Perps + HIP-3 xyz Equity/RWA Perps) for oracle/mark price, spot depeg, 1h/APR funding rates, basis, and open interest. Omit symbol to fetch the live Tokenized Stock + Hyperliquid Perp board.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: {
          type: 'string',
          description: 'Optional token or tokenized-stock ticker (e.g. "NVDAx", "TSLAx", "SOL", "JUP"). Omit to return the cross-venue RWA & Hyperliquid board.',
        },
        spotPriceUsd: {
          type: 'number',
          description: 'Optional Solana DEX spot price in USD to compute exact spot-vs-oracle depeg %.',
          minimum: 0,
        },
        assetType: {
          type: 'string',
          enum: ['stock', 'all'],
          description: 'When symbol is omitted, filter CoinGecko RWAs by "stock" (default) or "all".',
          default: 'stock',
        },
        limit: {
          type: 'number',
          description: 'Max rows when returning the board (1-30, default 12).',
          default: 12,
          minimum: 1,
          maximum: 30,
        },
        offline: {
          type: 'boolean',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'analyze_perp_and_rwa_microstructure',
    description:
      'Zero-x402-cost ($0) Deep Institutional Microstructure & DEX/CEX/Hyperliquid Arbitrage Dossier for any crypto perp (SOL, JUP, BTC, HYPE), Solana tokenized stock (NVDAx, TSLAx, AAPLx), HIP-3 pre-IPO perp (vntl:OPENAI, vntl:ANTHROPIC, vntl:SPACEX), or macro perp (km:US500, km:USBOND, xyz:GOLD). Returns 20-level Hyperliquid L2 orderbook depth & exact $10k-$1M CLOB slippage ladder, 7-day hourly funding regime & carry, 3-venue predicted funding (Hyperliquid vs Binance vs Bybit), 24h realized volatility & VWAP, CoinGecko multi-venue CEX/DEX RWA tickers, and fee- & slippage-adjusted DEX/CEX/Perp spatial, cash-and-carry, and funding arbitrage calculations.',
    inputSchema: {
      type: 'object',
      required: ['symbol'],
      properties: {
        symbol: {
          type: 'string',
          description: 'Asset ticker or explicit Hyperliquid HIP-3 market (e.g. "NVDAx", "SOL", "JUP", "xyz:TSLA", "vntl:OPENAI", "km:US500").',
        },
        spotPriceUsd: {
          type: 'number',
          description: 'Optional Solana DEX spot price in USD to compute exact Solana DEX <-> CEX <-> Hyperliquid spatial and cash-and-carry arbitrage.',
          minimum: 0,
        },
        orderSizeUsd: {
          type: 'number',
          description: 'Trade clip size in USD for net arbitrage profit and L2 CLOB slippage calculation (default 10000).',
          default: 10000,
          minimum: 100,
        },
        fundingLookbackHours: {
          type: 'number',
          description: 'Hours of Hyperliquid historical hourly funding to analyze (6-336, default 168 = 7 days).',
          default: 168,
          minimum: 6,
          maximum: 336,
        },
        offline: {
          type: 'boolean',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'scan_perp_funding_and_rwa_alpha',
    description:
      'Zero-x402-cost ($0) Autonomous Cross-Venue Alpha, Arbitrage & Squeeze Scanner across ~460+ Hyperliquid Perps (Main + HIP-3 xyz/flx/vntl/hyna/km), 235 3-venue predicted funding rates (HL vs Binance vs Bybit), 100 CoinGecko RWAs, and 150 CoinGecko Derivatives Underlyings. Returns ranked fee-adjusted DEX/CEX/HIP-3 arbitrage opportunities, 3-venue funding carry spreads with breakeven hours, extreme funding squeezes, mark-oracle basis dislocations, pre-IPO/macro perps (OpenAI, Anthropic, SpaceX, US500, USBOND), and 1h/24h OI momentum leaders.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Max ranked rows per signal category (1-30, default 10).',
          default: 10,
          minimum: 1,
          maximum: 30,
        },
        minOiUsd: {
          type: 'number',
          description: 'Minimum Hyperliquid Open Interest in USD to filter illiquid noise (default 250000).',
          default: 250000,
          minimum: 0,
        },
        offline: {
          type: 'boolean',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'verify_memo_grounding',
    description:
      'Adversarial Hallucination Grounding Gate: verify every numeric claim in an AI research memo against an AuditReceipt cryptographic provenance map (provided as receiptJson or resolved by auditId).',
    inputSchema: {
      type: 'object',
      required: ['memoText'],
      properties: {
        memoText: {
          type: 'string',
          description: 'Research memo text whose numeric claims will be verified.',
        },
        receiptJson: {
          description: 'AuditReceipt JSON string (or object) containing a provenance map.',
          oneOf: [{ type: 'string' }, { type: 'object' }],
        },
        auditId: {
          type: 'string',
          description: 'Optional stored auditId in the session ledger if receiptJson is omitted.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'verify_signed_receipt',
    description:
      'Cryptographically verify an Ed25519-signed Zoll Clearing Certificate (recomputes canonical JSON SHA-256, provenance digest, keyId, and Ed25519 signature) before executing downstream swaps.',
    inputSchema: {
      type: 'object',
      properties: {
        receiptJson: {
          description: 'Signed AuditReceipt JSON string (or object) containing an Ed25519 attestation block.',
          oneOf: [{ type: 'string' }, { type: 'object' }],
        },
        auditId: {
          type: 'string',
          description: 'Optional stored auditId in the session ledger if receiptJson is omitted.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_x402_spend_ledger',
    description:
      'Return the Cost-of-Intelligence ROI Spend Ledger (total audits, x402 calls, USDC spent, verdict counts, capital audited, estimated loss prevented, ROI multiple, recent audits, and active BudgetGuard caps).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
]);

export const MCP_RESOURCES = Object.freeze([
  {
    uri: 'zoll://ledger/summary',
    name: 'Cost-of-Intelligence ROI Spend Ledger',
    description: 'Live x402 USDC spend, audits stamped, traps blocked, estimated loss prevented, ROI multiple, and BudgetGuard caps.',
    mimeType: 'application/json',
  },
  {
    uri: 'zoll://trending/solana',
    name: 'Live Solana Trending Pool Tape',
    description: 'Current Solana long-tail trending pools from CoinGecko with deterministic pre-audit risk preview scores.',
    mimeType: 'application/json',
  },
  {
    uri: 'zoll://audit/latest',
    name: 'Latest Ed25519-Signed Clearing Certificate',
    description: 'Most recent Clearing Certificate with machine-actionable agentDirective, 10-check breakdown, and slot-bound Ed25519 seal.',
    mimeType: 'application/json',
  },
  {
    uri: 'zoll://alpenglow/telemetry',
    name: 'Live Solana Alpenglow (Votor) Finality Telemetry',
    description: 'Real-time processed/confirmed/finalized slot lag, estimated Votor finality ms, non-vote TPS, and finalized blockhash.',
    mimeType: 'application/json',
  },
  {
    uri: 'zoll://policy/thresholds',
    name: 'Deterministic 10-Check Customs Rulebook',
    description: 'Exact 10-check weights (with dynamic normalization), verdict thresholds (ALLOW / CAP_SIZE / BLOCK), hard-veto triggers (SPL Freeze Auth, Token-2022 Permanent Delegate, Alpenglow Ghost Liquidity Pull, Round-Trip Honeypot, thin-pool wash-churn), and AMM slippage formula.',
    mimeType: 'application/json',
  },
  {
    uri: 'zoll://attestation/pubkey',
    name: 'Ed25519 Clearing Bureau Public Key',
    description: 'Active Ed25519 public key (keyId, SPKI base64, PEM, schema) for independent offline verification of Zoll Clearing Certificates.',
    mimeType: 'application/json',
  },
  {
    uri: 'zoll://system/health',
    name: 'Zoll Runtime & Upstream Health',
    description: 'Live connectivity status for CoinGecko x402/Pro, Helius Solana Mainnet RPC, Ed25519 attestation signer, and BudgetGuard limits.',
    mimeType: 'application/json',
  },
  {
    uri: 'zoll://rwa-perp/board',
    name: 'CoinGecko RWA Stocks × Hyperliquid HIP-3 & Main Perp Board',
    description: 'Live cross-venue board pairing CoinGecko tokenized equities with Hyperliquid HIP-3 (xyz/flx/vntl/km) & Main Perp oracle prices, 1h/APR funding, 3-venue predicted funding, and open interest.',
    mimeType: 'application/json',
  },
  {
    uri: 'zoll://hyperliquid/funding-scanner',
    name: 'Cross-Venue Arbitrage, Funding Squeeze & Pre-IPO Perp Scanner',
    description: 'Live ranked DEX/CEX/Hyperliquid arbitrage edges, 3-venue predicted funding spreads (HL vs Binance vs Bybit), extreme funding squeezes, mark-oracle basis dislocations, pre-IPO perps (OpenAI/Anthropic/SpaceX), and CoinGecko 24h OI momentum leaders.',
    mimeType: 'application/json',
  },
]);

export const MCP_PROMPTS = Object.freeze([
  {
    name: 'pre_trade_due_diligence',
    description: 'Full 4-step institutional Solana pre-trade clearance workflow (resolve mint -> Helius SPL pre-check -> 10-check Zoll audit -> Ed25519 seal & Hallucination Polygraph gate).',
    arguments: [
      { name: 'mintOrQuery', description: 'Solana token mint address or ticker symbol', required: true },
      { name: 'orderSizeUsd', description: 'Intended order size in USD (e.g. 5000)', required: false },
      { name: 'maxSlippageBps', description: 'Max slippage tolerance in bps (e.g. 150)', required: false },
    ],
  },
  {
    name: 'sweep_solana_trending_safely',
    description: 'Autonomously sweep the live Solana trending tape within BudgetGuard, reject wash-trading/honeypot traps, and rank the safest liquid alpha opportunities.',
    arguments: [
      { name: 'orderSizeUsd', description: 'Target allocation size per trade in USD', required: false },
      { name: 'maxAudits', description: 'Max pools to audit (1-5)', required: false },
    ],
  },
  {
    name: 'verify_and_execute_handoff',
    description: 'Multi-agent wallet-signer playbook: independently verify an Ed25519 Clearing Certificate and memo grounding before signing a Jupiter swap.',
    arguments: [
      { name: 'auditId', description: 'Audit ID of the Clearing Certificate to verify', required: true },
    ],
  },
]);

/**
 * Create an MCP server execution context wrapping CoinGeckoX402Client + SpendLedger.
 * @param {object} [options]
 */
export function createMcpContext(options = {}) {
  return createAppContext(options);
}

let defaultCtx = null;
function ensureContext(ctx) {
  if (ctx && ctx.client && ctx.ledger) return ctx;
  if (!defaultCtx) {
    defaultCtx = createMcpContext({ persistLedger: false });
  }
  return defaultCtx;
}

function makeRpcSuccess(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function makeRpcError(id, code, message, data) {
  const errObj = { code, message };
  if (data !== undefined) errObj.data = data;
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: errObj,
  };
}

function makeToolResult(payload, isError = false, extraMarkdown = '') {
  const content = [
    {
      type: 'text',
      text: JSON.stringify(payload, null, 2),
    },
  ];
  if (extraMarkdown) {
    content.push({
      type: 'text',
      text: extraMarkdown,
    });
  }
  return {
    content,
    structuredContent: payload,
    isError,
  };
}

function buildCompactReceiptView(receipt) {
  const compactProvenance = {};
  for (const [k, entry] of Object.entries(receipt?.provenance || {})) {
    compactProvenance[k] = {
      key: entry.key,
      label: entry.label,
      value: entry.value,
      formatted: entry.formatted,
      unit: entry.unit,
      jsonPointer: entry.jsonPointer,
      wireId: entry.wireId,
    };
  }
  const { wireEntries: _dupWire, ...rest } = receipt || {};
  return {
    ...rest,
    provenance: compactProvenance,
    compactMode: true,
  };
}

function sanitizePromptArg(value, fallback, maxLen = 64) {
  if (value === undefined || value === null) return fallback;
  const cleaned = String(value)
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/["`\\]/g, '')
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

function sanitizeAuditIdPromptArg(value, fallback = 'latest') {
  if (value === undefined || value === null) return fallback;
  const cleaned = String(value)
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function sanitizeNumericPromptArg(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(fallback);
  return String(Math.max(min, Math.min(max, Math.round(n))));
}

async function executeToolCall(name, rawArgs, ctx) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  if (name === 'audit_solana_token') {
    const mintOrQuery =
      args.mintOrQuery ?? args.mint ?? args.query ?? args.token ?? '';
    // Ignore untrusted auditId and never allow enforceBudget: false
    const audit = await runFullAudit(
      {
        mintOrQuery,
        orderSizeUsd: args.orderSizeUsd,
        maxSlippageBps: args.maxSlippageBps,
        mode: args.mode,
        fixtureId: args.fixtureId,
        offline: args.offline,
        ...(args.enforceBudget === true ? { enforceBudget: true } : {}),
      },
      ctx,
    );
    const brief = audit.agentDirective
      ? { agentDirective: audit.agentDirective, agentSummaryMarkdown: audit.agentSummaryMarkdown }
      : buildAgentBrief(audit);
    const isCompact = Boolean(args.compact);
    const receiptPayload = isCompact ? buildCompactReceiptView(audit.receipt) : audit.receipt;

    return makeToolResult(
      {
        agentDirective: brief.agentDirective,
        agentSummaryMarkdown: brief.agentSummaryMarkdown,
        auditId: audit.auditId,
        auditedAt: audit.auditedAt,
        mode: audit.mode,
        compact: isCompact,
        verdict: audit.receipt.verdict,
        riskScore: audit.receipt.riskScore,
        approvedOrderUsd: audit.receipt.approvedOrderUsd,
        estimatedLossPreventedUsd: audit.receipt.estimatedLossPreventedUsd,
        token: audit.receipt.token,
        heliusForensics: audit.receipt.heliusForensics ?? null,
        alpenglowTelemetry: audit.alpenglowTelemetry ?? audit.receipt.alpenglowTelemetry ?? null,
        vaultDiff: audit.vaultDiff ?? audit.receipt.vaultDiff ?? null,
        roundTripHoneypot: audit.roundTripHoneypot ?? audit.receipt.roundTripHoneypot ?? null,
        attestation: audit.receipt.attestation ?? null,
        executionEnvelope: audit.executionEnvelope ?? null,
        memo: audit.memo,
        grounding: audit.grounding,
        jupiterGuard: audit.jupiterGuard,
        receipt: receiptPayload,
        wireEntries: audit.wireEntries,
        ledgerSummary: audit.ledgerSummary,
      },
      false,
      brief.agentSummaryMarkdown,
    );
  }

  if (name === 'scan_trending_solana_pools') {
    const limit = Math.max(1, Math.min(25, Math.floor(safeNum(args.limit, 8))));
    const hasMaxRisk =
      args.maxRiskScore !== undefined &&
      args.maxRiskScore !== null &&
      Number.isFinite(Number(args.maxRiskScore));
    const maxRiskScore = hasMaxRisk
      ? Math.max(0, Math.min(100, Number(args.maxRiskScore)))
      : null;

    const trending = await fetchTrendingPools(
      {
        mode: args.mode,
        offline: args.offline,
        limit: 25,
      },
      ctx,
    );

    let pools = trending.pools;
    if (maxRiskScore !== null) {
      pools = pools.filter((p) => safeNum(p.previewRiskScore, 100) <= maxRiskScore);
    }
    pools = pools.slice(0, limit);

    return makeToolResult(
      {
        mode: trending.mode,
        fallbackUsed: trending.fallbackUsed,
        totalFetched: trending.pools.length,
        maxRiskScore,
        count: pools.length,
        pools,
        wireEntry: trending.wireEntry,
        fetchedAt: trending.fetchedAt,
      },
      false,
    );
  }

  if (name === 'search_solana_pools') {
    const q = String(args.query ?? args.q ?? '').trim();
    if (!q) {
      return makeToolResult({ ok: false, error: 'query (non-empty string) is required' }, true);
    }
    const res = await fetchSearchPools(
      {
        q,
        limit: args.limit ?? 6,
        mode: args.mode,
        offline: args.offline,
      },
      ctx,
    );
    return makeToolResult(res, false);
  }

  if (name === 'inspect_spl_contract') {
    const mintAddress = String(args.mintAddress ?? args.mint ?? '').trim();
    const fixtureId = args.fixtureId ? String(args.fixtureId).trim() : undefined;
    if (!mintAddress && !fixtureId) {
      return makeToolResult(
        {
          ok: false,
          error:
            'mintAddress (valid base58 Solana mint) or fixtureId is required. Resolve ticker symbols via search_solana_pools first.',
        },
        true,
      );
    }
    if (!fixtureId && !isSolanaAddress(mintAddress)) {
      return makeToolResult(
        {
          ok: false,
          code: 'INVALID_MINT_ADDRESS',
          error: `Invalid Solana mintAddress "${mintAddress.slice(0, 64)}": expected a 32-44 char base58 SPL mint address. Resolve tickers via search_solana_pools({ query: "${mintAddress.slice(0, 32)}" }) first, or pass a valid fixtureId.`,
        },
        true,
      );
    }
    if (!ctx.helius) {
      return makeToolResult({ ok: false, error: 'Helius RPC forensics client is not initialized' }, true);
    }
    const forensics = await ctx.helius.inspectMint(mintAddress || 'SpecimenMint1111111111111111111111111111111', {
      fixtureId,
      offline: Boolean(args.offline),
    });
    const honeypotFlags = [];
    if (forensics.freezeAuthorityActive) honeypotFlags.push('ACTIVE_FREEZE_AUTHORITY');
    if (forensics.mintAuthorityActive) honeypotFlags.push('ACTIVE_MINT_AUTHORITY');
    if (forensics.hasPermanentDelegate) honeypotFlags.push('TOKEN_2022_PERMANENT_DELEGATE');
    if (safeNum(forensics.transferFeeBps, 0) >= 100) honeypotFlags.push(`TRANSFER_FEE_${forensics.transferFeeBps}_BPS`);
    if (forensics.hasTransferHook) honeypotFlags.push('CUSTOM_TRANSFER_HOOK');

    return makeToolResult(
      {
        ok: Boolean(forensics.available),
        costUsdc: 0,
        honeypotFlags,
        contractClean: Boolean(forensics.available && honeypotFlags.length === 0),
        ...forensics,
      },
      !forensics.available,
    );
  }

  if (name === 'simulate_slippage_ladder') {
    let reserveUsd = safeNum(args.reserveUsd, 0);
    let auditRef = null;
    if (reserveUsd <= 0 && typeof args.auditId === 'string' && args.auditId.trim()) {
      const stored = ctx.ledger.getAudit(args.auditId.trim());
      reserveUsd = safeNum(stored?.receipt?.primaryPool?.reserveUsd, 0);
      auditRef = args.auditId.trim();
    }
    if (reserveUsd <= 0) {
      return makeToolResult(
        { ok: false, error: 'Positive reserveUsd (or valid stored auditId) is required' },
        true,
      );
    }
    const orderSizeUsd = Math.max(10, roundTo(safeNum(args.orderSizeUsd, 10000), 2));
    const maxSlippageBps = Math.max(10, Math.min(5000, Math.round(safeNum(args.maxSlippageBps, 150))));
    const rawSizes =
      Array.isArray(args.sizesUsd) && args.sizesUsd.length > 0
        ? args.sizesUsd.map((v) => Math.max(10, roundTo(safeNum(v, 100), 2))).slice(0, 15)
        : [100, 500, 1000, 2500, 5000, 10000, 25000, 50000];

    const maxSafeClipUsd = computeMaxSafeClipUsd(reserveUsd, maxSlippageBps);
    const singleOrderImpactBps = computeAmmSlippageBps(orderSizeUsd, reserveUsd);
    const recommendedChunkUsd = maxSafeClipUsd > 0 ? Math.min(orderSizeUsd, Math.floor(maxSafeClipUsd * 0.9)) : 0;
    const chunksNeeded =
      recommendedChunkUsd > 0 ? Math.max(1, Math.ceil(orderSizeUsd / recommendedChunkUsd)) : null;

    const ladder = rawSizes.map((usd) => {
      const impactBps = computeAmmSlippageBps(usd, reserveUsd);
      return {
        orderUsd: usd,
        impactBps,
        impactPct: roundTo(impactBps / 100, 2),
        withinLimit: impactBps <= maxSlippageBps,
      };
    });

    return makeToolResult(
      {
        ok: true,
        auditId: auditRef,
        reserveUsd,
        orderSizeUsd,
        maxSlippageBps,
        singleOrderImpactBps,
        singleOrderImpactPct: roundTo(singleOrderImpactBps / 100, 2),
        maxSafeClipUsd,
        needsTwapSplit: singleOrderImpactBps > maxSlippageBps,
        recommendedChunkUsd,
        chunksNeeded,
        ladder,
      },
      false,
    );
  }

  if (name === 'compare_solana_candidates') {
    const list = Array.isArray(args.candidates)
      ? args.candidates.map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 5)
      : [];
    if (list.length === 0) {
      return makeToolResult({ ok: false, error: 'candidates (array of 1-5 tokens/fixtures) is required' }, true);
    }

    const verdictRank = { ALLOW: 0, CAP_SIZE: 1, BLOCK: 2 };
    const results = [];
    for (const candidate of list) {
      const isFixture = FIXTURE_IDS.includes(candidate);
      try {
        const audit = await runFullAudit(
          {
            mintOrQuery: isFixture ? undefined : candidate,
            fixtureId: isFixture ? candidate : undefined,
            orderSizeUsd: args.orderSizeUsd ?? 2500,
            maxSlippageBps: args.maxSlippageBps ?? 150,
            mode: args.mode,
            offline: Boolean(args.offline || isFixture),
          },
          ctx,
        );
        results.push({
          candidate,
          auditId: audit.auditId,
          symbol: audit.receipt.token?.symbol,
          verdict: audit.receipt.verdict,
          riskScore: audit.receipt.riskScore,
          approvedOrderUsd: audit.receipt.approvedOrderUsd,
          maxSafeClipUsd: audit.receipt.maxSafeClipUsd,
          estimatedLossPreventedUsd: audit.receipt.estimatedLossPreventedUsd,
          heliusClean: audit.receipt.heliusForensics
            ? !audit.receipt.heliusForensics.freezeAuthorityActive &&
              !audit.receipt.heliusForensics.hasPermanentDelegate
            : null,
          ed25519KeyId: audit.receipt.attestation?.keyId ?? null,
          primaryReason: audit.receipt.reasons?.[0] ?? '',
        });
      } catch (err) {
        results.push({
          candidate,
          error: err instanceof Error ? err.message : String(err),
          verdict: 'ERROR',
          riskScore: 100,
          approvedOrderUsd: 0,
          maxSafeClipUsd: 0,
        });
      }
    }

    results.sort((a, b) => {
      const vr = (verdictRank[a.verdict] ?? 3) - (verdictRank[b.verdict] ?? 3);
      if (vr !== 0) return vr;
      if (a.riskScore !== b.riskScore) return a.riskScore - b.riskScore;
      return safeNum(b.maxSafeClipUsd, 0) - safeNum(a.maxSafeClipUsd, 0);
    });

    const winner = results.find((r) => r.verdict === 'ALLOW' || r.verdict === 'CAP_SIZE') || null;
    return makeToolResult(
      {
        ok: true,
        evaluatedCount: results.length,
        recommendedWinner: winner,
        rankedCandidates: results,
        budget: ctx.client.budgetGuard.getStatus(),
      },
      false,
    );
  }

  if (name === 'sweep_trending_alpha') {
    const maxAudits = Math.max(1, Math.min(5, Math.floor(safeNum(args.maxAudits, 3))));
    const trending = await fetchTrendingPools(
      {
        mode: args.mode,
        offline: args.offline,
        limit: 15,
      },
      ctx,
    );

    const hasCap =
      args.maxPreviewRiskScore !== undefined &&
      args.maxPreviewRiskScore !== null &&
      Number.isFinite(Number(args.maxPreviewRiskScore));
    const maxPreview = hasCap ? Math.max(0, Math.min(100, Number(args.maxPreviewRiskScore))) : null;

    let candidates = trending.pools;
    if (maxPreview !== null) {
      candidates = candidates.filter((p) => safeNum(p.previewRiskScore, 100) <= maxPreview);
    }
    const selected = candidates.slice(0, maxAudits);

    const safeToTrade = [];
    const capped = [];
    const rejectedTraps = [];

    for (const pool of selected) {
      try {
        const audit = await runFullAudit(
          {
            mintOrQuery: pool.mintAddress || pool.symbol || pool.name,
            fixtureId: pool.fixtureId || undefined,
            orderSizeUsd: args.orderSizeUsd ?? 2500,
            maxSlippageBps: args.maxSlippageBps ?? 150,
            mode: args.mode,
            offline: Boolean(args.offline || pool.fixtureId),
          },
          ctx,
        );
        const item = {
          auditId: audit.auditId,
          symbol: audit.receipt.token?.symbol,
          pool: audit.receipt.primaryPool?.name,
          verdict: audit.receipt.verdict,
          riskScore: audit.receipt.riskScore,
          approvedOrderUsd: audit.receipt.approvedOrderUsd,
          maxSafeClipUsd: audit.receipt.maxSafeClipUsd,
          estimatedLossPreventedUsd: audit.receipt.estimatedLossPreventedUsd,
          ed25519KeyId: audit.receipt.attestation?.keyId ?? null,
          reason: audit.receipt.reasons?.[0] ?? '',
        };
        if (audit.receipt.verdict === 'ALLOW') safeToTrade.push(item);
        else if (audit.receipt.verdict === 'CAP_SIZE') capped.push(item);
        else rejectedTraps.push(item);
      } catch (err) {
        rejectedTraps.push({
          symbol: pool.symbol || pool.name,
          verdict: 'ERROR',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return makeToolResult(
      {
        ok: true,
        scannedPools: trending.pools.length,
        auditedCount: selected.length,
        SAFE_TO_TRADE: safeToTrade,
        CAPPED: capped,
        REJECTED_TRAPS: rejectedTraps,
        budget: ctx.client.budgetGuard.getStatus(),
        ledgerSummary: ctx.ledger.getSummary(),
      },
      false,
    );
  }

  if (name === 'get_alpenglow_telemetry') {
    if (!ctx.helius) {
      return makeToolResult({ ok: false, error: 'Helius RPC client not initialized' }, true);
    }
    const telemetry = await ctx.helius.fetchAlpenglowTelemetry({ offline: Boolean(args.offline) });
    return makeToolResult({ ok: true, ...telemetry }, false);
  }

  if (name === 'build_verified_swap_envelope') {
    const reqId = typeof args.auditId === 'string' && args.auditId.trim() ? args.auditId.trim() : 'latest';
    const stored =
      reqId === 'latest'
        ? (() => {
            const latest = ctx.ledger.getFullLedger().recentAudits?.[0];
            return latest ? ctx.ledger.getAudit(latest.auditId) : null;
          })()
        : ctx.ledger.getAudit(reqId);

    if (!stored?.receipt) {
      return makeToolResult({ ok: false, error: `No stored audit found for auditId "${reqId}"` }, true);
    }

    const isOfflineReceipt = Boolean(ctx.client.config.offline || args.offline || stored.mode === 'fixture');
    const curTelemetry = ctx.helius
      ? await ctx.helius
          .fetchAlpenglowTelemetry({ offline: isOfflineReceipt })
          .catch(() => null)
      : null;
    const freshness = checkPassportFreshness(stored.receipt, curTelemetry?.finalizedSlot ?? null);
    const envelope = buildSolanaEd25519SwapEnvelope(
      stored.receipt,
      stored.jupiterGuard,
      ctx.attestationKeypair,
      { freshness },
    );

    let simulation = null;
    if (args.simulateOnMainnet && envelope.ok && ctx.helius) {
      const wantTamper = Boolean(args.tamperPrecompileSig);
      const compiled = compileSolanaEnvelopeTransaction(envelope, ctx.attestationKeypair, {
        recentBlockhash: curTelemetry?.finalizedBlockhash || envelope.finalizedBlockhash,
        feePayer: typeof args.feePayer === 'string' ? args.feePayer : undefined,
        tamperPrecompileSig: wantTamper,
      });
      if (compiled.ok) {
        simulation = await ctx.helius.simulateSolanaTransaction(compiled.transactionBase64, {
          offline: Boolean(ctx.client.config.offline || args.offline),
          tamperedPrecompileSig: wantTamper,
        });
      }
    }

    return makeToolResult(
      {
        ok: true,
        auditId: stored.auditId || stored.receipt.auditId,
        freshness,
        envelope,
        ...(simulation ? { simulation } : {}),
      },
      false,
    );
  }

  if (name === 'inspect_rwa_and_perp_oracle') {
    if (!ctx.rwaPerp) {
      return makeToolResult({ ok: false, error: 'RWA/Perp oracle client not initialized' }, true);
    }
    const offline = Boolean(args.offline || ctx.client.config.offline);
    const symbol = typeof args.symbol === 'string' ? args.symbol.trim() : '';
    if (symbol) {
      const lookup = await ctx.rwaPerp.lookupAsset({
        symbol,
        spotPriceUsd: safeNum(args.spotPriceUsd, 0),
        offline,
      });
      return makeToolResult({ ok: true, ...lookup }, false);
    }
    const board = await ctx.rwaPerp.fetchRwaAndPerpBoard({
      assetType: args.assetType === 'all' ? 'all' : 'stock',
      limit: safeNum(args.limit, 12),
      offline,
    });
    return makeToolResult(board, false);
  }

  if (name === 'analyze_perp_and_rwa_microstructure') {
    if (!ctx.rwaPerp) {
      return makeToolResult({ ok: false, error: 'RWA/Perp oracle client not initialized' }, true);
    }
    const symbol = typeof args.symbol === 'string' ? args.symbol.trim() : '';
    if (!symbol) {
      return makeToolResult({ ok: false, error: 'symbol (non-empty string) is required' }, true);
    }
    const clipUsd = safeNum(args.orderSizeUsd, 10_000);
    const orderSizesUsd =
      clipUsd >= 100 ? [...new Set([clipUsd, 10_000, 50_000, 250_000, 1_000_000])].sort((a, b) => a - b) : undefined;
    const deep = await ctx.rwaPerp.getDeepAssetIntelligence({
      symbol,
      spotPriceUsd: safeNum(args.spotPriceUsd, 0),
      fundingLookbackHours: safeNum(args.fundingLookbackHours, 168),
      orderSizesUsd,
      offline: Boolean(args.offline || ctx.client.config.offline),
    });
    return makeToolResult(deep, false);
  }

  if (name === 'scan_perp_funding_and_rwa_alpha') {
    if (!ctx.rwaPerp) {
      return makeToolResult({ ok: false, error: 'RWA/Perp oracle client not initialized' }, true);
    }
    const scan = await ctx.rwaPerp.scanFundingAndBasisSignals({
      limit: safeNum(args.limit, 10),
      minOiUsd: safeNum(args.minOiUsd, 250_000),
      offline: Boolean(args.offline || ctx.client.config.offline),
    });
    return makeToolResult(scan, false);
  }

  if (name === 'verify_memo_grounding') {
    const memoText = args.memoText;
    if (typeof memoText !== 'string' || !memoText.trim()) {
      return makeToolResult(
        {
          ok: false,
          error: 'memoText (non-empty string) is required',
        },
        true,
      );
    }

    let receipt = null;
    const rawReceipt = args.receiptJson ?? args.receipt ?? null;
    if (typeof rawReceipt === 'string' && rawReceipt.trim()) {
      try {
        const parsed = JSON.parse(rawReceipt);
        receipt = parsed?.receipt && parsed.receipt.provenance ? parsed.receipt : parsed;
      } catch (err) {
        return makeToolResult(
          {
            ok: false,
            error: `Invalid receiptJson: ${err instanceof Error ? err.message : String(err)}`,
          },
          true,
        );
      }
    } else if (rawReceipt && typeof rawReceipt === 'object') {
      receipt = rawReceipt.receipt && rawReceipt.receipt.provenance ? rawReceipt.receipt : rawReceipt;
    } else if (typeof args.auditId === 'string' && args.auditId.trim()) {
      const stored = ctx.ledger.getAudit(args.auditId.trim());
      receipt = stored?.receipt || stored || null;
    }

    if (!receipt || typeof receipt !== 'object') {
      return makeToolResult(
        {
          ok: false,
          error: 'Valid receiptJson (or stored auditId) is required to verify memo grounding',
        },
        true,
      );
    }

    const report = verifyMemoGrounding(memoText, receipt);
    return makeToolResult(
      {
        ok: true,
        auditId: receipt.auditId ?? args.auditId ?? null,
        ...report,
      },
      false,
    );
  }

  if (name === 'verify_signed_receipt') {
    let receipt = null;
    const rawReceipt = args.receiptJson ?? args.receipt ?? null;
    if (typeof rawReceipt === 'string' && rawReceipt.trim()) {
      try {
        const parsed = JSON.parse(rawReceipt);
        receipt = parsed?.receipt && parsed.receipt.attestation ? parsed.receipt : parsed;
      } catch (err) {
        return makeToolResult(
          {
            ok: false,
            error: `Invalid receiptJson: ${err instanceof Error ? err.message : String(err)}`,
          },
          true,
        );
      }
    } else if (rawReceipt && typeof rawReceipt === 'object') {
      receipt = rawReceipt.receipt && rawReceipt.receipt.attestation ? rawReceipt.receipt : rawReceipt;
    } else if (typeof args.auditId === 'string' && args.auditId.trim()) {
      const stored = ctx.ledger.getAudit(args.auditId.trim());
      receipt = stored?.receipt || stored || null;
    }

    if (!receipt || typeof receipt !== 'object') {
      return makeToolResult(
        {
          ok: false,
          error: 'Valid receiptJson (or stored auditId) is required to verify Ed25519 receipt signature',
        },
        true,
      );
    }

    const verification = verifyAuditReceipt(receipt, {
      trustedPublicKeySpkiB64: ctx.attestationKeypair?.publicKeySpkiB64,
      trustedKeyId: ctx.attestationKeypair?.keyId,
    });
    return makeToolResult(
      {
        ok: true,
        auditId: receipt.auditId ?? args.auditId ?? null,
        ...verification,
      },
      false,
    );
  }

  if (name === 'get_x402_spend_ledger') {
    return makeToolResult(
      {
        ok: true,
        ...ctx.ledger.getFullLedger(),
        budget: ctx.client.budgetGuard.getStatus(),
      },
      false,
    );
  }

  return null;
}

/**
 * Handle a single MCP JSON-RPC 2.0 message (object or JSON string) in-process.
 * Returns a JSON-RPC response object, or `null` for notifications (no `id`).
 *
 * @param {string|object} rawMessage
 * @param {ReturnType<typeof createMcpContext>} [ctx]
 * @returns {Promise<object|null>}
 */
export async function handleMcpMessage(rawMessage, ctx) {
  const activeCtx = ensureContext(ctx);

  let msg = rawMessage;
  if (typeof rawMessage === 'string') {
    const trimmed = rawMessage.trim();
    if (!trimmed) return null;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return makeRpcError(null, -32700, 'Parse error: invalid JSON');
    }
  }

  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return makeRpcError(null, -32600, 'Invalid Request: expected JSON-RPC object');
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const id = hasId ? msg.id : null;
  const method = msg.method;

  if (msg.jsonrpc !== '2.0' || typeof method !== 'string') {
    if (!hasId) return null;
    return makeRpcError(id, -32600, 'Invalid Request: jsonrpc "2.0" and method string required');
  }

  // Notifications carry no `id` and MUST NOT receive a response.
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }
  if (!hasId) {
    return null;
  }

  if (method === 'initialize') {
    const requestedVersion =
      typeof msg.params?.protocolVersion === 'string' && msg.params.protocolVersion.trim()
        ? msg.params.protocolVersion.trim()
        : MCP_PROTOCOL_VERSION;
    return makeRpcSuccess(id, {
      protocolVersion: requestedVersion,
      capabilities: {
        tools: {
          listChanged: false,
        },
        resources: {
          subscribe: false,
          listChanged: false,
        },
        prompts: {
          listChanged: false,
        },
      },
      serverInfo: MCP_SERVER_INFO,
    });
  }

  if (method === 'ping') {
    return makeRpcSuccess(id, {});
  }

  if (method === 'prompts/list') {
    return makeRpcSuccess(id, {
      prompts: MCP_PROMPTS,
    });
  }

  if (method === 'prompts/get') {
    const promptName = typeof msg.params?.name === 'string' ? msg.params.name.trim() : '';
    const promptArgs = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
    if (promptName === 'pre_trade_due_diligence') {
      const target = sanitizePromptArg(promptArgs.mintOrQuery, 'JUP', 64);
      const size = sanitizeNumericPromptArg(promptArgs.orderSizeUsd, 5000, 10, 10_000_000);
      const slip = sanitizeNumericPromptArg(promptArgs.maxSlippageBps, 150, 10, 5000);
      const step1 = isSolanaAddress(target)
        ? `1. Call inspect_spl_contract({ mintAddress: "${target}" }) first for a free ($0 x402) Helius SPL/Token-2022 honeypot check.`
        : `1. Resolve the ticker "${target}" to a base58 Solana mintAddress by calling search_solana_pools({ query: "${target}" }), then call inspect_spl_contract({ mintAddress }) for a free ($0 x402) Helius SPL/Token-2022 honeypot check.`;
      return makeRpcSuccess(id, {
        description: 'Institutional 4-step Zoll Solana pre-trade clearance workflow.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Run full Zoll 10-check pre-trade due diligence on ${target} for a $${size} USD trade (max slippage ${slip} bps):\n${step1}\n2. Call audit_solana_token({ mintOrQuery: "${target}", orderSizeUsd: ${size}, maxSlippageBps: ${slip} }).\n3. Call verify_signed_receipt on the returned certificate to confirm Ed25519 integrity against Zoll's trusted key.\n4. Before replying, validate every numeric figure in your summary with verify_memo_grounding and follow agentDirective.recommendedAction strictly.`,
            },
          },
        ],
      });
    }
    if (promptName === 'sweep_solana_trending_safely') {
      const size = sanitizeNumericPromptArg(promptArgs.orderSizeUsd, 2500, 10, 10_000_000);
      const maxAudits = sanitizeNumericPromptArg(promptArgs.maxAudits, 3, 1, 5);
      return makeRpcSuccess(id, {
        description: 'Autonomous trending Solana pool sweep within BudgetGuard.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Call sweep_trending_alpha({ maxAudits: ${maxAudits}, orderSizeUsd: ${size}, maxSlippageBps: 150 }) to screen live trending Solana pools with CoinGecko x402 + Helius RPC. Present SAFE_TO_TRADE, CAPPED, and REJECTED_TRAPS along with ROI spend from get_x402_spend_ledger.`,
            },
          },
        ],
      });
    }
    if (promptName === 'verify_and_execute_handoff') {
      const auditId = sanitizeAuditIdPromptArg(promptArgs.auditId, 'latest');
      return makeRpcSuccess(id, {
        description: 'Wallet-signer agent cryptographic handoff verification.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Before signing any Jupiter swap for audit ${auditId}:\n1. Call verify_signed_receipt({ auditId: "${auditId}" }) and abort unless valid === true and trustedKeyMatch === true.\n2. Call build_verified_swap_envelope({ auditId: "${auditId}" }) and abort unless freshness.fresh === true and envelope.allowed === true (reject SWAP_REFUSED_EXPIRED_PASSPORT or SWAP_REFUSED_HARD_BLOCK).\n3. Confirm agentDirective.canExecuteSwap === true, bundle ix[0] (Ed25519SigVerify) + ix[1] (Memo) + ix[2] (Guarded Jupiter Swap), and cap swap input strictly to approvedOrderUsd and dynamicSlippageBps.\n4. Confirm zero ungrounded claims via verify_memo_grounding.`,
            },
          },
        ],
      });
    }
    return makeRpcError(id, -32602, `Unknown prompt: ${promptName}`);
  }

  if (method === 'resources/list') {
    return makeRpcSuccess(id, {
      resources: MCP_RESOURCES,
    });
  }

  if (method === 'resources/read') {
    const uri = typeof msg.params?.uri === 'string' ? msg.params.uri.trim() : '';
    if (uri === 'zoll://ledger/summary' || uri === 'alpha-guard://ledger/summary') {
      const data = {
        ...activeCtx.ledger.getSummary(),
        budget: activeCtx.client.budgetGuard.getStatus(),
      };
      return makeRpcSuccess(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
      });
    }
    if (uri === 'zoll://trending/solana' || uri === 'alpha-guard://trending/solana') {
      const trending = await fetchTrendingPools({ limit: 12 }, activeCtx);
      return makeRpcSuccess(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(trending, null, 2) }],
      });
    }
    if (uri === 'zoll://audit/latest' || uri === 'alpha-guard://audit/latest') {
      const latest = activeCtx.ledger.getFullLedger().recentAudits?.[0];
      const stored = latest ? activeCtx.ledger.getAudit(latest.auditId) : null;
      const data = stored
        ? {
            auditId: stored.auditId || stored.receipt?.auditId || stored.summary?.auditId || latest.auditId,
            ...stored,
          }
        : { ok: false, message: 'No audits recorded yet in this session.' };
      return makeRpcSuccess(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
      });
    }
    if (uri === 'zoll://alpenglow/telemetry') {
      const telemetry = activeCtx.helius
        ? await activeCtx.helius.fetchAlpenglowTelemetry({ offline: activeCtx.client.config.offline })
        : { available: false };
      return makeRpcSuccess(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(telemetry, null, 2) }],
      });
    }
    if (uri === 'zoll://policy/thresholds') {
      const policy = {
        schema: CLEARING_CERT_SCHEMA,
        checksCount: 10,
        verdictThresholds: {
          ALLOW: 'riskScore < 35 AND orderSlippageBps <= maxSlippageBps AND zero hard vetoes',
          CAP_SIZE: '35 <= riskScore < 70 OR orderSlippageBps > maxSlippageBps (caps input to maxSafeClipUsd)',
          BLOCK: 'riskScore >= 70 OR any hard safety veto triggered OR approvedOrderUsd < $25',
        },
        hardVetoRules: [
          'Primary pool reserve < $5,000',
          'CoinGecko community suspicion reports >= 10',
          'Thin pool (< $20,000) + extreme bot churn (>= 8x)',
          'Blow-off reversal on thin liquidity (< $30,000)',
          'Helius RPC: Token-2022 Permanent Delegate on pool < $1,000,000',
          'Helius RPC: Active SPL Freeze Authority on thin (< $500,000) or high-churn (>= 8x) pool',
          'Alpenglow Vault Sync: Ghost liquidity pull (> 30% on-chain finalized vault drain vs CoinGecko indexed reserve)',
          'Round-Trip Honeypot Proof: No reverse Sell route back to USDC or >= 45% Buy->Sell round-trip friction loss',
          'RWA / Tokenized Stock Oracle Depeg: >= 10% Solana spot divergence from CoinGecko RWA or Hyperliquid HIP-3 oracle',
        ],
        checkWeights: {
          liquidity_fdv: 0.24,
          slippage_curve: 0.20,
          wash_churn: 0.22,
          momentum_trap: 0.12,
          pool_divergence: 0.10,
          community_security: 0.12,
          helius_spl_authority: 0.16,
          helius_holder_concentration: 0.12,
          alpenglow_vault_sync: 0.10,
          roundtrip_honeypot: 0.14,
          rwa_perp_oracle: 0.10,
        },
        weightNormalizationNote:
          'Raw check weights (sum = 1.62 across all 11 checks) are dynamically normalized by totalWeight = sum(active check weights) so composite riskScore stays strictly within [0, 100] whether 6, 8, 10, or 11 checks run.',
        ammSlippageFormula: 'impactBps = min(10000, (orderUsd / (reserveUsd / 2 + orderUsd)) * 10000)',
      };
      return makeRpcSuccess(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(policy, null, 2) }],
      });
    }
    if (uri === 'zoll://attestation/pubkey') {
      const kp = activeCtx.attestationKeypair;
      const keyDoc = kp
        ? {
            schema: CLEARING_CERT_SCHEMA,
            algorithm: 'Ed25519',
            keyId: kp.keyId,
            publicKeySpkiB64: kp.publicKeySpkiB64,
            publicKeyPem: kp.publicKeyPem,
          }
        : { ok: false, message: 'No Ed25519 keypair initialized' };
      return makeRpcSuccess(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(keyDoc, null, 2) }],
      });
    }
    if (uri === 'zoll://system/health') {
      const clientStatus = activeCtx.client.getStatus();
      const heliusStatus = activeCtx.helius ? activeCtx.helius.getStatus() : { configured: false };
      const health = {
        service: 'zoll',
        coinGeckoMode: clientStatus.effectiveMode,
        coinGeckoTier: clientStatus.coinGeckoTier,
        heliusConfigured: heliusStatus.configured,
        attestationKeyId: activeCtx.attestationKeypair?.keyId ?? null,
        budget: clientStatus.budget,
        toolsCount: MCP_TOOLS.length,
        resourcesCount: MCP_RESOURCES.length,
        promptsCount: MCP_PROMPTS.length,
      };
      return makeRpcSuccess(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(health, null, 2) }],
      });
    }
    if (uri === 'zoll://rwa-perp/board') {
      const board = activeCtx.rwaPerp
        ? await activeCtx.rwaPerp.fetchRwaAndPerpBoard({
            assetType: 'stock',
            limit: 15,
            offline: Boolean(activeCtx.client.config.offline),
          })
        : { ok: false, error: 'RWA/Perp client unavailable' };
      return makeRpcSuccess(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(board, null, 2) }],
      });
    }
    if (uri === 'zoll://hyperliquid/funding-scanner') {
      const scan = activeCtx.rwaPerp
        ? await activeCtx.rwaPerp.scanFundingAndBasisSignals({
            limit: 12,
            offline: Boolean(activeCtx.client.config.offline),
          })
        : { ok: false, error: 'RWA/Perp client unavailable' };
      return makeRpcSuccess(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(scan, null, 2) }],
      });
    }
    return makeRpcError(id, -32602, `Unknown resource URI: ${uri}`);
  }

  if (method === 'tools/list') {
    return makeRpcSuccess(id, {
      tools: MCP_TOOLS,
    });
  }

  if (method === 'tools/call') {
    const toolName = msg.params?.name;
    const toolArgs = msg.params?.arguments ?? {};
    if (typeof toolName !== 'string' || !toolName.trim()) {
      return makeRpcError(id, -32602, 'Invalid params: tool "name" is required');
    }

    const known = MCP_TOOLS.some((t) => t.name === toolName);
    if (!known) {
      return makeRpcError(id, -32602, `Unknown tool: ${toolName}`);
    }

    try {
      const result = await executeToolCall(toolName, toolArgs, activeCtx);
      return makeRpcSuccess(id, result);
    } catch (err) {
      return makeRpcSuccess(
        id,
        makeToolResult(
          {
            ok: false,
            code: err?.code || 'TOOL_EXECUTION_ERROR',
            error: err instanceof Error ? err.message : String(err),
          },
          true,
        ),
      );
    }
  }

  return makeRpcError(id, -32601, `Method not found: ${method}`);
}

/**
 * Start the MCP JSON-RPC 2.0 server over stdio (newline-delimited JSON frames).
 * Never prints diagnostic logs to stdout; stdout is strictly reserved for JSON-RPC.
 *
 * @param {object} [options]
 */
export function startStdioMcpServer(options = {}) {
  const ctx = options.appContext ?? createMcpContext(options);
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;

  const rl = readline.createInterface({
    input,
    crlfDelay: Infinity,
  });

  // Serialize message handling so responses never interleave out of order
  let queue = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    queue = queue
      .then(async () => {
        const response = await handleMcpMessage(trimmed, ctx);
        if (response !== null) {
          output.write(`${JSON.stringify(response)}\n`);
        }
      })
      .catch((err) => {
        const fallback = makeRpcError(
          null,
          -32603,
          `Internal error: ${err instanceof Error ? err.message : String(err)}`,
        );
        output.write(`${JSON.stringify(fallback)}\n`);
      });
  });

  return {
    ctx,
    close: () => rl.close(),
  };
}

// Direct CLI execution: `node src/mcpServer.mjs`
const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  startStdioMcpServer();
}
