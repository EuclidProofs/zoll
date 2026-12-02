/**
 * Helius Solana Mainnet RPC Forensic Client (Zero Dependencies, Node 24).
 *
 * Fetches deterministic on-chain SPL / Token-2022 contract state and top-holder
 * distribution in a single JSON-RPC 2.0 batch call, binding every payload to its
 * SHA-256 response digest for zero-hallucination provenance & grounding checks.
 *
 * Security: The Helius API key is strictly read from env/options and NEVER written
 * into wire entries, provenance records, or thrown error messages.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roundTo, safeNum, sha256Hex } from './types.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

export const HELIUS_RPC_BASE = 'https://mainnet.helius-rpc.com';
const BASE58_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const STABLE_MINTS = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
]);

const SPECIMEN_HELIUS_FIXTURES = Object.freeze({
  healthy_liquid: {
    program: 'spl-token',
    mintAuthority: null,
    freezeAuthority: null,
    decimals: 6,
    supplyUi: 1_000_000_000,
    extensions: [],
    topAccountsUi: [48_000_000, 21_000_000, 17_000_000, 15_000_000, 13_000_000, 11_000_000, 10_000_000, 9_500_000, 9_000_000, 8_500_000],
    largestAccountAddress: 'JUPVaultLiq11111111111111111111111111111111',
    alpenglow: {
      processedSlot: 476_735_001,
      confirmedSlot: 476_735_000,
      finalizedSlot: 476_735_000,
      finalizedBlockhash: 'SEK9pp5oRhc1vBdoApqzbXAiVPKL2ECLyk4ZvfZ2DsQ',
      avgSlotMs: 218.2,
      nonVoteTps: 1837,
      voteTxSharePct: 0,
    },
    vaultRatioVsIndex: 1.004,
  },
  medium_cap_size: {
    program: 'spl-token',
    mintAuthority: null,
    freezeAuthority: null,
    decimals: 6,
    supplyUi: 100_000_000,
    extensions: [],
    topAccountsUi: [14_500_000, 6_200_000, 4_100_000, 3_400_000, 3_000_000, 3_400_000, 3_200_000, 3_100_000, 3_000_000, 2_900_000],
    largestAccountAddress: 'RaydiumMidVault1111111111111111111111111111',
    alpenglow: {
      processedSlot: 476_735_011,
      confirmedSlot: 476_735_010,
      finalizedSlot: 476_735_010,
      finalizedBlockhash: '7qX3kp5oRhc1vBdoApqzbXAiVPKL2ECLyk4ZvfZ2MnR',
      avgSlotMs: 215.0,
      nonVoteTps: 1912,
      voteTxSharePct: 0,
    },
    vaultRatioVsIndex: 0.982,
  },
  rug_wash_trap: {
    program: 'spl-token-2022',
    mintAuthority: 'RugDeployerMintAuth1111111111111111111111111',
    freezeAuthority: 'RugDeployerFreezeAuth11111111111111111111111',
    decimals: 6,
    supplyUi: 1_000_000_000,
    extensions: [
      { extension: 'permanentDelegate', state: { delegate: 'RugDeployerSeizeAuth111111111111111111111111' } },
      { extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 500 } } },
    ],
    topAccountsUi: [412_000_000, 98_000_000, 74_000_000, 56_000_000, 45_000_000, 34_000_000, 29_000_000, 25_000_000, 22_000_000, 19_000_000],
    largestAccountAddress: 'RugInsiderWallet1111111111111111111111111111',
    alpenglow: {
      processedSlot: 476_735_021,
      confirmedSlot: 476_735_020,
      finalizedSlot: 476_735_020,
      finalizedBlockhash: '9pL2kp5oRhc1vBdoApqzbXAiVPKL2ECLyk4ZvfZ2WqZ',
      avgSlotMs: 219.4,
      nonVoteTps: 1790,
      voteTxSharePct: 0,
    },
    vaultRatioVsIndex: 0.218, // 78.2% LP drained at finalized slot before indexer updated!
  },
});

function readHeliusKeyFromEnvFile() {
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
        const k = line.slice(0, eq).trim();
        if (k !== 'HELIUS_API_KEY') continue;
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
  if (secret) {
    out = out.split(secret).join('<redacted>');
  }
  return out.replace(/api-key=[^&\s"']+/gi, 'api-key=<redacted>');
}

/**
 * Parse Alpenglow (SIMD-0326 Votor) live finality & consensus telemetry from a
 * Solana JSON-RPC batch (getSlot processed/confirmed/finalized, getLatestBlockhash,
 * getRecentPerformanceSamples).
 *
 * @param {any[]} rpcResults
 */
