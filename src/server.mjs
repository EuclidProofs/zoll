/**
 * x402 Alpha Guard — Zero-Dependency Node 24 HTTP Server & Shared Audit Pipeline.
 *
 * Serves the Mission Control dashboard (`public/`) and REST JSON API:
 * - GET  /api/health
 * - GET  /api/trending?mode=...&limit=...
 * - GET  /api/search?q=...&mode=...&limit=...
 * - POST /api/audit
 * - POST /api/verify-memo
 * - GET  /api/ledger
 * - GET  /api/audit/:id
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BudgetExceededError,
  UpstreamDataError,
  X402_MODES,
  X402ProtocolError,
  normalizePoolSummary,
  roundTo,
  safeNum,
} from './types.mjs';
import { FIXTURE_IDS } from './fixtures.mjs';
import { CoinGeckoX402Client } from './x402Client.mjs';
import { HeliusForensicsClient } from './heliusClient.mjs';
import { RwaPerpOracleClient } from './rwaPerpClient.mjs';
import {
  buildSolanaEd25519SwapEnvelope,
  checkPassportFreshness,
  compileSolanaEnvelopeTransaction,
  loadOrCreateAttestationKeypair,
  signAuditReceipt,
  verifyAuditReceipt,
} from './attestation.mjs';
import { runDeterministicAudit } from './riskEngine.mjs';
import { generateGroundedMemo, verifyMemoGrounding } from './groundingVerifier.mjs';
import {
  evaluateJupiterGuard,
  fetchJupiterSlippageCurve,
  probeRoundTripHoneypot,
} from './jupiterGuard.mjs';
import { SpendLedger } from './ledger.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const MAX_MCP_BATCH_SIZE = 20;
const LOCALHOST_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safeDecodePathParam(raw) {
  try {
    return { ok: true, value: decodeURIComponent(raw).trim() };
  } catch {
    return { ok: false, value: '' };
  }
}

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

/**
 * Compute a lightweight deterministic pre-audit risk preview (0-100) from a
 * normalized trending/search pool summary so callers (UI & MCP scanner) can
 * prioritize or filter pools before spending x402 calls on full 3-call audits.
 *
 * @param {object} pool
 */
