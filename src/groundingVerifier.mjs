/**
 * Cryptographic Grounding Gate & Hallucination Verifier.
 *
 * 1. `generateGroundedMemo(receipt)` generates an institutional Solana risk memo
 *    composed exclusively from `receipt.provenance` values with `[metric_key]` tags.
 * 2. `verifyMemoGrounding(memoText, receipt)` parses EVERY numeric claim in any
 *    memo (including user/judge-edited or LLM-generated text) and validates each
 *    value against `receipt.provenance` within strict rounding tolerances.
 */

import { roundTo } from './types.mjs';

/**
 * Generate a crisp, institutional research memo strictly grounded in `receipt.provenance`.
 * Every numeric figure is formatted directly from `receipt.provenance` with inline citations.
 *
 * @param {import('./types.mjs').AuditReceipt} receipt
 * @returns {string}
 */
export function generateGroundedMemo(receipt) {
  const p = receipt?.provenance ?? {};
  const fmt = (key, fallback = 'N/A') => p[key]?.formatted ?? fallback;
  const symbol = receipt?.token?.symbol ?? 'TOKEN';
  const poolName = receipt?.primaryPool?.name ?? `${symbol} / SOL`;
  const verdict = receipt?.verdict ?? 'BLOCK';

  const lines = [
    `${symbol} (${poolName}) received a ${verdict} verdict with a composite risk score of ${fmt('risk_score')} [risk_score] for a requested ${fmt('order_size_usd')} [order_size_usd] trade, yielding an approved execution size of ${fmt('approved_order_usd')} [approved_order_usd].`,
    `Primary Solana pool reserve is ${fmt('reserve_usd')} [reserve_usd] against ${fmt('fdv_usd')} [fdv_usd] FDV (${fmt('reserve_to_fdv_pct')} [reserve_to_fdv_pct] depth ratio, pool age ${fmt('pool_age_hours')} [pool_age_hours]); estimated AMM price impact is ${fmt('order_slippage_bps')} [order_slippage_bps] (${fmt('order_slippage_pct')} [order_slippage_pct]) versus a ${fmt('max_slippage_bps')} [max_slippage_bps] cap, setting maximum safe clip size at ${fmt('max_safe_clip_usd')} [max_safe_clip_usd].`,
    `Rolling daily pool volume is ${fmt('volume_24h_usd')} [volume_24h_usd] (${fmt('vol_to_reserve_ratio')} [vol_to_reserve_ratio] reserve turnover) with tx-per-trader bot churn of ${fmt('bot_churn_ratio_h1')} [bot_churn_ratio_h1] (hourly) and ${fmt('bot_churn_ratio_h24')} [bot_churn_ratio_h24] (daily), alongside recent price changes of ${fmt('price_change_m15_pct')} [price_change_m15_pct] and ${fmt('price_change_h24_pct')} [price_change_h24_pct].`,
    `Cross-pool price spread across ${fmt('pool_count')} [pool_count] Solana pool(s) is ${fmt('cross_pool_spread_pct')} [cross_pool_spread_pct], CoinGecko community suspicion reports stand at ${fmt('community_sus_report')} [community_sus_report] (${fmt('sentiment_negative_pct')} [sentiment_negative_pct] negative sentiment), and estimated loss prevented is ${fmt('estimated_loss_prevented_usd')} [estimated_loss_prevented_usd].`,
  ];

  if (p.helius_top10_holder_pct) {
    const prog = receipt?.heliusForensics?.program || 'spl-token';
    lines.push(
      `Helius Solana mainnet forensics (${prog}): mint authority ${fmt('helius_mint_authority_active')}, freeze authority ${fmt('helius_freeze_authority_active')}, transfer fee ${fmt('helius_transfer_fee_bps')} [helius_transfer_fee_bps], largest account holds ${fmt('helius_top1_holder_pct')} [helius_top1_holder_pct] and top-10 accounts hold ${fmt('helius_top10_holder_pct')} [helius_top10_holder_pct].`,
    );
  }

  if (p.roundtrip_retention_pct) {
    const agMode = receipt?.alpenglowTelemetry?.votorMode || 'ALPENGLOW_FAST_TRACK';
    const lagStr = p.alpenglow_finality_lag_slots
      ? `${p.alpenglow_finality_lag_slots.value} [alpenglow_finality_lag_slots] slot(s)`
      : 'fast-track';
    lines.push(
      `Alpenglow Votor (${agMode}, finality lag ${lagStr}) & live Jupiter round-trip honeypot probe: Buy-to-Sell capital retention is ${fmt('roundtrip_retention_pct')} [roundtrip_retention_pct] (${fmt('roundtrip_loss_pct')} [roundtrip_loss_pct] total round-trip friction).`,
    );
  }

  if (receipt?.rwaPerpOracle?.matched) {
    const rp = receipt.rwaPerpOracle;
    const clauses = [];
    if (p.rwa_perp_reference_price_usd) {
      clauses.push(`reference oracle is ${fmt('rwa_perp_reference_price_usd')} [rwa_perp_reference_price_usd]`);
    }
    if (p.spot_vs_oracle_depeg_pct) {
      clauses.push(`spot-vs-oracle depeg is ${fmt('spot_vs_oracle_depeg_pct')} [spot_vs_oracle_depeg_pct]`);
    }
    if (p.hyperliquid_funding_apr_pct && p.hyperliquid_open_interest_usd) {
      clauses.push(
        `Hyperliquid (${rp.hyperliquid?.market || rp.underlyingSymbol}) funding is ${fmt('hyperliquid_funding_apr_pct')} [hyperliquid_funding_apr_pct] APR with ${fmt('hyperliquid_open_interest_usd')} [hyperliquid_open_interest_usd] OI`,
      );
    }
    if (p.coingecko_global_oi_usd) {
      clauses.push(`CoinGecko global perp OI is ${fmt('coingecko_global_oi_usd')} [coingecko_global_oi_usd]`);
    }
    if (clauses.length > 0) {
      lines.push(
        `Cross-venue ${rp.isRwaToken ? 'RWA & Hyperliquid HIP-3' : 'Perp & Hyperliquid'} oracle (${rp.underlyingSymbol}): ${clauses.join('; ')}.`,
      );
    }
  }

  return lines.join('\n\n');
}

