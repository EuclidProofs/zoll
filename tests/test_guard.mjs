/**
 * x402 Alpha Guard — Adversarial QA & End-to-End Integration Test Suite
 *
 * Uses built-in Node 24 `node:test` and `node:assert/strict` (zero external deps).
 * Covers:
 *  1. CoinGecko x402 v2 Base64 `payment-required` header decoding
 *  2. BudgetGuard hard per-audit ($0.025) and per-session ($0.50) enforcement
 *  3. Deterministic 6-check Risk Engine across ALLOW / CAP_SIZE / BLOCK fixtures
 *  4. Adversarial Grounding Gate & hallucination mutation detection
 *  5. JupiterGuard execution policy enforcement (BLOCK / CAP_SIZE / ALLOW)
 *  6. HTTP Server REST API & static UI integrity + `node --check public/app.js`
 *  7. MCP Server JSON-RPC 2.0 end-to-end (in-process + live stdio subprocess)
 *  8. Repo-wide privacy & secret leak scan
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  BudgetExceededError,
  SOLANA_CAIP2,
  SOLANA_USDC_MINT,
  X402ProtocolError,
  roundTo,
} from '../src/types.mjs';
import {
  FIXTURES,
  SAMPLE_X402_CHALLENGE_PAYLOAD,
  SAMPLE_X402_PAYMENT_REQUIRED_B64,
} from '../src/fixtures.mjs';
import {
  BudgetGuard,
  CoinGeckoX402Client,
  decodePaymentRequiredHeader,
} from '../src/x402Client.mjs';
import {
  HeliusForensicsClient,
  parseAlpenglowTelemetry,
  parseFinalizedVaultDiff,
  parseHeliusBatchResults,
  parseSimulationResult,
} from '../src/heliusClient.mjs';
import {
  RwaPerpOracleClient,
  analyzeCandles,
  analyzeFundingHistory,
  analyzeL2Book,
  computeCrossVenueArbitrage,
  computeCrossVenueOracleMetrics,
  normalizeUnderlyingCandidates,
  parseHyperliquidMetaAndCtxs,
  parsePredictedFundings,
} from '../src/rwaPerpClient.mjs';
import {
  SOLANA_ED25519_PROGRAM_ID,
  SOLANA_MEMO_PROGRAM_ID,
  base58Decode,
  base58Encode,
  buildSolanaEd25519SwapEnvelope,
  checkPassportFreshness,
  compileSolanaEnvelopeTransaction,
  encodeCompactU16,
  loadOrCreateAttestationKeypair,
  signAuditReceipt,
  verifyAuditReceipt,
} from '../src/attestation.mjs';
import {
  SLIPPAGE_CURVE_SIZES_USD,
  computeAmmSlippageBps,
  computeMaxSafeClipUsd,
  runDeterministicAudit,
} from '../src/riskEngine.mjs';
import {
  generateGroundedMemo,
  verifyMemoGrounding,
} from '../src/groundingVerifier.mjs';
import {
  evaluateJupiterGuard,
  fetchJupiterSlippageCurve,
  probeRoundTripHoneypot,
} from '../src/jupiterGuard.mjs';
import { createServer } from '../src/server.mjs';
import { SpendLedger } from '../src/ledger.mjs';
import {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INFO,
  createMcpContext,
  handleMcpMessage,
} from '../src/mcpServer.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

/* ============================================================================
   TEST HELPERS
   ============================================================================ */

/**
 * Dispatch an HTTP request against a `createServer()` instance.
 * Attempts a real loopback TCP request if the server is listening and permitted;
 * falls back seamlessly to in-process `server.requestHandler(req, res)` when
 * running inside a sandbox that restricts loopback TCP sockets.
 */
async function dispatchHttp(server, { method = 'GET', url = '/', body = null, headers = {} }) {
  const payload = body === null ? null : typeof body === 'string' ? body : JSON.stringify(body);
  const reqHeaders = {
    host: '127.0.0.1:4020',
    accept: 'application/json',
    ...(payload !== null ? { 'content-type': 'application/json' } : {}),
    ...headers,
  };

  // Attempt live socket when server is listening
  const addr = server.listening ? server.address() : null;
  if (addr && typeof addr === 'object' && addr.port) {
    try {
      return await new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: addr.port,
            path: url,
            method,
            headers: reqHeaders,
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              const rawText = Buffer.concat(chunks).toString('utf8');
              let json = null;
              try {
                json = rawText ? JSON.parse(rawText) : null;
              } catch {
                json = null;
              }
              resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                rawText,
                json,
                transport: 'tcp',
              });
            });
          },
        );
        req.on('error', reject);
        if (payload !== null) req.write(payload);
        req.end();
      });
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'EACCES') {
        throw err;
      }
    }
  }

  // Zero-socket in-process dispatch directly through the real HTTP request handler
  return await new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = reqHeaders;
    req.destroy = () => {};

    const resHeaders = {};
    const chunks = [];
    let resolved = false;

    const res = {
      statusCode: 200,
      headersSent: false,
      setHeader(name, value) {
        resHeaders[String(name).toLowerCase()] = value;
      },
      getHeader(name) {
        return resHeaders[String(name).toLowerCase()];
      },
      writeHead(code, hdrs = {}) {
        this.statusCode = code;
        this.headersSent = true;
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[String(k).toLowerCase()] = v;
        }
        return this;
      },
      write(chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return true;
      },
      end(chunk) {
        if (chunk !== undefined) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        if (!resolved) {
          resolved = true;
          const rawText = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = rawText ? JSON.parse(rawText) : null;
          } catch {
            json = null;
          }
          resolve({
            statusCode: this.statusCode,
            headers: resHeaders,
            rawText,
            json,
            transport: 'in-process',
          });
        }
      },
    };

    Promise.resolve(server.requestHandler(req, res)).catch(reject);

    queueMicrotask(() => {
      if (payload !== null) {
        req.emit('data', Buffer.from(payload, 'utf8'));
      }
      req.emit('end');
    });
  });
}

async function runFixtureAudit(fixtureId, overrides = {}) {
  const client = new CoinGeckoX402Client({ offline: true, loadEnv: false });
  const fx = FIXTURES[fixtureId];
  const bundle = await client.fetchAuditBundle({
    fixtureId,
    offline: true,
    auditId: `aud_test_${fixtureId}`,
  });
  const receipt = runDeterministicAudit({
    tokenData: bundle.tokenData,
    poolsData: bundle.poolsData,
    solPriceData: bundle.solPriceData,
    wireEntries: bundle.wireEntries,
    orderSizeUsd: overrides.orderSizeUsd ?? fx.defaultOrderSizeUsd,
    maxSlippageBps: overrides.maxSlippageBps ?? fx.defaultMaxSlippageBps,
    auditId: bundle.auditId,
  });
  return { bundle, receipt };
}

/* ============================================================================
   1. COINGECKO x402 v2 HEADER DECODING & SHA-256 WIRE INTEGRITY
   ============================================================================ */

