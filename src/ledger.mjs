import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_LEDGER_PATH = path.resolve(__dirname, '..', 'data', 'spend_ledger.json');
const MAX_RECENT_AUDITS = 25;
const MAX_STORED_RECEIPTS = 100;

function safeNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function roundTo(value, decimals = 6) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function createInitialState() {
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    totalAudits: 0,
    totalX402Calls: 0,
    totalUsdcSpent: 0,
    totalActualSettledUsdc: 0,
    totalNominalX402Usdc: 0,
    avgCostPerAuditUsdc: 0,
    verdictCounts: {
      ALLOW: 0,
      CAP_SIZE: 0,
      BLOCK: 0,
    },
    totalCapitalAuditedUsd: 0,
    totalEstimatedLossPreventedUsd: 0,
    roiMultiple: 0,
    nominalRoiMultiple: 0,
    groundingChecksRun: 0,
    groundingChecksPassed: 0,
    avgGroundingScorePct: 100,
    recentAudits: [],
  };
}

/**
 * Persistent (in-memory + optional JSON file) Cost-of-Intelligence ROI Ledger.
 * Tracks x402 USDC spend, verdicts, capital audited, estimated loss prevented,
 * ROI multiple, grounding scores, and recent audit receipts.
 */
export class SpendLedger {
  /**
   * @param {object} [options]
   * @param {string|null} [options.filePath] Path to JSON persistence file (null disables disk I/O).
   * @param {boolean} [options.persist=true] Whether to persist ledger snapshots to disk.
   * @param {number} [options.maxRecent=25] Number of compact summaries to keep in recentAudits.
   * @param {number} [options.maxReceipts=100] Max full audit payloads cached by auditId.
   */
  constructor(options = {}) {
    this.persist = options.persist !== undefined ? Boolean(options.persist) : true;
    this.filePath =
      options.filePath === null
        ? null
        : options.filePath || DEFAULT_LEDGER_PATH;
    this.maxRecent = Math.max(1, Number(options.maxRecent) || MAX_RECENT_AUDITS);
    this.maxReceipts = Math.max(1, Number(options.maxReceipts) || MAX_STORED_RECEIPTS);

    this.state = createInitialState();
    /** @type {Map<string, object>} */
    this.auditsById = new Map();

    if (this.persist && this.filePath) {
      this._loadFromDisk();
    }
  }