function maskRange(chars, start, end) {
  for (let i = start; i < end && i < chars.length; i += 1) {
    if (chars[i] !== '\n') chars[i] = ' ';
  }
}

/**
 * Mask non-claim tokens (citations, hashes, Solana addresses, ISO timestamps,
 * protocol identifiers like x402/v2/SHA-256, timeframe labels like 24h/15m,
 * ordinals like 1st/2nd, numbered list prefixes) while keeping character offsets aligned.
 */
function preprocessMemoText(text) {
  const chars = Array.from(text);
  const citationByStart = new Map();

  // 1. Capture & mask bracketed [metric_key] citations
  const citationRe = /\[([a-z][a-z0-9_]*)\]/gi;
  for (const m of text.matchAll(citationRe)) {
    citationByStart.set(m.index, m[1]);
    maskRange(chars, m.index, m.index + m[0].length);
  }

  // 2. Mask ISO timestamps & YYYY-MM-DD dates
  for (const m of text.matchAll(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?\b/g)) {
    maskRange(chars, m.index, m.index + m[0].length);
  }

  // 3. Mask long hex hashes (16+ hex chars) and Solana base58 addresses (32-44 chars)
  for (const m of text.matchAll(/\b[0-9a-fA-F]{16,64}\b/g)) {
    maskRange(chars, m.index, m.index + m[0].length);
  }
  for (const m of text.matchAll(/\b(?=[1-9A-HJ-NP-Za-km-z]{32,44}\b)(?=.*[A-Za-z])(?=.*\d)[1-9A-HJ-NP-Za-km-z]{32,44}\b/g)) {
    maskRange(chars, m.index, m.index + m[0].length);
  }

  // 4. Mask protocol labels (x402, v2, SHA-256, Token-2022, HIP-3, Top-10) and alphanumeric tickers
  for (const m of text.matchAll(/\b(?:x402|v\d+(?:\.\d+)?|SHA-?256|CAIP-?2|HIP-?3|JSON-?RPC\s*2\.0|(?:spl-)?token-?2022|top-?(?:1|5|10|20))\b/gi)) {
    maskRange(chars, m.index, m.index + m[0].length);
  }

  // 5. Mask bare timeframe tokens (5m, 15m, 30m, 1h, 4h, 6h, 12h, 24h) UNLESS
  //    immediately followed by a [metric_key] citation or currency token ($, USD, USDC)
  for (const m of text.matchAll(/(?<![\d$.+-])\b(?:24h|12h|6h|4h|1h|30m|15m|5m)\b/gi)) {
    const after = text.slice(m.index + m[0].length);
    const hasCitation = /^[\s*_`)\]"']*\[[a-z][a-z0-9_]*\]/i.test(after);
    const hasCurrency = /^[ \t]*(?:\$|USD\b|USDC\b)/i.test(after);
    if (!hasCitation && !hasCurrency) {
      maskRange(chars, m.index, m.index + m[0].length);
    }
  }

  // 6. Mask ordinals (1st..100th) and line-start 1-2 digit numbered list bullets ("1. ", "20) ")
  for (const m of text.matchAll(/\b(?:100|[1-9]\d?)(?:st|nd|rd|th)\b/gi)) {
    maskRange(chars, m.index, m.index + m[0].length);
  }
  for (const m of text.matchAll(/^[ \t]*(?:[1-9]|1\d|20)[.)][ \t]+/gm)) {
    maskRange(chars, m.index, m.index + m[0].length);
  }

  return {
    masked: chars.join(''),
    citationByStart,
  };
}

function findFollowingCitation(originalText, matchEnd, citationByStart) {
  const tail = originalText.slice(matchEnd);
  const skipMatch = tail.match(/^[\s*_`)\]"']*/);
  const citOffset = matchEnd + (skipMatch ? skipMatch[0].length : 0);
  return citationByStart.get(citOffset) ?? null;
}