export function estimatePoolPreviewRisk(pool) {
  let score = 0;
  const reserve = safeNum(pool?.reserveUsd, 0);
  const fdv = safeNum(pool?.fdvUsd, 0);
  const vol24 = safeNum(pool?.volume24hUsd, 0);
  const churn = safeNum(pool?.botChurnRatioH24, 0);
  const sus = safeNum(pool?.communitySusReport, 0);
  const negSent = safeNum(pool?.sentimentNegativePct, 50);
  const ch24 = safeNum(pool?.priceChangeH24Pct, 0);
  const ch1 = safeNum(pool?.priceChangeH1Pct, 0);

  if (reserve < 5_000) score += 45;
  else if (reserve < 25_000) score += 30;
  else if (reserve < 100_000) score += 16;
  else if (reserve < 500_000) score += 6;

  const liqToFdv = fdv > 0 ? reserve / fdv : 0;
  if (fdv > 0 && liqToFdv < 0.005) score += 15;
  else if (fdv > 0 && liqToFdv < 0.02) score += 8;

  const volToReserve = reserve > 0 ? vol24 / reserve : 0;
  if (churn >= 8) score += 26;
  else if (churn >= 4) score += 14;
  else if (churn >= 2.5) score += 6;

  if (volToReserve >= 25) score += 12;
  else if (volToReserve >= 10) score += 6;

  if (sus >= 10) score += 30;
  else if (sus >= 3) score += 18;
  else if (sus >= 1) score += 10;

  if (negSent >= 70) score += 12;
  else if (negSent >= 50) score += 6;

  if (ch24 >= 80 && ch1 <= -8) score += 14;
  if (pool?.poolCreatedAt) {
    const ageHours = (Date.now() - Date.parse(pool.poolCreatedAt)) / 3_600_000;
    if (Number.isFinite(ageHours) && ageHours >= 0 && ageHours < 24) {
      score += 12;
    }
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const band = clamped >= 70 ? 'HIGH' : clamped >= 35 ? 'ELEVATED' : 'LOW';
  return { previewRiskScore: clamped, previewRiskBand: band };
}

/**
 * Normalize a CoinGecko/GeckoTerminal JSON:API pools response into an array
 * of UI-ready pool summary cards with pre-audit risk hints.
 * When `query` is provided, boosts exact case-insensitive base symbol / mint
 * matches ahead of substring matches (e.g. `JUP` ahead of `JupUSD`).
 *
 * @param {any} payload
 * @param {number} [limit=20]
 * @param {string} [query='']
 */
export function normalizePoolsResponse(payload, limit = 20, query = '') {
  const includedTokens = new Map();
  const included = Array.isArray(payload?.included) ? payload.included : [];
  for (const item of included) {
    if (item?.type === 'token' && item?.id) {
      includedTokens.set(item.id, item);
    }
  }

  const rawPools = Array.isArray(payload?.data) ? payload.data : [];
  const cap = Math.max(1, Math.min(50, Math.floor(safeNum(limit, 20))));
  const normalized = rawPools.map((poolItem, idx) => {
    const summary = normalizePoolSummary(poolItem, includedTokens);
    const preview = estimatePoolPreviewRisk(summary);
    return {
      pool: {
        ...summary,
        ...preview,
      },
      idx,
    };
  });

  const qNorm = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (qNorm) {
    const rankOf = (pool) => {
      const sym = String(pool.symbol || '').trim().toLowerCase();
      const mint = String(pool.mintAddress || '').trim().toLowerCase();
      const nameBase = String(pool.name || '').split('/')[0].trim().toLowerCase();
      if (sym === qNorm || nameBase === qNorm || (mint && mint === qNorm)) return 0;
      if (sym.startsWith(qNorm) || nameBase.startsWith(qNorm)) return 1;
      return 2;
    };
    normalized.sort((a, b) => {
      const ra = rankOf(a.pool);
      const rb = rankOf(b.pool);
      if (ra !== rb) return ra - rb;
      return a.idx - b.idx;
    });
  }

  return normalized.slice(0, cap).map((entry) => entry.pool);
}

/**
 * Create a shared application context holding the x402 client and ROI SpendLedger.
 *
 * @param {object} [options]
 * @param {CoinGeckoX402Client} [options.client]
 * @param {SpendLedger} [options.ledger]
 * @param {object} [options.clientOptions]
 * @param {object} [options.ledgerOptions]
 * @param {boolean} [options.offline]
 * @param {string} [options.mode]
 * @param {boolean} [options.persistLedger]
 * @param {string|null} [options.ledgerPath]
 * @param {string} [options.publicDir]
 */
export function createAppContext(options = {}) {
  const client =
    options.client ??
    new CoinGeckoX402Client({
      ...(options.clientOptions || {}),
      ...(options.offline !== undefined ? { offline: options.offline } : {}),
      ...(options.mode !== undefined ? { mode: options.mode } : {}),
    });

  const helius =
    options.helius ??
    new HeliusForensicsClient({
      ...(options.heliusOptions || {}),
      ...(options.offline !== undefined ? { offline: options.offline } : {}),
    });

  const rwaPerp =
    options.rwaPerp ??
    new RwaPerpOracleClient({
      cgApiKey: client.config.apiKey,
      cgKeyType: client.config.apiTier,
      ...(options.rwaPerpOptions || {}),
    });

  const ledger =
    options.ledger ??
    new SpendLedger({
      persist: options.persistLedger !== undefined ? options.persistLedger : true,
      filePath: options.ledgerPath !== undefined ? options.ledgerPath : undefined,
      ...(options.ledgerOptions || {}),
    });

  const attestationKeypair =
    options.attestationKeypair ??
    loadOrCreateAttestationKeypair({
      persist: options.persistLedger !== undefined ? options.persistLedger : true,
      keyPath: options.attestationKeyPath,
    });

  return {
    client,
    helius,
    rwaPerp,
    ledger,
    attestationKeypair,
    publicDir: path.resolve(options.publicDir || DEFAULT_PUBLIC_DIR),
  };
}

/**
 * Build an agent-optimized structured directive and concise Markdown clearing brief
 * so autonomous Solana trading agents (via MCP or HTTP) receive unambiguous
 * machine-actionable execution instructions alongside full SHA-256/Ed25519 proofs.
 *
 * @param {object} audit
 */
export function buildAgentBrief(audit) {
  const receipt = audit?.receipt ?? {};
  const jg = audit?.jupiterGuard ?? {};
  const grounding = audit?.grounding ?? {};
  const att = receipt.attestation ?? null;
  const helius = receipt.heliusForensics ?? null;
  const verdict = String(receipt.verdict || 'BLOCK').toUpperCase();

  const sourcesVerified = ['coingecko_x402'];
  if (helius?.available) sourcesVerified.push(helius.source || 'helius_mainnet_rpc');
  if (jg?.quote?.source) sourcesVerified.push(jg.quote.source);

  const recommendedAction =
    verdict === 'ALLOW'
      ? 'EXECUTE_APPROVED_SWAP'
      : verdict === 'CAP_SIZE'
        ? 'EXECUTE_CAPPED_SWAP'
        : 'ABORT_HARD_BLOCK';

  const agentDirective = {
    verdict,
    canExecuteSwap: Boolean(jg.allowed),
    recommendedAction,
    requestedOrderUsd: receipt.orderSizeUsd ?? audit.orderSizeUsd ?? 0,
    approvedOrderUsd: receipt.approvedOrderUsd ?? 0,
    maxSafeClipUsd: receipt.maxSafeClipUsd ?? 0,
    dynamicSlippageBps: jg.allowed ? (jg.dynamicSlippageBps ?? receipt.maxSlippageBps ?? null) : null,
    estimatedLossPreventedUsd: receipt.estimatedLossPreventedUsd ?? 0,
    riskScore: receipt.riskScore ?? 100,
    riskBand: receipt.riskBand ?? 'CRITICAL',
    reasons: Array.isArray(receipt.reasons) ? receipt.reasons : [],
    sourcesVerified,
    ed25519Sealed: Boolean(att?.signatureB64),
    ed25519KeyId: att?.keyId ?? null,
    receiptSha256: att?.receiptSha256 ?? null,
    finalizedSlot: att?.finalizedSlot ?? receipt.alpenglowTelemetry?.finalizedSlot ?? null,
    validUntilSlot: att?.validUntilSlot ?? null,
    ttlSlots: att?.ttlSlots ?? null,
    groundingPassed: Boolean(grounding.passed),
    groundingScorePct: grounding.scorePct ?? 100,
    groundingRule:
      'Every numeric figure you report MUST match receipt.provenance and cite [metric_key]; verify user-facing text with verify_memo_grounding and verify certificates with verify_signed_receipt.',
  };

  const tokenLabel = `${receipt.token?.symbol || 'TOKEN'} (${receipt.primaryPool?.name || 'Solana Pool'})`;
  const checkRows = (receipt.checks || [])
    .map((c) => `| ${c.name} | ${c.status} | ${c.score}/100 | ${c.summary} |`)
    .join('\n');

  const heliusLine = helius?.available
    ? `- **Helius Mainnet SPL Forensics (${helius.program}):** Mint Auth \`${helius.mintAuthorityActive ? 'ACTIVE' : 'REVOKED'}\` · Freeze Auth \`${helius.freezeAuthorityActive ? 'ACTIVE' : 'REVOKED'}\` · Perm Delegate \`${helius.hasPermanentDelegate ? 'ENABLED' : 'NONE'}\` · Transfer Fee \`${helius.transferFeeBps} bps\` · Top-1 \`${helius.top1HolderPct}%\` · Top-10 \`${helius.top10HolderPct}%\``
    : '- **Helius Mainnet SPL Forensics:** Unavailable / offline';

  const jupLine = jg.allowed
    ? `- **Jupiter Guard:** \`${jg.action}\` · Approved Input \`$${jg.approvedOrderUsd}\` USDC · Dynamic Slippage \`${jg.dynamicSlippageBps} bps\` · Route \`${(jg.quote?.routeLabels || [jg.quote?.source || 'Jupiter']).join(' -> ')}\``
    : `- **Jupiter Guard:** \`HARD_REFUSAL\` · Blocked \`$${jg.blockedOrderUsd}\` · Est. Loss Prevented \`$${jg.estimatedLossPreventedUsd}\``;

  const sealLine = att
    ? `- **Ed25519 Clearing Seal:** \`keyId=${att.keyId}\` · \`receiptSha256=${att.receiptSha256.slice(0, 16)}...\` · \`provenanceDigest=${att.provenanceDigest.slice(0, 16)}...\``
    : '- **Ed25519 Clearing Seal:** Unsigned';

  const agentSummaryMarkdown = [
    `## Zoll Clearing Certificate — ${tokenLabel}`,
    `- **Directive:** \`${recommendedAction}\` | **Verdict:** \`${verdict}\` (${receipt.riskScore}/100 ${receipt.riskBand}) | **Audit ID:** \`${receipt.auditId}\``,
    `- **Sizing:** Requested \`$${receipt.orderSizeUsd}\` -> Approved \`$${receipt.approvedOrderUsd}\` (Max Safe Clip \`$${receipt.maxSafeClipUsd}\`)`,
    heliusLine,
    jupLine,
    sealLine,
    `- **Hallucination Polygraph:** ${grounding.passed ? 'PASS' : 'FAIL'} (${grounding.groundedCount ?? 0}/${grounding.totalClaims ?? 0} verified)`,
    '',
    '| Check | Status | Score | Deterministic Finding |',
    '| --- | --- | --- | --- |',
    checkRows,
    '',
    '### Grounded Memo (Provenance-Bound)',
    audit.memo || '',
  ].join('\n');

  return {
    agentDirective,
    agentSummaryMarkdown,
  };
}

/**
 * Execute the full 5-stage x402 Alpha Guard pipeline:
 * 1. CoinGeckoX402Client.fetchAuditBundle (3-4 calls + live 402 capture + SHA-256)
 * 2. runDeterministicAudit (10 checks + slippage curve + provenance map)
 * 3. generateGroundedMemo (inline [metric_key] citations)
 * 4. verifyMemoGrounding (deterministic numeric grounding gate)
 * 5. evaluateJupiterGuard (hard BLOCK veto / CAP_SIZE trim / ALLOW + Blink preview)
 * 6. SpendLedger.recordAudit (Cost-of-Intelligence ROI tracking)
 *
 * @param {object} params
 * @param {ReturnType<typeof createAppContext>} ctx
 */
export async function runFullAudit(params = {}, ctx) {
  if (!isPlainObject(params)) {
    const err = new Error('Audit parameters must be a JSON object');
    err.statusCode = 400;
    err.code = 'INVALID_REQUEST';
    throw err;
  }

  const { client, ledger } = ctx;

  const mintOrQuery =
    typeof params.mintOrQuery === 'string'
      ? params.mintOrQuery.trim()
      : typeof params.query === 'string'
        ? params.query.trim()
        : '';
  const fixtureId =
    typeof params.fixtureId === 'string' && params.fixtureId.trim()
      ? params.fixtureId.trim()
      : undefined;

  if (!mintOrQuery && !fixtureId) {
    const err = new Error('Either mintOrQuery or fixtureId is required');
    err.statusCode = 400;
    err.code = 'INVALID_REQUEST';
    throw err;
  }

  let rawOrderUsd = 2500;
  if (params.orderSizeUsd !== undefined && params.orderSizeUsd !== null && params.orderSizeUsd !== '') {
    const parsedOrder = Number(params.orderSizeUsd);
    if (!Number.isFinite(parsedOrder) || parsedOrder <= 0) {
      const err = new Error('orderSizeUsd must be a positive finite number');
      err.statusCode = 400;
      err.code = 'INVALID_REQUEST';
      throw err;
    }
    rawOrderUsd = parsedOrder;
  }
  const orderSizeUsd = roundTo(
    Math.max(10, Math.min(10_000_000, rawOrderUsd)),
    2,
  );
  const maxSlippageBps = Math.max(
    10,
    Math.min(5000, Math.round(safeNum(params.maxSlippageBps, 100))),
  );
  const requestedMode =
    typeof params.mode === 'string' && params.mode.trim()
      ? params.mode.trim().toLowerCase()
      : undefined;
  const offline = Boolean(
    params.offline ||
      requestedMode === X402_MODES.FIXTURE ||
      Boolean(fixtureId) ||
      client.config.offline,
  );

  // Never trust caller-supplied auditId or enforceBudget: false on public audits.
  const bundle = await client.fetchAuditBundle({
    mintOrQuery,
    fixtureId,
    mode: requestedMode,
    offline,
    enforceBudget: params.enforceBudget === true,
  });

  const resolvedMint =
    bundle.tokenData?.data?.attributes?.address ||
    bundle.mint ||
    mintOrQuery;
  const primaryPoolAttrs =
    (Array.isArray(bundle.poolsData?.data) && bundle.poolsData.data[0]?.attributes) ||
    (Array.isArray(bundle.tokenData?.included) && bundle.tokenData.included[0]?.attributes) ||
    {};
  const primaryPoolAddress = String(primaryPoolAttrs.address || '');
  const indexedReserveUsd = safeNum(
    primaryPoolAttrs.reserve_in_usd,
    safeNum(bundle.tokenData?.data?.attributes?.total_reserve_in_usd, 0),
  );
  const indexedTokenPriceUsd = safeNum(
    primaryPoolAttrs.base_token_price_usd,
    safeNum(bundle.tokenData?.data?.attributes?.price_usd, 0),
  );
  const solRefPriceUsd = safeNum(bundle.solPriceData?.solana?.usd, 180);
  const isOfflineAudit = bundle.effectiveMode === X402_MODES.FIXTURE || offline;
  const resolvedSymbol = String(
    bundle.tokenData?.data?.attributes?.symbol ||
      (primaryPoolAttrs.name ? String(primaryPoolAttrs.name).split('/')[0].trim() : ''),
  );
  const resolvedName = String(bundle.tokenData?.data?.attributes?.name || '');

  const [heliusData, roundTripData, rwaPerpData] = await Promise.all([
    ctx.helius
      ? ctx.helius.inspectMint(resolvedMint, {
          fixtureId: bundle.fixtureId,
          offline: isOfflineAudit,
          poolAddress: primaryPoolAddress,
          tokenPriceUsd: indexedTokenPriceUsd,
          solPriceUsd: solRefPriceUsd,
          indexedReserveUsd,
        })
      : Promise.resolve(null),
    probeRoundTripHoneypot({
      inputMint: params.inputMint,
      outputMint: resolvedMint,
      testUsd: Math.min(1000, Math.max(100, orderSizeUsd)),
      slippageBps: Math.max(200, maxSlippageBps),
      fixtureId: bundle.fixtureId,
      offline: isOfflineAudit,
    }),
    ctx.rwaPerp
      ? ctx.rwaPerp
          .lookupAsset({
            symbol: resolvedSymbol,
            name: resolvedName,
            spotPriceUsd: indexedTokenPriceUsd,
            offline: isOfflineAudit,
          })
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const combinedWireEntries = [
    ...bundle.wireEntries,
    ...(heliusData?.wireEntry ? [heliusData.wireEntry] : []),
    ...(Array.isArray(rwaPerpData?.wireEntries) ? rwaPerpData.wireEntries : []),
  ];

  const receipt = runDeterministicAudit({
    tokenData: bundle.tokenData,
    poolsData: bundle.poolsData,
    solPriceData: bundle.solPriceData,
    heliusData,
    roundTripData,
    rwaPerpData,
    wireEntries: combinedWireEntries,
    orderSizeUsd,
    maxSlippageBps,
    auditId: bundle.auditId,
  });

  if (ctx.attestationKeypair) {
    receipt.attestation = signAuditReceipt(receipt, ctx.attestationKeypair);
  }

  const memo = generateGroundedMemo(receipt);
  const grounding = verifyMemoGrounding(memo, receipt);
  const outputMintForJup = receipt.token?.address || bundle.mint;

  const [jupiterGuard, jupiterSlippageCurve] = await Promise.all([
    evaluateJupiterGuard(receipt, {
      inputMint: params.inputMint,
      outputMint: outputMintForJup,
      orderSizeUsd,
      maxSlippageBps,
      offline: isOfflineAudit,
    }),
    fetchJupiterSlippageCurve({
      inputMint: params.inputMint,
      outputMint: outputMintForJup,
      slippageBps: maxSlippageBps,
      offline: isOfflineAudit,
    }),
  ]);

  if (jupiterSlippageCurve) {
    jupiterGuard.liveSlippageCurve = jupiterSlippageCurve;
  }

  const initialFreshness = receipt.attestation
    ? checkPassportFreshness(receipt, receipt.alpenglowTelemetry?.finalizedSlot ?? null)
    : null;
  const executionEnvelope = receipt.attestation
    ? buildSolanaEd25519SwapEnvelope(receipt, jupiterGuard, ctx.attestationKeypair, {
        freshness: initialFreshness,
      })
    : null;

  const auditBase = {
    ok: true,
    auditId: receipt.auditId,
    auditedAt: receipt.auditedAt,
    mode: bundle.effectiveMode,
    fixtureId: bundle.fixtureId ?? null,
    orderSizeUsd,
    maxSlippageBps,
    receipt,
    memo,
    grounding,
    jupiterGuard,
    jupiterSlippageCurve: jupiterSlippageCurve ?? null,
    heliusForensics: receipt.heliusForensics ?? null,
    alpenglowTelemetry: receipt.alpenglowTelemetry ?? null,
    vaultDiff: receipt.vaultDiff ?? null,
    roundTripHoneypot: receipt.roundTripHoneypot ?? null,
    rwaPerpOracle: receipt.rwaPerpOracle ?? null,
    attestation: receipt.attestation ?? null,
    executionEnvelope,
    wireEntries: combinedWireEntries,
    costUsdc: bundle.totalCostUsdc > 0 ? bundle.totalCostUsdc : bundle.equivalentX402CostUsdc,
    actualUsdcSpent: bundle.totalCostUsdc,
    equivalentX402CostUsdc: bundle.equivalentX402CostUsdc,
  };

  const { agentDirective, agentSummaryMarkdown } = buildAgentBrief(auditBase);
  const auditPayload = {
    ...auditBase,
    agentDirective,
    agentSummaryMarkdown,
  };

  ledger.recordAudit(auditPayload);

  return {
    ...auditPayload,
    budget: client.budgetGuard.getStatus(),
    ledgerSummary: ledger.getSummary(),
  };
}

/**
 * Fetch normalized trending Solana pools with graceful offline fixture fallback
 * if live upstream is unreachable.
 *
 * @param {{ mode?: string, offline?: boolean, limit?: number }} params
 * @param {ReturnType<typeof createAppContext>} ctx
 */
export async function fetchTrendingPools(params = {}, ctx) {
  const { client } = ctx;
  const limit = Math.max(1, Math.min(50, Math.floor(safeNum(params.limit, 12))));
  const requestedMode =
    typeof params.mode === 'string' && params.mode.trim()
      ? params.mode.trim().toLowerCase()
      : undefined;
  const isOffline = Boolean(
    params.offline || requestedMode === X402_MODES.FIXTURE || client.config.offline,
  );

  let result;
  let fallbackUsed = false;
  let warning = null;

  try {
    result = await client.getTrendingSolanaPools({
      mode: requestedMode,
      offline: isOffline,
    });
  } catch (err) {
    if (err instanceof BudgetExceededError) throw err;
    fallbackUsed = true;
    warning = err instanceof Error ? err.message : String(err);
    result = await client.getTrendingSolanaPools({
      mode: X402_MODES.FIXTURE,
      offline: true,
    });
  }

  const pools = normalizePoolsResponse(result.data, limit);
  return {
    ok: true,
    mode: result.wireEntry?.mode ?? (isOffline ? X402_MODES.FIXTURE : client.config.effectiveMode),
    fallbackUsed,
    warning,
    count: pools.length,
    pools,
    wireEntry: result.wireEntry,
    fetchedAt: result.wireEntry?.fetchedAt ?? new Date().toISOString(),
  };
}

/**
 * Search Solana DEX pools via CoinGecko/GeckoTerminal with normalized output.
 *
 * @param {{ q: string, mode?: string, offline?: boolean, limit?: number }} params
 * @param {ReturnType<typeof createAppContext>} ctx
 */
export async function fetchSearchPools(params = {}, ctx) {
  const { client } = ctx;
  const q = String(params.q ?? '').trim();
  if (!q) {
    const err = new Error('Query parameter "q" is required');
    err.statusCode = 400;
    err.code = 'INVALID_REQUEST';
    throw err;
  }

  const limit = Math.max(1, Math.min(50, Math.floor(safeNum(params.limit, 12))));
  const requestedMode =
    typeof params.mode === 'string' && params.mode.trim()
      ? params.mode.trim().toLowerCase()
      : undefined;
  const isOffline = Boolean(
    params.offline || requestedMode === X402_MODES.FIXTURE || client.config.offline,
  );

  let result;
  let fallbackUsed = false;
  let warning = null;

  try {
    result = await client.searchSolanaPools(q, {
      mode: requestedMode,
      offline: isOffline,
    });
  } catch (err) {
    if (err instanceof BudgetExceededError) throw err;
    fallbackUsed = true;
    warning = err instanceof Error ? err.message : String(err);
    result = await client.searchSolanaPools(q, {
      mode: X402_MODES.FIXTURE,
      offline: true,
    });
  }

  const pools = normalizePoolsResponse(result.data, limit, q);
  return {
    ok: true,
    query: q,
    mode: result.wireEntry?.mode ?? (isOffline ? X402_MODES.FIXTURE : client.config.effectiveMode),
    fallbackUsed,
    warning,
    count: pools.length,
    pools,
    wireEntry: result.wireEntry,
    fetchedAt: result.wireEntry?.fetchedAt ?? new Date().toISOString(),
  };
}

function setCorsHeaders(req, res) {
  const origin = req?.headers?.origin;
  if (typeof origin === 'string' && LOCALHOST_ORIGIN_RE.test(origin.trim())) {
    res.setHeader('Access-Control-Allow-Origin', origin.trim());
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function sendJson(req, res, statusCode, payload) {
  setCorsHeaders(req, res);
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let tooLarge = false;
    let settled = false;

    req.on('data', (chunk) => {
      if (tooLarge) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (tooLarge) {
        const err = new Error('Request payload exceeds 1 MiB limit');
        err.statusCode = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Malformed JSON request body');
        err.statusCode = 400;
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function serveStaticFile(req, res, pathname, publicDir) {
  setCorsHeaders(req, res);
  if (pathname === '/favicon.ico') {
    const favPath = path.join(publicDir, 'favicon.ico');
    if (!fs.existsSync(favPath)) {
      res.writeHead(204);
      res.end();
      return;
    }
  }

  let relPath = pathname === '/' ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    sendJson(req, res, 400, { ok: false, error: 'Invalid URL encoding' });
    return;
  }

  const normalizedRel = path.posix.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.resolve(publicDir, `.${normalizedRel}`);

  // Strict directory containment check
  if (fullPath !== publicDir && !fullPath.startsWith(publicDir + path.sep)) {
    sendJson(req, res, 403, { ok: false, error: 'Forbidden path' });
    return;
  }

  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    sendJson(req, res, 404, { ok: false, error: 'Not found' });
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const data = fs.readFileSync(fullPath);

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(data);
}

function mapErrorToResponse(err) {
  if (err instanceof BudgetExceededError) {
    return {
      statusCode: 402,
      body: {
        ok: false,
        code: err.code,
        error: err.message,
        details: {
          scope: err.scope,
          requestedUsdc: err.requestedUsdc,
          spentUsdc: err.spentUsdc,
          capUsdc: err.capUsdc,
          remainingUsdc: err.remainingUsdc,
        },
      },
    };
  }
  if (err instanceof X402ProtocolError) {
    return {
      statusCode: 502,
      body: {
        ok: false,
        code: err.code,
        error: err.message,
        details: err.details,
      },
    };
  }
  if (err instanceof UpstreamDataError) {
    const status = err.status === 404 ? 404 : err.status === 429 ? 429 : 502;
    return {
      statusCode: status,
      body: {
        ok: false,
        code: err.code,
        error: err.message,
        upstreamStatus: err.status,
      },
    };
  }
  const statusCode =
    Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
      ? err.statusCode
      : 500;
  return {
    statusCode,
    body: {
      ok: false,
      code: err?.code || 'INTERNAL_ERROR',
      error: err instanceof Error ? err.message : String(err),
    },
  };
}

let mcpModulePromise = null;
function loadMcpModule() {
  if (!mcpModulePromise) {
    mcpModulePromise = import('./mcpServer.mjs');
  }
  return mcpModulePromise;
}

function buildLlmsTxt(origin, status, heliusStatus, keyId) {
  return [
    '# Zoll — Solana Pre-Trade Customs & Cryptographic x402 Clearing House',
    '',
    '> Dual-source CoinGecko x402 + Helius Solana Mainnet RPC pre-trade customs engine with deterministic 10-check scoring, Ed25519-signed Clearing Certificates, Hallucination Polygraph grounding gate, and Jupiter execution guard.',
    '',
    '## Point Your Agent Here',
    `- MCP Streamable HTTP (JSON-RPC 2.0): POST ${origin}/mcp`,
    `- MCP Discovery Metadata: GET ${origin}/mcp`,
    `- MCP Local Stdio Command: node src/mcpServer.mjs`,
    `- REST Pre-Trade Audit: POST ${origin}/api/audit`,
    `- REST Live Solana Tape: GET ${origin}/api/trending?limit=12`,
    `- REST Ed25519 Receipt Verification: POST ${origin}/api/verify-receipt`,
    `- REST Hallucination Polygraph Gate: POST ${origin}/api/verify-memo`,
    `- REST Live Agent Payload: GET ${origin}/api/agent-payload/latest`,
    '',
    '## Active Runtime Capabilities',
    `- CoinGecko Mode: ${status.effectiveMode} (pro/demo key=${status.hasCoinGeckoKey ? status.coinGeckoTier : 'none'})`,
    `- Helius Solana Mainnet RPC: ${heliusStatus.configured ? 'LIVE (SPL Mint/Freeze + Token-2022 + Top-10 Holders)' : 'specimen/offline'}`,
    `- Ed25519 Attestation Key ID: ${keyId || 'ephemeral'}`,
    `- Hard BudgetGuard Caps: $${status.budget.maxPerAuditUsdc}/audit, $${status.budget.maxSessionUsdc}/session`,
    '',
    '## MCP Tools (15 Tools via POST /mcp or stdio)',
    '1. audit_solana_token({ mintOrQuery, orderSizeUsd, maxSlippageBps }) -> machine-actionable agentDirective (ALLOW | CAP_SIZE | BLOCK), slot-bound Ed25519-signed 11-check AuditReceipt (CoinGecko + Helius + Alpenglow + Round-Trip Honeypot + RWA/Hyperliquid Oracle), SHA-256 provenance, grounded memo, and Jupiter quote.',
    '2. scan_trending_solana_pools({ limit, maxRiskScore }) -> trending Solana pools with pre-audit previewRiskScore.',
    '3. search_solana_pools({ query, limit }) -> search Solana DEX pools by ticker, name, or mint (including tokenized stocks like NVDAx, TSLAx).',
    '4. inspect_spl_contract({ mintAddress }) -> free ($0 x402) live Helius Mainnet RPC SPL/Token-2022 authority, permanent delegate, transfer fee, and Top-10 holder forensics.',
    '5. simulate_slippage_ladder({ reserveUsd | auditId, orderSizeUsd, maxSlippageBps, sizesUsd }) -> AMM slippage ladder, Max Safe Clip, and TWAP split-order chunking.',
    '6. compare_solana_candidates({ candidates, orderSizeUsd, maxSlippageBps }) -> audit and rank 2-5 Solana tokens side-by-side within BudgetGuard.',
    '7. sweep_trending_alpha({ maxAudits, orderSizeUsd, maxSlippageBps }) -> autonomous Top-N trending sweep bucketed into SAFE_TO_TRADE, CAPPED, and REJECTED_TRAPS.',
    '8. get_alpenglow_telemetry({}) -> live Solana Mainnet Alpenglow (SIMD-0326 Votor) finality lag, slot time, non-vote TPS, and finalized blockhash.',
    '9. build_verified_swap_envelope({ auditId, simulateOnMainnet, tamperPrecompileSig }) -> constructs a ready-to-bundle Solana v0 Ed25519SigVerify precompile + Memo anchor + guarded Jupiter swap with live slot-TTL freshness & optional zero-SOL Solana mainnet simulateTransaction validator proof.',
    '10. inspect_rwa_and_perp_oracle({ symbol?, spotPriceUsd?, assetType?, limit? }) -> free ($0 x402) CoinGecko RWA/Derivatives + Hyperliquid (Main + HIP-3 xyz/flx/vntl/hyna/km) oracle, funding APR, basis & OI lookup or cross-venue board.',
    '11. analyze_perp_and_rwa_microstructure({ symbol, spotPriceUsd?, orderSizeUsd?, fundingLookbackHours? }) -> free ($0 x402) deep Hyperliquid 20-level L2 CLOB depth & $10k-$1M slippage ladder, 7d funding regime, 3-venue predicted funding (HL vs Binance vs Bybit), 24h realized vol/VWAP, CoinGecko multi-venue RWA tickers, and fee/slippage-adjusted DEX/CEX/Hyperliquid arbitrage calculator.',
    '12. scan_perp_funding_and_rwa_alpha({ limit?, minOiUsd? }) -> free ($0 x402) autonomous cross-venue scanner across ~460+ Hyperliquid perps (Main + HIP-3 equities/pre-IPO/macro) + CoinGecko RWAs/Derivatives for ranked arbitrage edges, 3-venue funding carry spreads, extreme squeezes, basis dislocations, and OI surges.',
    '13. verify_memo_grounding({ memoText, receiptJson | auditId }) -> deterministic Hallucination Polygraph check.',
    '14. verify_signed_receipt({ receiptJson | auditId }) -> Ed25519 signature + canonical SHA-256 + provenance digest check.',
    '15. get_x402_spend_ledger({}) -> live x402 USDC spend, traps blocked, loss prevented, and ROI multiple.',
    '',
    '## MCP Resources (9 Resources via resources/read)',
    '- zoll://ledger/summary',
    '- zoll://trending/solana',
    '- zoll://audit/latest',
    '- zoll://alpenglow/telemetry',
    '- zoll://policy/thresholds',
    '- zoll://attestation/pubkey',
    '- zoll://system/health',
    '- zoll://rwa-perp/board',
    '- zoll://hyperliquid/funding-scanner',
    '',
    '## MCP Prompts (3 Playbooks via prompts/get)',
    '- pre_trade_due_diligence',
    '- sweep_solana_trending_safely',
    '- verify_and_execute_handoff',
    '',
    '## Example Quick Audit (cURL)',
    `curl -s -X POST ${origin}/api/audit -H "Content-Type: application/json" -d '{"mintOrQuery":"JUP","orderSizeUsd":2500,"maxSlippageBps":150}'`,
    '',
  ].join('\n');
}

function sendText(req, res, statusCode, text, contentType = 'text/plain; charset=utf-8') {
  setCorsHeaders(req, res);
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

/**
 * Create the raw Node `(req, res)` HTTP request handler bound to `ctx`.
 * Useful for both `http.createServer(handler)` and zero-socket in-process tests.
 *
 * @param {ReturnType<typeof createAppContext>} ctx
 */
export function createRequestHandler(ctx) {
  return async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      if (method === 'OPTIONS') {
        setCorsHeaders(req, res);
        res.writeHead(204);
        res.end();
        return;
      }

      let parsedUrl;
      try {
        const hostHeader = req.headers?.host || '127.0.0.1';
        parsedUrl = new URL(req.url || '/', `http://${hostHeader}`);
      } catch {
        sendJson(req, res, 400, {
          ok: false,
          code: 'INVALID_URL',
          error: 'Malformed request URL or Host header',
        });
        return;
      }
      const pathname = parsedUrl.pathname;
      const origin = `${parsedUrl.protocol}//${parsedUrl.host}`;

      // 0a. GET /llms.txt (Agent discovery manifest)
      if ((method === 'GET' || method === 'HEAD') && pathname === '/llms.txt') {
        const status = ctx.client.getStatus();
        const heliusStatus = ctx.helius ? ctx.helius.getStatus() : { configured: false };
        const txt = buildLlmsTxt(origin, status, heliusStatus, ctx.attestationKeypair?.keyId);
        if (method === 'HEAD') {
          setCorsHeaders(req, res);
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(txt) });
          res.end();
          return;
        }
        sendText(req, res, 200, txt, 'text/plain; charset=utf-8');
        return;
      }

      // 0b. GET /mcp or GET /.well-known/agent.json (MCP HTTP discovery descriptor)
      if (method === 'GET' && (pathname === '/mcp' || pathname === '/.well-known/agent.json')) {
        const mcp = await loadMcpModule();
        sendJson(req, res, 200, {
          ok: true,
          protocol: 'model-context-protocol',
          protocolVersion: mcp.MCP_PROTOCOL_VERSION,
          serverInfo: mcp.MCP_SERVER_INFO,
          transports: {
            streamableHttp: {
              url: `${origin}/mcp`,
              method: 'POST',
              contentType: 'application/json',
            },
            stdio: {
              command: 'node',
              args: ['src/mcpServer.mjs'],
            },
          },
          llmsTxt: `${origin}/llms.txt`,
          restEndpoints: {
            audit: `${origin}/api/audit`,
            trending: `${origin}/api/trending`,
            rwaPerp: `${origin}/api/rwa-perp`,
            rwaPerpDeep: `${origin}/api/rwa-perp/deep`,
            rwaPerpScanner: `${origin}/api/rwa-perp/scanner`,
            verifyReceipt: `${origin}/api/verify-receipt`,
            verifyMemo: `${origin}/api/verify-memo`,
            executionEnvelope: `${origin}/api/execution-envelope/latest`,
            simulateEnvelope: `${origin}/api/simulate-envelope`,
            ledger: `${origin}/api/ledger`,
            agentPayload: `${origin}/api/agent-payload/latest`,
          },
          tools: mcp.MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
          resources: mcp.MCP_RESOURCES,
          prompts: mcp.MCP_PROMPTS,
        });
        return;
      }

      // 0c. POST /mcp (Live Streamable HTTP MCP JSON-RPC 2.0 endpoint!)
      if (method === 'POST' && pathname === '/mcp') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          if (err?.code === 'INVALID_JSON') {
            sendJson(req, res, 400, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: 'Parse error: invalid JSON' },
            });
            return;
          }
          throw err;
        }
        const mcp = await loadMcpModule();
        if (Array.isArray(body)) {
          if (body.length === 0) {
            sendJson(req, res, 200, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Invalid Request: batch array must not be empty' },
            });
            return;
          }
          if (body.length > MAX_MCP_BATCH_SIZE) {
            sendJson(req, res, 400, {
              jsonrpc: '2.0',
              id: null,
              error: {
                code: -32600,
                message: `Invalid Request: batch length ${body.length} exceeds limit of ${MAX_MCP_BATCH_SIZE}`,
              },
            });
            return;
          }
          const results = [];
          for (const item of body) {
            if (!isPlainObject(item)) {
              results.push({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32600, message: 'Invalid Request: expected JSON-RPC object' },
              });
              continue;
            }
            const resp = await mcp.handleMcpMessage(item, ctx);
            if (resp !== null) results.push(resp);
          }
          if (results.length === 0) {
            setCorsHeaders(req, res);
            res.writeHead(202);
            res.end();
            return;
          }
          sendJson(req, res, 200, results);
          return;
        }
        if (!isPlainObject(body)) {
          sendJson(req, res, 200, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid Request: expected JSON-RPC object' },
          });
          return;
        }
        const response = await mcp.handleMcpMessage(body, ctx);
        if (response === null) {
          setCorsHeaders(req, res);
          res.writeHead(202);
          res.end();
          return;
        }
        sendJson(req, res, 200, response);
        return;
      }

      // 1. GET /api/health
      if (method === 'GET' && pathname === '/api/health') {
        const status = ctx.client.getStatus();
        const heliusStatus = ctx.helius ? ctx.helius.getStatus() : { configured: false, offline: true };
        sendJson(req, res, 200, {
          ok: true,
          service: 'zoll',
          mode: status.effectiveMode,
          configuredMode: status.mode,
          offline: status.offline,
          hasCoinGeckoKey: status.hasCoinGeckoKey,
          coinGeckoTier: status.coinGeckoTier,
          hasHeliusKey: heliusStatus.configured,
          hasSolanaWallet: status.hasSolanaWallet,
          attestationKeyId: ctx.attestationKeypair?.keyId ?? null,
          attestationAlgorithm: ctx.attestationKeypair ? 'Ed25519' : null,
          fixtures: [...FIXTURE_IDS],
          budget: status.budget,
          ledgerSummary: ctx.ledger.getSummary(),
        });
        return;
      }

      // 1b. GET /api/alpenglow (Live Solana Mainnet Alpenglow Votor finality telemetry)
      if (method === 'GET' && pathname === '/api/alpenglow') {
        const offline = parsedUrl.searchParams.get('offline') === 'true';
        const telemetry = ctx.helius
          ? await ctx.helius.fetchAlpenglowTelemetry({ offline })
          : { available: false, reason: 'Helius client unavailable' };
        sendJson(req, res, 200, { ok: true, ...telemetry });
        return;
      }

      // 1c. GET /api/execution-envelope/:id (Solana Ed25519SigVerify precompile + Memo + Jupiter envelope)
      if (method === 'GET' && pathname.startsWith('/api/execution-envelope/')) {
        const decodedId = safeDecodePathParam(pathname.slice('/api/execution-envelope/'.length));
        if (!decodedId.ok || !decodedId.value) {
          sendJson(req, res, 400, {
            ok: false,
            code: 'INVALID_REQUEST',
            error: 'Invalid URL encoding in audit ID',
          });
          return;
        }
        const id = decodedId.value;
        const stored = id === 'latest'
          ? (() => {
              const latest = ctx.ledger.getFullLedger().recentAudits?.[0];
              return latest ? ctx.ledger.getAudit(latest.auditId) : null;
            })()
          : ctx.ledger.getAudit(id);
        if (!stored?.receipt) {
          sendJson(req, res, 404, { ok: false, code: 'AUDIT_NOT_FOUND', error: `Audit "${id}" not found` });
          return;
        }
        const isOfflineReceipt = Boolean(ctx.client.config.offline || stored.mode === 'fixture');
        const curTelemetry = ctx.helius
          ? await ctx.helius.fetchAlpenglowTelemetry({ offline: isOfflineReceipt }).catch(() => null)
          : null;
        const freshness = checkPassportFreshness(stored.receipt, curTelemetry?.finalizedSlot ?? null);
        const env = buildSolanaEd25519SwapEnvelope(
          stored.receipt,
          stored.jupiterGuard,
          ctx.attestationKeypair,
          { freshness },
        );
        const wantSimulate = parsedUrl.searchParams.get('simulate') === 'true';
        const wantTamper = parsedUrl.searchParams.get('tamper') === 'true';
        const feePayerParam = parsedUrl.searchParams.get('feePayer') || undefined;
        let simulation = null;
        if (wantSimulate && env.ok && ctx.helius) {
          const compiled = compileSolanaEnvelopeTransaction(env, ctx.attestationKeypair, {
            recentBlockhash: curTelemetry?.finalizedBlockhash || env.finalizedBlockhash,
            feePayer: feePayerParam,
            tamperPrecompileSig: wantTamper,
          });
          if (compiled.ok) {
            simulation = await ctx.helius.simulateSolanaTransaction(compiled.transactionBase64, {
              offline: Boolean(ctx.client.config.offline),
              tamperedPrecompileSig: wantTamper,
            });
          }
        }
        sendJson(req, res, 200, {
          ok: true,
          freshness,
          envelope: env,
          ...(simulation ? { simulation } : {}),
        });
        return;
      }

      // 1d. POST /api/simulate-envelope (Dry-run compiled Solana v0 Ed25519SigVerify + Memo tx on mainnet validators)
      if (method === 'POST' && pathname === '/api/simulate-envelope') {
        const body = await readJsonBody(req);
        if (!isPlainObject(body)) {
          sendJson(req, res, 400, {
            ok: false,
            code: 'INVALID_REQUEST',
            error: 'Request body must be a JSON object',
          });
          return;
        }
        const reqId =
          typeof body.auditId === 'string' && body.auditId.trim() ? body.auditId.trim() : 'latest';
        const stored =
          reqId === 'latest'
            ? (() => {
                const latest = ctx.ledger.getFullLedger().recentAudits?.[0];
                return latest ? ctx.ledger.getAudit(latest.auditId) : null;
              })()
            : ctx.ledger.getAudit(reqId);
        if (!stored?.receipt) {
          sendJson(req, res, 404, {
            ok: false,
            code: 'AUDIT_NOT_FOUND',
            error: `Audit "${reqId}" not found`,
          });
          return;
        }
        const offlineSim = Boolean(body.offline ?? ctx.client.config.offline);
        const tamperPrecompileSig = Boolean(body.tamperPrecompileSig);
        const feePayer =
          typeof body.feePayer === 'string' && body.feePayer.trim()
            ? body.feePayer.trim()
            : undefined;
        const isOfflineReceipt = Boolean(offlineSim || stored.mode === 'fixture');
        const curTelemetry = ctx.helius
          ? await ctx.helius.fetchAlpenglowTelemetry({ offline: isOfflineReceipt }).catch(() => null)
          : null;
        const freshness = checkPassportFreshness(stored.receipt, curTelemetry?.finalizedSlot ?? null);
        const env = buildSolanaEd25519SwapEnvelope(
          stored.receipt,
          stored.jupiterGuard,
          ctx.attestationKeypair,
          { freshness },
        );
        if (!env.ok) {
          sendJson(req, res, 400, { ok: false, error: env.error || 'Unable to build envelope' });
          return;
        }
        const compiled = compileSolanaEnvelopeTransaction(env, ctx.attestationKeypair, {
          recentBlockhash: curTelemetry?.finalizedBlockhash || env.finalizedBlockhash,
          feePayer,
          tamperPrecompileSig,
        });
        if (!compiled.ok) {
          sendJson(req, res, 400, { ok: false, error: compiled.error });
          return;
        }
        const simulation = ctx.helius
          ? await ctx.helius.simulateSolanaTransaction(compiled.transactionBase64, {
              offline: offlineSim,
              tamperedPrecompileSig: tamperPrecompileSig,
            })
          : { available: false, simulated: false, passed: false, error: 'Helius RPC client unavailable' };

        sendJson(req, res, 200, {
          ok: true,
          auditId: stored.auditId || stored.receipt.auditId,
          freshness,
          compiledTransaction: compiled,
          simulation,
        });
        return;
      }

      // 1e. GET /api/rwa-perp/deep (Hyperliquid L2 orderbook + 7d funding history + realized vol + CG RWA venues + DEX/CEX/HL arbitrage)
      if (method === 'GET' && pathname === '/api/rwa-perp/deep') {
        if (!ctx.rwaPerp) {
          sendJson(req, res, 503, { ok: false, error: 'RWA/Perp oracle client unavailable' });
          return;
        }
        const symbol = (parsedUrl.searchParams.get('symbol') || '').trim();
        if (!symbol) {
          sendJson(req, res, 400, {
            ok: false,
            code: 'INVALID_REQUEST',
            error: 'Query parameter "symbol" is required (e.g. ?symbol=NVDAx or ?symbol=SOL or ?symbol=vntl:OPENAI)',
          });
          return;
        }
        const spotPriceUsd = safeNum(parsedUrl.searchParams.get('spotPriceUsd'), 0);
        const fundingLookbackHours = safeNum(parsedUrl.searchParams.get('fundingLookbackHours'), 168);
        const orderSizeUsd = safeNum(parsedUrl.searchParams.get('orderSizeUsd'), 0);
        const orderSizesUsd =
          orderSizeUsd >= 100
            ? [orderSizeUsd, 50_000, 250_000, 1_000_000]
            : undefined;
        const offline =
          parsedUrl.searchParams.get('offline') === 'true' || Boolean(ctx.client.config.offline);

        const deep = await ctx.rwaPerp.getDeepAssetIntelligence({
          symbol,
          spotPriceUsd,
          fundingLookbackHours,
          orderSizesUsd,
          offline,
        });
        sendJson(req, res, 200, deep);
        return;
      }

      // 1f. GET /api/rwa-perp/scanner (Cross-venue DEX/CEX/HL arbitrage, 3-venue funding arb, squeezes, basis, pre-IPO & OI momentum)
      if (method === 'GET' && pathname === '/api/rwa-perp/scanner') {
        if (!ctx.rwaPerp) {
          sendJson(req, res, 503, { ok: false, error: 'RWA/Perp oracle client unavailable' });
          return;
        }
        const limit = safeNum(parsedUrl.searchParams.get('limit'), 12);
        const minOiUsd = safeNum(parsedUrl.searchParams.get('minOiUsd'), 250_000);
        const offline =
          parsedUrl.searchParams.get('offline') === 'true' || Boolean(ctx.client.config.offline);
        const scan = await ctx.rwaPerp.scanFundingAndBasisSignals({ limit, minOiUsd, offline });
        sendJson(req, res, 200, scan);
        return;
      }

      // 1f-b. GET /api/rwa-perp/search (Fast live autocomplete for RWA Stocks & ~465 Hyperliquid Perps)
      if (method === 'GET' && pathname === '/api/rwa-perp/search') {
        if (!ctx.rwaPerp) {
          sendJson(req, res, 503, { ok: false, error: 'RWA/Perp oracle client unavailable' });
          return;
        }
        const query = (parsedUrl.searchParams.get('q') || '').trim();
        const scopeParam = (parsedUrl.searchParams.get('scope') || 'all').trim().toLowerCase();
        const scope = scopeParam === 'rwa' || scopeParam === 'perps' ? scopeParam : 'all';
        const limit = safeNum(parsedUrl.searchParams.get('limit'), 8);
        const offline =
          parsedUrl.searchParams.get('offline') === 'true' || Boolean(ctx.client.config.offline);
        const resSearch = await ctx.rwaPerp.searchMarkets({ query, scope, limit, offline });
        sendJson(req, res, 200, resSearch);
        return;
      }

      // 1g. GET /api/rwa-perp (CoinGecko RWA/Derivatives + Hyperliquid Main & HIP-3 Perp Oracle)
      if (method === 'GET' && pathname === '/api/rwa-perp') {
        if (!ctx.rwaPerp) {
          sendJson(req, res, 503, { ok: false, error: 'RWA/Perp oracle client unavailable' });
          return;
        }
        const symbol = (parsedUrl.searchParams.get('symbol') || '').trim();
        const nameParam = (parsedUrl.searchParams.get('name') || '').trim();
        const spotPriceUsd = safeNum(parsedUrl.searchParams.get('spotPriceUsd'), 0);
        const offline = parsedUrl.searchParams.get('offline') === 'true' || Boolean(ctx.client.config.offline);

        if (symbol) {
          const data = await ctx.rwaPerp.lookupAsset({
            symbol,
            name: nameParam,
            spotPriceUsd,
            offline,
          });
          sendJson(req, res, 200, { ok: true, ...data });
          return;
        }

        const assetType = parsedUrl.searchParams.get('assetType') === 'all' ? 'all' : 'stock';
        const limit = safeNum(parsedUrl.searchParams.get('limit'), 15);
        const board = await ctx.rwaPerp.fetchRwaAndPerpBoard({ assetType, limit, offline });
        sendJson(req, res, 200, board);
        return;
      }

      // 2. GET /api/trending
      if (method === 'GET' && pathname === '/api/trending') {
        const mode = parsedUrl.searchParams.get('mode') || undefined;
        const limit = parsedUrl.searchParams.get('limit') || 12;
        const offline = parsedUrl.searchParams.get('offline') === 'true';
        const data = await fetchTrendingPools({ mode, limit, offline }, ctx);
        sendJson(req, res, 200, data);
        return;
      }

      // 3. GET /api/search
      if (method === 'GET' && pathname === '/api/search') {
        const q = parsedUrl.searchParams.get('q') || parsedUrl.searchParams.get('query') || '';
        const mode = parsedUrl.searchParams.get('mode') || undefined;
        const limit = parsedUrl.searchParams.get('limit') || 12;
        const offline = parsedUrl.searchParams.get('offline') === 'true';
        const data = await fetchSearchPools({ q, mode, limit, offline }, ctx);
        sendJson(req, res, 200, data);
        return;
      }

      // 4. POST /api/audit
      if (method === 'POST' && pathname === '/api/audit') {
        const body = await readJsonBody(req);
        if (!isPlainObject(body)) {
          sendJson(req, res, 400, {
            ok: false,
            code: 'INVALID_REQUEST',
            error: 'Request body must be a JSON object',
          });
          return;
        }
        // Strip untrusted auditId and never allow enforceBudget: false to disable BudgetGuard
        const { auditId: _ignoredAuditId, enforceBudget: rawEnforceBudget, ...safeBody } = body;
        const result = await runFullAudit(
          {
            ...safeBody,
            ...(rawEnforceBudget === true ? { enforceBudget: true } : {}),
          },
          ctx,
        );
        sendJson(req, res, 200, result);
        return;
      }

      // 5. POST /api/verify-memo
      if (method === 'POST' && pathname === '/api/verify-memo') {
        const body = await readJsonBody(req);
        if (!isPlainObject(body)) {
          sendJson(req, res, 400, {
            ok: false,
            code: 'INVALID_REQUEST',
            error: 'Request body must be a JSON object',
          });
          return;
        }
        const memoText = body.memoText;
        if (typeof memoText !== 'string' || !memoText.trim()) {
          sendJson(req, res, 400, {
            ok: false,
            code: 'INVALID_REQUEST',
            error: 'memoText (non-empty string) is required',
          });
          return;
        }

        let receipt = body.receipt || null;
        const auditId = typeof body.auditId === 'string' ? body.auditId.trim() : '';
        if (!receipt && auditId) {
          const stored = ctx.ledger.getAudit(auditId);
          receipt = stored?.receipt || stored || null;
        }

        if (!receipt || typeof receipt !== 'object') {
          sendJson(req, res, 404, {
            ok: false,
            code: 'RECEIPT_NOT_FOUND',
            error: auditId
              ? `No stored audit receipt found for auditId "${auditId}"`
              : 'Either receipt or valid auditId is required',
          });
          return;
        }

        const grounding = verifyMemoGrounding(memoText, receipt);
        sendJson(req, res, 200, {
          ok: true,
          auditId: auditId || receipt.auditId || null,
          memoText,
          grounding,
          passed: grounding.passed,
          scorePct: grounding.scorePct,
          totalClaims: grounding.totalClaims,
          groundedCount: grounding.groundedCount,
          ungroundedCount: grounding.ungroundedCount,
          claims: grounding.claims,
          ungroundedClaims: grounding.ungroundedClaims,
        });
        return;
      }

      // 5b. POST /api/verify-receipt (Ed25519 Clearing Certificate verification)
      if (method === 'POST' && pathname === '/api/verify-receipt') {
        const body = await readJsonBody(req);
        if (!isPlainObject(body)) {
          sendJson(req, res, 400, {
            ok: false,
            code: 'INVALID_REQUEST',
            error: 'Request body must be a JSON object',
          });
          return;
        }
        let receipt = body.receipt || null;
        const auditId = typeof body.auditId === 'string' ? body.auditId.trim() : '';
        if (!receipt && auditId) {
          const stored = ctx.ledger.getAudit(auditId);
          receipt = stored?.receipt || stored || null;
        }
        if (!receipt || typeof receipt !== 'object') {
          sendJson(req, res, 404, {
            ok: false,
            code: 'RECEIPT_NOT_FOUND',
            error: auditId
              ? `No stored audit receipt found for auditId "${auditId}"`
              : 'Either receipt or valid auditId is required',
          });
          return;
        }
        const verification = verifyAuditReceipt(receipt, {
          trustedPublicKeySpkiB64: ctx.attestationKeypair?.publicKeySpkiB64,
          trustedKeyId: ctx.attestationKeypair?.keyId,
        });
        sendJson(req, res, 200, {
          ok: true,
          auditId: receipt.auditId || auditId || null,
          ...verification,
        });
        return;
      }

      // 6. GET /api/ledger
      if (method === 'GET' && pathname === '/api/ledger') {
        const full = ctx.ledger.getFullLedger();
        sendJson(req, res, 200, {
          ok: true,
          ...full,
          budget: ctx.client.budgetGuard.getStatus(),
        });
        return;
      }

      // 7b. GET /api/agent-payload/:id (Exact MCP agent tool payload + config preview)
      if (method === 'GET' && pathname.startsWith('/api/agent-payload/')) {
        const decodedId = safeDecodePathParam(pathname.slice('/api/agent-payload/'.length));
        if (!decodedId.ok || !decodedId.value) {
          sendJson(req, res, 400, {
            ok: false,
            code: 'INVALID_REQUEST',
            error: 'Invalid URL encoding in audit ID',
          });
          return;
        }
        const id = decodedId.value;
        const stored = id === 'latest'
          ? (() => {
              const latest = ctx.ledger.getFullLedger().recentAudits?.[0];
              return latest ? ctx.ledger.getAudit(latest.auditId) : null;
            })()
          : ctx.ledger.getAudit(id);
        if (!stored) {
          sendJson(req, res, 404, {
            ok: false,
            code: 'AUDIT_NOT_FOUND',
            error: `Audit "${id}" not found`,
          });
          return;
        }
        const resolvedAuditId = stored.auditId || stored.receipt?.auditId || stored.summary?.auditId || id;
        const brief = stored.agentDirective
          ? { agentDirective: stored.agentDirective, agentSummaryMarkdown: stored.agentSummaryMarkdown }
          : buildAgentBrief(stored);
        sendJson(req, res, 200, {
          ok: true,
          mcpToolCall: {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'audit_solana_token',
              arguments: {
                mintOrQuery: stored.receipt?.token?.address || stored.fixtureId || '',
                orderSizeUsd: stored.orderSizeUsd ?? stored.receipt?.orderSizeUsd ?? 2500,
                maxSlippageBps: stored.maxSlippageBps ?? stored.receipt?.maxSlippageBps ?? 150,
              },
            },
          },
          agentResponse: {
            agentDirective: brief.agentDirective,
            auditId: resolvedAuditId,
            verdict: stored.receipt?.verdict,
            riskScore: stored.receipt?.riskScore,
            approvedOrderUsd: stored.receipt?.approvedOrderUsd,
            heliusForensics: stored.receipt?.heliusForensics ?? null,
            attestation: stored.receipt?.attestation ?? null,
            jupiterGuard: stored.jupiterGuard,
            grounding: {
              passed: stored.grounding?.passed,
              scorePct: stored.grounding?.scorePct,
              groundedCount: stored.grounding?.groundedCount,
              totalClaims: stored.grounding?.totalClaims,
            },
            checks: (stored.receipt?.checks || []).map((c) => ({
              id: c.id,
              name: c.name,
              status: c.status,
              score: c.score,
              weight: c.weight,
              summary: c.summary,
            })),
            provenanceCount: Object.keys(stored.receipt?.provenance || {}).length,
          },
          agentSummaryMarkdown: brief.agentSummaryMarkdown,
          mcpConfigSnippet: {
            mcpServers: {
              zoll: {
                url: `${origin}/mcp`,
                command: 'node',
                args: ['src/mcpServer.mjs'],
              },
            },
          },
        });
        return;
      }

      // 7. GET /api/audit/:id
      if (method === 'GET' && pathname.startsWith('/api/audit/')) {
        const decodedId = safeDecodePathParam(pathname.slice('/api/audit/'.length));
        if (!decodedId.ok || !decodedId.value || decodedId.value.includes('/')) {
          sendJson(req, res, 400, { ok: false, code: 'INVALID_REQUEST', error: 'Invalid audit ID' });
          return;
        }
        const id = decodedId.value;
        const stored = ctx.ledger.getAudit(id);
        if (!stored) {
          sendJson(req, res, 404, {
            ok: false,
            code: 'AUDIT_NOT_FOUND',
            error: `Audit "${id}" not found`,
          });
          return;
        }
        sendJson(req, res, 200, {
          ok: true,
          ...stored,
        });
        return;
      }

      // Unknown /api/* route
      if (pathname.startsWith('/api/')) {
        sendJson(req, res, 404, {
          ok: false,
          code: 'NOT_FOUND',
          error: `Unknown API endpoint: ${method} ${pathname}`,
        });
        return;
      }

      // Static assets in public/
      if (method === 'GET' || method === 'HEAD') {
        serveStaticFile(req, res, pathname, ctx.publicDir);
        return;
      }

      sendJson(req, res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed' });
    } catch (err) {
      const { statusCode, body } = mapErrorToResponse(err);
      if (!res.headersSent) {
        sendJson(req, res, statusCode, body);
      }
    }
  };
}

