/**
 * CoinGecko x402 v2 Protocol Client, BudgetGuard, and .env configuration loader.
 *
 * Supports 4 execution modes:
 * - `x402`          : Live Solana USDC micropayment ($0.005/call) via @x402/fetch + @x402/svm
 * - `api_key`       : Captures live HTTP 402 challenge + fulfills via CoinGecko Demo/Pro key
 *                     (with transparent GeckoTerminal fallback if Demo key blocks /onchain)
 * - `public_hybrid` : Captures live HTTP 402 challenge + fulfills via public GeckoTerminal/CoinGecko
 * - `fixture`       : Deterministic offline mode using verified Solana fixtures (zero network)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BudgetExceededError,
  COINGECKO_DEMO_BASE,
  COINGECKO_PRO_BASE,
  COINGECKO_X402_BASE,
  DEFAULT_MAX_PER_AUDIT_USDC,
  DEFAULT_MAX_SESSION_USDC,
  GECKOTERMINAL_BASE,
  SOLANA_CAIP2,
  STANDARD_X402_CALL_COST_USDC,
  UpstreamDataError,
  X402_MODES,
  X402ProtocolError,
  extractBaseTokenAddress,
  isSolanaAddress,
  roundTo,
  safeNum,
  sha256Hex,
} from './types.mjs';
import {
  FIXTURES,
  SOL_PRICE_FIXTURE,
  TRENDING_FIXTURE_POOLS,
  buildSamplePaymentRequiredB64,
  getFixtureById,
  matchFixtureByQuery,
} from './fixtures.mjs';

const MICRO_UNIT = 1_000_000;

/**
 * Parse a .env file without external dependencies. Never throws if missing.
 * Does not overwrite variables already set in `process.env` unless `override` is true.
 *
 * @param {string} [envPath]
 * @param {{ override?: boolean }} [options]
 * @returns {Record<string, string>}
 */
const DEFAULT_PROJECT_ENV_PATH = fileURLToPath(new URL('../.env', import.meta.url));

export function loadEnvFile(envPath, options = {}) {
  const resolvedPath =
    envPath ??
    (fs.existsSync(path.resolve(process.cwd(), '.env'))
      ? path.resolve(process.cwd(), '.env')
      : DEFAULT_PROJECT_ENV_PATH);
  const parsed = {};
  try {
    if (!fs.existsSync(resolvedPath)) return parsed;
    const raw = fs.readFileSync(resolvedPath, 'utf8');
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      } else {
        const hashIdx = val.indexOf(' #');
        if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
      }
      parsed[key] = val;
      if (options.override || process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Gracefully ignore unreadable .env files
  }
  return parsed;
}

/**
 * Resolve runtime configuration from process.env + optional overrides.
 * Auto-detects Demo tier when COINGECKO_API_KEY starts with `CG-`.
 *
 * @param {Record<string, any>} [overrides]
 */
export function resolveConfig(overrides = {}) {
  if (overrides.loadEnv !== false) {
    loadEnvFile(overrides.envPath);
  }
  const env = overrides.env ?? process.env;
  const apiKey = String(overrides.apiKey ?? env.COINGECKO_API_KEY ?? '').trim();
  const explicitTier = String(overrides.apiTier ?? env.COINGECKO_API_TIER ?? '').trim().toLowerCase();
  const apiTier =
    explicitTier === 'demo' || explicitTier === 'pro'
      ? explicitTier
      : apiKey
        ? apiKey.startsWith('CG-')
          ? 'demo'
          : 'pro'
        : 'none';

  const solanaPrivateKey = String(overrides.solanaPrivateKey ?? env.SOLANA_PRIVATE_KEY ?? '').trim();
  const solanaRpcUrl = String(
    overrides.solanaRpcUrl ?? env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com',
  ).trim();

  const maxPerAuditUsdc = safeNum(
    overrides.maxPerAuditUsdc ?? env.X402_MAX_PER_AUDIT_USDC,
    DEFAULT_MAX_PER_AUDIT_USDC,
  );
  const maxSessionUsdc = safeNum(
    overrides.maxSessionUsdc ?? env.X402_MAX_SESSION_USDC,
    DEFAULT_MAX_SESSION_USDC,
  );

  const rawMode = String(overrides.mode ?? env.X402_MODE ?? X402_MODES.AUTO)
    .trim()
    .toLowerCase();
  const mode = Object.values(X402_MODES).includes(rawMode) ? rawMode : X402_MODES.AUTO;

  const hasCoinGeckoKey = apiKey.length > 0;
  const hasSolanaWallet = solanaPrivateKey.length > 0;
  const offline = Boolean(overrides.offline || mode === X402_MODES.FIXTURE);

  let effectiveMode = mode;
  if (offline) {
    effectiveMode = X402_MODES.FIXTURE;
  } else if (mode === X402_MODES.AUTO) {
    if (hasSolanaWallet) {
      effectiveMode = X402_MODES.X402;
    } else if (hasCoinGeckoKey) {
      effectiveMode = X402_MODES.API_KEY;
    } else {
      effectiveMode = X402_MODES.PUBLIC_HYBRID;
    }
  }

  return {
    apiKey,
    apiTier,
    solanaPrivateKey,
    solanaRpcUrl,
    maxPerAuditUsdc: Math.max(0, maxPerAuditUsdc),
    maxSessionUsdc: Math.max(0, maxSessionUsdc),
    mode,
    effectiveMode,
    offline,
    hasCoinGeckoKey,
    hasSolanaWallet,
  };
}