function unitCompatible(tokenUnit, entryUnit) {
  if (!tokenUnit || tokenUnit === 'plain') return true;
  if (tokenUnit === 'usd') return entryUnit === 'usd';
  if (tokenUnit === 'pct') return entryUnit === 'pct';
  if (tokenUnit === 'bps') return entryUnit === 'bps';
  if (tokenUnit === 'ratio') return entryUnit === 'ratio';
  if (tokenUnit === 'hours') return entryUnit === 'hours';
  if (tokenUnit === 'score') return entryUnit === 'score';
  return true;
}

function valuesMatch(parsedValue, entry, { hasScaleSuffix = false } = {}) {
  const expected = Number(entry?.value);
  if (!Number.isFinite(expected) || !Number.isFinite(parsedValue)) return false;

  const diff = Math.abs(parsedValue - expected);
  if (expected === 0) {
    return diff <= 1e-9;
  }
  const unit = entry.unit ?? '';

  if (unit === 'count' || unit === 'score') {
    return diff <= 0.001;
  }

  if (unit === 'usd') {
    if (hasScaleSuffix) {
      return diff <= Math.max(1, Math.abs(expected) * 0.006);
    }
    if (Math.abs(expected) >= 100) {
      return diff <= 1.01;
    }
    if (Math.abs(expected) >= 1) {
      return diff <= 0.015;
    }
    return diff <= Math.max(0.00001, Math.abs(expected) * 0.005);
  }

  if (unit === 'bps') {
    if (Math.abs(expected) < 1) {
      return diff <= 0.051;
    }
    return diff <= 0.51;
  }

  if (unit === 'hours') {
    return diff <= 0.11;
  }

  // pct, ratio, etc.
  if (Math.abs(expected) < 0.1) {
    return diff <= 0.0051;
  }
  return diff <= 0.051;
}