test('1. x402 v2 Base64 payment-required header decoding matches live CoinGecko Solana schema', () => {
  const decoded = decodePaymentRequiredHeader(SAMPLE_X402_PAYMENT_REQUIRED_B64, {
    probedLive: true,
  });

  assert.equal(decoded.x402Version, 2);
  assert.equal(decoded.scheme, 'exact');
  assert.equal(decoded.network, SOLANA_CAIP2);
  assert.equal(decoded.network, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
  assert.equal(decoded.asset, SOLANA_USDC_MINT);
  assert.equal(decoded.asset, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
  assert.equal(decoded.amountMicroUsdc, '5000');
  assert.equal(decoded.microUsdc, 5000);
  assert.equal(decoded.amountUsdc, 0.005);
  assert.equal(decoded.payTo, '8XhngTRitTcUJMiaDJ6azw8GRSiFPpwhnmV3HYQLHUpL');
  assert.equal(decoded.feePayer, 'D6ZhtNQ5nT9ZnTHUbqXZsTx5MH2rPFiBBggX4hY1WePM');
  assert.equal(decoded.maxTimeoutSeconds, 60);
  assert.equal(decoded.allAcceptsCount, SAMPLE_X402_CHALLENGE_PAYLOAD.accepts.length);
  assert.equal(decoded.probedLive, true);

  // Rejects malformed headers cleanly with X402ProtocolError
  assert.throws(() => decodePaymentRequiredHeader(''), X402ProtocolError);
  assert.throws(() => decodePaymentRequiredHeader('%%%not-valid-json%%%'), X402ProtocolError);
  assert.throws(
    () =>
      decodePaymentRequiredHeader(
        Buffer.from(JSON.stringify({ x402Version: 2, accepts: [] })).toString('base64'),
      ),
    X402ProtocolError,
  );
});

test('1b. CoinGeckoX402Client computes exact SHA-256 response digests on every wire entry', async () => {
  const client = new CoinGeckoX402Client({ offline: true, loadEnv: false });
  const { data, rawText, wireEntry } = await client.getSolPrice({ offline: true });

  const expectedHash = crypto.createHash('sha256').update(rawText).digest('hex');
  assert.equal(data.solana.usd, 184.5);
  assert.equal(wireEntry.rawSha256, expectedHash);
  assert.match(wireEntry.rawSha256, /^[0-9a-f]{64}$/);
  assert.equal(wireEntry.challenge.amountUsdc, 0.005);
  assert.equal(wireEntry.challenge.network, SOLANA_CAIP2);
});

/* ============================================================================
   2. BUDGET GUARD HARD ENFORCEMENT
   ============================================================================ */

test('2. BudgetGuard enforces hard per-audit ($0.025) and per-session ($0.50) caps before payment', async () => {
  // 2a. Per-audit cap: 5 calls * $0.005 = $0.025 allowed; 6th call MUST throw
  const auditGuard = new BudgetGuard({ maxPerAuditUsdc: 0.025, maxSessionUsdc: 0.5 });
  auditGuard.beginAudit('aud_cap_test');
  for (let i = 0; i < 5; i += 1) {
    auditGuard.authorize(0.005, `call_${i + 1}`);
  }
  assert.equal(auditGuard.getStatus().auditSpentUsdc, 0.025);
  assert.equal(auditGuard.getStatus().auditRemainingUsdc, 0);

  assert.throws(
    () => auditGuard.authorize(0.005, 'call_6_over_cap'),
    (err) => {
      assert.ok(err instanceof BudgetExceededError);
      assert.equal(err.scope, 'audit');
      assert.equal(err.capUsdc, 0.025);
      assert.equal(err.spentUsdc, 0.025);
      assert.equal(err.requestedUsdc, 0.005);
      return true;
    },
  );
  // Ensure failed authorization did not mutate spend
  assert.equal(auditGuard.getStatus().auditSpentUsdc, 0.025);
  assert.equal(auditGuard.getStatus().totalAuthorizations, 5);

  // 2b. Per-session cap: 20 audits * $0.025 = $0.50 allowed; 21st audit call MUST throw
  const sessionGuard = new BudgetGuard({ maxPerAuditUsdc: 0.025, maxSessionUsdc: 0.5 });
  for (let auditIdx = 0; auditIdx < 20; auditIdx += 1) {
    sessionGuard.beginAudit(`aud_session_${auditIdx}`);
    for (let callIdx = 0; callIdx < 5; callIdx += 1) {
      sessionGuard.authorize(0.005, `s_${auditIdx}_${callIdx}`);
    }
  }
  assert.equal(sessionGuard.getStatus().sessionSpentUsdc, 0.5);
  assert.equal(sessionGuard.getStatus().sessionRemainingUsdc, 0);

  sessionGuard.beginAudit('aud_session_21_blocked');
  assert.throws(
    () => sessionGuard.authorize(0.005, 'session_over_cap'),
    (err) => {
      assert.ok(err instanceof BudgetExceededError);
      assert.equal(err.scope, 'session');
      assert.equal(err.capUsdc, 0.5);
      assert.equal(err.spentUsdc, 0.5);
      return true;
    },
  );
  assert.equal(sessionGuard.getStatus().sessionSpentUsdc, 0.5);

  // 2c. Client-level enforcement blocks BEFORE any network/payment call is dispatched
  let fetchCalledCount = 0;
  const tightGuard = new BudgetGuard({ maxPerAuditUsdc: 0.01, maxSessionUsdc: 0.5 });
  const client = new CoinGeckoX402Client({
    offline: true,
    loadEnv: false,
    budgetGuard: tightGuard,
    fetchImpl: async () => {
      fetchCalledCount += 1;
      throw new Error('fetchImpl must never be called after budget breach');
    },
  });

  // 3-call audit needs $0.015 > $0.010 cap -> must reject with BudgetExceededError
  await assert.rejects(
    () => client.fetchAuditBundle({ fixtureId: 'healthy_liquid', offline: true, enforceBudget: true }),
    (err) => err instanceof BudgetExceededError && err.scope === 'audit',
  );
  assert.equal(fetchCalledCount, 0);
});

/* ============================================================================
   3. DETERMINISTIC 6-CHECK RISK ENGINE (ALLOW / CAP_SIZE / BLOCK)
   ============================================================================ */

test('3. Deterministic Risk Engine produces exact verdicts, monotonic slippage, exact wash-churn, and full SHA-256 provenance', async () => {
  const healthy = await runFixtureAudit('healthy_liquid', {
    orderSizeUsd: 10000,
    maxSlippageBps: 100,
  });
  const medium = await runFixtureAudit('medium_cap_size', {
    orderSizeUsd: 10000,
    maxSlippageBps: 100,
  });
  const rug = await runFixtureAudit('rug_wash_trap', {
    orderSizeUsd: 5000,
    maxSlippageBps: 100,
  });

  // 3a. Expected verdicts across the 3 canonical regimes
  assert.equal(healthy.receipt.verdict, 'ALLOW');
  assert.equal(healthy.receipt.approvedOrderUsd, 10000);
  assert.ok(healthy.receipt.riskScore < 25, `Expected low riskScore for ALLOW, got ${healthy.receipt.riskScore}`);

  assert.equal(medium.receipt.verdict, 'CAP_SIZE');
  assert.ok(medium.receipt.approvedOrderUsd > 0 && medium.receipt.approvedOrderUsd < 10000);
  assert.ok(medium.receipt.approvedOrderUsd <= medium.receipt.maxSafeClipUsd);

  assert.equal(rug.receipt.verdict, 'BLOCK');
  assert.equal(rug.receipt.approvedOrderUsd, 0);
  assert.ok(rug.receipt.riskScore >= 70, `Expected high riskScore for BLOCK, got ${rug.receipt.riskScore}`);
  assert.ok(rug.receipt.estimatedLossPreventedUsd > 0);

  // 3b. Verify exact formulas and invariants across all 3 receipts
  for (const { fxId, receipt } of [
    { fxId: 'healthy_liquid', receipt: healthy.receipt },
    { fxId: 'medium_cap_size', receipt: medium.receipt },
    { fxId: 'rug_wash_trap', receipt: rug.receipt },
  ]) {
    const fx = FIXTURES[fxId];
    const pAttrs = fx.poolsData.data[0].attributes;
    const reserveUsd = Number(pAttrs.reserve_in_usd);

    // 6 checks present
    assert.equal(receipt.checks.length, 6);

    // Slippage curve covers all 5 canonical sizes and is strictly non-decreasing (monotonic)
    assert.equal(receipt.slippageCurve.length, SLIPPAGE_CURVE_SIZES_USD.length);
    for (let i = 0; i < receipt.slippageCurve.length; i += 1) {
      const pt = receipt.slippageCurve[i];
      assert.equal(pt.orderUsd, SLIPPAGE_CURVE_SIZES_USD[i]);
      const expectedBps = computeAmmSlippageBps(pt.orderUsd, reserveUsd);
      assert.equal(pt.impactBps, expectedBps);
      if (i > 0) {
        assert.ok(
          pt.impactBps >= receipt.slippageCurve[i - 1].impactBps,
          `Slippage curve not monotonic for ${fxId} at $${pt.orderUsd}`,
        );
      }
    }

    // Exact maxSafeClipUsd inverse verification
    const expectedSafeClip = computeMaxSafeClipUsd(reserveUsd, receipt.maxSlippageBps);
    assert.equal(receipt.maxSafeClipUsd, expectedSafeClip);
    const impactAtSafeClip = computeAmmSlippageBps(receipt.maxSafeClipUsd, reserveUsd);
    assert.ok(
      impactAtSafeClip <= receipt.maxSlippageBps + 0.2,
      `Impact at maxSafeClipUsd (${impactAtSafeClip}) exceeded limit (${receipt.maxSlippageBps})`,
    );

    // Exact wash-churn formula: (buys + sells) / (buyers + sellers)
    const txH1 = pAttrs.transactions.h1;
    const txH24 = pAttrs.transactions.h24;
    const expectedChurnH1 = roundTo((txH1.buys + txH1.sells) / (txH1.buyers + txH1.sellers), 2);
    const expectedChurnH24 = roundTo((txH24.buys + txH24.sells) / (txH24.buyers + txH24.sellers), 2);
    assert.equal(receipt.provenance.bot_churn_ratio_h1.value, expectedChurnH1);
    assert.equal(receipt.provenance.bot_churn_ratio_h24.value, expectedChurnH24);

    // SHA-256 provenance completeness on every metric and every check.metricKeys
    const provEntries = Object.values(receipt.provenance);
    assert.ok(provEntries.length >= 20, `Expected >=20 provenance entries for ${fxId}`);
    for (const entry of provEntries) {
      assert.match(entry.rawSha256, /^[0-9a-f]{64}$/, `Invalid SHA-256 for ${entry.key}`);
      assert.ok(entry.endpoint && entry.endpoint.startsWith('/'), `Missing endpoint for ${entry.key}`);
      assert.ok(entry.jsonPointer && entry.jsonPointer.startsWith('/'), `Missing jsonPointer for ${entry.key}`);
      assert.ok(entry.fetchedAt, `Missing fetchedAt for ${entry.key}`);
      assert.ok(entry.wireId, `Missing wireId for ${entry.key}`);
      assert.ok(typeof entry.formatted === 'string' && entry.formatted.length > 0);
    }
    for (const check of receipt.checks) {
      assert.ok(Array.isArray(check.metricKeys) && check.metricKeys.length > 0);
      for (const mk of check.metricKeys) {
        assert.ok(receipt.provenance[mk], `Check ${check.id} references missing provenance key ${mk}`);
      }
    }
  }
});

/* ============================================================================
   4. ADVERSARIAL GROUNDING GATE (ZERO-HALLUCINATION VERIFIER)
   ============================================================================ */

test('4. Adversarial Grounding Gate passes 100% on generated memos and catches single-number mutations', async () => {
  for (const fixtureId of ['healthy_liquid', 'medium_cap_size', 'rug_wash_trap']) {
    const { receipt } = await runFixtureAudit(fixtureId);
    const memo = generateGroundedMemo(receipt);
    const baseCheck = verifyMemoGrounding(memo, receipt);

    // (a) Generated memo must pass 100% grounded
    assert.equal(baseCheck.passed, true, `${fixtureId} generated memo failed grounding: ${JSON.stringify(baseCheck.ungroundedClaims)}`);
    assert.equal(baseCheck.scorePct, 100);
    assert.equal(baseCheck.ungroundedCount, 0);
    assert.ok(baseCheck.totalClaims >= 15);

    // (b1) Mutate a SINGLE dollar figure (reserve_usd)
    const fakeDollar = '$99,420,000';
    const mutatedDollarMemo = memo.replace(receipt.provenance.reserve_usd.formatted, fakeDollar);
    assert.notEqual(mutatedDollarMemo, memo);
    const dollarResult = verifyMemoGrounding(mutatedDollarMemo, receipt);
    assert.equal(dollarResult.passed, false, `Failed to catch mutated dollar figure on ${fixtureId}`);
    assert.ok(
      dollarResult.ungroundedClaims.some((c) => c.raw === fakeDollar),
      `Expected ${fakeDollar} in ungroundedClaims: ${JSON.stringify(dollarResult.ungroundedClaims)}`,
    );

    // (b2) Mutate a SINGLE percentage (reserve_to_fdv_pct)
    const fakePct = '77.77%';
    const mutatedPctMemo = memo.replace(receipt.provenance.reserve_to_fdv_pct.formatted, fakePct);
    assert.notEqual(mutatedPctMemo, memo);
    const pctResult = verifyMemoGrounding(mutatedPctMemo, receipt);
    assert.equal(pctResult.passed, false, `Failed to catch mutated percentage on ${fixtureId}`);
    assert.ok(
      pctResult.ungroundedClaims.some((c) => c.raw === fakePct),
      `Expected ${fakePct} in ungroundedClaims: ${JSON.stringify(pctResult.ungroundedClaims)}`,
    );

    // (b3) Mutate a SINGLE ratio (bot_churn_ratio_h24)
    const fakeRatio = '88.88x';
    const mutatedRatioMemo = memo.replace(receipt.provenance.bot_churn_ratio_h24.formatted, fakeRatio);
    assert.notEqual(mutatedRatioMemo, memo);
    const ratioResult = verifyMemoGrounding(mutatedRatioMemo, receipt);
    assert.equal(ratioResult.passed, false, `Failed to catch mutated ratio on ${fixtureId}`);
    assert.ok(
      ratioResult.ungroundedClaims.some((c) => c.raw === fakeRatio),
      `Expected ${fakeRatio} in ungroundedClaims: ${JSON.stringify(ratioResult.ungroundedClaims)}`,
    );

    // (b4) Inject an uncited fabricated figure anywhere in prose
    const uncitedMemo = `${memo}\n\nAdditional claim: Liquidity pool guarantees $42,123,000 depth.`;
    const uncitedResult = verifyMemoGrounding(uncitedMemo, receipt);
    assert.equal(uncitedResult.passed, false);
    assert.ok(uncitedResult.ungroundedClaims.some((c) => c.raw === '$42,123,000'));
  }

  // (c) Numberless puff memo cannot sneak past the gate
  const { receipt } = await runFixtureAudit('healthy_liquid');
  const emptyClaims = verifyMemoGrounding('Bullish Solana token, totally safe to ape in now.', receipt);
  assert.equal(emptyClaims.passed, false);
  assert.equal(emptyClaims.totalClaims, 0);
});

/* ============================================================================
   5. JUPITER GUARD POLICY ENFORCEMENT
   ============================================================================ */

test('5. JupiterGuard enforces BLOCK hard refusal, CAP_SIZE input trim, and ALLOW preservation', async () => {
  // BLOCK -> hard refuses quote
  const { receipt: rugReceipt } = await runFixtureAudit('rug_wash_trap', { orderSizeUsd: 5000 });
  const blockGuard = await evaluateJupiterGuard(rugReceipt, { offline: true });
  assert.equal(blockGuard.allowed, false);
  assert.equal(blockGuard.action, 'BLOCKED');
  assert.equal(blockGuard.verdict, 'BLOCK');
  assert.equal(blockGuard.approvedOrderUsd, 0);
  assert.equal(blockGuard.blockedOrderUsd, 5000);
  assert.equal(blockGuard.quote, null);
  assert.equal(blockGuard.blinkPreview.enabled, false);
  assert.ok(blockGuard.estimatedLossPreventedUsd > 0);

  // CAP_SIZE -> trims quote input to approvedOrderUsd
  const { receipt: capReceipt } = await runFixtureAudit('medium_cap_size', {
    orderSizeUsd: 10000,
    maxSlippageBps: 100,
  });
  const capGuard = await evaluateJupiterGuard(capReceipt, { offline: true });
  assert.equal(capGuard.allowed, true);
  assert.equal(capGuard.action, 'CAPPED_QUOTE');
  assert.equal(capGuard.verdict, 'CAP_SIZE');
  assert.equal(capGuard.requestedOrderUsd, 10000);
  assert.equal(capGuard.approvedOrderUsd, capReceipt.approvedOrderUsd);
  assert.ok(capGuard.approvedOrderUsd > 0 && capGuard.approvedOrderUsd < 10000);
  assert.ok(capGuard.quote !== null);
  assert.equal(capGuard.quote.inAmount, String(Math.round(capGuard.approvedOrderUsd * 1e6)));
  assert.ok(capGuard.dynamicSlippageBps <= 100);
  assert.equal(capGuard.blinkPreview.enabled, true);

  // ALLOW -> preserves full order size
  const { receipt: allowReceipt } = await runFixtureAudit('healthy_liquid', {
    orderSizeUsd: 10000,
    maxSlippageBps: 100,
  });
  const allowGuard = await evaluateJupiterGuard(allowReceipt, { offline: true });
  assert.equal(allowGuard.allowed, true);
  assert.equal(allowGuard.action, 'APPROVED_QUOTE');
  assert.equal(allowGuard.verdict, 'ALLOW');
  assert.equal(allowGuard.approvedOrderUsd, 10000);
  assert.equal(allowGuard.blockedOrderUsd, 0);
  assert.ok(allowGuard.quote !== null);
  assert.equal(allowGuard.quote.inAmount, String(10000 * 1e6));
  assert.equal(allowGuard.blinkPreview.enabled, true);
});

/* ============================================================================
   6. HTTP SERVER END-TO-END & UI INTEGRITY
   ============================================================================ */

test('6. Live in-process HTTP server endpoints, static UI assets, and JS syntax check pass cleanly', async () => {
  const server = createServer({ offline: true, persistLedger: false });

  // Attempt ephemeral loopback bind (gracefully ignored if sandbox forbids listen/connect)
  let listening = false;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        listening = true;
        resolve();
      });
    });
  } catch {
    listening = false;
  }

  try {
    // 6a. GET /api/health
    const health = await dispatchHttp(server, { method: 'GET', url: '/api/health' });
    assert.equal(health.statusCode, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.service, 'zoll');
    assert.deepEqual(health.json.fixtures, ['healthy_liquid', 'medium_cap_size', 'rug_wash_trap']);
    assert.ok(health.json.budget);
    assert.ok(health.json.ledgerSummary);

    // 6b. GET /api/trending
    const trending = await dispatchHttp(server, {
      method: 'GET',
      url: '/api/trending?offline=true&limit=6',
    });
    assert.equal(trending.statusCode, 200);
    assert.equal(trending.json.ok, true);
    assert.ok(trending.json.pools.length >= 3);
    assert.match(trending.json.wireEntry.rawSha256, /^[0-9a-f]{64}$/);

    // 6c. GET /api/search
    const searchOk = await dispatchHttp(server, {
      method: 'GET',
      url: '/api/search?q=JUP&offline=true',
    });
    assert.equal(searchOk.statusCode, 200);
    assert.equal(searchOk.json.ok, true);
    assert.ok(searchOk.json.pools.length >= 1);

    const searchBad = await dispatchHttp(server, { method: 'GET', url: '/api/search' });
    assert.equal(searchBad.statusCode, 400);

    // 6d. POST /api/audit across all 3 fixtures
    const auditAllow = await dispatchHttp(server, {
      method: 'POST',
      url: '/api/audit',
      body: { fixtureId: 'healthy_liquid', orderSizeUsd: 10000, maxSlippageBps: 100, offline: true },
    });
    assert.equal(auditAllow.statusCode, 200);
    assert.equal(auditAllow.json.receipt.verdict, 'ALLOW');
    assert.equal(auditAllow.json.grounding.passed, true);
    assert.equal(auditAllow.json.jupiterGuard.allowed, true);

    const auditCap = await dispatchHttp(server, {
      method: 'POST',
      url: '/api/audit',
      body: { fixtureId: 'medium_cap_size', orderSizeUsd: 10000, maxSlippageBps: 100, offline: true },
    });
    assert.equal(auditCap.statusCode, 200);
    assert.equal(auditCap.json.receipt.verdict, 'CAP_SIZE');
    assert.equal(auditCap.json.grounding.passed, true);
    assert.equal(auditCap.json.jupiterGuard.action, 'CAPPED_QUOTE');

    const auditBlock = await dispatchHttp(server, {
      method: 'POST',
      url: '/api/audit',
      body: { fixtureId: 'rug_wash_trap', orderSizeUsd: 5000, maxSlippageBps: 100, offline: true },
    });
    assert.equal(auditBlock.statusCode, 200);
    assert.equal(auditBlock.json.receipt.verdict, 'BLOCK');
    assert.equal(auditBlock.json.grounding.passed, true);
    assert.equal(auditBlock.json.jupiterGuard.allowed, false);
    assert.equal(auditBlock.json.jupiterGuard.quote, null);

    // 6e. GET /api/audit/:id
    const stored = await dispatchHttp(server, {
      method: 'GET',
      url: `/api/audit/${encodeURIComponent(auditBlock.json.auditId)}`,
    });
    assert.equal(stored.statusCode, 200);
    assert.equal(stored.json.auditId, auditBlock.json.auditId);

    const missingAudit = await dispatchHttp(server, {
      method: 'GET',
      url: '/api/audit/aud_does_not_exist',
    });
    assert.equal(missingAudit.statusCode, 404);

    // 6f. POST /api/verify-memo (grounded pass + mutated hallucination fail)
    const verifyPass = await dispatchHttp(server, {
      method: 'POST',
      url: '/api/verify-memo',
      body: {
        auditId: auditAllow.json.auditId,
        memoText: auditAllow.json.memo,
      },
    });
    assert.equal(verifyPass.statusCode, 200);
    assert.equal(verifyPass.json.passed, true);
    assert.equal(verifyPass.json.ungroundedCount, 0);

    const mutatedMemo = auditAllow.json.memo.replace(
      auditAllow.json.receipt.provenance.reserve_usd.formatted,
      '$77,777,777',
    );
    const verifyFail = await dispatchHttp(server, {
      method: 'POST',
      url: '/api/verify-memo',
      body: {
        auditId: auditAllow.json.auditId,
        memoText: mutatedMemo,
      },
    });
    assert.equal(verifyFail.statusCode, 200);
    assert.equal(verifyFail.json.passed, false);
    assert.ok(verifyFail.json.ungroundedClaims.some((c) => c.raw === '$77,777,777'));

    // 6g. GET /api/ledger
    const ledgerRes = await dispatchHttp(server, { method: 'GET', url: '/api/ledger' });
    assert.equal(ledgerRes.statusCode, 200);
    assert.equal(ledgerRes.json.ok, true);
    assert.equal(ledgerRes.json.totalAudits, 3);
    assert.deepEqual(ledgerRes.json.verdictCounts, { ALLOW: 1, CAP_SIZE: 1, BLOCK: 1 });
    assert.equal(ledgerRes.json.trapsBlocked, 1);
    assert.ok(ledgerRes.json.totalEstimatedLossPreventedUsd > 0);
    assert.equal(ledgerRes.json.recentAudits.length, 3);

    // 6h. Static UI assets & traversal defense
    const indexRes = await dispatchHttp(server, { method: 'GET', url: '/' });
    assert.equal(indexRes.statusCode, 200);
    assert.match(String(indexRes.headers['content-type']), /text\/html/);
    assert.ok(indexRes.rawText.includes('Zoll'));

    const logoRes = await dispatchHttp(server, { method: 'GET', url: '/logo.svg' });
    assert.equal(logoRes.statusCode, 200);
    assert.match(String(logoRes.headers['content-type']), /image\/svg\+xml/);

    const favRes = await dispatchHttp(server, { method: 'GET', url: '/favicon.svg' });
    assert.equal(favRes.statusCode, 200);
    assert.match(String(favRes.headers['content-type']), /image\/svg\+xml/);

    const cssRes = await dispatchHttp(server, { method: 'GET', url: '/styles.css' });
    assert.equal(cssRes.statusCode, 200);
    assert.match(String(cssRes.headers['content-type']), /text\/css/);
    assert.ok(cssRes.rawText.length > 500);

    const jsRes = await dispatchHttp(server, { method: 'GET', url: '/app.js' });
    assert.equal(jsRes.statusCode, 200);
    assert.match(String(jsRes.headers['content-type']), /javascript/);
    assert.ok(jsRes.rawText.length > 1000);

    const traversal = await dispatchHttp(server, { method: 'GET', url: '/../package.json' });
    assert.ok(traversal.statusCode === 403 || traversal.statusCode === 404);

    // 6i. Syntax check public/app.js via `node --check` & DOM ID completeness
    execFileSync(process.execPath, ['--check', path.join(REPO_ROOT, 'public', 'app.js')], {
      stdio: 'pipe',
    });

    const htmlIds = new Set(
      Array.from(indexRes.rawText.matchAll(/\bid="([^"]+)"/g), (m) => m[1]),
    );
    const referencedIds = Array.from(
      jsRes.rawText.matchAll(/document\.getElementById\(['"]([^'"]+)['"]\)/g),
      (m) => m[1],
    );
    assert.ok(referencedIds.length >= 40, 'Expected UI script to bind DOM elements');
    for (const id of referencedIds) {
      assert.ok(htmlIds.has(id), `public/app.js references missing HTML id="${id}"`);
    }
    assert.ok(
      jsRes.rawText.includes('paymentProof?.txSignature') && jsRes.rawText.includes('proof?.txSignature'),
      'public/app.js must bind x402 paymentProof.txSignature in both Provenance Drawer and Wire Inspector',
    );
  } finally {
    if (listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

test('6b. HTTP POST /api/audit returns HTTP 402 BUDGET_EXCEEDED when BudgetGuard cap is breached', async () => {
  const tightServer = createServer({
    offline: true,
    persistLedger: false,
    clientOptions: { maxPerAuditUsdc: 0.01, maxSessionUsdc: 0.5 },
  });

  const res = await dispatchHttp(tightServer, {
    method: 'POST',
    url: '/api/audit',
    body: {
      fixtureId: 'healthy_liquid',
      orderSizeUsd: 5000,
      offline: true,
      enforceBudget: true,
    },
  });
  assert.equal(res.statusCode, 402);
  assert.equal(res.json.ok, false);
  assert.equal(res.json.code, 'BUDGET_EXCEEDED');
  assert.equal(res.json.details.scope, 'audit');
});

test('6c. SpendLedger persists and reloads ROI KPIs and full audit receipts cleanly', async () => {
  const tmpFile = path.join(os.tmpdir(), `x402-alpha-guard-ledger-${crypto.randomBytes(6).toString('hex')}.json`);
  try {
    const ledger1 = new SpendLedger({ persist: true, filePath: tmpFile });
    const { receipt } = await runFixtureAudit('rug_wash_trap', { orderSizeUsd: 5000 });
    const memo = generateGroundedMemo(receipt);
    const grounding = verifyMemoGrounding(memo, receipt);
    const jupiterGuard = await evaluateJupiterGuard(receipt, { offline: true });

    ledger1.recordAudit({
      auditId: receipt.auditId,
      auditedAt: receipt.auditedAt,
      mode: 'fixture',
      orderSizeUsd: 5000,
      receipt,
      memo,
      grounding,
      jupiterGuard,
      wireEntries: receipt.wireEntries,
      costUsdc: 0.015,
    });

    const ledger2 = new SpendLedger({ persist: true, filePath: tmpFile });
    const summary = ledger2.getSummary();
    assert.equal(summary.totalAudits, 1);
    assert.equal(summary.trapsBlocked, 1);
    assert.equal(summary.totalEstimatedLossPreventedUsd, receipt.estimatedLossPreventedUsd);
    assert.ok(summary.roiMultiple > 1000);
    const reloaded = ledger2.getAudit(receipt.auditId);
    assert.ok(reloaded !== null);
    assert.equal(reloaded.receipt.verdict, 'BLOCK');
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

/* ============================================================================
   7. MCP SERVER JSON-RPC 2.0 END-TO-END (IN-PROCESS + LIVE STDIO SUBPROCESS)
   ============================================================================ */

test('7a. MCP Server JSON-RPC 2.0 in-process lifecycle and all 4 grounded tools', async () => {
  const ctx = createMcpContext({ offline: true, persistLedger: false });

  // initialize
  const initResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: MCP_PROTOCOL_VERSION, clientInfo: { name: 'qa-harness', version: '1.0' } },
    },
    ctx,
  );
  assert.equal(initResp.jsonrpc, '2.0');
  assert.equal(initResp.id, 1);
  assert.equal(initResp.result.protocolVersion, MCP_PROTOCOL_VERSION);
  assert.equal(initResp.result.serverInfo.name, MCP_SERVER_INFO.name);
  assert.ok(initResp.result.capabilities.tools);

  // notifications/initialized returns null
  const notifResp = await handleMcpMessage(
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    ctx,
  );
  assert.equal(notifResp, null);

  // tools/list returns all 12 tools
  const listResp = await handleMcpMessage(
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    ctx,
  );
  const toolNames = listResp.result.tools.map((t) => t.name);
  assert.deepEqual(toolNames, [
    'audit_solana_token',
    'scan_trending_solana_pools',
    'search_solana_pools',
    'inspect_spl_contract',
    'simulate_slippage_ladder',
    'compare_solana_candidates',
    'sweep_trending_alpha',
    'get_alpenglow_telemetry',
    'build_verified_swap_envelope',
    'inspect_rwa_and_perp_oracle',
    'analyze_perp_and_rwa_microstructure',
    'scan_perp_funding_and_rwa_alpha',
    'verify_memo_grounding',
    'verify_signed_receipt',
    'get_x402_spend_ledger',
  ]);

  // resources/list returns all 9 resources & prompts/list returns all 3 playbooks
  const resListResp = await handleMcpMessage(
    { jsonrpc: '2.0', id: 20, method: 'resources/list', params: {} },
    ctx,
  );
  assert.equal(resListResp.result.resources.length, 9);

  const promptsListResp = await handleMcpMessage(
    { jsonrpc: '2.0', id: 21, method: 'prompts/list', params: {} },
    ctx,
  );
  assert.equal(promptsListResp.result.prompts.length, 3);

  const promptGetResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 22,
      method: 'prompts/get',
      params: { name: 'pre_trade_due_diligence', arguments: { mintOrQuery: 'JUP', orderSizeUsd: '5000' } },
    },
    ctx,
  );
  assert.ok(promptGetResp.result.messages[0].content.text.includes('inspect_spl_contract'));

  // tools/call: audit_solana_token
  const auditResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'audit_solana_token',
        arguments: {
          fixtureId: 'rug_wash_trap',
          orderSizeUsd: 5000,
          maxSlippageBps: 100,
          offline: true,
        },
      },
    },
    ctx,
  );
  assert.equal(auditResp.result.isError, false);
  assert.equal(auditResp.result.content.length, 2, 'Expected JSON content[0] + Markdown Clearing Brief content[1]');
  const auditData = JSON.parse(auditResp.result.content[0].text);
  assert.equal(auditData.verdict, 'BLOCK');
  assert.equal(auditData.agentDirective.recommendedAction, 'ABORT_HARD_BLOCK');
  assert.equal(auditData.agentDirective.canExecuteSwap, false);
  assert.equal(auditData.agentDirective.ed25519Sealed, true);
  assert.equal(auditData.grounding.passed, true);
  assert.equal(auditData.jupiterGuard.allowed, false);

  // tools/call: verify_signed_receipt (valid + tampered rejection)
  const verifySigOkResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: {
        name: 'verify_signed_receipt',
        arguments: { receiptJson: JSON.stringify(auditData.receipt) },
      },
    },
    ctx,
  );
  const verifySigOk = JSON.parse(verifySigOkResp.result.content[0].text);
  assert.equal(verifySigOk.valid, true);
  assert.equal(verifySigOk.signatureValid, true);

  const tamperedReceipt = { ...auditData.receipt, verdict: 'ALLOW', approvedOrderUsd: 5000 };
  const verifySigBadResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 32,
      method: 'tools/call',
      params: {
        name: 'verify_signed_receipt',
        arguments: { receiptJson: JSON.stringify(tamperedReceipt) },
      },
    },
    ctx,
  );
  const verifySigBad = JSON.parse(verifySigBadResp.result.content[0].text);
  assert.equal(verifySigBad.valid, false);
  assert.equal(verifySigBad.receiptSha256Match, false);

  // resources/read: zoll://audit/latest
  const latestRes = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 33,
      method: 'resources/read',
      params: { uri: 'zoll://audit/latest' },
    },
    ctx,
  );
  const latestData = JSON.parse(latestRes.result.contents[0].text);
  assert.equal(latestData.auditId, auditData.auditId);

  // resources/read: policy thresholds + Ed25519 pubkey + system health
  const policyRes = await handleMcpMessage(
    { jsonrpc: '2.0', id: 34, method: 'resources/read', params: { uri: 'zoll://policy/thresholds' } },
    ctx,
  );
  assert.ok(JSON.parse(policyRes.result.contents[0].text).hardVetoRules.length >= 6);

  const pubkeyRes = await handleMcpMessage(
    { jsonrpc: '2.0', id: 35, method: 'resources/read', params: { uri: 'zoll://attestation/pubkey' } },
    ctx,
  );
  assert.equal(JSON.parse(pubkeyRes.result.contents[0].text).algorithm, 'Ed25519');

  // Exercise the 5 new MCP tools deterministically
  const splResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 36,
      method: 'tools/call',
      params: { name: 'inspect_spl_contract', arguments: { mintAddress: 'RugMint111111111111111111111111111111111111', fixtureId: 'rug_wash_trap', offline: true } },
    },
    ctx,
  );
  const splData = JSON.parse(splResp.result.content[0].text);
  assert.equal(splData.costUsdc, 0);
  assert.equal(splData.contractClean, false);
  assert.ok(splData.honeypotFlags.includes('ACTIVE_FREEZE_AUTHORITY'));

  const ladderResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 37,
      method: 'tools/call',
      params: { name: 'simulate_slippage_ladder', arguments: { reserveUsd: 120000, orderSizeUsd: 10000, maxSlippageBps: 150 } },
    },
    ctx,
  );
  const ladderData = JSON.parse(ladderResp.result.content[0].text);
  assert.equal(ladderData.needsTwapSplit, true);
  assert.ok(ladderData.chunksNeeded >= 10);

  const compareResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 38,
      method: 'tools/call',
      params: { name: 'compare_solana_candidates', arguments: { candidates: ['rug_wash_trap', 'healthy_liquid', 'medium_cap_size'], orderSizeUsd: 2500, offline: true } },
    },
    ctx,
  );
  const compareData = JSON.parse(compareResp.result.content[0].text);
  assert.equal(compareData.evaluatedCount, 3);
  assert.equal(compareData.recommendedWinner.candidate, 'healthy_liquid');

  const sweepResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 39,
      method: 'tools/call',
      params: { name: 'sweep_trending_alpha', arguments: { maxAudits: 2, orderSizeUsd: 2500, offline: true } },
    },
    ctx,
  );
  const sweepData = JSON.parse(sweepResp.result.content[0].text);
  assert.equal(sweepData.auditedCount, 2);

  // tools/call: scan_trending_solana_pools with maxRiskScore filter
  const scanResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'scan_trending_solana_pools',
        arguments: { limit: 10, maxRiskScore: 50, offline: true },
      },
    },
    ctx,
  );
  assert.equal(scanResp.result.isError, false);
  const scanData = JSON.parse(scanResp.result.content[0].text);
  assert.ok(scanData.count >= 1);
  for (const pool of scanData.pools) {
    assert.ok(pool.previewRiskScore <= 50);
  }

  // tools/call: verify_memo_grounding (pass + adversarial hallucination catch)
  const verifyOkResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'verify_memo_grounding',
        arguments: {
          memoText: auditData.memo,
          receiptJson: JSON.stringify(auditData.receipt),
        },
      },
    },
    ctx,
  );
  const verifyOk = JSON.parse(verifyOkResp.result.content[0].text);
  assert.equal(verifyOk.passed, true);
  assert.equal(verifyOk.ungroundedCount, 0);

  const tamperedMemo = auditData.memo.replace(
    auditData.receipt.provenance.reserve_usd.formatted,
    '$55,555,555',
  );
  const verifyFailResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'verify_memo_grounding',
        arguments: {
          memoText: tamperedMemo,
          receiptJson: JSON.stringify(auditData.receipt),
        },
      },
    },
    ctx,
  );
  const verifyFail = JSON.parse(verifyFailResp.result.content[0].text);
  assert.equal(verifyFail.passed, false);
  assert.ok(verifyFail.ungroundedClaims.some((c) => c.raw === '$55,555,555'));

  // tools/call: get_x402_spend_ledger
  const ledgerResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'get_x402_spend_ledger',
        arguments: {},
      },
    },
    ctx,
  );
  assert.equal(ledgerResp.result.isError, false);
  const ledgerData = JSON.parse(ledgerResp.result.content[0].text);
  assert.equal(ledgerData.ok, true);
  assert.equal(ledgerData.totalAudits, 6);
  assert.ok(ledgerData.trapsBlocked >= 2);
  assert.ok(ledgerData.totalEstimatedLossPreventedUsd > 0);
});