export function parseAlpenglowTelemetry(rpcResults) {
  const list = Array.isArray(rpcResults) ? rpcResults : [];
  const byId = new Map();
  for (const item of list) {
    if (item && item.id !== undefined) byId.set(String(item.id), item);
  }

  const processedSlot = Math.round(safeNum(byId.get('slot_processed')?.result, 0));
  const confirmedSlot = Math.round(safeNum(byId.get('slot_confirmed')?.result, 0));
  const finalizedSlot = Math.round(safeNum(byId.get('slot_finalized')?.result, 0));
  const bhVal = byId.get('finalized_blockhash')?.result?.value ?? null;
  const finalizedBlockhash = bhVal?.blockhash ? String(bhVal.blockhash) : null;
  const lastValidBlockHeight = Math.round(safeNum(bhVal?.lastValidBlockHeight, 0));

  const perfArr = Array.isArray(byId.get('perf_samples')?.result)
    ? byId.get('perf_samples').result
    : [];
  const latestPerf = perfArr[0] ?? null;
  const numSlots = Math.max(1, safeNum(latestPerf?.numSlots, 275));
  const samplePeriodSecs = Math.max(1, safeNum(latestPerf?.samplePeriodSecs, 60));
  const numTx = Math.max(0, safeNum(latestPerf?.numTransactions, 0));
  const numNonVoteTx = Math.max(0, safeNum(latestPerf?.numNonVoteTransactions, numTx));

  const avgSlotMs = roundTo((samplePeriodSecs / numSlots) * 1000, 1);
  const finalityLagSlots =
    processedSlot > 0 && finalizedSlot > 0 ? Math.max(0, processedSlot - finalizedSlot) : 0;
  const estimatedFinalityMs = Math.round(Math.max(avgSlotMs * 0.65, finalityLagSlots * avgSlotMs));
  const nonVoteTps = Math.round(numNonVoteTx / samplePeriodSecs);
  const voteTxSharePct =
    numTx > 0 ? roundTo(Math.max(0, ((numTx - numNonVoteTx) / numTx) * 100), 2) : 0;

  let votorMode = 'ALPENGLOW_FAST_TRACK';
  if (finalityLagSlots > 6) votorMode = 'CONSENSUS_TURBULENCE';
  else if (finalityLagSlots > 2) votorMode = 'ALPENGLOW_STANDARD';

  return {
    available: finalizedSlot > 0,
    protocol: 'Alpenglow / Votor (SIMD-0326)',
    votorMode,
    processedSlot,
    confirmedSlot,
    finalizedSlot,
    finalizedBlockhash,
    lastValidBlockHeight,
    finalityLagSlots,
    avgSlotMs,
    estimatedFinalityMs,
    nonVoteTps,
    voteTxSharePct,
    votorOffchainVotesActive: numTx > 0 && voteTxSharePct < 1,
  };
}

/**
 * Parse finalized on-chain pool vault token accounts owned by `poolAddress` and
 * compare live finalized vault USD against CoinGecko's indexed `reserve_in_usd`
 * to detect Ghost Liquidity rug pulls in progress.
 */
export function parseFinalizedVaultDiff(rpcResults, { mintAddress, tokenPriceUsd = 0, solPriceUsd = 0, indexedReserveUsd = 0 } = {}) {
  const list = Array.isArray(rpcResults) ? rpcResults : [];
  const byId = new Map();
  for (const item of list) {
    if (item && item.id !== undefined) byId.set(String(item.id), item);
  }

  const splAccts = Array.isArray(byId.get('pool_vaults_spl')?.result?.value)
    ? byId.get('pool_vaults_spl').result.value
    : [];
  const t22Accts = Array.isArray(byId.get('pool_vaults_t22')?.result?.value)
    ? byId.get('pool_vaults_t22').result.value
    : [];
  const allAccts = [...splAccts, ...t22Accts];

  if (allAccts.length === 0) {
    return {
      vaultChecked: false,
      vaultAccountCount: 0,
      finalizedVaultUsd: null,
      indexedReserveUsd: roundTo(safeNum(indexedReserveUsd, 0), 2),
      ghostDriftPct: 0,
      ghostLiquidityPull: false,
      reason: 'Pool uses shared/external vault authority PDA (no direct pool-owned SPL accounts)',
    };
  }

  let baseUsd = 0;
  let quoteUsd = 0;
  let pricedAccounts = 0;

  for (const acct of allAccts) {
    const info = acct?.account?.data?.parsed?.info;
    const acctMint = String(info?.mint ?? '');
    const uiAmt = safeNum(info?.tokenAmount?.uiAmountString ?? info?.tokenAmount?.uiAmount, 0);
    if (uiAmt <= 0) continue;

    if (mintAddress && acctMint === mintAddress && tokenPriceUsd > 0) {
      baseUsd += uiAmt * tokenPriceUsd;
      pricedAccounts += 1;
    } else if (acctMint === WSOL_MINT && solPriceUsd > 0) {
      quoteUsd += uiAmt * solPriceUsd;
      pricedAccounts += 1;
    } else if (STABLE_MINTS.has(acctMint)) {
      quoteUsd += uiAmt;
      pricedAccounts += 1;
    }
  }

  if (pricedAccounts === 0) {
    return {
      vaultChecked: false,
      vaultAccountCount: allAccts.length,
      finalizedVaultUsd: null,
      indexedReserveUsd: roundTo(safeNum(indexedReserveUsd, 0), 2),
      ghostDriftPct: 0,
      ghostLiquidityPull: false,
      reason: 'Pool vault token mints could not be priced deterministically',
    };
  }

  // If only one side was priced (e.g. quote token is a non-SOL/non-USDC RWA like BRK.Bx), estimate 2-sided reserve cleanly only when both sides exist
  const totalPriced = roundTo(baseUsd + quoteUsd, 2);
  const twoSided = baseUsd > 0 && quoteUsd > 0;
  const finalizedVaultUsd = twoSided ? totalPriced : roundTo(totalPriced * 2, 2);
  const idxReserve = roundTo(safeNum(indexedReserveUsd, 0), 2);
  const ghostDriftPct =
    idxReserve > 0 ? roundTo(((finalizedVaultUsd - idxReserve) / idxReserve) * 100, 2) : 0;
  const ghostLiquidityPull =
    twoSided && idxReserve >= 5000 && finalizedVaultUsd < idxReserve * 0.7;

  return {
    vaultChecked: true,
    twoSidedPriced: twoSided,
    vaultAccountCount: allAccts.length,
    finalizedVaultUsd,
    indexedReserveUsd: idxReserve,
    ghostDriftPct,
    ghostLiquidityPull,
  };
}