const WORD_SCALE_MULTIPLIERS = Object.freeze({
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
});

/**
 * Verify EVERY numeric claim in `memoText` against `receipt.provenance`.
 *
 * @param {string} memoText
 * @param {import('./types.mjs').AuditReceipt} receipt
 */
export function verifyMemoGrounding(memoText, receipt) {
  // Normalize Unicode minus (\u2212) and en-dash (\u2013) before digits/currency to ASCII '-'
  const text = String(memoText ?? '').replace(/[\u2212\u2013](?=[ \t]*\$?[ \t]*\d)/g, '-');
  const provenance = receipt?.provenance ?? {};
  const entries = Object.values(provenance);
  const { masked, citationByStart } = preprocessMemoText(text);

  // Match signed/unsigned currency, comma-formatted numbers, decimals, scientific notation,
  // word/letter scale multipliers, and unit suffixes
  const claimRe =
    /(?<![A-Za-z0-9_])([+-]?(?:\$|USDC|USD)[ \t]*|(?:\$|USDC|USD)[+-]?|[+-])?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?(?:[ \t]*(?:(thousand|million|billion|trillion)\b|([KMBT])(?![A-Za-z])))?(?:[ \t]*(?:(%)|(bps)\b|(x)(?![A-Za-z])|(hours|hrs|h)(?![A-Za-z])|(\/100)\b|(USDC|USD)\b))?/gi;

  const claims = [];

  for (const m of masked.matchAll(claimRe)) {
    const raw = m[0].trim();
    const prefix = (m[1] ?? '').trim();
    const intPart = m[2];
    const fracPart = m[3];
    const expPart = m[4];
    const wordScale = m[5] ? m[5].toLowerCase() : '';
    const letterScale = m[6] ? m[6].toUpperCase() : '';
    const pctSuffix = m[7] ?? '';
    const bpsSuffix = m[8] ?? '';
    const ratioSuffix = m[9] ?? '';
    const hourSuffix = m[10] ?? '';
    const scoreSuffix = m[11] ?? '';
    const usdSuffix = m[12] ?? '';

    const matchEnd = m.index + m[0].length;
    const citedKey = findFollowingCitation(text, matchEnd, citationByStart);

    // Determine sign & numeric magnitude
    const isNegative = prefix.includes('-');
    const numStr = `${intPart.replace(/,/g, '')}${fracPart !== undefined ? `.${fracPart}` : ''}${expPart !== undefined ? `e${expPart}` : ''}`;
    let parsed = Number(numStr);
    if (isNegative && Number.isFinite(parsed)) parsed = -parsed;

    const hasScaleSuffix = Boolean(wordScale || letterScale);
    if (wordScale && Number.isFinite(parsed)) {
      parsed *= WORD_SCALE_MULTIPLIERS[wordScale];
    } else if (letterScale === 'K' && Number.isFinite(parsed)) {
      parsed *= 1e3;
    } else if (letterScale === 'M' && Number.isFinite(parsed)) {
      parsed *= 1e6;
    } else if (letterScale === 'B' && Number.isFinite(parsed)) {
      parsed *= 1e9;
    } else if (letterScale === 'T' && Number.isFinite(parsed)) {
      parsed *= 1e12;
    }

    let tokenUnit = 'plain';
    if (prefix.includes('$') || /USD/i.test(prefix) || usdSuffix) tokenUnit = 'usd';
    else if (pctSuffix) tokenUnit = 'pct';
    else if (bpsSuffix) tokenUnit = 'bps';
    else if (ratioSuffix) tokenUnit = 'ratio';
    else if (hourSuffix) tokenUnit = 'hours';
    else if (scoreSuffix) tokenUnit = 'score';

    if (!Number.isFinite(parsed)) {
      claims.push({
        raw,
        parsed: null,
        unit: tokenUnit,
        citedKey,
        grounded: false,
        matchedMetric: null,
        expectedValue: null,
        expectedFormatted: null,
        reason: `Non-finite or overflowing numeric claim "${raw}"`,
      });
      continue;
    }

    // Ignore harmless bare unitless 0 or 1 unless explicitly cited with [metric_key], decimal, or scientific
    const isDecimal = fracPart !== undefined;
    const isScientific = expPart !== undefined;
    if (
      tokenUnit === 'plain' &&
      !hasScaleSuffix &&
      !isDecimal &&
      !isScientific &&
      !citedKey &&
      Math.abs(parsed) < 2
    ) {
      continue;
    }

    let grounded = false;
    let matchedMetric = null;
    let expectedValue = null;
    let expectedFormatted = null;
    let reason = 'No matching value in cryptographic provenance receipt';

    if (citedKey) {
      const target = Object.prototype.hasOwnProperty.call(provenance, citedKey)
        ? provenance[citedKey]
        : null;
      if (!target) {
        grounded = false;
        matchedMetric = null;
        reason = `Unknown cited metric [${citedKey}]`;
      } else {
        expectedValue = target.value;
        expectedFormatted = target.formatted;
        if (!unitCompatible(tokenUnit, target.unit)) {
          grounded = false;
          matchedMetric = citedKey;
          reason = `Unit mismatch for cited [${citedKey}]: claim "${raw}" has unit "${tokenUnit}" but metric expects "${target.unit}" (${target.formatted})`;
        } else if (valuesMatch(parsed, target, { hasScaleSuffix })) {
          grounded = true;
          matchedMetric = citedKey;
          reason = `Matched cited metric [${citedKey}]`;
        } else {
          grounded = false;
          matchedMetric = citedKey;
          reason = `Value ${raw} contradicts cited [${citedKey}] (expected ${target.formatted})`;
        }
      }
    } else {
      // Search compatible provenance entries first, then all entries if unitless
      const compatible = entries.filter((e) => unitCompatible(tokenUnit, e.unit));
      const matched = compatible.find((e) => valuesMatch(parsed, e, { hasScaleSuffix }));
      if (matched) {
        grounded = true;
        matchedMetric = matched.key;
        expectedValue = matched.value;
        expectedFormatted = matched.formatted;
        reason = `Matched provenance metric [${matched.key}]`;
      } else {
        // Find nearest compatible metric for helpful diagnostics
        if (compatible.length > 0) {
          let nearest = compatible[0];
          let minDist = Math.abs(parsed - Number(nearest.value));
          for (const candidate of compatible) {
            const dist = Math.abs(parsed - Number(candidate.value));
            if (dist < minDist) {
              minDist = dist;
              nearest = candidate;
            }
          }
          expectedValue = nearest.value;
          expectedFormatted = nearest.formatted;
          reason = `Ungrounded ${tokenUnit} claim "${raw}" (nearest receipt metric: ${nearest.key}=${nearest.formatted})`;
        }
      }
    }

    claims.push({
      raw,
      parsed: roundTo(parsed, 6),
      unit: tokenUnit,
      citedKey,
      grounded,
      matchedMetric,
      expectedValue,
      expectedFormatted,
      reason,
    });
  }

  const totalClaims = claims.length;
  const groundedCount = claims.filter((c) => c.grounded).length;
  const ungroundedClaims = claims.filter((c) => !c.grounded);
  const ungroundedCount = ungroundedClaims.length;
  const scorePct = totalClaims > 0 ? roundTo((groundedCount / totalClaims) * 100, 1) : 0;
  const passed = totalClaims > 0 && ungroundedCount === 0;

  return {
    passed,
    scorePct,
    totalClaims,
    groundedCount,
    ungroundedCount,
    claims,
    ungroundedClaims,
    checkedAt: new Date().toISOString(),
  };
}