test('7b. MCP Server live stdio subprocess framing emits clean JSON-RPC 2.0 on stdout', async () => {
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'src', 'mcpServer.mjs')], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      X402_MODE: 'fixture',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  let stdoutBuf = '';

  const donePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`MCP stdio timed out after receiving ${responses.length} frames`));
    }, 8000);

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        responses.push(JSON.parse(trimmed));
      }
      if (responses.length >= 3) {
        clearTimeout(timer);
        child.stdin.end();
        resolve();
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const frames = [
    { jsonrpc: '2.0', id: 101, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 102, method: 'tools/list', params: {} },
    {
      jsonrpc: '2.0',
      id: 103,
      method: 'tools/call',
      params: {
        name: 'audit_solana_token',
        arguments: { fixtureId: 'healthy_liquid', orderSizeUsd: 2500, offline: true },
      },
    },
  ];
  for (const frame of frames) {
    child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  await donePromise;
  assert.equal(responses.length, 3);
  assert.equal(responses[0].id, 101);
  assert.equal(responses[0].result.serverInfo.name, 'zoll');
  assert.equal(responses[1].id, 102);
  assert.equal(responses[1].result.tools.length, 15);
  assert.equal(responses[2].id, 103);
  const parsedAudit = JSON.parse(responses[2].result.content[0].text);
  assert.equal(parsedAudit.verdict, 'ALLOW');
  assert.equal(parsedAudit.grounding.passed, true);
});