/**
 * Decode a CoinGecko x402 v2 Base64 `payment-required` header and extract
 * exact Solana USDC micropayment terms.
 *
 * @param {string|Buffer|object} input
 * @param {{ probedLive?: boolean }} [options]
 * @returns {import('./types.mjs').PaymentChallenge}
 */
export function decodePaymentRequiredHeader(input, options = {}) {
  if (!input) {
    throw new X402ProtocolError('Missing payment-required header payload');
  }

  let parsed;
  if (typeof input === 'object' && !Buffer.isBuffer(input)) {
    parsed = input;
  } else {
    const rawStr = Buffer.isBuffer(input) ? input.toString('utf8') : String(input).trim();
    try {
      if (rawStr.startsWith('{')) {
        parsed = JSON.parse(rawStr);
      } else {
        const decoded = Buffer.from(rawStr, 'base64').toString('utf8');
        parsed = JSON.parse(decoded);
      }
    } catch (err) {
      throw new X402ProtocolError('Failed to decode Base64 x402 payment-required header', {
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const accepts = Array.isArray(parsed?.accepts) ? parsed.accepts : [];
  if (accepts.length === 0) {
    throw new X402ProtocolError('x402 payment-required payload contains no accepts entries', {
      payload: parsed,
    });
  }

  const solanaAccept =
    accepts.find((entry) => entry?.network === SOLANA_CAIP2) ??
    accepts.find((entry) => typeof entry?.network === 'string' && entry.network.startsWith('solana:')) ??
    accepts[0];

  const amountMicroStr = String(solanaAccept?.amount ?? solanaAccept?.maxAmountRequired ?? '0');
  const microUsdc = Number.parseInt(amountMicroStr, 10);
  if (!Number.isFinite(microUsdc) || microUsdc < 0) {
    throw new X402ProtocolError('Invalid x402 amount in payment-required header', {
      amount: amountMicroStr,
    });
  }

  return {
    x402Version: Number(parsed.x402Version ?? 2),
    resource: {
      url: parsed?.resource?.url ?? '',
      description: parsed?.resource?.description ?? '',
      mimeType: parsed?.resource?.mimeType ?? 'application/json',
    },
    scheme: String(solanaAccept?.scheme ?? 'exact'),
    network: String(solanaAccept?.network ?? ''),
    asset: String(solanaAccept?.asset ?? ''),
    amountMicroUsdc: String(microUsdc),
    microUsdc,
    amountUsdc: roundTo(microUsdc / MICRO_UNIT, 6),
    payTo: String(solanaAccept?.payTo ?? ''),
    feePayer: String(solanaAccept?.extra?.feePayer ?? ''),
    maxTimeoutSeconds: safeNum(solanaAccept?.maxTimeoutSeconds, 60),
    allAcceptsCount: accepts.length,
    probedLive: Boolean(options.probedLive),
  };
}

/**
 * Deterministic hard-cap USDC micropayment guard.
 * Uses integer micro-USDC arithmetic to avoid floating-point drift.
 * Always throws BudgetExceededError BEFORE authorizing spend.
 */
export class BudgetGuard {
  /**
   * @param {{ maxPerAuditUsdc?: number, maxSessionUsdc?: number }} [options]
   */
  constructor(options = {}) {
    const maxAudit = safeNum(options.maxPerAuditUsdc, DEFAULT_MAX_PER_AUDIT_USDC);
    const maxSession = safeNum(options.maxSessionUsdc, DEFAULT_MAX_SESSION_USDC);
    this.maxPerAuditMicro = Math.max(0, Math.round(maxAudit * MICRO_UNIT));
    this.maxSessionMicro = Math.max(0, Math.round(maxSession * MICRO_UNIT));
    /** @type {Map<string, number>} */
    this.auditSpentById = new Map();
    this.sessionSpentMicro = 0;
    this.totalAuthorizations = 0;
    this.currentAuditId = null;
  }

  _resolveAuditKey(auditId) {
    if (typeof auditId === 'string' && auditId.trim()) return auditId.trim();
    if (typeof this.currentAuditId === 'string' && this.currentAuditId.trim()) {
      return this.currentAuditId.trim();
    }
    return 'default';
  }

  get auditSpentMicro() {
    const key = this._resolveAuditKey();
    return this.auditSpentById.get(key) ?? 0;
  }

  getAuditSpentUsdc(auditId = undefined) {
    const key = this._resolveAuditKey(auditId);
    return roundTo((this.auditSpentById.get(key) ?? 0) / MICRO_UNIT, 6);
  }

  beginAudit(auditId = null) {
    const hasExplicitId = typeof auditId === 'string' && auditId.trim().length > 0;
    const key = hasExplicitId ? auditId.trim() : 'default';
    this.currentAuditId = hasExplicitId ? key : null;
    if (!hasExplicitId) {
      this.auditSpentById.set('default', 0);
    } else if (!this.auditSpentById.has(key)) {
      this.auditSpentById.set(key, 0);
    }
    // Bound map memory in long-running processes
    if (this.auditSpentById.size > 500) {
      for (const oldKey of this.auditSpentById.keys()) {
        if (oldKey !== key && oldKey !== 'default') {
          this.auditSpentById.delete(oldKey);
          if (this.auditSpentById.size <= 400) break;
        }
      }
    }
  }

  resetAudit(auditId = undefined) {
    const key = this._resolveAuditKey(auditId);
    this.auditSpentById.set(key, 0);
  }

  /**
   * Check whether `amountUsdc` is within both per-audit and per-session caps.
   * Throws BudgetExceededError if either cap would be breached.
   *
   * @param {number} amountUsdc
   * @param {string} [context]
   * @param {string} [auditId]
   */
  check(amountUsdc, context = '', auditId = undefined) {
    const key = this._resolveAuditKey(auditId);
    const auditSpentMicro = this.auditSpentById.get(key) ?? 0;
    const reqMicro = Math.max(0, Math.round(safeNum(amountUsdc, 0) * MICRO_UNIT));
    if (auditSpentMicro + reqMicro > this.maxPerAuditMicro) {
      const remaining = Math.max(0, this.maxPerAuditMicro - auditSpentMicro) / MICRO_UNIT;
      throw new BudgetExceededError(
        `Per-audit USDC budget exceeded: requested $${(reqMicro / MICRO_UNIT).toFixed(4)} with $${(auditSpentMicro / MICRO_UNIT).toFixed(4)} already spent (cap $${(this.maxPerAuditMicro / MICRO_UNIT).toFixed(4)})`,
        {
          scope: 'audit',
          requestedUsdc: roundTo(reqMicro / MICRO_UNIT, 6),
          spentUsdc: roundTo(auditSpentMicro / MICRO_UNIT, 6),
          capUsdc: roundTo(this.maxPerAuditMicro / MICRO_UNIT, 6),
          remainingUsdc: roundTo(remaining, 6),
          context,
        },
      );
    }

    if (this.sessionSpentMicro + reqMicro > this.maxSessionMicro) {
      const remaining = Math.max(0, this.maxSessionMicro - this.sessionSpentMicro) / MICRO_UNIT;
      throw new BudgetExceededError(
        `Session USDC budget exceeded: requested $${(reqMicro / MICRO_UNIT).toFixed(4)} with $${(this.sessionSpentMicro / MICRO_UNIT).toFixed(4)} already spent (cap $${(this.maxSessionMicro / MICRO_UNIT).toFixed(4)})`,
        {
          scope: 'session',
          requestedUsdc: roundTo(reqMicro / MICRO_UNIT, 6),
          spentUsdc: roundTo(this.sessionSpentMicro / MICRO_UNIT, 6),
          capUsdc: roundTo(this.maxSessionMicro / MICRO_UNIT, 6),
          remainingUsdc: roundTo(remaining, 6),
          context,
        },
      );
    }
    return true;
  }

  /**
   * Atomically check caps and reserve/record `amountUsdc` BEFORE payment signing.
   *
   * @param {number} amountUsdc
   * @param {string} [context]
   * @param {string} [auditId]
   */
  authorize(amountUsdc, context = '', auditId = undefined) {
    const key = this._resolveAuditKey(auditId);
    this.check(amountUsdc, context, key);
    const reqMicro = Math.max(0, Math.round(safeNum(amountUsdc, 0) * MICRO_UNIT));
    const prevAuditMicro = this.auditSpentById.get(key) ?? 0;
    this.auditSpentById.set(key, prevAuditMicro + reqMicro);
    this.sessionSpentMicro += reqMicro;
    this.totalAuthorizations += 1;
    return this.getStatus(key);
  }

  /**
   * Alias for `authorize` for callers expecting `recordSpend`.
   */
  recordSpend(amountUsdc, context = '', auditId = undefined) {
    return this.authorize(amountUsdc, context, auditId);
  }

  /**
   * Refund a previously authorized reservation if an upstream network error occurred
   * before settlement.
   * @param {number} amountUsdc
   * @param {string} [auditId]
   */
  refund(amountUsdc, auditId = undefined) {
    const key = this._resolveAuditKey(auditId);
    const refundMicro = Math.max(0, Math.round(safeNum(amountUsdc, 0) * MICRO_UNIT));
    const prevAuditMicro = this.auditSpentById.get(key) ?? 0;
    this.auditSpentById.set(key, Math.max(0, prevAuditMicro - refundMicro));
    this.sessionSpentMicro = Math.max(0, this.sessionSpentMicro - refundMicro);
  }

  /**
   * Alias for `refund`.
   */
  refundCall(amountUsdc, auditId = undefined) {
    return this.refund(amountUsdc, auditId);
  }

  getStatus(auditId = undefined) {
    const key = this._resolveAuditKey(auditId);
    const auditSpentMicro = this.auditSpentById.get(key) ?? 0;
    return {
      maxPerAuditUsdc: roundTo(this.maxPerAuditMicro / MICRO_UNIT, 6),
      maxSessionUsdc: roundTo(this.maxSessionMicro / MICRO_UNIT, 6),
      auditSpentUsdc: roundTo(auditSpentMicro / MICRO_UNIT, 6),
      sessionSpentUsdc: roundTo(this.sessionSpentMicro / MICRO_UNIT, 6),
      auditRemainingUsdc: roundTo(Math.max(0, this.maxPerAuditMicro - auditSpentMicro) / MICRO_UNIT, 6),
      sessionRemainingUsdc: roundTo(Math.max(0, this.maxSessionMicro - this.sessionSpentMicro) / MICRO_UNIT, 6),
      totalAuthorizations: this.totalAuthorizations,
      currentAuditId: this.currentAuditId,
    };
  }
}

function normalizeX402Path(rawPath) {
  const trimmed = String(rawPath ?? '').trim();
  if (trimmed.startsWith('/x402/')) return trimmed;
  if (trimmed.startsWith('x402/')) return `/${trimmed}`;
  if (trimmed.startsWith('/')) return `/x402${trimmed}`;
  return `/x402/${trimmed}`;
}

function x402PathToCoinGeckoPath(x402Path) {
  return normalizeX402Path(x402Path).replace(/^\/x402/, '');
}

function x402PathToGeckoTerminalUrl(x402Path) {
  const cgPath = x402PathToCoinGeckoPath(x402Path);
  if (cgPath.startsWith('/onchain/')) {
    return `${GECKOTERMINAL_BASE}${cgPath.slice('/onchain'.length)}`;
  }
  return null;
}

async function fetchWithTimeout(fetchImpl, url, init = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function decodePaymentResponseHeader(headerValue) {
  if (!headerValue) return null;
  try {
    const str = String(headerValue).trim();
    const json = str.startsWith('{')
      ? JSON.parse(str)
      : JSON.parse(Buffer.from(str, 'base64').toString('utf8'));
    return json;
  } catch {
    return { raw: String(headerValue) };
  }
}

/**
 * CoinGecko x402 v2 client supporting live Solana USDC settlement, API-key fulfillment
 * with live 402 challenge capture, public hybrid mode, and deterministic offline fixtures.
 */
export class CoinGeckoX402Client {
  /**
   * @param {Record<string, any>} [options]
   */
  constructor(options = {}) {
    this.config = resolveConfig(options);
    this.budgetGuard =
      options.budgetGuard instanceof BudgetGuard
        ? options.budgetGuard
        : new BudgetGuard({
            maxPerAuditUsdc: this.config.maxPerAuditUsdc,
            maxSessionUsdc: this.config.maxSessionUsdc,
          });
    this.timeoutMs = safeNum(options.timeoutMs, 7000);
    this.probeTimeoutMs = safeNum(options.probeTimeoutMs, 3500);
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this._x402FetchCache = null;
  }

  getStatus() {
    return {
      mode: this.config.mode,
      effectiveMode: this.config.effectiveMode,
      offline: this.config.offline,
      hasCoinGeckoKey: this.config.hasCoinGeckoKey,
      coinGeckoTier: this.config.apiTier,
      hasSolanaWallet: this.config.hasSolanaWallet,
      budget: this.budgetGuard.getStatus(),
    };
  }

  /**
   * Probe a live CoinGecko `/api/v3/x402/...` URL to capture the real HTTP 402
   * `payment-required` header for the Wire Inspector.
   *
   * @param {string} x402Path
   * @param {{ offline?: boolean }} [opts]
   */
  async probeX402Challenge(x402Path, opts = {}) {
    const normalized = normalizeX402Path(x402Path);
    const x402Url = `${COINGECKO_X402_BASE}${normalized}`;
    const isOffline = Boolean(opts.offline ?? this.config.offline);

    if (isOffline) {
      const sampleB64 = buildSamplePaymentRequiredB64(normalized);
      return {
        status: 402,
        x402Url,
        challenge: decodePaymentRequiredHeader(sampleB64, { probedLive: false }),
        rawHeader: sampleB64,
        latencyMs: 2,
        probedLive: false,
      };
    }

    const started = Date.now();
    try {
      const res = await fetchWithTimeout(
        this.fetchImpl,
        x402Url,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
        },
        this.probeTimeoutMs,
      );
      const latencyMs = Date.now() - started;
      const header =
        res.headers.get('payment-required') ??
        res.headers.get('x-payment-required') ??
        '';
      if (header) {
        return {
          status: res.status,
          x402Url,
          challenge: decodePaymentRequiredHeader(header, { probedLive: true }),
          rawHeader: header,
          latencyMs,
          probedLive: true,
        };
      }
      // Fall back to canonical v2 schema if edge did not attach header
      const fallbackB64 = buildSamplePaymentRequiredB64(normalized);
      return {
        status: res.status,
        x402Url,
        challenge: decodePaymentRequiredHeader(fallbackB64, { probedLive: false }),
        rawHeader: fallbackB64,
        latencyMs,
        probedLive: false,
      };
    } catch {
      const fallbackB64 = buildSamplePaymentRequiredB64(normalized);
      return {
        status: 402,
        x402Url,
        challenge: decodePaymentRequiredHeader(fallbackB64, { probedLive: false }),
        rawHeader: fallbackB64,
        latencyMs: Date.now() - started,
        probedLive: false,
      };
    }
  }

  /**
   * Dynamically initialize `@x402/fetch` + `@x402/svm` + `@solana/kit` for live
   * Solana USDC settlement only when needed.
   */
  async _loadLiveX402Fetch() {
    if (this._x402FetchCache) return this._x402FetchCache;
    if (!this.config.solanaPrivateKey) {
      throw new X402ProtocolError(
        'SOLANA_PRIVATE_KEY is required for live x402 Solana USDC settlement',
      );
    }

    let x402FetchMod;
    let x402SvmMod;
    let solanaKitMod;
    try {
      [x402FetchMod, x402SvmMod, solanaKitMod] = await Promise.all([
        import('@x402/fetch'),
        import('@x402/svm'),
        import('@solana/kit'),
      ]);
    } catch (err) {
      throw new X402ProtocolError(
        'Optional packages @x402/fetch, @x402/svm, and @solana/kit must be installed (`npm install`) for live x402 Solana USDC settlement.',
        { cause: err instanceof Error ? err.message : String(err) },
      );
    }

    const rawKey = this.config.solanaPrivateKey;
    let keyBytes;
    if (rawKey.startsWith('[')) {
      keyBytes = Uint8Array.from(JSON.parse(rawKey));
    } else if (typeof solanaKitMod.getBase58Encoder === 'function') {
      keyBytes = solanaKitMod.getBase58Encoder().encode(rawKey);
    } else {
      throw new X402ProtocolError('Provide SOLANA_PRIVATE_KEY as JSON byte array or base58 secret');
    }

    const signer =
      keyBytes.length === 64
        ? await solanaKitMod.createKeyPairSignerFromBytes(keyBytes)
        : await solanaKitMod.createKeyPairSignerFromPrivateKeyBytes(keyBytes);

    const client = new x402FetchMod.x402Client();
    const scheme = x402SvmMod.ExactSvmScheme
      ? new x402SvmMod.ExactSvmScheme(signer)
      : x402SvmMod.toClientSvmSigner
        ? x402SvmMod.toClientSvmSigner(signer)
        : signer;

    if (typeof x402SvmMod.registerExactSvmScheme === 'function') {
      x402SvmMod.registerExactSvmScheme(client, { signer });
    } else if (typeof client.register === 'function') {
      client.register(SOLANA_CAIP2, scheme);
    }

    const maxPerAuditMicro = this.budgetGuard.maxPerAuditMicro;
    const guardedFetch = async (url, init) => {
      const res = await this.fetchImpl(url, init);
      if (res && res.status === 402) {
        const hdr =
          res.headers?.get?.('payment-required') ??
          res.headers?.get?.('x-payment-required') ??
          '';
        if (hdr) {
          const decoded = decodePaymentRequiredHeader(hdr, { probedLive: true });
          if (decoded.microUsdc > maxPerAuditMicro) {
            throw new BudgetExceededError(
              `Live x402 402 challenge amount ($${decoded.amountUsdc.toFixed(4)}) exceeds maxPerAuditUsdc ($${(maxPerAuditMicro / MICRO_UNIT).toFixed(4)})`,
              {
                scope: 'audit',
                requestedUsdc: decoded.amountUsdc,
                spentUsdc: this.budgetGuard.getAuditSpentUsdc(),
                capUsdc: roundTo(maxPerAuditMicro / MICRO_UNIT, 6),
                remainingUsdc: 0,
                context: String(url),
              },
            );
          }
        }
      }
      return res;
    };

    this._x402FetchCache = x402FetchMod.wrapFetchWithPayment(guardedFetch, client);
    return this._x402FetchCache;
  }

  /**
   * Resolve which execution mode to use for a specific request.
   * @param {{ mode?: string, offline?: boolean }} [opts]
   */
  _resolveRequestMode(opts = {}) {
    if (opts.offline || opts.mode === X402_MODES.FIXTURE || this.config.offline) {
      return X402_MODES.FIXTURE;
    }
    const reqMode = String(opts.mode ?? this.config.mode).toLowerCase();
    if (reqMode === X402_MODES.X402) return X402_MODES.X402;
    if (reqMode === X402_MODES.API_KEY) return X402_MODES.API_KEY;
    if (reqMode === X402_MODES.PUBLIC_HYBRID) return X402_MODES.PUBLIC_HYBRID;
    return this.config.effectiveMode;
  }

  /**
   * Fetch a CoinGecko x402 endpoint with full SHA-256 hashing, 402 challenge inspection,
   * budget guarding, and graceful fallback chain.
   *
   * @param {string} x402Path
   * @param {{ mode?: string, offline?: boolean, fixtureData?: any, enforceBudget?: boolean }} [opts]
   * @returns {Promise<{ data: any, rawText: string, wireEntry: import('./types.mjs').WireEntry }>}
   */
  async fetchEndpoint(x402Path, opts = {}) {
    const normalized = normalizeX402Path(x402Path);
    const x402Url = `${COINGECKO_X402_BASE}${normalized}`;
    const wireId = `wire_${crypto.randomBytes(4).toString('hex')}`;
    const requestedMode = this._resolveRequestMode(opts);
    const started = Date.now();

    // 1. Offline / deterministic fixture path
    if (requestedMode === X402_MODES.FIXTURE) {
      const probe = await this.probeX402Challenge(normalized, { offline: true });
      const data = opts.fixtureData ?? this._resolveFixtureForPath(normalized);
      const rawText = JSON.stringify(data);
      const fetchedAt = new Date().toISOString();
      if (opts.enforceBudget === true) {
        this.budgetGuard.authorize(probe.challenge.amountUsdc, normalized, opts.auditId);
      }
      return {
        data,
        rawText,
        wireEntry: {
          id: wireId,
          method: 'GET',
          url: x402Url,
          x402Path: normalized,
          x402Url,
          mode: X402_MODES.FIXTURE,
          fulfillmentSource: 'verified_offline_fixture',
          status: 200,
          latencyMs: Math.max(1, Date.now() - started),
          rawSha256: sha256Hex(rawText),
          costUsdc: opts.enforceBudget === true ? probe.challenge.amountUsdc : 0,
          simulatedX402CostUsdc: probe.challenge.amountUsdc || STANDARD_X402_CALL_COST_USDC,
          challenge: probe.challenge,
          paymentProof: {
            settled: false,
            mode: 'fixture',
            note: 'Deterministic offline fixture paired with verified CoinGecko x402 v2 challenge schema',
          },
          fetchedAt,
        },
      };
    }

    // 2. Live x402 Solana USDC micropayment mode
    if (requestedMode === X402_MODES.X402) {
      const auditId = opts.auditId;
      const probe = await this.probeX402Challenge(normalized, { offline: false });
      const callCost = probe.challenge?.amountUsdc ?? STANDARD_X402_CALL_COST_USDC;
      const maxPerAuditUsdc = roundTo(this.budgetGuard.maxPerAuditMicro / MICRO_UNIT, 6);
      if (!Number.isFinite(callCost) || callCost < 0) {
        throw new X402ProtocolError('Invalid x402 challenge payment amount', { amountUsdc: callCost });
      }
      if (callCost > maxPerAuditUsdc) {
        throw new BudgetExceededError(
          `Decoded x402 challenge amount ($${callCost.toFixed(4)}) exceeds maxPerAuditUsdc ($${maxPerAuditUsdc.toFixed(4)})`,
          {
            scope: 'audit',
            requestedUsdc: roundTo(callCost, 6),
            spentUsdc: this.budgetGuard.getAuditSpentUsdc(auditId),
            capUsdc: maxPerAuditUsdc,
            remainingUsdc: roundTo(Math.max(0, maxPerAuditUsdc - this.budgetGuard.getAuditSpentUsdc(auditId)), 6),
            context: normalized,
          },
        );
      }
      // Check hard caps BEFORE attempting any wallet signing!
      this.budgetGuard.authorize(callCost, normalized, auditId);
      let refunded = false;
      let settled = false;
      const refundOnce = () => {
        if (!refunded && !settled) {
          refunded = true;
          this.budgetGuard.refund(callCost, auditId);
        }
      };
      try {
        const payFetch = await this._loadLiveX402Fetch();
        const res = await fetchWithTimeout(
          payFetch,
          x402Url,
          { method: 'GET', headers: { Accept: 'application/json' } },
          this.timeoutMs,
        );
        const rawText = await res.text();
        const paymentRespHeader =
          res.headers?.get?.('payment-response') ?? res.headers?.get?.('x-payment-response') ?? '';
        if (res.ok || paymentRespHeader) {
          settled = true;
        }
        if (!res.ok) {
          refundOnce();
          throw new UpstreamDataError(`CoinGecko x402 returned HTTP ${res.status}`, {
            status: res.status,
            url: x402Url,
            bodyPreview: rawText.slice(0, 200),
          });
        }
        const data = JSON.parse(rawText);
        const decodedProof = decodePaymentResponseHeader(paymentRespHeader);
        return {
          data,
          rawText,
          wireEntry: {
            id: wireId,
            method: 'GET',
            url: x402Url,
            x402Path: normalized,
            x402Url,
            mode: X402_MODES.X402,
            fulfillmentSource: 'coingecko_x402_solana_usdc',
            status: res.status,
            latencyMs: Date.now() - started,
            rawSha256: sha256Hex(rawText),
            costUsdc: callCost,
            simulatedX402CostUsdc: callCost,
            challenge: probe.challenge,
            paymentProof: {
              settled: true,
              mode: 'x402',
              network: probe.challenge.network,
              asset: probe.challenge.asset,
              amountUsdc: callCost,
              payTo: probe.challenge.payTo,
              feePayer: probe.challenge.feePayer,
              txSignature: decodedProof?.transaction ?? decodedProof?.txHash ?? decodedProof?.signature ?? null,
              paymentResponse: decodedProof,
            },
            fetchedAt: new Date().toISOString(),
          },
        };
      } catch (err) {
        if (err instanceof BudgetExceededError) {
          refundOnce();
          throw err;
        }
        refundOnce();
        // If user explicitly forced x402 mode (not auto), surface the protocol error
        if (opts.mode === X402_MODES.X402 || this.config.mode === X402_MODES.X402) {
          throw err;
        }
        // In auto mode, fall through gracefully to api_key / public_hybrid
      }
    }

    // 3. Probe live 402 challenge first so Wire Inspector always displays real x402 v2 terms
    const probe = await this.probeX402Challenge(normalized, { offline: false });
    const cgPath = x402PathToCoinGeckoPath(normalized);
    const gtUrl = x402PathToGeckoTerminalUrl(normalized);

    // 4. API Key mode (tries configured tier first, auto-retries alternate tier if CG-* key is Pro/Lite/Analyst,
    //    and falls back to GeckoTerminal public API for /onchain if Demo tier blocks it)
    if (requestedMode === X402_MODES.API_KEY && this.config.hasCoinGeckoKey) {
      const tiersToTry = this.config.apiTier === 'pro' ? ['pro', 'demo'] : ['demo', 'pro'];
      let lastErr = null;
      for (const tier of tiersToTry) {
        const isPro = tier === 'pro';
        const base = isPro ? COINGECKO_PRO_BASE : COINGECKO_DEMO_BASE;
        const headerName = isPro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key';
        const targetUrl = `${base}${cgPath}`;
        try {
          const res = await fetchWithTimeout(
            this.fetchImpl,
            targetUrl,
            {
              method: 'GET',
              headers: {
                Accept: 'application/json',
                [headerName]: this.config.apiKey,
              },
            },
            this.timeoutMs,
          );
          const rawText = await res.text();
          if (res.ok) {
            return {
              data: JSON.parse(rawText),
              rawText,
              wireEntry: {
                id: wireId,
                method: 'GET',
                url: targetUrl,
                x402Path: normalized,
                x402Url,
                mode: X402_MODES.API_KEY,
                fulfillmentSource: isPro ? 'coingecko_pro_api_key' : 'coingecko_demo_api_key',
                status: res.status,
                latencyMs: Date.now() - started,
                rawSha256: sha256Hex(rawText),
                costUsdc: 0,
                simulatedX402CostUsdc: probe.challenge?.amountUsdc ?? STANDARD_X402_CALL_COST_USDC,
                challenge: probe.challenge,
                paymentProof: {
                  settled: false,
                  mode: 'api_key',
                  tier,
                  note: 'Live x402 challenge inspected; fulfilled via CoinGecko API key',
                },
                fetchedAt: new Date().toISOString(),
              },
            };
          }
          // Retry alternate tier on 400/401/403/404 before falling through to GeckoTerminal
          if (![400, 401, 403, 404].includes(res.status)) {
            lastErr = new UpstreamDataError(`CoinGecko API returned HTTP ${res.status}`, {
              status: res.status,
              url: targetUrl,
              bodyPreview: rawText.slice(0, 200),
            });
          }
        } catch (err) {
          lastErr = err;
        }
      }
      if (lastErr && !gtUrl) throw lastErr;
    }

    // 5. Public Hybrid fulfillment (GeckoTerminal v2 for /onchain/*, CoinGecko public /simple/price)
    const publicUrl = gtUrl ?? `${COINGECKO_DEMO_BASE}${cgPath}`;
    const res = await fetchWithTimeout(
      this.fetchImpl,
      publicUrl,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      this.timeoutMs,
    );
    const rawText = await res.text();
    if (!res.ok) {
      throw new UpstreamDataError(`Public upstream returned HTTP ${res.status}`, {
        status: res.status,
        url: publicUrl,
        bodyPreview: rawText.slice(0, 200),
      });
    }

    return {
      data: JSON.parse(rawText),
      rawText,
      wireEntry: {
        id: wireId,
        method: 'GET',
        url: publicUrl,
        x402Path: normalized,
        x402Url,
        mode: requestedMode === X402_MODES.API_KEY ? X402_MODES.API_KEY : X402_MODES.PUBLIC_HYBRID,
        fulfillmentSource: gtUrl ? 'geckoterminal_public_v2' : 'coingecko_public_v3',
        status: res.status,
        latencyMs: Date.now() - started,
        rawSha256: sha256Hex(rawText),
        costUsdc: 0,
        simulatedX402CostUsdc: probe.challenge?.amountUsdc ?? STANDARD_X402_CALL_COST_USDC,
        challenge: probe.challenge,
        paymentProof: {
          settled: false,
          mode: requestedMode === X402_MODES.API_KEY ? 'api_key_geckoterminal_fallback' : 'public_hybrid',
          note: 'Live x402 v2 challenge inspected; fulfilled via public CoinGecko/GeckoTerminal endpoint',
        },
        fetchedAt: new Date().toISOString(),
      },
    };
  }

  _resolveFixtureForPath(x402Path) {
    if (x402Path.includes('/trending_pools')) return TRENDING_FIXTURE_POOLS;
    if (x402Path.includes('/simple/price')) return SOL_PRICE_FIXTURE;
    if (x402Path.includes('/search/pools')) {
      const qMatch = x402Path.match(/[?&]query=([^&]+)/i);
      const q = qMatch ? decodeURIComponent(qMatch[1]) : '';
      const matched = matchFixtureByQuery(q, false);
      if (matched) return matched.poolsData;
      return TRENDING_FIXTURE_POOLS;
    }
    const tokenMatch = x402Path.match(/\/tokens\/([^/?]+)/i);
    if (tokenMatch) {
      const mint = decodeURIComponent(tokenMatch[1]);
      const fx = matchFixtureByQuery(mint, true);
      if (x402Path.includes('/pools')) return fx.poolsData;
      return fx.tokenData;
    }
    return FIXTURES.healthy_liquid.tokenData;
  }

  async getTrendingSolanaPools(opts = {}) {
    const page = safeNum(opts.page, 1);
    const params = new URLSearchParams({
      include: 'base_token,quote_token,dex',
      page: String(Math.max(1, Math.floor(page))),
    });
    if (opts.duration) params.set('duration', String(opts.duration));
    return this.fetchEndpoint(`/x402/onchain/networks/solana/trending_pools?${params.toString()}`, {
      ...opts,
      fixtureData: opts.fixtureData ?? TRENDING_FIXTURE_POOLS,
    });
  }

  async searchSolanaPools(query, opts = {}) {
    const q = String(query ?? '').trim();
    const params = new URLSearchParams({
      query: q,
      network: 'solana',
      include: 'base_token,quote_token,dex',
    });
    const matched = matchFixtureByQuery(q, false);
    return this.fetchEndpoint(`/x402/onchain/search/pools?${params.toString()}`, {
      ...opts,
      fixtureData: opts.fixtureData ?? (matched ? matched.poolsData : TRENDING_FIXTURE_POOLS),
    });
  }

  async getSolanaToken(address, opts = {}) {
    const mint = encodeURIComponent(String(address).trim());
    const fx = matchFixtureByQuery(address, true);
    return this.fetchEndpoint(`/x402/onchain/networks/solana/tokens/${mint}?include=top_pools`, {
      ...opts,
      fixtureData: opts.fixtureData ?? fx.tokenData,
    });
  }

  async getSolanaTokenPools(address, opts = {}) {
    const mint = encodeURIComponent(String(address).trim());
    const fx = matchFixtureByQuery(address, true);
    return this.fetchEndpoint(
      `/x402/onchain/networks/solana/tokens/${mint}/pools?include=base_token,quote_token,dex&page=1`,
      {
        ...opts,
        fixtureData: opts.fixtureData ?? fx.poolsData,
      },
    );
  }

  async getSolPrice(opts = {}) {
    return this.fetchEndpoint(
      '/x402/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true',
      {
        ...opts,
        fixtureData: opts.fixtureData ?? SOL_PRICE_FIXTURE,
      },
    );
  }

  /**
   * Run the complete 3-call (or 4-call with symbol resolution) CoinGecko audit bundle
   * under a fresh per-audit BudgetGuard scope.
   *
   * @param {{ mintOrQuery?: string, fixtureId?: string, mode?: string, offline?: boolean, auditId?: string, enforceBudget?: boolean }} params
   */
  async fetchAuditBundle(params = {}) {
    const auditId = params.auditId ?? `aud_${crypto.randomBytes(6).toString('hex')}`;
    this.budgetGuard.beginAudit(auditId);

    const explicitFixture = params.fixtureId ? getFixtureById(params.fixtureId) : null;
    const matchedFixture = explicitFixture ?? matchFixtureByQuery(params.mintOrQuery, false);
    const useFixture = Boolean(
      explicitFixture ||
        params.offline ||
        params.mode === X402_MODES.FIXTURE ||
        this.config.offline,
    );

    const callOpts = {
      mode: useFixture ? X402_MODES.FIXTURE : params.mode,
      offline: useFixture,
      enforceBudget: params.enforceBudget === true,
      auditId,
    };

    const wireEntries = [];
    let resolvedMint = '';

    if (useFixture) {
      const fx = explicitFixture ?? matchedFixture ?? FIXTURES.healthy_liquid;
      resolvedMint = fx.mint;
      const [tokenRes, poolsRes, solRes] = await Promise.all([
        this.getSolanaToken(fx.mint, { ...callOpts, fixtureData: fx.tokenData }),
        this.getSolanaTokenPools(fx.mint, { ...callOpts, fixtureData: fx.poolsData }),
        this.getSolPrice({ ...callOpts, fixtureData: fx.solPriceData }),
      ]);
      wireEntries.push(tokenRes.wireEntry, poolsRes.wireEntry, solRes.wireEntry);
      return {
        auditId,
        mint: resolvedMint,
        fixtureId: fx.id,
        effectiveMode: X402_MODES.FIXTURE,
        tokenData: tokenRes.data,
        poolsData: poolsRes.data,
        solPriceData: solRes.data,
        wireEntries,
        totalCostUsdc: roundTo(wireEntries.reduce((s, w) => s + safeNum(w.costUsdc, 0), 0), 6),
        equivalentX402CostUsdc: roundTo(
          wireEntries.reduce((s, w) => s + safeNum(w.simulatedX402CostUsdc, 0), 0),
          6,
        ),
      };
    }

    const queryStr = String(params.mintOrQuery ?? '').trim();
    if (!queryStr) {
      throw new UpstreamDataError('mintOrQuery or fixtureId is required for an audit');
    }

    if (isSolanaAddress(queryStr)) {
      resolvedMint = queryStr;
    } else {
      const searchRes = await this.searchSolanaPools(queryStr, callOpts);
      wireEntries.push(searchRes.wireEntry);
      const poolsList = Array.isArray(searchRes.data?.data) ? searchRes.data.data : [];
      const includedTokens = new Map();
      for (const item of Array.isArray(searchRes.data?.included) ? searchRes.data.included : []) {
        if (item?.type === 'token' && item?.id) includedTokens.set(item.id, item);
      }
      const qLower = queryStr.toLowerCase();
      const exactMatchPool = poolsList.find((p) => {
        const baseRelId = p?.relationships?.base_token?.data?.id ?? '';
        const incSym = String(includedTokens.get(baseRelId)?.attributes?.symbol ?? '').trim().toLowerCase();
        const nameSym = String(p?.attributes?.name ?? '').split('/')[0].trim().toLowerCase();
        return incSym === qLower || nameSym === qLower;
      });
      const firstPool = exactMatchPool ?? poolsList[0] ?? null;
      const extracted = firstPool ? extractBaseTokenAddress(firstPool) : '';
      if (!extracted) {
        throw new UpstreamDataError(`No Solana DEX pool found matching "${queryStr}"`, {
          status: 404,
        });
      }
      resolvedMint = extracted;
    }

    const [tokenRes, poolsRes, solRes] = await Promise.all([
      this.getSolanaToken(resolvedMint, callOpts),
      this.getSolanaTokenPools(resolvedMint, callOpts),
      this.getSolPrice(callOpts),
    ]);
    wireEntries.push(tokenRes.wireEntry, poolsRes.wireEntry, solRes.wireEntry);

    return {
      auditId,
      mint: resolvedMint,
      fixtureId: null,
      effectiveMode: tokenRes.wireEntry.mode,
      tokenData: tokenRes.data,
      poolsData: poolsRes.data,
      solPriceData: solRes.data,
      wireEntries,
      totalCostUsdc: roundTo(wireEntries.reduce((s, w) => s + safeNum(w.costUsdc, 0), 0), 6),
      equivalentX402CostUsdc: roundTo(
        wireEntries.reduce((s, w) => s + safeNum(w.simulatedX402CostUsdc, 0), 0),
        6,
      ),
    };
  }
}