/**
 * Parse a 3-element Solana JSON-RPC 2.0 batch response (getAccountInfo,
 * getTokenLargestAccounts, getTokenSupply) into normalized forensic metrics.
 *
 * @param {string} mintAddress
 * @param {any[]} rpcResults
 */
export function parseHeliusBatchResults(mintAddress, rpcResults) {
  const list = Array.isArray(rpcResults) ? rpcResults : [];
  const byId = new Map();
  for (const item of list) {
    if (item && item.id !== undefined) {
      byId.set(String(item.id), item);
    }
  }

  const acctResp = byId.get('mint_info') ?? list[0] ?? null;
  const largestResp = byId.get('largest_accounts') ?? list[1] ?? null;
  const supplyResp = byId.get('token_supply') ?? list[2] ?? null;

  const acctVal = acctResp?.result?.value ?? null;
  const parsed = acctVal?.data?.parsed ?? null;
  const info = parsed?.info ?? null;

  if (!acctVal || !info) {
    return {
      available: false,
      reason: 'Account not found or not a parsed SPL mint account on Solana mainnet',
      mintAddress,
    };
  }

  const program = String(acctVal?.data?.program || acctVal?.owner || 'spl-token');
  const isToken2022 =
    program === 'spl-token-2022' ||
    acctVal?.owner === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

  const mintAuthority = info.mintAuthority ? String(info.mintAuthority) : null;
  const freezeAuthority = info.freezeAuthority ? String(info.freezeAuthority) : null;
  const mintAuthorityActive = Boolean(mintAuthority);
  const freezeAuthorityActive = Boolean(freezeAuthority);
  const decimals = Math.round(safeNum(info.decimals, 6));

  const extensions = Array.isArray(info.extensions) ? info.extensions : [];
  const extNames = extensions.map((e) => String(e?.extension ?? '')).filter(Boolean);

  let hasPermanentDelegate = false;
  let hasTransferHook = false;
  let transferFeeBps = 0;

  for (const ext of extensions) {
    const name = String(ext?.extension ?? '');
    const st = ext?.state ?? {};
    if (name === 'permanentDelegate' && st.delegate) {
      hasPermanentDelegate = true;
    }
    if (name === 'transferHook' && st.programId) {
      hasTransferHook = true;
    }
    if (name === 'transferFeeConfig') {
      const newer = safeNum(st?.newerTransferFee?.transferFeeBasisPoints, 0);
      const older = safeNum(st?.olderTransferFee?.transferFeeBasisPoints, 0);
      transferFeeBps = Math.max(transferFeeBps, Math.round(Math.max(newer, older)));
    }
  }

  // Compute supply & top-holder concentration
  const supplyVal = supplyResp?.result?.value ?? null;
  let totalSupplyUi = safeNum(supplyVal?.uiAmountString ?? supplyVal?.uiAmount, 0);
  if (totalSupplyUi <= 0 && info.supply) {
    const rawSupply = Number(info.supply);
    if (Number.isFinite(rawSupply) && rawSupply > 0) {
      totalSupplyUi = rawSupply / 10 ** decimals;
    }
  }

  const largestAccounts = Array.isArray(largestResp?.result?.value)
    ? largestResp.result.value
    : [];
  const sortedAmounts = largestAccounts
    .map((acc) => ({
      address: String(acc?.address ?? ''),
      uiAmount: safeNum(acc?.uiAmountString ?? acc?.uiAmount, 0),
    }))
    .filter((a) => a.uiAmount > 0)
    .sort((a, b) => b.uiAmount - a.uiAmount);

  const sumTop = (n) =>
    sortedAmounts.slice(0, n).reduce((acc, item) => acc + item.uiAmount, 0);

  const top1HolderPct =
    totalSupplyUi > 0 ? roundTo(Math.min(100, (sumTop(1) / totalSupplyUi) * 100), 2) : 0;
  const top5HolderPct =
    totalSupplyUi > 0 ? roundTo(Math.min(100, (sumTop(5) / totalSupplyUi) * 100), 2) : 0;
  const top10HolderPct =
    totalSupplyUi > 0 ? roundTo(Math.min(100, (sumTop(10) / totalSupplyUi) * 100), 2) : 0;

  return {
    available: true,
    mintAddress,
    program,
    isToken2022,
    decimals,
    totalSupplyUi: roundTo(totalSupplyUi, 4),
    mintAuthority,
    freezeAuthority,
    mintAuthorityActive,
    freezeAuthorityActive,
    extensions: extNames,
    hasPermanentDelegate,
    hasTransferHook,
    transferFeeBps,
    top1HolderPct,
    top5HolderPct,
    top10HolderPct,
    largestAccountAddress: sortedAmounts[0]?.address ?? null,
    largestAccountsChecked: sortedAmounts.length,
  };
}