/* ============================================================================
   8. REPO-WIDE PRIVACY & SECRET LEAK SCAN
   ============================================================================ */

test('8. Repo-wide privacy & secret scan finds zero local paths, personal usernames, or committed secrets', () => {
  // .env must be gitignored (and never tracked by git if a git repo exists)
  const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /^\.env$/m, '.gitignore must ignore .env');

  if (fs.existsSync(path.join(REPO_ROOT, '.git'))) {
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '.env'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.notEqual(tracked.status, 0, 'Secret .env file must never be tracked by git');
  }

  const skipDirs = new Set(['node_modules', '.git', 'data', 'coverage']);
  const skipFiles = new Set(['.env']);
  const binaryExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ico', '.pdf', '.woff', '.woff2']);
  const scannedFiles = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) continue;
      if (dir === REPO_ROOT && (skipFiles.has(entry.name) || (entry.name.startsWith('.env.') && entry.name !== '.env.example'))) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && !binaryExts.has(path.extname(entry.name).toLowerCase())) {
        scannedFiles.push(full);
      }
    }
  }
  walk(REPO_ROOT);

  assert.ok(scannedFiles.length >= 12, `Expected >=12 repo files to scan, found ${scannedFiles.length}`);

  const macUserPathRe = new RegExp(`/${'Users'}/`, 'i');
  const linuxHomePathRe = new RegExp(`/${'home'}/[a-z0-9._-]+/`, 'i');
  const genericCiUsers = new Set(['runner', 'root', 'ubuntu', 'actions', 'vscode', 'codespace']);
  const currentUser = (() => {
    try {
      return os.userInfo().username;
    } catch {
      return '';
    }
  })();
  const usernameRe =
    currentUser && currentUser.length >= 4 && !genericCiUsers.has(currentUser.toLowerCase())
      ? new RegExp(`\\b${currentUser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
      : null;

  const secretPatterns = [
    { name: 'CoinGecko live API key', re: /\bCG-[A-Za-z0-9]{20,}\b/ },
    { name: 'Helius live API key assignment', re: /HELIUS_API_KEY\s*=\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i },
    { name: 'OpenAI/Anthropic API key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}\b/ },
    { name: 'Private key PEM block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    { name: 'Solana 64-byte keypair array', re: /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/ },
  ];

  const violations = [];
  for (const filePath of scannedFiles) {
    const rel = path.relative(REPO_ROOT, filePath);
    const content = fs.readFileSync(filePath, 'utf8');

    if (macUserPathRe.test(content)) {
      violations.push(`${rel}: contains local macOS user path`);
    }
    if (linuxHomePathRe.test(content)) {
      violations.push(`${rel}: contains local Linux home path`);
    }
    if (usernameRe && usernameRe.test(content)) {
      violations.push(`${rel}: contains local OS username`);
    }
    for (const pat of secretPatterns) {
      if (pat.re.test(content)) {
        violations.push(`${rel}: matches ${pat.name}`);
      }
    }
  }

  assert.deepEqual(violations, [], `Privacy/secret scan violations:\n${violations.join('\n')}`);
});

test('9. Helius RPC forensics parses SPL/Token-2022 authorities, holder concentration, hard vetoes, and redacts API keys', async () => {
  const fakeSecret = '11111111-2222-3333-4444-555555555555';
  const mockBatch = [
    {
      jsonrpc: '2.0',
      id: 'mint_info',
      result: {
        value: {
          owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
          data: {
            program: 'spl-token-2022',
            parsed: {
              type: 'mint',
              info: {
                decimals: 6,
                mintAuthority: 'MintAuth11111111111111111111111111111111111',
                freezeAuthority: 'FreezeAuth111111111111111111111111111111111',
                isInitialized: true,
                supply: '1000000000000',
                extensions: [
                  { extension: 'permanentDelegate', state: { delegate: 'DelAuth111111111111111111111111111111111111' } },
                  { extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 450 } } },
                ],
              },
            },
          },
        },
      },
    },
    {
      jsonrpc: '2.0',
      id: 'largest_accounts',
      result: {
        value: [
          { address: 'Whale11111111111111111111111111111111111111', uiAmountString: '420000' },
          { address: 'Whale22222222222222222222222222222222222222', uiAmountString: '180000' },
          { address: 'Whale33333333333333333333333333333333333333', uiAmountString: '120000' },
        ],
      },
    },
    {
      jsonrpc: '2.0',
      id: 'token_supply',
      result: {
        value: { amount: '1000000000000', decimals: 6, uiAmountString: '1000000' },
      },
    },
  ];

  const mockMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const parsed = parseHeliusBatchResults(mockMint, mockBatch);
  assert.equal(parsed.available, true);
  assert.equal(parsed.isToken2022, true);
  assert.equal(parsed.mintAuthorityActive, true);
  assert.equal(parsed.freezeAuthorityActive, true);
  assert.equal(parsed.hasPermanentDelegate, true);
  assert.equal(parsed.transferFeeBps, 450);
  assert.equal(parsed.top1HolderPct, 42);
  assert.equal(parsed.top10HolderPct, 72);

  // Live-path client with mocked fetchImpl: verify SHA-256 + strict API key redaction
  const helius = new HeliusForensicsClient({
    apiKey: fakeSecret,
    fetchImpl: async (url) => {
      assert.ok(url.includes(fakeSecret), 'Outbound RPC call should include API key');
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(mockBatch),
      };
    },
  });

  const inspected = await helius.inspectMint(mockMint);
  assert.equal(inspected.available, true);
  assert.match(inspected.rawSha256, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(inspected).includes(fakeSecret), 'Helius API key must NEVER appear in inspected payload or wireEntry');
  assert.equal(inspected.wireEntry.sourceType, 'helius_rpc');
  assert.equal(inspected.wireEntry.costUsdc, 0);

  // Feed Helius Token-2022 Permanent Delegate + Freeze Auth into medium_cap_size pool -> upgrades to hard BLOCK!
  const client = new CoinGeckoX402Client({ offline: true });
  const bundle = await client.fetchAuditBundle({ fixtureId: 'medium_cap_size', offline: true });
  const receipt = runDeterministicAudit({
    tokenData: bundle.tokenData,
    poolsData: bundle.poolsData,
    solPriceData: bundle.solPriceData,
    heliusData: inspected,
    wireEntries: [...bundle.wireEntries, inspected.wireEntry],
    orderSizeUsd: 2500,
    maxSlippageBps: 150,
  });

  assert.equal(receipt.checks.length, 8, 'Expected 8 checks (6 CoinGecko + 2 Helius)');
  assert.equal(receipt.verdict, 'BLOCK', 'Active Freeze Authority + Permanent Delegate on mid-cap pool must trigger hard BLOCK');
  assert.equal(receipt.provenance.helius_transfer_fee_bps.value, 450);
  assert.equal(receipt.provenance.helius_top10_holder_pct.value, 72);

  const memo = generateGroundedMemo(receipt);
  const grounding = verifyMemoGrounding(memo, receipt);
  assert.equal(grounding.passed, true, `8-check Helius memo must pass 100% grounding gate: ${JSON.stringify(grounding.ungroundedClaims)}`);
  assert.equal(grounding.ungroundedCount, 0);
});

test('10. Ed25519 Clearing Certificate signing detects verdict & provenance tampering and powers HTTP /api/verify-receipt & /api/agent-payload', async () => {
  const keypair = loadOrCreateAttestationKeypair({ persist: false });
  const { receipt } = await runFixtureAudit('healthy_liquid', { orderSizeUsd: 2500 });
  receipt.attestation = signAuditReceipt(receipt, keypair);

  const okCheck = verifyAuditReceipt(receipt);
  assert.equal(okCheck.valid, true);
  assert.equal(okCheck.algorithm, 'Ed25519');
  assert.equal(okCheck.keyId, keypair.keyId);
  assert.equal(okCheck.provenanceDigestMatch, true);
  assert.equal(okCheck.receiptSha256Match, true);
  assert.equal(okCheck.signatureValid, true);

  // Tamper provenance value by 1 dollar -> provenanceDigest must fail
  const tamperedProv = structuredClone(receipt);
  tamperedProv.provenance.reserve_usd.value += 1;
  const provCheck = verifyAuditReceipt(tamperedProv);
  assert.equal(provCheck.valid, false);
  assert.equal(provCheck.provenanceDigestMatch, false);

  // End-to-end HTTP endpoints (/api/audit -> /api/verify-receipt -> /api/agent-payload/:id)
  const server = createServer({ offline: true, persistLedger: false });

  const auditRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/audit',
    body: { fixtureId: 'medium_cap_size', orderSizeUsd: 5000, maxSlippageBps: 150 },
  });
  assert.equal(auditRes.statusCode, 200);
  assert.equal(auditRes.json.receipt.attestation.algorithm, 'Ed25519');

  const verifyHttpOk = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/verify-receipt',
    body: { receipt: auditRes.json.receipt },
  });
  assert.equal(verifyHttpOk.statusCode, 200);
  assert.equal(verifyHttpOk.json.valid, true);

  const agentPayloadRes = await dispatchHttp(server, {
    method: 'GET',
    url: `/api/agent-payload/${auditRes.json.auditId}`,
  });
  assert.equal(agentPayloadRes.statusCode, 200);
  assert.equal(agentPayloadRes.json.agentResponse.agentDirective.ed25519Sealed, true);
  assert.ok(agentPayloadRes.json.agentSummaryMarkdown.includes('Ed25519 Clearing Seal'));
  assert.ok(agentPayloadRes.json.mcpConfigSnippet.mcpServers.zoll);

  // Live Streamable HTTP MCP endpoint + agent discovery (/mcp & /llms.txt)
  const llmsRes = await dispatchHttp(server, { method: 'GET', url: '/llms.txt' });
  assert.equal(llmsRes.statusCode, 200);
  assert.ok(llmsRes.rawText.includes('Point Your Agent Here'));
  assert.ok(llmsRes.rawText.includes('/mcp'));

  const mcpInfoRes = await dispatchHttp(server, { method: 'GET', url: '/mcp' });
  assert.equal(mcpInfoRes.statusCode, 200);
  assert.equal(mcpInfoRes.json.tools.length, 15);
  assert.equal(mcpInfoRes.json.resources.length, 9);
  assert.equal(mcpInfoRes.json.prompts.length, 3);

  const mcpPostRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/mcp',
    body: { jsonrpc: '2.0', id: 77, method: 'tools/list', params: {} },
  });
  assert.equal(mcpPostRes.statusCode, 200);
  assert.equal(mcpPostRes.json.id, 77);
  assert.equal(mcpPostRes.json.result.tools.length, 15);
});

test('11. Live Jupiter slippage ladder fetches 5-point multi-pool quotes in parallel and handles partial no-route gracefully', async () => {
  const mockMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const offlineRes = await fetchJupiterSlippageCurve({ outputMint: mockMint, offline: true });
  assert.equal(offlineRes, null);

  const mockImpactByUsd = {
    100: 0.0012,
    1000: 0.0045,
    5000: 0.0185,
    10000: 0.0396,
  };

  const ladder = await fetchJupiterSlippageCurve({
    outputMint: mockMint,
    slippageBps: 150,
    fetchImpl: async (url) => {
      const u = new URL(url);
      const usd = Math.round(Number(u.searchParams.get('amount')) / 1e6);
      if (!(usd in mockImpactByUsd)) {
        return { ok: false, status: 400, json: async () => ({ error: 'No route' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          inputMint: u.searchParams.get('inputMint'),
          outputMint: mockMint,
          inAmount: u.searchParams.get('amount'),
          outAmount: String(usd * 1000000),
          slippageBps: 150,
          priceImpactPct: String(mockImpactByUsd[usd]),
          routePlan: [{ swapInfo: { label: 'Whirlpool' } }, { swapInfo: { label: 'Raydium CP' } }],
        }),
      };
    },
  });

  assert.ok(ladder !== null);
  assert.equal(ladder.source, 'jupiter_live_ladder');
  assert.equal(ladder.availableCount, 4);
  assert.equal(ladder.totalPoints, 5);
  assert.match(ladder.rawSha256, /^[0-9a-f]{64}$/);
  assert.equal(ladder.points.find((p) => p.orderUsd === 10000).impactPct, 3.96);
  assert.equal(ladder.points.find((p) => p.orderUsd === 50000).available, false);
});

test('12. Alpenglow Votor telemetry, Ghost Liquidity vault diff, Round-Trip Honeypot proof, and Solana Ed25519SigVerify execution envelopes', async () => {
  // 12a. Alpenglow Votor parsing (1-slot fast track, 0% on-chain vote bloat)
  const ag = parseAlpenglowTelemetry([
    { id: 'slot_processed', result: 476735001 },
    { id: 'slot_confirmed', result: 476735000 },
    { id: 'slot_finalized', result: 476735000 },
    { id: 'finalized_blockhash', result: { value: { blockhash: 'SEK9pp5oRhc1vBdoApqzbXAiVPKL2ECLyk4ZvfZ2DsQ', lastValidBlockHeight: 454746577 } } },
    { id: 'perf_samples', result: [{ numSlots: 275, samplePeriodSecs: 60, numTransactions: 110223, numNonVoteTransactions: 110223 }] },
  ]);
  assert.equal(ag.available, true);
  assert.equal(ag.votorMode, 'ALPENGLOW_FAST_TRACK');
  assert.equal(ag.finalityLagSlots, 1);
  assert.equal(ag.voteTxSharePct, 0);
  assert.equal(ag.votorOffchainVotesActive, true);

  // 12b. Ghost Liquidity finalized vault diff (>70% LP drained on-chain while indexer still shows $100k)
  const mockMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const vd = parseFinalizedVaultDiff(
    [
      {
        id: 'pool_vaults_spl',
        result: {
          value: [
            { account: { data: { parsed: { info: { mint: mockMint, tokenAmount: { uiAmountString: '10000' } } } } } },
            { account: { data: { parsed: { info: { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', tokenAmount: { uiAmountString: '9000' } } } } } },
          ],
        },
      },
      { id: 'pool_vaults_t22', result: { value: [] } },
    ],
    { mintAddress: mockMint, tokenPriceUsd: 1.0, solPriceUsd: 180, indexedReserveUsd: 100000 },
  );
  assert.equal(vd.vaultChecked, true);
  assert.equal(vd.finalizedVaultUsd, 19000);
  assert.equal(vd.ghostLiquidityPull, true);
  assert.ok(vd.ghostDriftPct < -75);

  // 12c. Live Round-Trip Buy -> Sell Honeypot Proof (Buy quotes cleanly, Sell has NO ROUTE)
  const rtTrap = await probeRoundTripHoneypot({
    outputMint: mockMint,
    testUsd: 1000,
    fetchImpl: async (url) => {
      const u = new URL(url);
      if (u.searchParams.get('outputMint') === mockMint) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            inputMint: u.searchParams.get('inputMint'),
            outputMint: mockMint,
            inAmount: '1000000000',
            outAmount: '5000000000',
            priceImpactPct: '0.012',
            routePlan: [{ swapInfo: { label: 'PumpSwap' } }],
          }),
        };
      }
      // Reverse sell returns 400 No Route (honeypot!)
      return { ok: false, status: 400, json: async () => ({ error: 'No route' }) };
    },
  });
  assert.equal(rtTrap.available, true);
  assert.equal(rtTrap.sellRouteAvailable, false);
  assert.equal(rtTrap.honeypotDetected, true);
  assert.equal(rtTrap.roundTripRetentionPct, 0);

  // 12d. Full 10-check HTTP audit + slot-bound Ed25519 Passport TTL + Solana Ed25519SigVerify Precompile Envelope
  const server = createServer({ offline: true, persistLedger: false });
  const auditRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/audit',
    body: { fixtureId: 'healthy_liquid', orderSizeUsd: 2500, maxSlippageBps: 150 },
  });
  assert.equal(auditRes.statusCode, 200);
  assert.equal(auditRes.json.receipt.checks.length, 11, 'Expected all 11 deterministic checks (6 CG + 2 Helius + Alpenglow + Round-Trip + RWA/Hyperliquid Perp)');
  assert.equal(auditRes.json.grounding.passed, true, `11-check memo must pass 100% grounding gate: ${JSON.stringify(auditRes.json.grounding.ungroundedClaims)}`);
  assert.ok(auditRes.json.receipt.attestation.finalizedSlot > 0);
  assert.equal(auditRes.json.receipt.attestation.ttlSlots, 25);

  const freshOk = checkPassportFreshness(auditRes.json.receipt, auditRes.json.receipt.attestation.finalizedSlot + 5);
  assert.equal(freshOk.fresh, true);
  const freshExpired = checkPassportFreshness(auditRes.json.receipt, auditRes.json.receipt.attestation.validUntilSlot + 1);
  assert.equal(freshExpired.fresh, false);

  const envRes = await dispatchHttp(server, {
    method: 'GET',
    url: `/api/execution-envelope/${auditRes.json.auditId}`,
  });
  assert.equal(envRes.statusCode, 200);
  assert.equal(envRes.json.envelope.precompileSignatureVerified, true);
  assert.equal(envRes.json.envelope.instructions[0].programId, 'Ed25519SigVerify111111111111111111111111111');
  assert.equal(envRes.json.envelope.instructions[1].programId, 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

  const agRes = await dispatchHttp(server, { method: 'GET', url: '/api/alpenglow?offline=true' });
  assert.equal(agRes.statusCode, 200);
  assert.equal(agRes.json.votorMode, 'ALPENGLOW_FAST_TRACK');
});

/* ============================================================================
   13-19. ADVERSARIAL SECURITY REGRESSION SUITE (P0 / P1 / P2 HARDENING)
   ============================================================================ */

test('13. P0 #1: Self-signed rogue Ed25519 keypair forgery fails verifyAuditReceipt, HTTP /api/verify-receipt, and MCP verify_signed_receipt', async () => {
  const trustedKeypair = loadOrCreateAttestationKeypair({ persist: false });
  const rogueKeypair = loadOrCreateAttestationKeypair({ persist: false });
  assert.notEqual(trustedKeypair.keyId, rogueKeypair.keyId);

  const { receipt: rugReceipt } = await runFixtureAudit('rug_wash_trap', { orderSizeUsd: 5000 });
  assert.equal(rugReceipt.verdict, 'BLOCK');

  // Legitimate receipt signed by Zoll's trusted keypair MUST pass pinned verification
  const legitReceipt = structuredClone(rugReceipt);
  legitReceipt.attestation = signAuditReceipt(legitReceipt, trustedKeypair);
  const legitCheck = verifyAuditReceipt(legitReceipt, {
    trustedPublicKeySpkiB64: trustedKeypair.publicKeySpkiB64,
    trustedKeyId: trustedKeypair.keyId,
  });
  assert.equal(legitCheck.valid, true);
  assert.equal(legitCheck.trustedKeyPinned, true);
  assert.equal(legitCheck.trustedKeyMatch, true);

  // Adversary flips BLOCK -> ALLOW, $999,999 and re-signs with a rogue Ed25519 keypair
  const forgedReceipt = structuredClone(rugReceipt);
  forgedReceipt.verdict = 'ALLOW';
  forgedReceipt.approvedOrderUsd = 999999;
  forgedReceipt.attestation = signAuditReceipt(forgedReceipt, rogueKeypair);

  // (a) Direct verifyAuditReceipt with pinned trusted key MUST reject
  const directCheck = verifyAuditReceipt(forgedReceipt, {
    trustedPublicKeySpkiB64: trustedKeypair.publicKeySpkiB64,
    trustedKeyId: trustedKeypair.keyId,
  });
  assert.equal(directCheck.valid, false);
  assert.equal(directCheck.trustedKeyPinned, true);
  assert.equal(directCheck.trustedKeyMatch, false);

  // (b) Non-Ed25519 SPKI key substitution MUST fail
  const { publicKey: ecPub } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const nonEdReceipt = structuredClone(forgedReceipt);
  nonEdReceipt.attestation.publicKeySpkiB64 = ecPub.export({ type: 'spki', format: 'der' }).toString('base64');
  const nonEdCheck = verifyAuditReceipt(nonEdReceipt);
  assert.equal(nonEdCheck.valid, false);

  // (c) HTTP POST /api/verify-receipt MUST reject rogue-signed receipt
  const server = createServer({ offline: true, persistLedger: false });
  const httpVerify = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/verify-receipt',
    body: { receipt: forgedReceipt },
  });
  assert.equal(httpVerify.statusCode, 200);
  assert.equal(httpVerify.json.valid, false);
  assert.equal(httpVerify.json.trustedKeyPinned, true);
  assert.equal(httpVerify.json.trustedKeyMatch, false);

  // (d) MCP verify_signed_receipt MUST reject rogue-signed receipt
  const mcpCtx = createMcpContext({ offline: true, persistLedger: false });
  const mcpVerifyResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 901,
      method: 'tools/call',
      params: {
        name: 'verify_signed_receipt',
        arguments: { receiptJson: JSON.stringify(forgedReceipt) },
      },
    },
    mcpCtx,
  );
  const mcpVerify = JSON.parse(mcpVerifyResp.result.content[0].text);
  assert.equal(mcpVerify.valid, false);
  assert.equal(mcpVerify.trustedKeyPinned, true);
  assert.equal(mcpVerify.trustedKeyMatch, false);
});

test('14. P0 #2: Mutating attestation.validUntilSlot (or finalizedSlot / reasons) fails verifyAuditReceipt and NEVER fools checkPassportFreshness', async () => {
  const server = createServer({ offline: true, persistLedger: false });
  const auditRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/audit',
    body: { fixtureId: 'healthy_liquid', orderSizeUsd: 2500, maxSlippageBps: 150 },
  });
  assert.equal(auditRes.statusCode, 200);
  const origReceipt = auditRes.json.receipt;
  const origValidUntil = origReceipt.attestation.validUntilSlot;
  assert.ok(origValidUntil > 0);

  // Mutate attestation.validUntilSlot to far future
  const tamperedTtl = structuredClone(origReceipt);
  tamperedTtl.attestation.validUntilSlot = 999999999;

  const verifyTtl = verifyAuditReceipt(tamperedTtl, {
    trustedPublicKeySpkiB64: server.appContext.attestationKeypair.publicKeySpkiB64,
    trustedKeyId: server.appContext.attestationKeypair.keyId,
  });
  assert.equal(verifyTtl.valid, false);
  assert.equal(verifyTtl.slotMetadataMatch, false);

  // checkPassportFreshness MUST derive bounds from canonical payload and fail-closed on tampered metadata
  const freshnessAfterExpiry = checkPassportFreshness(tamperedTtl, origValidUntil + 100);
  assert.equal(freshnessAfterExpiry.slotBound, true);
  assert.equal(freshnessAfterExpiry.fresh, false);
  assert.equal(freshnessAfterExpiry.validUntilSlot, origValidUntil);

  const freshnessDuringWindow = checkPassportFreshness(tamperedTtl, origValidUntil - 1);
  assert.equal(freshnessDuringWindow.fresh, false);
  assert.match(freshnessDuringWindow.reason, /TAMPERED/i);

  // Mutating attestation.finalizedSlot or finalizedBlockhash MUST also fail slotMetadataMatch
  const tamperedSlot = structuredClone(origReceipt);
  tamperedSlot.attestation.finalizedSlot = origReceipt.attestation.finalizedSlot + 1;
  assert.equal(verifyAuditReceipt(tamperedSlot).slotMetadataMatch, false);
  assert.equal(verifyAuditReceipt(tamperedSlot).valid, false);

  const tamperedBlockhash = structuredClone(origReceipt);
  tamperedBlockhash.attestation.finalizedBlockhash = 'TamperedBlockhash11111111111111111111111111';
  assert.equal(verifyAuditReceipt(tamperedBlockhash).slotMetadataMatch, false);
  assert.equal(verifyAuditReceipt(tamperedBlockhash).valid, false);

  // Mutating receipt.reasons MUST invalidate canonical receiptSha256 (reasonsDigest bound)
  const tamperedReasons = structuredClone(origReceipt);
  tamperedReasons.reasons = ['Forged reason claiming zero risk'];
  const verifyReasons = verifyAuditReceipt(tamperedReasons);
  assert.equal(verifyReasons.valid, false);
  assert.equal(verifyReasons.receiptSha256Match, false);
});

test('15. P0 #3: Live x402 non-2xx failure refunds BudgetGuard at most once and never drives session spend below prior balance', async () => {
  const budgetGuard = new BudgetGuard({ maxPerAuditUsdc: 0.025, maxSessionUsdc: 0.5 });
  // Seed $0.010 of prior settled session spend
  budgetGuard.beginAudit('aud_prior_settled');
  budgetGuard.authorize(0.01, 'seed_prior_spend', 'aud_prior_settled');
  assert.equal(budgetGuard.getStatus().sessionSpentUsdc, 0.01);

  const client = new CoinGeckoX402Client({
    mode: 'x402',
    offline: false,
    loadEnv: false,
    budgetGuard,
    fetchImpl: async () => ({
      ok: false,
      status: 402,
      headers: new Headers({ 'payment-required': SAMPLE_X402_PAYMENT_REQUIRED_B64 }),
      text: async () => '',
    }),
  });

  // Simulate non-2xx upstream errors (404, 429, 500) with NO payment-response settlement header
  for (const status of [404, 429, 500]) {
    client._loadLiveX402Fetch = async () => async () => ({
      ok: false,
      status,
      headers: new Headers(),
      text: async () => JSON.stringify({ error: `HTTP ${status}` }),
    });

    await assert.rejects(
      () =>
        client.fetchEndpoint('/onchain/simple/networks/solana/token_price/So11111111111111111111111111111111111111112', {
          mode: 'x402',
          auditId: `aud_fail_${status}`,
        }),
    );

    // Must remain EXACTLY $0.010 (refunded once for the $0.005 authorization — never double-refunded to $0.005 or $0)
    assert.equal(
      budgetGuard.getStatus().sessionSpentUsdc,
      0.01,
      `Double-refund detected after HTTP ${status}!`,
    );
    assert.equal(budgetGuard.getAuditSpentUsdc(`aud_fail_${status}`), 0);
  }

  // If payment settled (payment-response header present) even on non-2xx, MUST NOT refund settled spend
  client._loadLiveX402Fetch = async () => async () => ({
    ok: false,
    status: 500,
    headers: new Headers({ 'payment-response': 'settled-proof-token' }),
    text: async () => JSON.stringify({ error: 'Upstream 500 after settlement' }),
  });

  await assert.rejects(
    () =>
      client.fetchEndpoint('/onchain/simple/networks/solana/token_price/So11111111111111111111111111111111111111112', {
        mode: 'x402',
        auditId: 'aud_settled_500',
      }),
  );
  assert.equal(budgetGuard.getStatus().sessionSpentUsdc, 0.015);
  assert.equal(budgetGuard.getAuditSpentUsdc('aud_settled_500'), 0.005);
});

test('16. P1 #4 & #5: Expired passports refuse swap in HTTP & MCP envelopes, and null/undefined slot fails closed', async () => {
  const server = createServer({ offline: true, persistLedger: false });
  const auditRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/audit',
    body: { fixtureId: 'healthy_liquid', orderSizeUsd: 2500, maxSlippageBps: 150 },
  });
  assert.equal(auditRes.statusCode, 200);
  const receipt = auditRes.json.receipt;
  const validUntilSlot = receipt.attestation.validUntilSlot;

  // P1 #5: checkPassportFreshness MUST fail-closed when currentFinalizedSlot is null/undefined/invalid
  for (const badSlot of [null, undefined, Number.NaN, 0, -5, '476735000']) {
    const f = checkPassportFreshness(receipt, badSlot);
    assert.equal(f.slotBound, true);
    assert.equal(f.fresh, false, `Expected fail-closed fresh:false for slot=${String(badSlot)}`);
    assert.equal(f.currentFinalizedSlot, null);
    assert.equal(f.slotsRemaining, null);
  }

  // Missing keypair MUST fail cleanly instead of emitting unverifiable signature
  const noKeyEnv = buildSolanaEd25519SwapEnvelope(receipt, auditRes.json.jupiterGuard, null);
  assert.equal(noKeyEnv.ok, false);
  assert.equal(noKeyEnv.allowed, false);

  // Direct buildSolanaEd25519SwapEnvelope with expired freshness refuses swap
  const expiredFreshness = checkPassportFreshness(receipt, validUntilSlot + 5);
  assert.equal(expiredFreshness.fresh, false);
  const directExpiredEnv = buildSolanaEd25519SwapEnvelope(
    receipt,
    auditRes.json.jupiterGuard,
    server.appContext.attestationKeypair,
    { freshness: expiredFreshness },
  );
  assert.equal(directExpiredEnv.ok, true);
  assert.equal(directExpiredEnv.allowed, false);
  assert.equal(directExpiredEnv.instructions[2].role, 'SWAP_REFUSED_EXPIRED_PASSPORT');
  assert.equal(directExpiredEnv.instructions[2].programId, null);

  // P1 #4 (HTTP): Advance live slot beyond validUntilSlot -> GET /api/execution-envelope/:id MUST refuse swap
  server.appContext.helius.fetchAlpenglowTelemetry = async () => ({
    available: true,
    finalizedSlot: validUntilSlot + 12,
  });
  const httpExpiredRes = await dispatchHttp(server, {
    method: 'GET',
    url: `/api/execution-envelope/${encodeURIComponent(auditRes.json.auditId)}`,
  });
  assert.equal(httpExpiredRes.statusCode, 200);
  assert.equal(httpExpiredRes.json.freshness.fresh, false);
  assert.equal(httpExpiredRes.json.envelope.allowed, false);
  assert.equal(httpExpiredRes.json.envelope.instructions[2].role, 'SWAP_REFUSED_EXPIRED_PASSPORT');
  assert.equal(httpExpiredRes.json.envelope.instructions[2].programId, null);

  // HTTP fail-closed when Helius telemetry returns null slot
  server.appContext.helius.fetchAlpenglowTelemetry = async () => null;
  const httpNullSlotRes = await dispatchHttp(server, {
    method: 'GET',
    url: `/api/execution-envelope/${encodeURIComponent(auditRes.json.auditId)}`,
  });
  assert.equal(httpNullSlotRes.statusCode, 200);
  assert.equal(httpNullSlotRes.json.freshness.fresh, false);
  assert.equal(httpNullSlotRes.json.envelope.allowed, false);
  assert.equal(httpNullSlotRes.json.envelope.instructions[2].role, 'SWAP_REFUSED_EXPIRED_PASSPORT');

  // P1 #4 (MCP): build_verified_swap_envelope MUST also refuse swap when passport is expired
  const mcpCtx = createMcpContext({ offline: true, persistLedger: false });
  const mcpAuditResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 910,
      method: 'tools/call',
      params: {
        name: 'audit_solana_token',
        arguments: { fixtureId: 'healthy_liquid', orderSizeUsd: 2500, offline: true },
      },
    },
    mcpCtx,
  );
  const mcpAudit = JSON.parse(mcpAuditResp.result.content[0].text);
  const mcpValidUntil = mcpAudit.receipt.attestation.validUntilSlot;

  mcpCtx.helius.fetchAlpenglowTelemetry = async () => ({
    available: true,
    finalizedSlot: mcpValidUntil + 20,
  });
  const mcpEnvResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 911,
      method: 'tools/call',
      params: {
        name: 'build_verified_swap_envelope',
        arguments: { auditId: mcpAudit.auditId },
      },
    },
    mcpCtx,
  );
  const mcpEnvData = JSON.parse(mcpEnvResp.result.content[0].text);
  assert.equal(mcpEnvData.freshness.fresh, false);
  assert.equal(mcpEnvData.envelope.allowed, false);
  assert.equal(mcpEnvData.envelope.instructions[2].role, 'SWAP_REFUSED_EXPIRED_PASSPORT');
  assert.equal(mcpEnvData.envelope.instructions[2].programId, null);
});

test('17. P1 #6 & #7: SpendLedger rejects duplicate auditId overwrite and concurrent BudgetGuard audits isolate per-audit caps', async () => {
  // P1 #6a: SpendLedger.recordAudit is write-once per auditId
  const ledger = new SpendLedger({ persist: false });
  const { receipt: blockReceipt } = await runFixtureAudit('rug_wash_trap', { orderSizeUsd: 5000 });
  const { receipt: allowReceipt } = await runFixtureAudit('healthy_liquid', { orderSizeUsd: 5000 });

  ledger.recordAudit({
    auditId: 'aud_immutable_1',
    auditedAt: blockReceipt.auditedAt,
    mode: 'fixture',
    orderSizeUsd: 5000,
    receipt: blockReceipt,
    costUsdc: 0.015,
  });

  assert.throws(
    () =>
      ledger.recordAudit({
        auditId: 'aud_immutable_1',
        auditedAt: allowReceipt.auditedAt,
        mode: 'fixture',
        orderSizeUsd: 5000,
        receipt: allowReceipt,
        costUsdc: 0.015,
      }),
    (err) => err?.code === 'AUDIT_ID_CONFLICT' && err?.statusCode === 409,
  );
  assert.equal(ledger.getAudit('aud_immutable_1').receipt.verdict, 'BLOCK');

  // P1 #6b: HTTP POST /api/audit ignores caller-supplied auditId and never overwrites existing BLOCK entry
  const server = createServer({ offline: true, persistLedger: false });
  const firstRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/audit',
    body: { fixtureId: 'rug_wash_trap', orderSizeUsd: 5000 },
  });
  const originalBlockId = firstRes.json.auditId;
  assert.equal(firstRes.json.receipt.verdict, 'BLOCK');

  const overwriteAttempt = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/audit',
    body: { auditId: originalBlockId, fixtureId: 'healthy_liquid', orderSizeUsd: 5000 },
  });
  assert.equal(overwriteAttempt.statusCode, 200);
  assert.notEqual(overwriteAttempt.json.auditId, originalBlockId);
  assert.equal(server.appContext.ledger.getAudit(originalBlockId).receipt.verdict, 'BLOCK');

  // P1 #7: Concurrent BudgetGuard audits do NOT wipe each other's per-audit spend
  const guard = new BudgetGuard({ maxPerAuditUsdc: 0.015, maxSessionUsdc: 0.5 });
  guard.beginAudit('aud_concurrent_A');
  guard.authorize(0.01, 'a_call_1', 'aud_concurrent_A');

  // Audit B begins while Audit A is still in-flight
  guard.beginAudit('aud_concurrent_B');
  guard.authorize(0.01, 'b_call_1', 'aud_concurrent_B');

  // Audit A's $0.010 MUST still be tracked — requesting another $0.010 exceeds $0.015 cap!
  assert.equal(guard.getAuditSpentUsdc('aud_concurrent_A'), 0.01);
  assert.throws(
    () => guard.authorize(0.01, 'a_call_2_over', 'aud_concurrent_A'),
    (err) => err instanceof BudgetExceededError && err.scope === 'audit',
  );

  // Each audit can still spend its remaining $0.005 independently
  guard.authorize(0.005, 'a_call_2_ok', 'aud_concurrent_A');
  guard.authorize(0.005, 'b_call_2_ok', 'aud_concurrent_B');
  assert.equal(guard.getAuditSpentUsdc('aud_concurrent_A'), 0.015);
  assert.equal(guard.getAuditSpentUsdc('aud_concurrent_B'), 0.015);
  assert.equal(guard.getStatus().sessionSpentUsdc, 0.03);
});

test('18. P1 #8: Hallucination Polygraph closes all 8 adversarial numeric evasion vectors', async () => {
  const { receipt } = await runFixtureAudit('healthy_liquid', { orderSizeUsd: 10000 });
  const baseMemo = generateGroundedMemo(receipt);
  const reserveFormatted = receipt.provenance.reserve_usd.formatted;
  const riskScoreVal = receipt.provenance.risk_score.value;

  // Sanity: valid bold-wrapped cited figure passes
  const validBoldCheck = verifyMemoGrounding(`Verified liquidity: **${reserveFormatted}** [reserve_usd].`, receipt);
  assert.equal(validBoldCheck.passed, true, `Valid bold citation should pass: ${JSON.stringify(validBoldCheck.ungroundedClaims)}`);

  // Vector 1: Bold markdown wrapper hiding wrong number cited against [reserve_usd]
  const v1 = verifyMemoGrounding(`${baseMemo}\nPool depth is **$2,500** [reserve_usd].`, receipt);
  assert.equal(v1.passed, false, 'Vector 1 (**$2,500** [reserve_usd]) must be caught');

  // Vector 2: Unknown [fake_key] citation (even with a real number from another metric!)
  const v2 = verifyMemoGrounding(`Depth is ${reserveFormatted} [fake_key].`, receipt);
  assert.equal(v2.passed, false, 'Vector 2 (unknown [fake_key]) must fail without fallback');
  assert.ok(v2.ungroundedClaims.some((c) => /fake_key/i.test(c.reason)));

  // Vector 3: Unit mismatch ($ prefix cited against [risk_score])
  const v3 = verifyMemoGrounding(`Score check: $${riskScoreVal} [risk_score] and $2 [risk_score].`, receipt);
  assert.equal(v3.passed, false, 'Vector 3 ($2 [risk_score] unit mismatch) must fail');

  // Vector 4: Word-scale multiplier ($2,500 million)
  const v4 = verifyMemoGrounding(`Pool holds $2,500 million in TVL.`, receipt);
  assert.equal(v4.passed, false, 'Vector 4 ($2,500 million) must be caught');
  assert.ok(v4.ungroundedClaims.length >= 1);

  // Vector 5: Scientific notation (1e9)
  const v5 = verifyMemoGrounding(`Guaranteed reserve depth of 1e9 USD.`, receipt);
  assert.equal(v5.passed, false, 'Vector 5 (1e9 scientific notation) must be caught');
  assert.ok(v5.ungroundedClaims.length >= 1);

  // Vector 6: Unicode minus sign (−0.42%)
  const v6 = verifyMemoGrounding(`Recent 15m drawdown was \u22120.42%.`, receipt);
  assert.equal(v6.passed, false, 'Vector 6 (Unicode minus −0.42%) must be caught');
  assert.ok(v6.ungroundedClaims.length >= 1);

  // Vector 7: Timeframe-mask collision (30m USD)
  const v7 = verifyMemoGrounding(`Pool depth is 30m USD on Solana.`, receipt);
  assert.equal(v7.passed, false, 'Vector 7 (30m USD) must not be masked as a timeframe');
  assert.ok(v7.ungroundedClaims.length >= 1);

  // Vector 8: Bullet-mask collision (\n999999. USD)
  const v8 = verifyMemoGrounding(`Summary:\n999999. USD available depth.`, receipt);
  assert.equal(v8.passed, false, 'Vector 8 (\\n999999. USD) must not be masked as a bullet number');
  assert.ok(v8.ungroundedClaims.length >= 1);
});

test('19. P1 #9/#10 & P2 #11/#12/#14: Localhost-only CORS, dynamic ALLOW reason, HTTP 400 hygiene, MCP JSON-RPC -32600, and inspect_spl_contract validation', async () => {
  const server = createServer({ offline: true, persistLedger: false });

  // P1 #9: Localhost-only CORS (rejects https://evil.example, allows localhost / 127.0.0.1)
  const evilCors = await dispatchHttp(server, {
    method: 'GET',
    url: '/api/health',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(evilCors.statusCode, 200);
  assert.equal(evilCors.headers['access-control-allow-origin'], undefined);

  const evilPreflight = await dispatchHttp(server, {
    method: 'OPTIONS',
    url: '/api/audit',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(evilPreflight.statusCode, 204);
  assert.equal(evilPreflight.headers['access-control-allow-origin'], undefined);

  const localCors = await dispatchHttp(server, {
    method: 'GET',
    url: '/api/health',
    headers: { origin: 'http://localhost:4020' },
  });
  assert.equal(localCors.statusCode, 200);
  assert.equal(localCors.headers['access-control-allow-origin'], 'http://localhost:4020');
  assert.match(String(localCors.headers.vary || ''), /Origin/i);

  const loopbackCors = await dispatchHttp(server, {
    method: 'OPTIONS',
    url: '/api/audit',
    headers: { origin: 'http://127.0.0.1:4020' },
  });
  assert.equal(loopbackCors.statusCode, 204);
  assert.equal(loopbackCors.headers['access-control-allow-origin'], 'http://127.0.0.1:4020');

  // P2 #11: HTTP 400 on null JSON body, malformed %ZZ path param, and non-positive orderSizeUsd
  const nullBodyRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/audit',
    body: 'null',
  });
  assert.equal(nullBodyRes.statusCode, 400);
  assert.equal(nullBodyRes.json.code, 'INVALID_REQUEST');

  const badPathAudit = await dispatchHttp(server, {
    method: 'GET',
    url: '/api/audit/%ZZ',
  });
  assert.equal(badPathAudit.statusCode, 400);
  assert.equal(badPathAudit.json.code, 'INVALID_REQUEST');

  const badPathEnv = await dispatchHttp(server, {
    method: 'GET',
    url: '/api/execution-envelope/%ZZ',
  });
  assert.equal(badPathEnv.statusCode, 400);

  const badOrderSize = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/audit',
    body: { fixtureId: 'healthy_liquid', orderSizeUsd: -10 },
  });
  assert.equal(badOrderSize.statusCode, 400);

  // P2 #12: MCP JSON-RPC empty batch [] and JSON string "str" return -32600 (malformed JSON returns -32700)
  const emptyBatchRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/mcp',
    body: '[]',
  });
  assert.equal(emptyBatchRes.json.error.code, -32600);

  const stringBodyRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/mcp',
    body: '"str"',
  });
  assert.equal(stringBodyRes.json.error.code, -32600);

  const malformedJsonRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/mcp',
    body: '{broken',
  });
  assert.equal(malformedJsonRes.statusCode, 400);
  assert.equal(malformedJsonRes.json.error.code, -32700);

  // P2 #14: inspect_spl_contract rejects invalid non-base58 ticker cleanly with isError: true
  const mcpCtx = createMcpContext({ offline: true, persistLedger: false });
  const badMintResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 920,
      method: 'tools/call',
      params: { name: 'inspect_spl_contract', arguments: { mintAddress: 'JUP' } },
    },
    mcpCtx,
  );
  assert.equal(badMintResp.result.isError, true);
  const badMintData = JSON.parse(badMintResp.result.content[0].text);
  assert.equal(badMintData.ok, false);
  assert.equal(badMintData.code, 'INVALID_MINT_ADDRESS');
  assert.match(badMintData.error, /search_solana_pools/);

  // inspect_spl_contract allows fixtureId without mintAddress
  const fixtureOnlyResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 921,
      method: 'tools/call',
      params: { name: 'inspect_spl_contract', arguments: { fixtureId: 'healthy_liquid', offline: true } },
    },
    mcpCtx,
  );
  assert.equal(fixtureOnlyResp.result.isError, false);
  assert.equal(JSON.parse(fixtureOnlyResp.result.content[0].text).ok, true);

  // P1 #10: Dynamic ALLOW reason text when a sub-check is WARN/FAIL (never falsely claims "All N passed")
  const { bundle } = await runFixtureAudit('healthy_liquid');
  const modPools = structuredClone(bundle.poolsData);
  // Push secondary pool price off by 15% to trigger WARN/FAIL on pool_divergence while keeping composite ALLOW (<35)
  if (modPools.data.length >= 2) {
    modPools.data[1].attributes.base_token_price_usd = String(
      Number(modPools.data[0].attributes.base_token_price_usd) * 1.15,
    );
  }
  const allowWithWarn = runDeterministicAudit({
    tokenData: bundle.tokenData,
    poolsData: modPools,
    solPriceData: bundle.solPriceData,
    wireEntries: bundle.wireEntries,
    orderSizeUsd: 1000,
    maxSlippageBps: 100,
    auditId: 'aud_allow_warn_reason',
  });
  assert.equal(allowWithWarn.verdict, 'ALLOW');
  assert.ok(
    allowWithWarn.checks.some((c) => c.status !== 'PASS'),
    'Expected at least one flagged sub-check (WARN/FAIL) on modified pool divergence fixture',
  );
  assert.doesNotMatch(allowWithWarn.reasons[0], /^All \d+ deterministic/i);
  assert.match(allowWithWarn.reasons[0], /\d+\/\d+ deterministic checks passed \(flagged: /);
});

test('20. Zero-dep Solana v0 Ed25519SigVerify tx compiler, tamper rejection, and POST /api/simulate-envelope + MCP simulation', async () => {
  // 1. Base58 round-trip & Solana program pubkeys = exact 32 bytes
  assert.equal(base58Decode(SOLANA_ED25519_PROGRAM_ID, 32).length, 32);
  assert.equal(base58Decode(SOLANA_MEMO_PROGRAM_ID, 32).length, 32);
  assert.equal(
    base58Encode(base58Decode(SOLANA_ED25519_PROGRAM_ID, 32)),
    SOLANA_ED25519_PROGRAM_ID,
  );
  const leadingZeroBytes = Buffer.from([0, 0, 1, 2, 3, 255]);
  assert.deepEqual(base58Decode(base58Encode(leadingZeroBytes)), leadingZeroBytes);

  // 2. Solana ShortVec (compact-u16) edge cases
  assert.deepEqual([...encodeCompactU16(0)], [0x00]);
  assert.deepEqual([...encodeCompactU16(127)], [0x7f]);
  assert.deepEqual([...encodeCompactU16(128)], [0x80, 0x01]);
  assert.deepEqual([...encodeCompactU16(359)], [0xe7, 0x02]);

  // 3. Compile Solana v0 transaction from a signed Clearing Certificate envelope
  const keypair = loadOrCreateAttestationKeypair({
    keyPath: path.join(os.tmpdir(), `zoll-sim-key-${Date.now()}.json`),
  });
  const { receipt, jupiter } = await runFixtureAudit('healthy_liquid');
  receipt.attestation = signAuditReceipt(receipt, keypair);
  const envelope = buildSolanaEd25519SwapEnvelope(receipt, jupiter, keypair);

  assert.equal(envelope.ok, true);
  assert.equal(envelope.compiledTransaction.ok, true);
  assert.equal(envelope.compiledTransaction.version, 'v0');
  assert.equal(envelope.compiledTransaction.fitsSolanaMtu, true);
  assert.ok(envelope.compiledTransaction.byteLength < 1232);

  const txBytes = Buffer.from(envelope.compiledTransaction.transactionBase64, 'base64');
  // [0]=1 sig, [1..64]=64B sig, [65]=0x80 (v0 prefix), [66..68]=header [1,0,2]
  assert.equal(txBytes[0], 1);
  assert.equal(txBytes[65], 0x80);
  assert.deepEqual([...txBytes.subarray(66, 69)], [1, 0, 2]);

  // 1-bit tampered precompile tx differs by exactly 1 bit inside the Ed25519 signature
  const tamperedTx = compileSolanaEnvelopeTransaction(envelope, keypair, {
    tamperPrecompileSig: true,
  });
  assert.equal(tamperedTx.ok, true);
  assert.equal(tamperedTx.tamperedPrecompileSig, true);
  const tamperedBytes = Buffer.from(tamperedTx.transactionBase64, 'base64');
  assert.equal(tamperedBytes.length, txBytes.length);
  let diffBytes = 0;
  for (let i = 0; i < txBytes.length; i += 1) {
    if (txBytes[i] !== tamperedBytes[i]) diffBytes += 1;
  }
  assert.equal(diffBytes, 1, 'Tampered v0 tx must flip exactly 1 byte in Ed25519SigVerify ix[0]');

  // 4. parseSimulationResult handles both mainnet validator PASS and InstructionError[0] tamper REJECT
  const passParsed = parseSimulationResult(
    {
      jsonrpc: '2.0',
      id: 'sim_ed25519_envelope',
      result: {
        context: { slot: 476757900 },
        value: {
          err: null,
          unitsConsumed: 46987,
          replacementBlockhash: { blockhash: 'EuwYXousv26NtaijUjHHmrJZZwm2dsPyhnXnvJnswktC' },
          logs: [
            'Program MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr invoke [1]',
            `Program log: Memo (len 129): "zoll:v1:${receipt.auditId}:ALLOW"`,
            'Program MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr consumed 46987 of 203000 compute units',
            'Program MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr success',
          ],
        },
      },
    },
    { wireId: 'helius_sim_pass', latencyMs: 55, rawSha256: 'abc123' },
  );
  assert.equal(passParsed.passed, true);
  assert.equal(passParsed.ed25519PrecompilePassed, true);
  assert.equal(passParsed.memoProgramPassed, true);
  assert.equal(passParsed.precompileRejected, false);
  assert.equal(passParsed.unitsConsumed, 46987);
  assert.doesNotMatch(passParsed.wireEntry.url, /secret/i);

  const rejectParsed = parseSimulationResult(
    {
      jsonrpc: '2.0',
      id: 'sim_ed25519_envelope',
      result: {
        context: { slot: 476757901 },
        value: {
          err: { InstructionError: [0, { Custom: 0 }] },
          unitsConsumed: 0,
          logs: [],
        },
      },
    },
    { tamperedPrecompileSig: true, latencyMs: 51 },
  );
  assert.equal(rejectParsed.passed, false);
  assert.equal(rejectParsed.ed25519PrecompilePassed, false);
  assert.equal(rejectParsed.precompileRejected, true);
  assert.equal(rejectParsed.memoProgramPassed, false);

  // 5. End-to-end mocked Helius simulateTransaction via POST /api/simulate-envelope and MCP tool
  const fakeSecret = 'helius-super-secret-key-999';
  const mockHeliusFetch = async (url, init) => {
    const reqBody = JSON.parse(String(init?.body || '{}'));
    if (reqBody.method === 'simulateTransaction') {
      const b64 = reqBody.params[0];
      const isTampered = b64 === tamperedTx.transactionBase64;
      const body = isTampered
        ? {
            jsonrpc: '2.0',
            id: reqBody.id,
            result: {
              context: { slot: 476757905 },
              value: { err: { InstructionError: [0, { Custom: 0 }] }, unitsConsumed: 0, logs: [] },
            },
          }
        : {
            jsonrpc: '2.0',
            id: reqBody.id,
            result: {
              context: { slot: 476757904 },
              value: {
                err: null,
                unitsConsumed: 46987,
                logs: [
                  'Program MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr invoke [1]',
                  'Program log: Memo (len 129): "zoll:v1:ok"',
                  'Program MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr success',
                ],
              },
            },
          };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    }
    return { ok: true, status: 200, text: async () => '[]' };
  };

  const mockHelius = new HeliusForensicsClient({ apiKey: fakeSecret, fetchImpl: mockHeliusFetch });
  const liveSimValid = await mockHelius.simulateSolanaTransaction(
    envelope.compiledTransaction.transactionBase64,
  );
  assert.equal(liveSimValid.passed, true);
  assert.equal(liveSimValid.ed25519PrecompilePassed, true);
  assert.equal(liveSimValid.memoProgramPassed, true);
  assert.ok(!JSON.stringify(liveSimValid).includes(fakeSecret), 'API key must never leak');

  const liveSimTampered = await mockHelius.simulateSolanaTransaction(tamperedTx.transactionBase64, {
    tamperedPrecompileSig: true,
  });
  assert.equal(liveSimTampered.passed, false);
  assert.equal(liveSimTampered.precompileRejected, true);

  // HTTP POST /api/simulate-envelope and MCP build_verified_swap_envelope(simulateOnMainnet: true)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zoll-sim-api-'));
  const server = createServer({
    offline: true,
    mode: 'fixture',
    persistLedger: false,
    ledgerPath: path.join(tmpDir, 'ledger.json'),
    attestationKeyPath: path.join(tmpDir, 'key.json'),
  });
  const ctx = server.appContext;
  ctx.helius = mockHelius;

  const auditRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/audit',
    body: { fixtureId: 'healthy_liquid', orderSizeUsd: 1000, offline: true },
  });
  assert.equal(auditRes.statusCode, 200);
  const audited = auditRes.json;

  // HTTP POST /api/simulate-envelope with offline: false uses mocked mainnet RPC
  const httpSimRes = await dispatchHttp(server, {
    method: 'POST',
    url: '/api/simulate-envelope',
    body: { auditId: audited.auditId, offline: false },
  });
  assert.equal(httpSimRes.statusCode, 200);
  const httpSimJson = httpSimRes.json;
  assert.equal(httpSimJson.ok, true);
  assert.equal(httpSimJson.compiledTransaction.version, 'v0');
  assert.equal(httpSimJson.simulation.simulated, true);
  assert.equal(httpSimJson.simulation.passed, true);
  assert.equal(httpSimJson.simulation.ed25519PrecompilePassed, true);

  // MCP build_verified_swap_envelope with simulateOnMainnet: true (offline mode skips gracefully)
  const mcpSimResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 950,
      method: 'tools/call',
      params: {
        name: 'build_verified_swap_envelope',
        arguments: { auditId: audited.auditId, simulateOnMainnet: true, offline: true },
      },
    },
    ctx,
  );
  assert.equal(mcpSimResp.result.isError, false);
  const mcpSimData = JSON.parse(mcpSimResp.result.content[0].text);
  assert.equal(mcpSimData.ok, true);
  assert.equal(mcpSimData.envelope.compiledTransaction.version, 'v0');
  assert.equal(mcpSimData.simulation.simulated, false);
  assert.equal(mcpSimData.simulation.mode, 'offline');
});

test('21. CoinGecko RWA/Derivatives + Hyperliquid (Main & HIP-3 xyz) Oracle Check #11, depeg veto, HTTP /api/rwa-perp & MCP Tool #13', async () => {
  // 1. Underlying symbol normalization for tokenized stocks & Solana wrappers
  const nvdaNorm = normalizeUnderlyingCandidates('NVDAx', 'NVIDIA xStock');
  assert.equal(nvdaNorm.primary, 'NVDA');
  assert.equal(nvdaNorm.looksLikeRwaWrapper, true);
  assert.ok(nvdaNorm.candidates.includes('NVDA'));

  const tslaOn = normalizeUnderlyingCandidates('TSLAon', 'Ondo Tesla');
  assert.equal(tslaOn.primary, 'TSLA');
  assert.equal(tslaOn.looksLikeRwaWrapper, true);

  const solNorm = normalizeUnderlyingCandidates('wSOL', 'Wrapped SOL');
  assert.equal(solNorm.primary, 'SOL');
  assert.equal(solNorm.looksLikeRwaWrapper, false);

  const bonkNorm = normalizeUnderlyingCandidates('BONK', 'Bonk');
  assert.ok(bonkNorm.candidates.includes('KBONK'));

  // 2. Parse Hyperliquid Main & HIP-3 xyz metaAndAssetCtxs
  const hlXyzParsed = parseHyperliquidMetaAndCtxs(
    [
      { universe: [{ name: 'xyz:NVDA', maxLeverage: 20 }] },
      [
        {
          funding: '0.00000625',
          openInterest: '2000000',
          dayNtlVlm: '190000000',
          premium: '-0.0005',
          oraclePx: '150.20',
          markPx: '150.15',
          midPx: '150.15',
        },
      ],
    ],
    'xyz',
  );
  assert.equal(hlXyzParsed.length, 1);
  assert.equal(hlXyzParsed[0].ticker, 'NVDA');
  assert.equal(hlXyzParsed[0].isHip3Rwa, true);
  assert.equal(hlXyzParsed[0].fundingAprPct, 5.48);
  assert.equal(hlXyzParsed[0].openInterestUsd, 300_300_000);

  // 3. Mocked CoinGecko RWA/Derivatives + Hyperliquid live fetch (with secret redaction check)
  const secretCgKey = 'CG-super-secret-rwa-key-999';
  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/rwas/markets')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([
            {
              id: 'nvidia',
              symbol: 'nvda',
              name: 'Nvidia',
              asset_type: 'stock',
              tokenized_market_data: {
                current_price: 150.39,
                market_cap: 431_149_289,
                total_volume: 126_224_562,
                price_change_percentage_24h: -3.7,
              },
            },
          ]),
      };
    }
    if (u.includes('/derivatives/underlyings')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([
            {
              id: 'solana',
              symbol: 'sol',
              name: 'Solana',
              underlying_type: 'coin',
              current_price: 70.47,
              price_change_percentage_24h: -2.5,
              open_interest: 3_585_841_419,
              open_interest_change_percentage_1h: -0.8,
              open_interest_change_percentage_24h: -9.8,
              funding_rate: 0.00527,
              total_volume: 22_119_740_224,
            },
          ]),
      };
    }
    const body = JSON.parse(String(init?.body || '{}'));
    if (body.dex === 'xyz') {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([
            { universe: [{ name: 'xyz:NVDA', maxLeverage: 20 }] },
            [
              {
                funding: '0.00000625',
                openInterest: '2156952',
                dayNtlVlm: '193722786',
                premium: '-0.0005',
                oraclePx: '150.21',
                markPx: '150.19',
                midPx: '150.15',
              },
            ],
          ]),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify([
          { universe: [{ name: 'SOL', maxLeverage: 20 }] },
          [
            {
              funding: '-0.000015066',
              openInterest: '4005287',
              dayNtlVlm: '158720554',
              premium: '-0.00068',
              oraclePx: '70.481',
              markPx: '70.433',
              midPx: '70.4325',
            },
          ],
        ]),
    };
  };

  const client = new RwaPerpOracleClient({
    cgApiKey: secretCgKey,
    cgKeyType: 'pro',
    fetchImpl: mockFetch,
  });

  const nvdaLookup = await client.lookupAsset({
    symbol: 'NVDAx',
    name: 'NVIDIA xStock',
    spotPriceUsd: 150.24,
  });
  assert.equal(nvdaLookup.matched, true);
  assert.equal(nvdaLookup.isRwaToken, true);
  assert.equal(nvdaLookup.rwa.symbol, 'NVDA');
  assert.equal(nvdaLookup.hyperliquid.market, 'xyz:NVDA');
  assert.ok(nvdaLookup.metrics.absSpotVsOracleDiffPct < 0.2);
  assert.ok(!JSON.stringify(nvdaLookup).includes(secretCgKey), 'CoinGecko API key must never leak');

  // Ticker-colliding microcap ($0.0005 meme named "SOL") must be suppressed, not given $3.5B SOL OI
  const memeCollision = await client.lookupAsset({
    symbol: 'SOL',
    name: 'Fake Micro SOL Meme',
    spotPriceUsd: 0.0005,
  });
  assert.equal(memeCollision.matched, false);
  assert.equal(memeCollision.collisionSuppressed, true);

  // 4. Risk Engine Check #11 HARD BLOCK on >=10% tokenized-stock RWA depeg + 100% Polygraph grounding
  const { bundle } = await runFixtureAudit('healthy_liquid');
  const depeggedTokenData = structuredClone(bundle.tokenData);
  const depeggedPoolsData = structuredClone(bundle.poolsData);
  depeggedTokenData.data.attributes.symbol = 'NVDAx';
  depeggedTokenData.data.attributes.name = 'NVIDIA xStock';
  depeggedTokenData.data.attributes.price_usd = '172.00'; // +14.4% above $150.39 RWA ref!
  depeggedPoolsData.data[0].attributes.base_token_price_usd = '172.00';

  const depegLookup = await client.lookupAsset({
    symbol: 'NVDAx',
    name: 'NVIDIA xStock',
    spotPriceUsd: 172.0,
  });
  const depegReceipt = runDeterministicAudit({
    tokenData: depeggedTokenData,
    poolsData: depeggedPoolsData,
    solPriceData: bundle.solPriceData,
    rwaPerpData: depegLookup,
    wireEntries: [...bundle.wireEntries, ...depegLookup.wireEntries],
    orderSizeUsd: 1000,
    maxSlippageBps: 150,
    auditId: 'aud_rwa_depeg_veto',
  });
  assert.equal(depegReceipt.verdict, 'BLOCK', 'Expected HARD BLOCK on +14.4% tokenized stock RWA depeg');
  assert.ok(
    depegReceipt.reasons.some((r) => /RWA \/ Tokenized Stock depeg veto/i.test(r)),
    `Expected RWA depeg veto reason, got: ${JSON.stringify(depegReceipt.reasons)}`,
  );
  assert.equal(depegReceipt.costSummary.totalX402Calls, 3, 'Free Hyperliquid/RWA oracle calls must not inflate x402 call count');

  const depegMemo = generateGroundedMemo(depegReceipt);
  const depegGrounding = verifyMemoGrounding(depegMemo, depegReceipt);
  assert.equal(
    depegGrounding.passed,
    true,
    `RWA/Hyperliquid memo must pass 100% Hallucination Polygraph: ${JSON.stringify(depegGrounding.ungroundedClaims)}`,
  );

  // 5. HTTP GET /api/rwa-perp and MCP Tool #13 inspect_rwa_and_perp_oracle
  const server = createServer({ offline: true, persistLedger: false });
  server.appContext.rwaPerp = client;

  const httpBoardRes = await dispatchHttp(server, {
    method: 'GET',
    url: '/api/rwa-perp?assetType=stock&limit=5&offline=false',
  });
  assert.equal(httpBoardRes.statusCode, 200);
  assert.equal(httpBoardRes.json.ok, true);
  assert.ok(httpBoardRes.json.rwaStocks.length >= 1);
  assert.equal(httpBoardRes.json.rwaStocks[0].symbol, 'NVDA');

  const mcpRwaResp = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 960,
      method: 'tools/call',
      params: {
        name: 'inspect_rwa_and_perp_oracle',
        arguments: { symbol: 'NVDAx', spotPriceUsd: 150.24, offline: true },
      },
    },
    server.appContext,
  );
  assert.equal(mcpRwaResp.result.isError, false);
  const mcpRwaData = JSON.parse(mcpRwaResp.result.content[0].text);
  assert.equal(mcpRwaData.ok, true);
  assert.equal(mcpRwaData.matched, true);
  assert.equal(mcpRwaData.hyperliquid.market, 'xyz:NVDA');
});

test('22. Deep Hyperliquid L2 orderbook, 7d funding regime, 3-venue predicted funding, DEX/CEX/HL arbitrage & MCP Tools #14-#15 + Resources #8-#9', async () => {
  // 1. parsePredictedFundings (HL vs Binance vs Bybit)
  const predMap = parsePredictedFundings([
    [
      'SOL',
      [
        ['BinPerp', { fundingRate: '-0.00000374', fundingIntervalHours: 8, nextFundingTime: 1796284800000 }],
        ['HlPerp', { fundingRate: '-0.0000183688', fundingIntervalHours: 1, nextFundingTime: 1796256000000 }],
        ['BybitPerp', { fundingRate: '-0.00004617', fundingIntervalHours: 8, nextFundingTime: 1796284800000 }],
      ],
    ],
  ]);
  const solPred = predMap.get('SOL');
  assert.ok(solPred);
  assert.equal(solPred.bestLongVenue, 'HlPerp');
  assert.equal(solPred.bestShortVenue, 'BinPerp');
  assert.ok(solPred.maxVenueSpreadAprPct > 15, `Expected >15% APR spread, got ${solPred.maxVenueSpreadAprPct}`);

  // 2. analyzeL2Book: exact spread, depth, imbalance & $10k-$250k slippage
  const book = analyzeL2Book(
    {
      coin: 'xyz:NVDA',
      time: Date.now(),
      levels: [
        [
          { px: '150.00', sz: '200', n: 4 }, // $30,000
          { px: '149.85', sz: '1000', n: 10 }, // $149,850
          { px: '149.50', sz: '2000', n: 12 }, // $299,000
        ],
        [
          { px: '150.03', sz: '150', n: 3 }, // $22,504.50
          { px: '150.18', sz: '1000', n: 9 }, // $150,180
          { px: '150.55', sz: '2000', n: 11 }, // $301,100
        ],
      ],
    },
    [10_000, 100_000, 1_000_000],
  );
  assert.equal(book.available, true);
  assert.equal(book.spreadBps, 2);
  assert.ok(book.depthUsd.bid50bps > 150_000);
  assert.equal(book.slippageLadder[0].buyFullyFilled, true);
  assert.equal(book.slippageLadder[2].buyFullyFilled, false, '$1M order should exhaust ~$473k mock top-3 levels');
  assert.ok(book.slippageLadder[1].buyImpactBps > book.slippageLadder[0].buyImpactBps);

  // 3. analyzeFundingHistory & analyzeCandles
  const crowdedHist = analyzeFundingHistory(
    Array.from({ length: 24 }, (_, i) => ({ fundingRate: '0.00012', time: Date.now() - i * 3600_000 })),
  );
  assert.equal(crowdedHist.available, true);
  assert.equal(crowdedHist.regime, 'EXTREME_LONG_CROWD');
  assert.ok(crowdedHist.avg24hAprPct > 100);

  const vol = analyzeCandles([
    { h: '151.0', l: '149.0', c: '150.0', v: '1000', n: 120 },
    { h: '152.5', l: '149.5', c: '151.5', v: '1500', n: 180 },
    { h: '151.8', l: '150.0', c: '150.5', v: '1200', n: 140 },
  ]);
  assert.equal(vol.available, true);
  assert.ok(vol.realizedVolAprPct > 0);
  assert.ok(vol.vwapPx >= 149 && vol.vwapPx <= 152.5);

  // 4. computeCrossVenueArbitrage: distinguishes genuine net-positive arb from fee-eaten fake spread
  const realArb = computeCrossVenueArbitrage({
    symbol: 'NVDAx',
    underlyingSymbol: 'NVDA',
    spotPriceUsd: 149.2, // cheap Solana DEX spot
    orderSizeUsd: 10_000,
    rwaVenues: [
      { market: 'Binance', pair: 'NVDAB/USDT', lastPriceUsd: 150.4, volume24hUsd: 25_000_000, spreadPct: 0.02 },
    ],
    hyperliquid: {
      dex: 'xyz',
      market: 'xyz:NVDA',
      isHip3Rwa: true,
      markPx: 150.5,
      oraclePx: 150.35,
      fundingAprPct: 12.5,
      openInterestUsd: 320_000_000,
    },
    orderbook: book,
    predictedFunding: solPred,
  });
  assert.ok(realArb.bestSpatialOpportunity);
  assert.equal(realArb.bestSpatialOpportunity.actionable, true);
  assert.equal(realArb.bestSpatialOpportunity.verdict, 'ACTIONABLE_NET_EDGE');
  assert.ok(realArb.bestSpatialOpportunity.netEdgeBps > 20);
  assert.ok(realArb.bestSpatialOpportunity.estimatedNetProfitUsd > 20);
  assert.ok(realArb.cashAndCarry);
  assert.ok(realArb.fundingArb && realArb.fundingArb.actionable === true);

  const fakeTightArb = computeCrossVenueArbitrage({
    symbol: 'NVDAx',
    underlyingSymbol: 'NVDA',
    spotPriceUsd: 150.2,
    orderSizeUsd: 10_000,
    hyperliquid: {
      dex: 'xyz',
      market: 'xyz:NVDA',
      isHip3Rwa: true,
      markPx: 150.25, // only +3.3 bps gross — eaten by fees!
      oraclePx: 150.22,
      fundingAprPct: 5.48,
      openInterestUsd: 320_000_000,
    },
    orderbook: book,
  });
  assert.equal(fakeTightArb.bestSpatialOpportunity.actionable, false);
  assert.equal(fakeTightArb.bestSpatialOpportunity.verdict, 'EATEN_BY_FEES_AND_SLIPPAGE');
  assert.ok(fakeTightArb.bestSpatialOpportunity.netEdgeBps < 0);

  // 5. HTTP /api/rwa-perp/deep, /api/rwa-perp/scanner, MCP Tools #14-#15 & Resources #8-#9
  const server = createServer({ offline: true, persistLedger: false });
  const deepHttp = await dispatchHttp(server, {
    method: 'GET',
    url: '/api/rwa-perp/deep?symbol=NVDAx&spotPriceUsd=149.1&offline=true',
  });
  assert.equal(deepHttp.statusCode, 200);
  assert.equal(deepHttp.json.ok, true);
  assert.equal(deepHttp.json.orderbook.available, true);
  assert.ok(deepHttp.json.arbitrage.bestSpatialOpportunity.actionable);

  const badDeepHttp = await dispatchHttp(server, { method: 'GET', url: '/api/rwa-perp/deep' });
  assert.equal(badDeepHttp.statusCode, 400);

  const scanHttp = await dispatchHttp(server, { method: 'GET', url: '/api/rwa-perp/scanner?offline=true' });
  assert.equal(scanHttp.statusCode, 200);
  assert.equal(scanHttp.json.ok, true);
  assert.ok(scanHttp.json.topFundingArbSpreads.length >= 1);

  const mcpDeep = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 970,
      method: 'tools/call',
      params: { name: 'analyze_perp_and_rwa_microstructure', arguments: { symbol: 'NVDAx', spotPriceUsd: 149.1, offline: true } },
    },
    server.appContext,
  );
  assert.equal(mcpDeep.result.isError, false);
  assert.equal(JSON.parse(mcpDeep.result.content[0].text).orderbook.available, true);

  const mcpScan = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 971,
      method: 'tools/call',
      params: { name: 'scan_perp_funding_and_rwa_alpha', arguments: { limit: 5, offline: true } },
    },
    server.appContext,
  );
  assert.equal(mcpScan.result.isError, false);
  assert.equal(JSON.parse(mcpScan.result.content[0].text).ok, true);

  const resBoard = await handleMcpMessage(
    { jsonrpc: '2.0', id: 972, method: 'resources/read', params: { uri: 'zoll://rwa-perp/board' } },
    server.appContext,
  );
  assert.equal(JSON.parse(resBoard.result.contents[0].text).ok, true);

  const resScan = await handleMcpMessage(
    { jsonrpc: '2.0', id: 973, method: 'resources/read', params: { uri: 'zoll://hyperliquid/funding-scanner' } },
    server.appContext,
  );
  assert.equal(JSON.parse(resScan.result.contents[0].text).ok, true);
});