  _loadFromDisk() {
    if (!this.filePath) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const base = createInitialState();
        this.state = {
          ...base,
          ...parsed.summary,
          verdictCounts: {
            ...base.verdictCounts,
            ...(parsed.summary?.verdictCounts || {}),
          },
          recentAudits: Array.isArray(parsed.summary?.recentAudits)
            ? parsed.summary.recentAudits.slice(0, this.maxRecent)
            : [],
        };
        if (parsed.auditsById && typeof parsed.auditsById === 'object') {
          for (const [id, record] of Object.entries(parsed.auditsById)) {
            this.auditsById.set(id, record);
          }
        }
        this._recomputeDerived();
      }
    } catch {
      // Corrupt or unreadable ledger file: start cleanly without crashing server startup.
      this.state = createInitialState();
      this.auditsById.clear();
    }
  }

  _saveToDisk() {
    if (!this.persist || !this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const auditsObj = {};
      for (const [id, record] of this.auditsById.entries()) {
        auditsObj[id] = record;
      }
      const payload = {
        summary: this.state,
        auditsById: auditsObj,
      };
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      // Best-effort persistence: never crash an audit response on disk write failure.
    }
  }

  _recomputeDerived() {
    const s = this.state;
    s.totalUsdcSpent = roundTo(safeNumber(s.totalUsdcSpent), 6);
    s.totalActualSettledUsdc = roundTo(safeNumber(s.totalActualSettledUsdc), 6);
    s.totalNominalX402Usdc = roundTo(safeNumber(s.totalNominalX402Usdc), 6);
    s.totalCapitalAuditedUsd = roundTo(safeNumber(s.totalCapitalAuditedUsd), 2);
    s.totalEstimatedLossPreventedUsd = roundTo(safeNumber(s.totalEstimatedLossPreventedUsd), 2);

    s.avgCostPerAuditUsdc =
      s.totalAudits > 0
        ? roundTo(s.totalUsdcSpent / s.totalAudits, 6)
        : 0;

    // ROI multiple = estimated loss prevented / USDC spent (fallback to nominal if 0 actual spend)
    if (s.totalUsdcSpent > 0) {
      s.roiMultiple = roundTo(s.totalEstimatedLossPreventedUsd / s.totalUsdcSpent, 2);
    } else if (s.totalNominalX402Usdc > 0) {
      s.roiMultiple = roundTo(s.totalEstimatedLossPreventedUsd / s.totalNominalX402Usdc, 2);
    } else {
      s.roiMultiple = 0;
    }

    s.nominalRoiMultiple =
      s.totalNominalX402Usdc > 0
        ? roundTo(s.totalEstimatedLossPreventedUsd / s.totalNominalX402Usdc, 2)
        : 0;

    s.updatedAt = new Date().toISOString();
  }

  /**
   * Record a completed audit bundle into the ledger.
   * Accepts the full response envelope produced by `/api/audit` or MCP `audit_solana_token`.
   *
   * @param {object} auditRecord
   * @returns {object} Compact audit summary entry added to recentAudits.
   */
  recordAudit(auditRecord) {
    const receipt = auditRecord?.receipt || auditRecord || {};
    const wireEntries = Array.isArray(auditRecord?.wireEntries)
      ? auditRecord.wireEntries
      : Array.isArray(receipt?.wireEntries)
        ? receipt.wireEntries
        : [];
    const grounding = auditRecord?.grounding || null;
    const jupiterGuard = auditRecord?.jupiterGuard || null;

    const auditId =
      auditRecord?.auditId ||
      receipt?.auditId ||
      `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    if (this.auditsById.has(auditId)) {
      const err = new Error(`Audit ID "${auditId}" already exists in ledger (write-once policy)`);
      err.code = 'AUDIT_ID_CONFLICT';
      err.statusCode = 409;
      throw err;
    }

    const verdictRaw = String(receipt?.verdict || auditRecord?.verdict || 'BLOCK').toUpperCase();
    const verdict =
      verdictRaw === 'ALLOW' || verdictRaw === 'CAP_SIZE' || verdictRaw === 'BLOCK'
        ? verdictRaw
        : 'BLOCK';

    const x402WireEntries = wireEntries.filter((w) => w?.sourceType !== 'helius_rpc');
    const callsCount = x402WireEntries.length;
    const actualUsdc = x402WireEntries.reduce(
      (acc, w) => acc + safeNumber(w?.costUsdc, 0),
      0
    );
    const nominalUsdc = x402WireEntries.reduce((acc, w) => {
      const explicitCost = safeNumber(w?.costUsdc, 0);
      const simCost = safeNumber(w?.simulatedX402CostUsdc, 0);
      const challengeUsdc = safeNumber(w?.challenge?.amountUsdc, 0);
      return acc + (explicitCost > 0 ? explicitCost : simCost > 0 ? simCost : challengeUsdc > 0 ? challengeUsdc : 0.005);
    }, 0);

    const effectiveCostUsdc =
      auditRecord?.costUsdc !== undefined
        ? safeNumber(auditRecord.costUsdc, actualUsdc)
        : actualUsdc > 0
          ? actualUsdc
          : nominalUsdc;

    const orderSizeUsd = safeNumber(
      auditRecord?.orderSizeUsd ?? receipt?.orderSizeUsd ?? receipt?.requestedOrderUsd,
      0
    );
    const approvedOrderUsd = safeNumber(
      receipt?.approvedOrderUsd ?? jupiterGuard?.approvedOrderUsd,
      0
    );
    const estimatedLossPreventedUsd = safeNumber(
      receipt?.estimatedLossPreventedUsd ?? jupiterGuard?.estimatedLossPreventedUsd,
      0
    );
    const riskScore = safeNumber(receipt?.riskScore, 0);
    const groundingScorePct = grounding
      ? safeNumber(grounding.scorePct, 100)
      : 100;
    const groundingPassed = grounding ? Boolean(grounding.passed) : true;

    const tokenInfo = receipt?.token || auditRecord?.token || {};
    const symbol = tokenInfo.symbol || tokenInfo.baseTokenSymbol || 'UNKNOWN';
    const name = tokenInfo.name || symbol;
    const mint = tokenInfo.address || tokenInfo.mint || tokenInfo.baseTokenAddress || '';

    const summary = {
      auditId,
      timestamp:
        auditRecord?.auditedAt ||
        receipt?.auditedAt ||
        auditRecord?.timestamp ||
        receipt?.timestamp ||
        new Date().toISOString(),
      mode: auditRecord?.mode || receipt?.mode || 'public_hybrid',
      token: {
        symbol,
        name,
        mint,
      },
      verdict,
      riskScore: roundTo(riskScore, 2),
      orderSizeUsd: roundTo(orderSizeUsd, 2),
      approvedOrderUsd: roundTo(approvedOrderUsd, 2),
      estimatedLossPreventedUsd: roundTo(estimatedLossPreventedUsd, 2),
      x402Calls: callsCount,
      costUsdc: roundTo(effectiveCostUsdc, 6),
      actualUsdcSpent: roundTo(actualUsdc, 6),
      nominalX402Usdc: roundTo(nominalUsdc, 6),
      groundingPassed,
      groundingScorePct: roundTo(groundingScorePct, 2),
    };

    const s = this.state;
    s.totalAudits += 1;
    s.totalX402Calls += callsCount;
    s.totalUsdcSpent += effectiveCostUsdc;
    s.totalActualSettledUsdc += actualUsdc;
    s.totalNominalX402Usdc += nominalUsdc;
    s.verdictCounts[verdict] = (s.verdictCounts[verdict] || 0) + 1;
    s.totalCapitalAuditedUsd += orderSizeUsd;
    s.totalEstimatedLossPreventedUsd += estimatedLossPreventedUsd;

    if (grounding) {
      const prevTotal = s.avgGroundingScorePct * s.groundingChecksRun;
      s.groundingChecksRun += 1;
      if (groundingPassed) s.groundingChecksPassed += 1;
      s.avgGroundingScorePct = roundTo(
        (prevTotal + groundingScorePct) / s.groundingChecksRun,
        2
      );
    }

    s.recentAudits.unshift(summary);
    if (s.recentAudits.length > this.maxRecent) {
      s.recentAudits.length = this.maxRecent;
    }

    const storedRecord = {
      ...auditRecord,
      auditId,
      timestamp: summary.timestamp,
      costUsdc: summary.costUsdc,
    };
    this.auditsById.set(auditId, storedRecord);

    // Prune oldest full receipts if over cap
    if (this.auditsById.size > this.maxReceipts) {
      const excess = this.auditsById.size - this.maxReceipts;
      const keys = this.auditsById.keys();
      for (let i = 0; i < excess; i += 1) {
        const oldestKey = keys.next().value;
        if (oldestKey) this.auditsById.delete(oldestKey);
      }
    }

    this._recomputeDerived();
    this._saveToDisk();
    return summary;
  }

  /**
   * Retrieve a full stored audit payload by ID.
   * @param {string} auditId
   * @returns {object|null}
   */
  getAudit(auditId) {
    if (!auditId || typeof auditId !== 'string') return null;
    return this.auditsById.get(auditId) || null;
  }

  /**
   * Compact KPI summary suitable for `/api/health` and top ROI strip.
   */
  getSummary() {
    const s = this.state;
    return {
      totalAudits: s.totalAudits,
      totalX402Calls: s.totalX402Calls,
      totalUsdcSpent: s.totalUsdcSpent,
      totalActualSettledUsdc: s.totalActualSettledUsdc,
      totalNominalX402Usdc: s.totalNominalX402Usdc,
      avgCostPerAuditUsdc: s.avgCostPerAuditUsdc,
      verdictCounts: { ...s.verdictCounts },
      trapsBlocked: (s.verdictCounts.BLOCK || 0),
      cappedOrders: (s.verdictCounts.CAP_SIZE || 0),
      totalCapitalAuditedUsd: s.totalCapitalAuditedUsd,
      totalEstimatedLossPreventedUsd: s.totalEstimatedLossPreventedUsd,
      roiMultiple: s.roiMultiple,
      nominalRoiMultiple: s.nominalRoiMultiple,
      groundingChecksRun: s.groundingChecksRun,
      groundingChecksPassed: s.groundingChecksPassed,
      avgGroundingScorePct: s.avgGroundingScorePct,
      updatedAt: s.updatedAt,
    };
  }

  /**
   * Full ROI ledger including recent 25 compact audit summaries.
   */
  getFullLedger() {
    return {
      ...this.getSummary(),
      createdAt: this.state.createdAt,
      storedReceiptsCount: this.auditsById.size,
      recentAudits: this.state.recentAudits.map((entry) => ({ ...entry })),
    };
  }

  /**
   * Clear all in-memory and persisted ledger state.
   */
  reset() {
    this.state = createInitialState();
    this.auditsById.clear();
    if (this.persist && this.filePath) {
      try {
        if (fs.existsSync(this.filePath)) {
          fs.unlinkSync(this.filePath);
        }
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

export function createSpendLedger(options = {}) {
  return new SpendLedger(options);
}