function buildSpecimenRpcBatch(mintAddress, fixtureId) {
  const spec = SPECIMEN_HELIUS_FIXTURES[fixtureId];
  if (!spec) return null;
  const scale = 10 ** spec.decimals;
  return [
    {
      jsonrpc: '2.0',
      id: 'mint_info',
      result: {
        context: { slot: 312_402_001 },
        value: {
          owner:
            spec.program === 'spl-token-2022'
              ? 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
              : 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
          data: {
            program: spec.program,
            parsed: {
              type: 'mint',
              info: {
                decimals: spec.decimals,
                freezeAuthority: spec.freezeAuthority,
                mintAuthority: spec.mintAuthority,
                isInitialized: true,
                supply: String(Math.round(spec.supplyUi * scale)),
                ...(spec.extensions.length > 0 ? { extensions: spec.extensions } : {}),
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
        context: { slot: 312_402_001 },
        value: spec.topAccountsUi.map((amt, i) => ({
          address: i === 0 ? spec.largestAccountAddress : `HolderAcct${i + 1}111111111111111111111111111111`,
          amount: String(Math.round(amt * scale)),
          decimals: spec.decimals,
          uiAmount: amt,
          uiAmountString: String(amt),
        })),
      },
    },
    {
      jsonrpc: '2.0',
      id: 'token_supply',
      result: {
        context: { slot: 312_402_001 },
        value: {
          amount: String(Math.round(spec.supplyUi * scale)),
          decimals: spec.decimals,
          uiAmount: spec.supplyUi,
          uiAmountString: String(spec.supplyUi),
        },
      },
    },
  ];
}

export class HeliusForensicsClient {
  /**
   * @param {{
   *   apiKey?: string,
   *   rpcBase?: string,
   *   timeoutMs?: number,
   *   fetchImpl?: typeof fetch,
   *   offline?: boolean
   * }} [options]
   */
  constructor(options = {}) {
    const envKey = process.env.HELIUS_API_KEY?.trim() || readHeliusKeyFromEnvFile();
    this.apiKey = (options.apiKey !== undefined ? String(options.apiKey) : envKey).trim();
    this.rpcBase = (options.rpcBase || HELIUS_RPC_BASE).replace(/\/+$/, '');
    this.timeoutMs = Math.max(1000, Math.round(safeNum(options.timeoutMs, 10000)));
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
    this.offline = Boolean(options.offline);
  }

  get hasApiKey() {
    return Boolean(this.apiKey);
  }

  getStatus() {
    return {
      configured: this.hasApiKey,
      offline: this.offline,
      endpoint: this.hasApiKey ? `${this.rpcBase}/?api-key=<redacted>` : null,
    };
  }

  /**
   * Fetch live Solana Mainnet Alpenglow (SIMD-0326 Votor) finality & consensus telemetry.
   *
   * @param {{ offline?: boolean }} [options]
   */
  async fetchAlpenglowTelemetry(options = {}) {
    const isOffline = Boolean(options.offline || this.offline);
    const fetchedAt = new Date().toISOString();

    if (isOffline || !this.hasApiKey) {
      const sp = SPECIMEN_HELIUS_FIXTURES.healthy_liquid.alpenglow;
      const lag = Math.max(0, sp.processedSlot - sp.finalizedSlot);
      return {
        available: true,
        source: 'alpenglow_specimen',
        protocol: 'Alpenglow / Votor (SIMD-0326)',
        votorMode: 'ALPENGLOW_FAST_TRACK',
        processedSlot: sp.processedSlot,
        confirmedSlot: sp.confirmedSlot,
        finalizedSlot: sp.finalizedSlot,
        finalizedBlockhash: sp.finalizedBlockhash,
        lastValidBlockHeight: 454_746_577,
        finalityLagSlots: lag,
        avgSlotMs: sp.avgSlotMs,
        estimatedFinalityMs: Math.round(lag * sp.avgSlotMs),
        nonVoteTps: sp.nonVoteTps,
        voteTxSharePct: sp.voteTxSharePct,
        votorOffchainVotesActive: true,
        fetchedAt,
        rawSha256: sha256Hex(JSON.stringify(sp)),
      };
    }

    const batchReq = [
      { jsonrpc: '2.0', id: 'slot_processed', method: 'getSlot', params: [{ commitment: 'processed' }] },
      { jsonrpc: '2.0', id: 'slot_confirmed', method: 'getSlot', params: [{ commitment: 'confirmed' }] },
      { jsonrpc: '2.0', id: 'slot_finalized', method: 'getSlot', params: [{ commitment: 'finalized' }] },
      { jsonrpc: '2.0', id: 'finalized_blockhash', method: 'getLatestBlockhash', params: [{ commitment: 'finalized' }] },
      { jsonrpc: '2.0', id: 'perf_samples', method: 'getRecentPerformanceSamples', params: [2] },
    ];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const started = Date.now();
    try {
      const liveUrl = `${this.rpcBase}/?api-key=${encodeURIComponent(this.apiKey)}`;
      const res = await this.fetchImpl(liveUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(batchReq),
        signal: controller.signal,
      });
      const rawText = await res.text();
      const latencyMs = Math.max(1, Date.now() - started);
      if (!res.ok) {
        return { available: false, reason: `Helius RPC returned HTTP ${res.status}`, fetchedAt };
      }
      const parsed = JSON.parse(rawText);
      const telemetry = parseAlpenglowTelemetry(parsed);
      return {
        ...telemetry,
        source: 'helius_mainnet_alpenglow',
        latencyMs,
        fetchedAt,
        rawSha256: sha256Hex(rawText),
      };
    } catch (err) {
      return {
        available: false,
        reason: redactSecret(err instanceof Error ? err.message : String(err), this.apiKey),
        fetchedAt,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Inspect a Solana SPL / Token-2022 mint + live Alpenglow consensus telemetry +
   * finalized on-chain pool vault diff (Ghost Liquidity detector) in ONE batch!
   *
   * @param {string} mintAddress
   * @param {{
   *   fixtureId?: string,
   *   offline?: boolean,
   *   poolAddress?: string,
   *   tokenPriceUsd?: number,
   *   solPriceUsd?: number,
   *   indexedReserveUsd?: number
   * }} [options]
   */
  async inspectMint(mintAddress, options = {}) {
    const mint = String(mintAddress ?? '').trim();
    const fixtureId = options.fixtureId ? String(options.fixtureId).trim() : '';
    const isOffline = Boolean(options.offline || this.offline);
    const fetchedAt = new Date().toISOString();
    const wireId = `wire_helius_${crypto.randomBytes(4).toString('hex')}`;

    // 1. Deterministic specimen fixture path
    if (fixtureId && SPECIMEN_HELIUS_FIXTURES[fixtureId]) {
      const spec = SPECIMEN_HELIUS_FIXTURES[fixtureId];
      const batch = buildSpecimenRpcBatch(mint, fixtureId);
      const rawText = JSON.stringify({ batch, alpenglow: spec.alpenglow });
      const rawSha256 = sha256Hex(rawText);
      const forensics = parseHeliusBatchResults(mint, batch);
      const sp = spec.alpenglow;
      const lag = Math.max(0, sp.processedSlot - sp.finalizedSlot);
      const alpenglow = {
        available: true,
        source: 'helius_specimen_alpenglow',
        protocol: 'Alpenglow / Votor (SIMD-0326)',
        votorMode: 'ALPENGLOW_FAST_TRACK',
        processedSlot: sp.processedSlot,
        confirmedSlot: sp.confirmedSlot,
        finalizedSlot: sp.finalizedSlot,
        finalizedBlockhash: sp.finalizedBlockhash,
        lastValidBlockHeight: 454_746_577,
        finalityLagSlots: lag,
        avgSlotMs: sp.avgSlotMs,
        estimatedFinalityMs: Math.round(lag * sp.avgSlotMs),
        nonVoteTps: sp.nonVoteTps,
        voteTxSharePct: sp.voteTxSharePct,
        votorOffchainVotesActive: true,
      };
      const idxReserve = roundTo(safeNum(options.indexedReserveUsd, 0), 2);
      const finVaultUsd = idxReserve > 0 ? roundTo(idxReserve * spec.vaultRatioVsIndex, 2) : null;
      const ghostDriftPct =
        idxReserve > 0 && finVaultUsd !== null
          ? roundTo(((finVaultUsd - idxReserve) / idxReserve) * 100, 2)
          : 0;
      const vaultDiff = {
        vaultChecked: idxReserve > 0,
        twoSidedPriced: true,
        vaultAccountCount: 2,
        finalizedVaultUsd: finVaultUsd,
        indexedReserveUsd: idxReserve,
        ghostDriftPct,
        ghostLiquidityPull: idxReserve >= 5000 && finVaultUsd !== null && finVaultUsd < idxReserve * 0.7,
      };

      const wireEntry = {
        id: wireId,
        sourceType: 'helius_rpc',
        method: 'POST',
        x402Path: '/helius/rpc/alpenglow-forensics',
        url: `${this.rpcBase}/?api-key=<redacted>`,
        mode: 'fixture',
        status: 200,
        latencyMs: 1,
        fetchedAt,
        rawSha256,
        costUsdc: 0,
        simulatedX402CostUsdc: 0,
        challenge: null,
        paymentProof: null,
        fulfillmentSource: 'helius_specimen_fixture',
        rpcMethods: [
          'getAccountInfo',
          'getTokenLargestAccounts',
          'getTokenSupply',
          'getSlot(finalized)',
          'getRecentPerformanceSamples',
          'getTokenAccountsByOwner(finalized)',
        ],
      };
      return {
        ...forensics,
        alpenglow,
        vaultDiff,
        source: 'helius_specimen_fixture',
        rawSha256,
        fetchedAt,
        wireEntry,
      };
    }

    // 2. Skip live RPC when offline, missing key, or non-base58 synthetic address
    if (isOffline || !this.hasApiKey || !BASE58_MINT_RE.test(mint)) {
      return {
        available: false,
        mintAddress: mint,
        reason: !this.hasApiKey
          ? 'HELIUS_API_KEY not configured'
          : isOffline
            ? 'Offline mode active'
            : 'Mint address is not a valid Solana base58 public key',
        wireEntry: null,
      };
    }

    // 3. Live Helius Solana Mainnet JSON-RPC 2.0 batch (SPL + Alpenglow Votor + Finalized Pool Vaults)
    const started = Date.now();
    const poolAddr = String(options.poolAddress ?? '').trim();
    const hasPoolAddr = BASE58_MINT_RE.test(poolAddr);

    const batchRequest = [
      {
        jsonrpc: '2.0',
        id: 'mint_info',
        method: 'getAccountInfo',
        params: [mint, { encoding: 'jsonParsed', commitment: 'finalized' }],
      },
      {
        jsonrpc: '2.0',
        id: 'largest_accounts',
        method: 'getTokenLargestAccounts',
        params: [mint, { commitment: 'finalized' }],
      },
      {
        jsonrpc: '2.0',
        id: 'token_supply',
        method: 'getTokenSupply',
        params: [mint, { commitment: 'finalized' }],
      },
      { jsonrpc: '2.0', id: 'slot_processed', method: 'getSlot', params: [{ commitment: 'processed' }] },
      { jsonrpc: '2.0', id: 'slot_confirmed', method: 'getSlot', params: [{ commitment: 'confirmed' }] },
      { jsonrpc: '2.0', id: 'slot_finalized', method: 'getSlot', params: [{ commitment: 'finalized' }] },
      { jsonrpc: '2.0', id: 'finalized_blockhash', method: 'getLatestBlockhash', params: [{ commitment: 'finalized' }] },
      { jsonrpc: '2.0', id: 'perf_samples', method: 'getRecentPerformanceSamples', params: [2] },
    ];

    if (hasPoolAddr) {
      batchRequest.push(
        {
          jsonrpc: '2.0',
          id: 'pool_vaults_spl',
          method: 'getTokenAccountsByOwner',
          params: [poolAddr, { programId: SPL_TOKEN_PROGRAM }, { encoding: 'jsonParsed', commitment: 'finalized' }],
        },
        {
          jsonrpc: '2.0',
          id: 'pool_vaults_t22',
          method: 'getTokenAccountsByOwner',
          params: [poolAddr, { programId: TOKEN_2022_PROGRAM }, { encoding: 'jsonParsed', commitment: 'finalized' }],
        },
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const liveUrl = `${this.rpcBase}/?api-key=${encodeURIComponent(this.apiKey)}`;
      const res = await this.fetchImpl(liveUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(batchRequest),
        signal: controller.signal,
      });

      const rawText = await res.text();
      const latencyMs = Math.max(1, Date.now() - started);
      const rawSha256 = sha256Hex(rawText);

      if (!res.ok) {
        return {
          available: false,
          mintAddress: mint,
          reason: `Helius RPC returned HTTP ${res.status}`,
          wireEntry: null,
        };
      }

      let parsedBatch = null;
      try {
        parsedBatch = JSON.parse(rawText);
      } catch {
        return {
          available: false,
          mintAddress: mint,
          reason: 'Helius RPC returned non-JSON payload',
          wireEntry: null,
        };
      }

      const forensics = parseHeliusBatchResults(mint, parsedBatch);
      const alpenglow = parseAlpenglowTelemetry(parsedBatch);
      const vaultDiff = hasPoolAddr
        ? parseFinalizedVaultDiff(parsedBatch, {
            mintAddress: mint,
            tokenPriceUsd: safeNum(options.tokenPriceUsd, 0),
            solPriceUsd: safeNum(options.solPriceUsd, 0),
            indexedReserveUsd: safeNum(options.indexedReserveUsd, 0),
          })
        : {
            vaultChecked: false,
            vaultAccountCount: 0,
            finalizedVaultUsd: null,
            indexedReserveUsd: roundTo(safeNum(options.indexedReserveUsd, 0), 2),
            ghostDriftPct: 0,
            ghostLiquidityPull: false,
          };

      const wireEntry = {
        id: wireId,
        sourceType: 'helius_rpc',
        method: 'POST',
        x402Path: '/helius/rpc/alpenglow-forensics',
        url: `${this.rpcBase}/?api-key=<redacted>`,
        mode: 'helius_rpc',
        status: res.status,
        latencyMs,
        fetchedAt,
        rawSha256,
        costUsdc: 0,
        simulatedX402CostUsdc: 0,
        challenge: null,
        paymentProof: null,
        fulfillmentSource: 'helius_mainnet_alpenglow_rpc',
        rpcMethods: hasPoolAddr
          ? [
              'getAccountInfo',
              'getTokenLargestAccounts',
              'getTokenSupply',
              'getSlot(finalized)',
              'getRecentPerformanceSamples',
              'getTokenAccountsByOwner(finalized)',
            ]
          : ['getAccountInfo', 'getTokenLargestAccounts', 'getTokenSupply', 'getSlot(finalized)', 'getRecentPerformanceSamples'],
      };

      return {
        ...forensics,
        alpenglow,
        vaultDiff,
        source: 'helius_mainnet_rpc',
        rawSha256,
        fetchedAt,
        wireEntry,
      };
    } catch (err) {
      const msg = redactSecret(err instanceof Error ? err.message : String(err), this.apiKey);
      return {
        available: false,
        mintAddress: mint,
        reason: `Helius RPC unavailable: ${msg}`,
        wireEntry: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Dry-run a compiled Solana v0 transaction (`Ed25519SigVerify` + `Memo`) on
   * live Solana mainnet via Helius `simulateTransaction` (zero SOL spent).
   *
   * Security: API key is strictly redacted from all returned fields and errors.
   *
   * @param {string} transactionBase64
   * @param {{ offline?: boolean, tamperedPrecompileSig?: boolean, commitment?: string }} [options]
   */
  async simulateSolanaTransaction(transactionBase64, options = {}) {
    const started = Date.now();
    const fetchedAt = new Date().toISOString();
    const txB64 = String(transactionBase64 || '').trim();
    const tampered = Boolean(options.tamperedPrecompileSig);
    const commitment = options.commitment || 'finalized';

    if (!txB64) {
      return {
        available: false,
        simulated: false,
        passed: false,
        error: 'transactionBase64 is required',
      };
    }

    if (options.offline || !this.apiKey) {
      return {
        available: false,
        simulated: false,
        passed: false,
        mode: options.offline ? 'offline' : 'unconfigured',
        reason: options.offline
          ? 'Offline mode active — live Solana mainnet simulateTransaction skipped (configure HELIUS_API_KEY and disable offline mode to dry-run on mainnet validators).'
          : 'HELIUS_API_KEY not configured — live Solana mainnet simulateTransaction unavailable.',
        fetchedAt,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const wireId = `helius_sim_${crypto.randomBytes(4).toString('hex')}`;

    try {
      const rpcBody = {
        jsonrpc: '2.0',
        id: 'sim_ed25519_envelope',
        method: 'simulateTransaction',
        params: [
          txB64,
          {
            encoding: 'base64',
            sigVerify: false,
            replaceRecentBlockhash: true,
            commitment,
          },
        ],
      };

      const res = await this.fetchImpl(`${this.rpcBase}/?api-key=${encodeURIComponent(this.apiKey)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(rpcBody),
        signal: controller.signal,
      });

      const rawText = await res.text();
      const latencyMs = Math.max(1, Date.now() - started);
      const rawSha256 = sha256Hex(rawText);

      if (!res.ok) {
        return {
          available: false,
          simulated: false,
          passed: false,
          latencyMs,
          fetchedAt,
          error: `Helius simulateTransaction HTTP ${res.status}`,
        };
      }

      let parsed = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return {
          available: false,
          simulated: false,
          passed: false,
          latencyMs,
          fetchedAt,
          error: 'Helius simulateTransaction returned non-JSON payload',
        };
      }

      return parseSimulationResult(parsed, {
        wireId,
        rpcBase: this.rpcBase,
        latencyMs,
        fetchedAt,
        rawSha256,
        commitment,
        tamperedPrecompileSig: tampered,
      });
    } catch (err) {
      const msg = redactSecret(err instanceof Error ? err.message : String(err), this.apiKey);
      return {
        available: false,
        simulated: false,
        passed: false,
        latencyMs: Math.max(1, Date.now() - started),
        fetchedAt,
        error: `Helius simulateTransaction failed: ${msg}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Parse a Solana JSON-RPC `simulateTransaction` response into a structured
 * on-chain validator proof for `Ed25519SigVerify` + `Memo`.
 *
 * @param {any} rpcResponse
 * @param {{ wireId?: string, rpcBase?: string, latencyMs?: number, fetchedAt?: string, rawSha256?: string, commitment?: string, tamperedPrecompileSig?: boolean }} [meta]
 */
export function parseSimulationResult(rpcResponse, meta = {}) {
  const rpcError = rpcResponse?.error ?? null;
  if (rpcError) {
    return {
      available: true,
      simulated: true,
      passed: false,
      ed25519PrecompilePassed: false,
      memoProgramPassed: false,
      rpcError: {
        code: rpcError.code ?? null,
        message: String(rpcError.message ?? 'RPC error'),
        data: rpcError.data ?? null,
      },
      err: rpcError.data?.err ?? rpcError.message ?? 'RPC_ERROR',
      logs: Array.isArray(rpcError.data?.logs) ? rpcError.data.logs : [],
      unitsConsumed: safeNum(rpcError.data?.unitsConsumed, 0),
      slot: safeNum(rpcResponse?.result?.context?.slot, 0) || null,
      commitment: meta.commitment || 'finalized',
      tamperedPrecompileSig: Boolean(meta.tamperedPrecompileSig),
      latencyMs: meta.latencyMs ?? 0,
      fetchedAt: meta.fetchedAt ?? new Date().toISOString(),
      rawSha256: meta.rawSha256 ?? null,
      source: 'helius_mainnet_simulate_transaction',
      wireEntry: meta.wireId
        ? {
            id: meta.wireId,
            sourceType: 'helius_rpc',
            method: 'POST',
            x402Path: '/helius/rpc/simulateTransaction',
            url: `${meta.rpcBase || HELIUS_RPC_BASE}/?api-key=<redacted>`,
            mode: 'helius_rpc',
            status: 200,
            latencyMs: meta.latencyMs ?? 0,
            fetchedAt: meta.fetchedAt ?? new Date().toISOString(),
            rawSha256: meta.rawSha256 ?? null,
            costUsdc: 0,
            simulatedX402CostUsdc: 0,
            fulfillmentSource: 'helius_mainnet_simulate_transaction',
            rpcMethods: ['simulateTransaction'],
          }
        : null,
    };
  }

  const contextSlot = safeNum(rpcResponse?.result?.context?.slot, 0) || null;
  const val = rpcResponse?.result?.value ?? {};
  const err = val.err ?? null;
  const logs = Array.isArray(val.logs) ? val.logs.map((l) => String(l)) : [];
  const unitsConsumed = safeNum(val.unitsConsumed, 0);
  const replacementBlockhash = val.replacementBlockhash?.blockhash ?? null;

  const passed = err === null;
  const memoProgramPassed =
    passed &&
    logs.some((l) => l.includes('Program MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr success'));
  // Solana runtime enforces Ed25519SigVerify precompile (ix[0]) before executing ix[1] (Memo).
  // If ix[0] fails cryptographic verification, Solana aborts with InstructionError [0, ...] before ix[1] runs.
  const precompileRejected =
    Boolean(
      err &&
        typeof err === 'object' &&
        Array.isArray(err.InstructionError) &&
        err.InstructionError[0] === 0,
    );
  const ed25519PrecompilePassed = passed && memoProgramPassed;
  const memoLogLine =
    logs.find((l) => l.includes('Program log: Memo') || l.includes('zoll:v1:')) ?? null;

  return {
    available: true,
    simulated: true,
    passed,
    ed25519PrecompilePassed,
    precompileRejected,
    memoProgramPassed,
    memoLogLine,
    err,
    slot: contextSlot,
    unitsConsumed,
    replacementBlockhash,
    logs,
    commitment: meta.commitment || 'finalized',
    tamperedPrecompileSig: Boolean(meta.tamperedPrecompileSig),
    latencyMs: meta.latencyMs ?? 0,
    fetchedAt: meta.fetchedAt ?? new Date().toISOString(),
    rawSha256: meta.rawSha256 ?? null,
    source: 'helius_mainnet_simulate_transaction',
    wireEntry: meta.wireId
      ? {
          id: meta.wireId,
          sourceType: 'helius_rpc',
          method: 'POST',
          x402Path: '/helius/rpc/simulateTransaction',
          url: `${meta.rpcBase || HELIUS_RPC_BASE}/?api-key=<redacted>`,
          mode: 'helius_rpc',
          status: 200,
          latencyMs: meta.latencyMs ?? 0,
          fetchedAt: meta.fetchedAt ?? new Date().toISOString(),
          rawSha256: meta.rawSha256 ?? null,
          costUsdc: 0,
          simulatedX402CostUsdc: 0,
          fulfillmentSource: 'helius_mainnet_simulate_transaction',
          rpcMethods: ['simulateTransaction'],
        }
      : null,
  };
}