/**
 * Create a Node `http.Server` instance for x402 Alpha Guard.
 * Calling `createServer(options)` does NOT bind a port until `.listen(...)` is invoked,
 * allowing tests to spin up isolated ephemeral-port servers cleanly.
 *
 * @param {object} [options]
 * @returns {http.Server & { appContext: ReturnType<typeof createAppContext>, requestHandler: Function }}
 */
export function createServer(options = {}) {
  const ctx = options.appContext ?? createAppContext(options);
  const handler = createRequestHandler(ctx);
  const server = http.createServer(handler);

  // Attach context & handler reference for tests and inspection
  /** @type {any} */ (server).appContext = ctx;
  /** @type {any} */ (server).requestHandler = handler;
  return /** @type {http.Server & { appContext: ReturnType<typeof createAppContext>, requestHandler: Function }} */ (server);
}

// Direct CLI execution: `node src/server.mjs`
const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Math.max(0, Math.floor(safeNum(process.env.PORT, 4020)));
  const server = createServer();
  server.listen(port, host, () => {
    const addr = server.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : port;
    const status = server.appContext.client.getStatus();
    const heliusStatus = server.appContext.helius ? server.appContext.helius.getStatus() : { configured: false };
    console.log(
      `[zoll] HTTP server listening on http://${host}:${boundPort} (mode=${status.effectiveMode}, cgKey=${status.hasCoinGeckoKey ? status.coinGeckoTier : 'none'}, helius=${heliusStatus.configured}, wallet=${status.hasSolanaWallet})`,
    );
  });
}
