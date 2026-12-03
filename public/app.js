/**
 * x402 Alpha Guard — Mission Control Dashboard Client (Vanilla ES Module)
 * Zero external dependencies. Connects directly to Node 24 HTTP server in src/server.mjs.
 */

const MODE_META = Object.freeze({
  x402: { label: 'Live x402 USDC', dotClass: 'dot-cyan' },
  api_key: { label: 'CoinGecko Key + 402 Probe', dotClass: 'dot-emerald' },
  public_hybrid: { label: 'Public Hybrid', dotClass: 'dot-emerald' },
  fixture: { label: 'Offline Demo', dotClass: 'dot-amber' },
  auto: { label: 'Auto Mode', dotClass: 'dot-emerald' },
});

const state = {
  health: null,
  selectedMode: 'auto',
  activeDeskTab: 'spot',
  activePerpSubtab: 'arb',
  trendingPools: [],
  currentAudit: null,
  currentMemo: '',
  currentGrounding: null,
  selectedMetricKey: null,
  wireFeed: [],
  wireIdsSeen: new Set(),
  isAuditing: false,
  searchTimer: null,
  searchSeq: 0,
  rwaBoardData: null,
  perpScannerData: null,
  selectedRwaSymbol: null,
  selectedPerpSymbol: null,
};

const els = {
  budgetDisplay: document.getElementById('budgetDisplay'),
  activeModePill: document.getElementById('activeModePill'),
  modeStatusDot: document.getElementById('modeStatusDot'),
  activeModeLabel: document.getElementById('activeModeLabel'),
  heliusStatusDot: document.getElementById('heliusStatusDot'),
  heliusStatusLabel: document.getElementById('heliusStatusLabel'),
  alpenglowStatusDot: document.getElementById('alpenglowStatusDot'),
  alpenglowStatusLabel: document.getElementById('alpenglowStatusLabel'),
  modeSelect: document.getElementById('modeSelect'),
  headerMcpBtn: document.getElementById('headerMcpBtn'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),

  mcpPingBadge: document.getElementById('mcpPingBadge'),
  pingMcpBtn: document.getElementById('pingMcpBtn'),
  copyMcpConfigBtn: document.getElementById('copyMcpConfigBtn'),
  copyCurlBtn: document.getElementById('copyCurlBtn'),
  agentMcpUrl: document.getElementById('agentMcpUrl'),
  copyMcpUrlBtn: document.getElementById('copyMcpUrlBtn'),
  agentLlmsLink: document.getElementById('agentLlmsLink'),
  copyLlmsUrlBtn: document.getElementById('copyLlmsUrlBtn'),
  agentStdioCmd: document.getElementById('agentStdioCmd'),
  copyStdioBtn: document.getElementById('copyStdioBtn'),

  kpiSpend: document.getElementById('kpiSpend'),
  kpiSpendSub: document.getElementById('kpiSpendSub'),
  kpiAudits: document.getElementById('kpiAudits'),
  kpiAuditsSub: document.getElementById('kpiAuditsSub'),
  kpiBlocked: document.getElementById('kpiBlocked'),
  kpiBlockedSub: document.getElementById('kpiBlockedSub'),
  kpiLossPrevented: document.getElementById('kpiLossPrevented'),
  kpiRoiSub: document.getElementById('kpiRoiSub'),
  kpiGroundingCard: document.getElementById('kpiGroundingCard'),
  kpiGrounding: document.getElementById('kpiGrounding'),
  kpiGroundingSub: document.getElementById('kpiGroundingSub'),

  auditForm: document.getElementById('auditForm'),
  queryInput: document.getElementById('queryInput'),
  searchPoolsBtn: document.getElementById('searchPoolsBtn'),
  searchResultsBox: document.getElementById('searchResultsBox'),
  orderSizeInput: document.getElementById('orderSizeInput'),
  slippageInput: document.getElementById('slippageInput'),
  runAuditBtn: document.getElementById('runAuditBtn'),
  auditSpinner: document.getElementById('auditSpinner'),
  runAuditBtnLabel: document.getElementById('runAuditBtnLabel'),
  auditErrorBanner: document.getElementById('auditErrorBanner'),

  trendingSourceMeta: document.getElementById('trendingSourceMeta'),
  refreshTrendingBtn: document.getElementById('refreshTrendingBtn'),
  trendingTbody: document.getElementById('trendingTbody'),

  verdictHero: document.getElementById('verdictHero'),
  verdictBadge: document.getElementById('verdictBadge'),
  auditIdTag: document.getElementById('auditIdTag'),
  verdictTokenTitle: document.getElementById('verdictTokenTitle'),
  verdictTokenMeta: document.getElementById('verdictTokenMeta'),
  verdictRationale: document.getElementById('verdictRationale'),
  riskGaugeArc: document.getElementById('riskGaugeArc'),
  riskGaugeScore: document.getElementById('riskGaugeScore'),
  riskMeterSegments: document.getElementById('riskMeterSegments'),
  heroRequestedUsd: document.getElementById('heroRequestedUsd'),
  heroApprovedUsd: document.getElementById('heroApprovedUsd'),
  heroMaxSafeClip: document.getElementById('heroMaxSafeClip'),

  jupiterStatusBadge: document.getElementById('jupiterStatusBadge'),
  jupiterGuardBody: document.getElementById('jupiterGuardBody'),
  blinkPreviewCard: document.getElementById('blinkPreviewCard'),
  blinkSlippageTag: document.getElementById('blinkSlippageTag'),
  blinkTitle: document.getElementById('blinkTitle'),
  blinkDesc: document.getElementById('blinkDesc'),
  blinkUrl: document.getElementById('blinkUrl'),
  blinkCta: document.getElementById('blinkCta'),

  provenanceCountTag: document.getElementById('provenanceCountTag'),
  riskMatrixHeading: document.getElementById('riskMatrixHeading'),
  riskCardsGrid: document.getElementById('riskCardsGrid'),
  deskModeMeta: document.getElementById('deskModeMeta'),
  queryInputLabel: document.getElementById('queryInputLabel'),
  specimenBarSpot: document.getElementById('specimenBarSpot'),
  specimenBarRwa: document.getElementById('specimenBarRwa'),
  specimenBarPerps: document.getElementById('specimenBarPerps'),
  clearingDeskMain: document.getElementById('clearingDeskMain'),
  rwaDeskSection: document.getElementById('rwaDeskSection'),
  perpsDeskSection: document.getElementById('perpsDeskSection'),
  rwaDeskMeta: document.getElementById('rwaDeskMeta'),
  refreshRwaDeskBtn: document.getElementById('refreshRwaDeskBtn'),
  rwaStocksTbody: document.getElementById('rwaStocksTbody'),
  rwaInspectorTitle: document.getElementById('rwaInspectorTitle'),
  rwaInspectorSub: document.getElementById('rwaInspectorSub'),
  rwaStampSolanaBtn: document.getElementById('rwaStampSolanaBtn'),
  rwaInspectorBody: document.getElementById('rwaInspectorBody'),
  perpsDeskMeta: document.getElementById('perpsDeskMeta'),
  refreshPerpsDeskBtn: document.getElementById('refreshPerpsDeskBtn'),
  perpsTableHost: document.getElementById('perpsTableHost'),
  perpsInspectorTitle: document.getElementById('perpsInspectorTitle'),
  perpsInspectorSub: document.getElementById('perpsInspectorSub'),
  perpsStampSolanaBtn: document.getElementById('perpsStampSolanaBtn'),
  perpsInspectorBody: document.getElementById('perpsInspectorBody'),
  rwaPerpBand: document.getElementById('rwaPerpBand'),
  rwaPerpBadge: document.getElementById('rwaPerpBadge'),
  rwaPerpMeta: document.getElementById('rwaPerpMeta'),
  rwaPerpGrid: document.getElementById('rwaPerpGrid'),

  slippageLimitTag: document.getElementById('slippageLimitTag'),
  slippageSvg: document.getElementById('slippageSvg'),
  slippageLadderTable: document.getElementById('slippageLadderTable'),
  statOrderImpact: document.getElementById('statOrderImpact'),
  statMaxClip: document.getElementById('statMaxClip'),
  stat10kImpact: document.getElementById('stat10kImpact'),
  stat50kImpact: document.getElementById('stat50kImpact'),

  sealMetaLine: document.getElementById('sealMetaLine'),
  sealStatusBadge: document.getElementById('sealStatusBadge'),
  sealKeyId: document.getElementById('sealKeyId'),
  sealReceiptHash: document.getElementById('sealReceiptHash'),
  sealSigPreview: document.getElementById('sealSigPreview'),
  verifySealBtn: document.getElementById('verifySealBtn'),
  tamperSealBtn: document.getElementById('tamperSealBtn'),
  openEnvelopeBtn: document.getElementById('openEnvelopeBtn'),
  stampEnvelopeBtn: document.getElementById('stampEnvelopeBtn'),
  openAgentMcpBtn: document.getElementById('openAgentMcpBtn'),
  sealVerifyNote: document.getElementById('sealVerifyNote'),

  groundingGateBadge: document.getElementById('groundingGateBadge'),
  memoHighlightedView: document.getElementById('memoHighlightedView'),
  memoTextarea: document.getElementById('memoTextarea'),
  injectFakeBtn: document.getElementById('injectFakeBtn'),
  resetMemoBtn: document.getElementById('resetMemoBtn'),
  verifyMemoBtn: document.getElementById('verifyMemoBtn'),
  claimsSummaryBar: document.getElementById('claimsSummaryBar'),
  claimsList: document.getElementById('claimsList'),

  openDrawerBtn: document.getElementById('openDrawerBtn'),
  provenanceInlineBody: document.getElementById('provenanceInlineBody'),
  provenancePillCloud: document.getElementById('provenancePillCloud'),

  wireSummaryTag: document.getElementById('wireSummaryTag'),
  clearWireBtn: document.getElementById('clearWireBtn'),
  wireTerminal: document.getElementById('wireTerminal'),

  provenanceDrawerBackdrop: document.getElementById('provenanceDrawerBackdrop'),
  provenanceDrawer: document.getElementById('provenanceDrawer'),
  drawerTitle: document.getElementById('drawerTitle'),
  drawerContent: document.getElementById('drawerContent'),
  closeDrawerBtn: document.getElementById('closeDrawerBtn'),
};

/* ============================================================================
   FORMATTING & SAFETY HELPERS
   ============================================================================ */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function fmtUsd(value, compact = false) {
  const n = num(value, 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (compact) {
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  }
  if (abs >= 100) {
    return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
  }
  if (abs >= 1) {
    return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (abs >= 0.01) return `${sign}$${abs.toFixed(4)}`;
  if (abs === 0) return '$0.00';
  return `${sign}$${abs.toFixed(6)}`;
}

function fmtUsdc(value) {
  const n = num(value, 0);
  return `$${n.toFixed(3)}`;
}

function fmtPct(value, signed = false) {
  const n = num(value, 0);
  const prefix = signed && n > 0 ? '+' : '';
  return `${prefix}${n.toFixed(2)}%`;
}

function shortAddr(addr, head = 6, tail = 5) {
  const s = String(addr ?? '').trim();
  if (!s) return '—';
  if (s.length <= head + tail + 2) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

function shortTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toISOString().slice(11, 19) + 'Z';
}

function showAuditError(message) {
  if (!message) {
    els.auditErrorBanner.classList.add('hidden');
    els.auditErrorBanner.textContent = '';
    return;
  }
  els.auditErrorBanner.textContent = message;
  els.auditErrorBanner.classList.remove('hidden');
}

function setAuditingLoading(loading) {
  state.isAuditing = loading;
  els.runAuditBtn.disabled = loading;
  els.auditSpinner.classList.toggle('hidden', !loading);
  els.runAuditBtnLabel.textContent = loading ? 'STAMPING AUDIT…' : 'STAMP AUDIT · $0.015';
  document.querySelectorAll('.btn-specimen').forEach((btn) => {
    btn.disabled = loading;
  });
}

function getThemeColors() {
  const cs = getComputedStyle(document.documentElement);
  const pick = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    grid: pick('--svg-grid', '#e1dbd0'),
    axis: pick('--svg-axis', '#111111'),
    line: pick('--svg-line', '#0044cc'),
    areaTop: pick('--svg-area-top', 'rgba(0, 68, 204, 0.16)'),
    areaBot: pick('--svg-area-bot', 'rgba(0, 68, 204, 0.01)'),
    labelBg: pick('--svg-label-bg', '#fffdf8'),
    ink: pick('--ink', '#111111'),
    inkMuted: pick('--ink-muted', '#6e6a60'),
    forest: pick('--forest', '#006b3c'),
    vermilion: pick('--vermilion', '#e03100'),
    ochre: pick('--ochre', '#b85d00'),
    cobalt: pick('--cobalt', '#0044cc'),
  };
}

function applyTheme(theme) {
  const normalized = theme === 'carbon' ? 'carbon' : 'paper';
  document.documentElement.dataset.theme = normalized;
  try {
    localStorage.setItem('x402_alpha_guard_theme', normalized);
  } catch {
    // Ignore storage restriction
  }
  if (els.themeToggleBtn) {
    els.themeToggleBtn.querySelectorAll('.switch-opt').forEach((opt) => {
      opt.classList.toggle('active', opt.dataset.themeLabel === normalized);
    });
  }
  if (state.currentAudit?.receipt) {
    renderSlippageCurve(
      state.currentAudit.receipt,
      state.currentAudit.jupiterSlippageCurve || state.currentAudit.jupiterGuard?.liveSlippageCurve || null,
    );
  }
}

/* ============================================================================
   API CLIENT HELPERS
   ============================================================================ */

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`HTTP ${res.status}: Non-JSON response`);
  }
  if (!res.ok || data?.ok === false) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

/* ============================================================================
   RENDER: TOP BAR, BUDGET & KPI ROI STRIP
   ============================================================================ */

function renderModeBadge(effectiveMode, extraNote = '') {
  const meta = MODE_META[effectiveMode] || MODE_META.public_hybrid;
  els.modeStatusDot.className = `dot ${meta.dotClass}`;
  els.activeModeLabel.textContent = extraNote ? `${meta.label} (${extraNote})` : meta.label;
}

function renderBudget(budget) {
  if (!budget) return;
  const spent = num(budget.sessionSpentUsdc, 0);
  const cap = num(budget.maxSessionUsdc, 0.5);
  els.budgetDisplay.textContent = `$${spent.toFixed(3)} / $${cap.toFixed(3)}`;
}

function renderLedgerKpis(summary, groundingOverride = null) {
  if (!summary) return;
  const totalSpend = num(summary.totalUsdcSpent, 0);
  const totalCalls = num(summary.totalX402Calls, 0);
  const totalAudits = num(summary.totalAudits, 0);
  const vc = summary.verdictCounts || { ALLOW: 0, CAP_SIZE: 0, BLOCK: 0 };
  const blocked = num(summary.trapsBlocked ?? vc.BLOCK, 0);
  const lossPrevented = num(summary.totalEstimatedLossPreventedUsd, 0);
  const roi = num(summary.roiMultiple, 0);

  els.kpiSpend.textContent = fmtUsdc(totalSpend);
  els.kpiSpendSub.textContent = `${totalCalls} x402 call${totalCalls === 1 ? '' : 's'} · avg ${fmtUsdc(summary.avgCostPerAuditUsdc)}/audit`;

  els.kpiAudits.textContent = String(totalAudits);
  els.kpiAuditsSub.textContent = `${vc.ALLOW || 0} ALLOW · ${vc.CAP_SIZE || 0} CAP · ${vc.BLOCK || 0} BLOCK`;

  els.kpiBlocked.textContent = String(blocked);
  els.kpiBlockedSub.textContent = `${num(summary.cappedOrders ?? vc.CAP_SIZE, 0)} size-capped · ${fmtUsd(summary.totalCapitalAuditedUsd, true)} audited`;

  els.kpiLossPrevented.textContent = fmtUsd(lossPrevented);
  els.kpiRoiSub.textContent = roi > 0 ? `ROI multiple: ${Math.round(roi).toLocaleString('en-US')}x` : 'ROI multiple: —';

  const gScore = groundingOverride ? num(groundingOverride.scorePct, 100) : num(summary.avgGroundingScorePct, 100);
  const gPassed = groundingOverride ? Boolean(groundingOverride.passed) : gScore >= 100;
  els.kpiGrounding.textContent = `${gScore.toFixed(gScore % 1 === 0 ? 0 : 1)}%`;
  els.kpiGroundingCard.classList.toggle('kpi-grounding-fail', !gPassed);
  if (groundingOverride) {
    els.kpiGroundingSub.textContent = gPassed
      ? `${groundingOverride.groundedCount}/${groundingOverride.totalClaims} claims verified`
      : `${groundingOverride.ungroundedCount} hallucination${groundingOverride.ungroundedCount === 1 ? '' : 's'} caught`;
  } else {
    const runs = num(summary.groundingChecksRun, 0);
    els.kpiGroundingSub.textContent = runs > 0
      ? `${num(summary.groundingChecksPassed, 0)}/${runs} memos 100% grounded`
      : 'Zero ungrounded claims';
  }
}

/* ============================================================================
   RENDER: TRENDING SOLANA POOLS TABLE
   ============================================================================ */

function renderTrendingPools(payload) {
  const pools = Array.isArray(payload?.pools) ? payload.pools : [];
  state.trendingPools = pools;

  const modeLabel = MODE_META[payload?.mode]?.label || payload?.mode || 'CoinGecko';
  const fallbackNote = payload?.fallbackUsed ? ' (fixture)' : '';
  els.trendingSourceMeta.textContent = `${pools.length} pools · ${modeLabel}${fallbackNote} · ${shortTime(payload?.fetchedAt)}`;

  if (pools.length === 0) {
    els.trendingTbody.innerHTML = '<tr><td colspan="3" class="table-empty mono">No Solana pools returned.</td></tr>';
    return;
  }

  els.trendingTbody.innerHTML = pools
    .map((pool, idx) => {
      const ch24 = num(pool.priceChangeH24Pct, 0);
      const chClass = ch24 >= 0 ? 'chg-pos' : 'chg-neg';
      const band = String(pool.previewRiskBand || 'LOW').toUpperCase();
      const bandClass = band === 'HIGH' ? 'badge-block' : band === 'ELEVATED' ? 'badge-cap' : 'badge-allow';
      const bandShort = band === 'ELEVATED' ? 'ELEV' : band;
      const churn = num(pool.botChurnRatioH24, 0);

      const chCompact = `${ch24 > 0 ? '+' : ''}${Math.abs(ch24) >= 100 ? Math.round(ch24) : ch24.toFixed(1)}%`;

      return `
        <tr>
          <td>
            <div class="pool-pair-row">
              <span class="pool-pair" title="${escapeHtml(pool.name)}">${escapeHtml(pool.name)}</span>
              <span class="pool-chg mono ${chClass}">${escapeHtml(chCompact)}</span>
            </div>
            <span class="pool-sub mono">${escapeHtml(pool.dexId)} · ${escapeHtml(fmtUsd(pool.priceUsd))}</span>
          </td>
          <td class="tape-metrics mono">
            <div>${escapeHtml(fmtUsd(pool.reserveUsd, true))}</div>
            <div style="margin-top:2px;">
              <span class="muted-xs">${churn.toFixed(1)}x</span>
              <span class="badge ${bandClass}" style="padding:0 4px;font-size:8.5px;margin-left:2px;">${escapeHtml(bandShort)}</span>
            </div>
          </td>
          <td class="action-col">
            <button type="button" class="btn btn-mini mono trending-audit-btn" data-pool-index="${idx}">
              AUDIT
            </button>
          </td>
        </tr>
      `;
    })
    .join('');
}

/* ============================================================================
   RENDER: VERDICT HERO, 20-SEGMENT LED RISK METER & JUPITER GUARD
   ============================================================================ */

function renderVerdictHero(audit) {
  const receipt = audit.receipt;
  const verdict = String(receipt.verdict || 'BLOCK').toUpperCase();
  const score = Math.max(0, Math.min(100, Math.round(num(receipt.riskScore, 0))));

  els.verdictHero.classList.remove('verdict-allow', 'verdict-cap', 'verdict-block');
  if (verdict === 'ALLOW') els.verdictHero.classList.add('verdict-allow');
  else if (verdict === 'CAP_SIZE') els.verdictHero.classList.add('verdict-cap');
  else els.verdictHero.classList.add('verdict-block');

  els.verdictBadge.textContent = verdict;
  els.auditIdTag.textContent = `${receipt.auditId} · ${receipt.riskBand} RISK · ${shortTime(receipt.auditedAt)}`;

  const token = receipt.token || {};
  const pool = receipt.primaryPool || {};
  els.verdictTokenTitle.textContent = `${token.symbol || 'TOKEN'} — ${token.name || pool.name || 'Solana Token'}`;
  els.verdictTokenMeta.textContent = `Mint: ${shortAddr(token.address, 8, 6)} · Pool: ${pool.name || '—'} · DEX: ${pool.dexId || '—'} · Price: ${fmtUsd(token.priceUsd)}`;
  els.verdictRationale.textContent = Array.isArray(receipt.reasons) && receipt.reasons.length > 0
    ? receipt.reasons.join(' ')
    : 'Deterministic 10-check audit completed.';

  // 20-segment Braun/Teenage Engineering hardware LED bar
  const litCount = score <= 0 ? 0 : Math.min(20, Math.max(1, Math.round(score / 5)));
  if (els.riskMeterSegments) {
    const segs = els.riskMeterSegments.querySelectorAll('.led-seg');
    segs.forEach((seg, i) => {
      seg.classList.remove('lit-low', 'lit-mid', 'lit-high');
      if (i < litCount) {
        if (i < 7) seg.classList.add('lit-low');
        else if (i < 14) seg.classList.add('lit-mid');
        else seg.classList.add('lit-high');
      }
    });
  }

  // Keep sr-only SVG arc synced for structural continuity
  const arcLen = 220;
  const dashOffset = Math.max(0, Math.min(arcLen, arcLen * (1 - score / 100)));
  const scoreVar = score >= 70 ? 'var(--vermilion)' : score >= 35 ? 'var(--ochre)' : 'var(--forest)';
  if (els.riskGaugeArc) {
    els.riskGaugeArc.setAttribute('stroke-dashoffset', dashOffset.toFixed(1));
  }
  els.riskGaugeScore.textContent = String(score);
  els.riskGaugeScore.style.color = scoreVar;

  els.heroRequestedUsd.textContent = fmtUsd(receipt.orderSizeUsd);
  els.heroApprovedUsd.textContent = verdict === 'BLOCK' ? '$0 (BLOCKED)' : fmtUsd(receipt.approvedOrderUsd);
  els.heroApprovedUsd.style.color = verdict === 'BLOCK' ? 'var(--vermilion)' : verdict === 'CAP_SIZE' ? 'var(--ochre)' : 'var(--forest)';
  els.heroMaxSafeClip.textContent = fmtUsd(receipt.maxSafeClipUsd);

  renderJupiterGuard(audit.jupiterGuard, token.symbol || 'TOKEN');
}

function renderJupiterGuard(jg, symbol) {
  if (!jg) return;
  const allowed = Boolean(jg.allowed);

  els.jupiterStatusBadge.className = `badge mono ${
    !allowed ? 'badge-block' : jg.action === 'CAPPED_QUOTE' ? 'badge-cap' : 'badge-allow'
  }`;
  els.jupiterStatusBadge.textContent = jg.action || (allowed ? 'APPROVED' : 'BLOCKED');

  els.jupiterGuardBody.classList.toggle('jupiter-blocked', !allowed);

  if (!allowed) {
    els.jupiterGuardBody.innerHTML = `
      <div class="jupiter-blocked-box">
        <div class="mono" style="font-weight:700;letter-spacing:0.06em;margin-bottom:4px;">HARD REFUSAL · NO JUPITER ROUTE</div>
        <div style="font-size:11.5px;color:var(--ink);margin-bottom:8px;">${escapeHtml(jg.reason)}</div>
        <div class="jupiter-kv" style="border-color:var(--vermilion);">
          <span class="mono">BLOCKED ORDER</span>
          <span class="mono">${escapeHtml(fmtUsd(jg.blockedOrderUsd))}</span>
        </div>
        <div class="jupiter-kv" style="border-bottom:none;">
          <span class="mono">EST. LOSS PREVENTED</span>
          <span class="mono" style="color:var(--vermilion);font-weight:700;">${escapeHtml(fmtUsd(jg.estimatedLossPreventedUsd))}</span>
        </div>
      </div>
    `;
  } else {
    const q = jg.quote || {};
    const outTokens = q.estimatedOutTokens !== undefined
      ? `${num(q.estimatedOutTokens).toLocaleString('en-US', { maximumFractionDigits: 4 })} ${symbol}`
      : q.outAmount || '—';
    const routeLabel = Array.isArray(q.routeLabels) && q.routeLabels.length > 0
      ? q.routeLabels.join(' → ')
      : q.source || 'Jupiter Quote';

    els.jupiterGuardBody.innerHTML = `
      <div class="jupiter-kv">
        <span>Guarded Input</span>
        <span class="mono">${escapeHtml(fmtUsd(jg.approvedOrderUsd))} USDC</span>
      </div>
      <div class="jupiter-kv">
        <span>Est. Output</span>
        <span class="mono" style="color: var(--forest);">${escapeHtml(outTokens)}</span>
      </div>
      <div class="jupiter-kv">
        <span>Dynamic Slippage Guard</span>
        <span class="mono">${escapeHtml(String(jg.dynamicSlippageBps ?? q.slippageBps ?? '—'))} bps</span>
      </div>
      <div class="jupiter-kv">
        <span>Quote Price Impact</span>
        <span class="mono">${escapeHtml(fmtPct(q.priceImpactPct ?? 0))}</span>
      </div>
      <div class="jupiter-kv">
        <span>Route Source</span>
        <span class="mono" title="${escapeHtml(routeLabel)}">${escapeHtml(routeLabel.slice(0, 34))}</span>
      </div>
    `;
  }

  const blink = jg.blinkPreview;
  if (blink) {
    els.blinkPreviewCard.classList.remove('hidden');
    els.blinkSlippageTag.textContent = blink.guardrailBadge || '';
    els.blinkTitle.textContent = blink.title || 'Solana Blink Action';
    els.blinkDesc.textContent = blink.description || '';
    els.blinkUrl.textContent = blink.actionUrl || 'solana-action:blocked-by-zoll';
    els.blinkCta.textContent = blink.label || (blink.enabled ? 'Guarded Swap' : 'Blocked');
    if (blink.enabled) {
      els.blinkCta.style.background = 'var(--forest)';
      els.blinkCta.style.color = '#ffffff';
    } else {
      els.blinkCta.style.background = 'var(--vermilion)';
      els.blinkCta.style.color = '#ffffff';
    }
  } else {
    els.blinkPreviewCard.classList.add('hidden');
  }
}

/* ============================================================================
   RENDER: 10-CHECK RISK MATRIX (CLICKABLE PROVENANCE PILLS)
   ============================================================================ */

function renderRiskMatrix(receipt) {
  const checks = Array.isArray(receipt.checks) ? receipt.checks : [];
  const provenance = receipt.provenance || {};
  const provCount = Object.keys(provenance).length;
  els.provenanceCountTag.textContent = `${provCount} SHA-256 proved metrics`;
  if (els.riskMatrixHeading) {
    const sources = ['COINGECKO'];
    if (receipt.heliusForensics?.available) sources.push('HELIUS');
    if (receipt.alpenglowTelemetry?.available) sources.push('ALPENGLOW');
    if (receipt.roundTripHoneypot?.available) sources.push('JUPITER');
    els.riskMatrixHeading.textContent = `DETERMINISTIC SPECIFICATION MATRIX (${checks.length} CHECKS · ${sources.join(' + ')})`;
  }

  els.riskCardsGrid.innerHTML = checks
    .map((check) => {
      const status = String(check.status || 'PASS').toUpperCase();
      const statusClass = status === 'FAIL' ? 'status-fail' : status === 'WARN' ? 'status-warn' : 'status-pass';
      const badgeClass = status === 'FAIL' ? 'badge-block' : status === 'WARN' ? 'badge-cap' : 'badge-allow';
      const keys = Array.isArray(check.metricKeys) ? check.metricKeys : [];

      const pillsHtml = keys
        .map((key) => {
          const entry = provenance[key];
          if (!entry) return '';
          const shortLabel = entry.label
            .replace('Primary Pool ', '')
            .replace('Fully Diluted Valuation', 'FDV')
            .replace('Order Price Impact', 'Impact')
            .replace('24h Pool ', '24h ')
            .replace('Community Sus Reports', 'Sus Reports')
            .replace('Cross-Pool Price Spread', 'Pool Spread')
            .replace('Primary Pool Reserve Share', 'Primary Share')
            .replace('SPL Mint Authority', 'Mint Auth')
            .replace('SPL Freeze Authority', 'Freeze Auth')
            .replace('Token-2022 Perm. Delegate', 'Perm Delegate')
            .replace('SPL Transfer Fee', 'Transfer Fee')
            .replace('Largest Account Share', 'Top-1')
            .replace('Top-5 Accounts Share', 'Top-5')
            .replace('Top-10 Accounts Share', 'Top-10')
            .replace('Votor Finality Lag', 'Finality Lag')
            .replace('Est. Votor Finality', 'Votor ms')
            .replace('Non-Vote Mainnet TPS', 'TPS')
            .replace('Finalized Vault vs Index', 'Vault Drift')
            .replace('Buy->Sell Retention', 'Buy→Sell')
            .replace('Round-Trip Friction', 'RT Loss')
            .replace('Live Buy Impact ($1K)', 'Buy Imp')
            .replace('Live Sell Impact ($1K)', 'Sell Imp');
          const activeClass = state.selectedMetricKey === key ? 'active-proof' : '';
          return `
            <button
              type="button"
              class="metric-pill ${activeClass}"
              data-metric-key="${escapeHtml(key)}"
              title="Click to inspect cryptographic proof for ${escapeHtml(entry.label)}"
            >
              <span class="pill-label">${escapeHtml(shortLabel)}</span>
              <span class="pill-val">${escapeHtml(entry.formatted)}</span>
              <span class="pill-proof-icon" aria-hidden="true">&#8982;</span>
            </button>
          `;
        })
        .join('');

      return `
        <article class="risk-card ${statusClass}">
          <div class="risk-card-head">
            <div>
              <div class="risk-card-title">${escapeHtml(check.name)}</div>
              <div class="risk-card-pts mono">Score ${num(check.score)}/100 · Wt ${Math.round(num(check.weight) * 100)}%</div>
            </div>
            <span class="badge mono ${badgeClass}">${escapeHtml(status)}</span>
          </div>
          <p class="risk-card-desc">${escapeHtml(check.summary)}</p>
          <div class="risk-pills-row">${pillsHtml}</div>
        </article>
      `;
    })
    .join('');

  // Render full metric cloud in provenance panel
  const allEntries = Object.values(provenance);
  els.provenancePillCloud.innerHTML = allEntries
    .map((entry) => {
      const activeClass = state.selectedMetricKey === entry.key ? 'active-proof' : '';
      return `
        <button
          type="button"
          class="metric-pill ${activeClass}"
          data-metric-key="${escapeHtml(entry.key)}"
          title="Inspect proof for [${escapeHtml(entry.key)}]"
        >
          <span class="pill-label">[${escapeHtml(entry.key)}]</span>
          <span class="pill-val">${escapeHtml(entry.formatted)}</span>
        </button>
      `;
    })
    .join('');
}

/* ============================================================================
   RENDER: TUFTE-CLEAN TECHNICAL BLUEPRINT SVG + 5-COLUMN LADDER TABLE
   ============================================================================ */

function renderSlippageCurve(receipt, jupiterCurve = null) {
  const curve = Array.isArray(receipt.slippageCurve) ? receipt.slippageCurve : [];
  const jupPoints = Array.isArray(jupiterCurve?.points)
    ? jupiterCurve.points.filter((p) => p && p.available && Number.isFinite(Number(p.impactPct)))
    : [];
  const hasJupLive = jupPoints.length > 0;

  const limitPct = num(receipt.maxSlippageBps, 100) / 100;
  const orderPct = num(receipt.provenance?.order_slippage_pct?.value, 0);
  const maxClip = num(receipt.maxSafeClipUsd, 0);

  els.slippageLimitTag.textContent = `LIMIT: ${limitPct.toFixed(2)}% (${receipt.maxSlippageBps} bps)`;
  els.statOrderImpact.textContent = `${orderPct.toFixed(2)}%`;
  els.statOrderImpact.style.color = orderPct > limitPct ? 'var(--vermilion)' : 'var(--forest)';
  els.statMaxClip.textContent = fmtUsd(maxClip);

  const pt10k = curve.find((p) => p.orderUsd === 10000);
  const pt50k = curve.find((p) => p.orderUsd === 50000);
  const jup10k = jupPoints.find((p) => p.orderUsd === 10000);
  const jup50k = jupPoints.find((p) => p.orderUsd === 50000);

  els.stat10kImpact.textContent = pt10k
    ? `${num(pt10k.impactPct).toFixed(2)}%${jup10k ? ` / JUP ${num(jup10k.impactPct).toFixed(2)}%` : ''}`
    : '—';
  els.stat50kImpact.textContent = pt50k
    ? `${num(pt50k.impactPct).toFixed(2)}%${jup50k ? ` / JUP ${num(jup50k.impactPct).toFixed(2)}%` : ''}`
    : '—';

  // Render crisp 5-column tabular ladder right below the chart (zero chart sticker clutter!)
  if (els.slippageLadderTable) {
    if (curve.length === 0) {
      els.slippageLadderTable.innerHTML = '';
    } else {
      const cols = [
        { usd: 100, label: '$100' },
        { usd: 1000, label: '$1K' },
        { usd: 5000, label: '$5K' },
        { usd: 10000, label: '$10K' },
        { usd: 50000, label: '$50K' },
      ];
      const reqUsd = num(receipt.orderSizeUsd, 0);
      const headerCells = cols
        .map((col) => `<th class="${col.usd === reqUsd ? 'col-active' : ''}">${col.label}</th>`)
        .join('');
      const ammCells = cols
        .map((col) => {
          const pt = curve.find((p) => p.orderUsd === col.usd);
          if (!pt) return '<td>—</td>';
          const cls = `${pt.withinLimit ? 'cell-safe' : 'cell-over'} ${col.usd === reqUsd ? 'col-active' : ''}`;
          return `<td class="${cls}">${num(pt.impactPct).toFixed(2)}%</td>`;
        })
        .join('');
      const jupRow = hasJupLive
        ? `<tr class="row-jup"><td>JUPITER LIVE</td>${cols
            .map((col) => {
              const pt = jupPoints.find((p) => p.orderUsd === col.usd);
              if (!pt) return `<td class="muted-xs ${col.usd === reqUsd ? 'col-active' : ''}">no route</td>`;
              const cls = `${pt.withinLimit ? 'cell-safe' : 'cell-over'} ${col.usd === reqUsd ? 'col-active' : ''}`;
              const routeTip = Array.isArray(pt.routeLabels) && pt.routeLabels.length > 0 ? pt.routeLabels.join(' -> ') : 'Jupiter Live';
              return `<td class="${cls}" title="${escapeHtml(routeTip)}">${num(pt.impactPct).toFixed(2)}%</td>`;
            })
            .join('')}</tr>`
        : '';

      els.slippageLadderTable.innerHTML = `
        <table class="ladder-table">
          <thead><tr><th>MODEL / CLIP</th>${headerCells}</tr></thead>
          <tbody>
            <tr class="row-amm"><td>x&middot;y=k (CG)</td>${ammCells}</tr>
            ${jupRow}
          </tbody>
        </table>
      `;
    }
  }

  if (curve.length === 0) {
    els.slippageSvg.innerHTML = '';
    return;
  }

  const c = getThemeColors();
  const W = 540;
  const H = 215;
  const padL = 44;
  const padR = 54; // Clean right margin for Tufte direct endpoint labels!
  const padT = 30;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxCurvePct = Math.max(
    ...curve.map((p) => num(p.impactPct, 0)),
    ...jupPoints.map((p) => num(p.impactPct, 0)),
    orderPct,
  );
  // Clean rounded ceiling for crisp Y-axis ticks (0%, 25%, 50%, 75%, 100% of yMax)
  const rawMax = Math.max(limitPct * 1.8, Math.min(100, maxCurvePct * 1.15), 2);
  const yMax = rawMax <= 5 ? Math.ceil(rawMax) : rawMax <= 20 ? Math.ceil(rawMax / 2) * 2 : Math.ceil(rawMax / 10) * 10;

  const xMinLog = Math.log10(100);
  const xMaxLog = Math.log10(50000);
  const mapX = (usd) => {
    const clamped = Math.max(100, Math.min(50000, num(usd, 100)));
    const t = (Math.log10(clamped) - xMinLog) / (xMaxLog - xMinLog);
    return padL + t * plotW;
  };
  const mapY = (pct) => {
    const clamped = Math.max(0, Math.min(yMax, num(pct, 0)));
    return padT + plotH - (clamped / yMax) * plotH;
  };

  // Subtle green shaded SAFE ZONE band (0% .. limitPct) — zero noisy boxed stickers!
  const threshY = mapY(limitPct);
  const safeZoneH = Math.max(1, padT + plotH - threshY);
  const safeZoneHtml = `
    <rect x="${padL}" y="${threshY.toFixed(1)}" width="${plotW}" height="${safeZoneH.toFixed(1)}" fill="${c.forest}" opacity="0.09" />
    <line x1="${padL}" y1="${threshY.toFixed(1)}" x2="${W - padR}" y2="${threshY.toFixed(1)}" stroke="${c.forest}" stroke-width="1" stroke-dasharray="3 3" opacity="0.7" />
  `;

  // Horizontal hairline grid (3 interior lines + 0 + top)
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => yMax * f);
  const gridHtml = yTicks
    .map((val) => {
      const y = mapY(val);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="${c.grid}" stroke-width="1" />
        <text x="${padL - 7}" y="${(y + 3.2).toFixed(1)}" text-anchor="end" fill="${c.inkMuted}" font-family="'IBM Plex Mono', monospace" font-size="9">${val.toFixed(val >= 10 || val === 0 ? 0 : 1)}%</text>
      `;
    })
    .join('');

  // Vertical hairline X-axis ticks
  const xTicks = [
    { usd: 100, label: '$100' },
    { usd: 1000, label: '$1k' },
    { usd: 5000, label: '$5k' },
    { usd: 10000, label: '$10k' },
    { usd: 50000, label: '$50k' },
  ];
  const xGridHtml = xTicks
    .map((tk) => {
      const x = mapX(tk.usd);
      return `
        <line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${H - padB}" stroke="${c.grid}" stroke-width="1" opacity="0.65" />
        <text x="${x.toFixed(1)}" y="${H - padB + 14}" text-anchor="middle" fill="${c.inkMuted}" font-family="'IBM Plex Mono', monospace" font-size="9.5" font-weight="600">${tk.label}</text>
      `;
    })
    .join('');

  // Theoretical x*y=k curve
  const coords = curve.map((pt) => ({
    x: mapX(pt.orderUsd),
    y: mapY(pt.impactPct),
    ...pt,
  }));
  const polyPoints = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  const areaPoints = `${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} ${polyPoints} ${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)}`;

  // Clean small nodes on x*y=k (hover for exact bps; zero floating stickers inside plot!)
  const ammDotsHtml = coords
    .map(
      (pt) => `
      <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="2.8" fill="${c.line}" stroke="${c.labelBg}" stroke-width="1.2">
        <title>x·y=k $${pt.orderUsd.toLocaleString('en-US')}: ${pt.impactPct.toFixed(2)}% (${pt.impactBps} bps)</title>
      </circle>
    `,
    )
    .join('');

  // Subtle vertical hairline for requested order size (no overlapping badge)
  const orderX = mapX(receipt.orderSizeUsd);
  const orderY = mapY(orderPct);
  const orderColor = orderPct > limitPct ? c.vermilion : c.cobalt;
  const orderMarkerHtml = `
    <line x1="${orderX.toFixed(1)}" y1="${padT}" x2="${orderX.toFixed(1)}" y2="${H - padB}" stroke="${orderColor}" stroke-width="1" stroke-dasharray="2 3" opacity="0.65" />
    <circle cx="${orderX.toFixed(1)}" cy="${orderY.toFixed(1)}" r="4.2" fill="${orderColor}" stroke="${c.labelBg}" stroke-width="1.5">
      <title>Requested Order $${num(receipt.orderSizeUsd).toLocaleString('en-US')}: ${orderPct.toFixed(2)}% (x·y=k)</title>
    </circle>
  `;

  // Subtle Safe Clip tick at top of plot (cleanly outside curve area)
  let clipMarkerHtml = '';
  if (maxClip >= 100 && maxClip <= 50000) {
    const cx = mapX(maxClip);
    clipMarkerHtml = `
      <line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${H - padB}" stroke="${c.forest}" stroke-width="1" stroke-dasharray="2 2" opacity="0.55" />
      <polygon points="${cx.toFixed(1)},${padT} ${(cx - 3.5).toFixed(1)},${padT - 5} ${(cx + 3.5).toFixed(1)},${padT - 5}" fill="${c.forest}">
        <title>Max Safe Clip at ${limitPct.toFixed(2)}% limit: ${escapeHtml(fmtUsd(maxClip))}</title>
      </polygon>
    `;
  }

  // LIVE JUPITER MULTI-POOL ROUTE CURVE + clean right-margin endpoint labels (Tufte direct labeling)
  const ammEnd = coords[coords.length - 1];
  let ammEndY = ammEnd.y + 3;
  let jupOverlayHtml = '';
  let rightLabelsHtml = '';

  if (hasJupLive) {
    const jCoords = jupPoints.map((pt) => ({
      x: mapX(pt.orderUsd),
      y: mapY(pt.impactPct),
      ...pt,
    }));
    const jPoly = jCoords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    const jNodesHtml = jCoords
      .map((pt) => {
        const d = 3.5;
        const diamondPts = `${pt.x.toFixed(1)},${(pt.y - d).toFixed(1)} ${(pt.x + d).toFixed(1)},${pt.y.toFixed(1)} ${pt.x.toFixed(1)},${(pt.y + d).toFixed(1)} ${(pt.x - d).toFixed(1)},${pt.y.toFixed(1)}`;
        const routeStr = Array.isArray(pt.routeLabels) && pt.routeLabels.length > 0 ? pt.routeLabels.join(' -> ') : 'Jupiter Live';
        return `
          <polygon points="${diamondPts}" fill="${c.labelBg}" stroke="${c.forest}" stroke-width="1.6">
            <title>Jupiter Live $${pt.orderUsd.toLocaleString('en-US')}: ${pt.impactPct.toFixed(2)}% (${pt.impactBps} bps) via ${escapeHtml(routeStr)}</title>
          </polygon>
        `;
      })
      .join('');

    jupOverlayHtml = `
      <polyline points="${jPoly}" fill="none" stroke="${c.forest}" stroke-width="2" stroke-dasharray="5 3" />
      ${jNodesHtml}
    `;

    // Right-margin direct labels (de-conflict if endpoints are vertically within 12px)
    const jEnd = jCoords[jCoords.length - 1];
    let jEndY = jEnd.y + 3;
    if (Math.abs(jEndY - ammEndY) < 12) {
      if (jEnd.y <= ammEnd.y) {
        jEndY = Math.max(padT + 8, jEnd.y - 4);
        ammEndY = Math.min(H - padB - 2, ammEnd.y + 9);
      } else {
        ammEndY = Math.max(padT + 8, ammEnd.y - 4);
        jEndY = Math.min(H - padB - 2, jEnd.y + 9);
      }
    }
    rightLabelsHtml = `
      <text x="${W - padR + 6}" y="${ammEndY.toFixed(1)}" fill="${c.line}" font-family="'IBM Plex Mono', monospace" font-size="9" font-weight="700">${ammEnd.impactPct.toFixed(1)}%</text>
      <text x="${W - padR + 6}" y="${jEndY.toFixed(1)}" fill="${c.forest}" font-family="'IBM Plex Mono', monospace" font-size="9" font-weight="700">${jEnd.impactPct.toFixed(1)}%</text>
    `;
  } else {
    rightLabelsHtml = `
      <text x="${W - padR + 6}" y="${ammEndY.toFixed(1)}" fill="${c.line}" font-family="'IBM Plex Mono', monospace" font-size="9" font-weight="700">${ammEnd.impactPct.toFixed(1)}%</text>
    `;
  }

  // Single ultra-clean top legend bar (outside the grid!)
  const legendHtml = hasJupLive
    ? `
      <line x1="${padL}" y1="12" x2="${padL + 14}" y2="12" stroke="${c.line}" stroke-width="2" />
      <text x="${padL + 18}" y="15" fill="${c.ink}" font-family="'IBM Plex Mono', monospace" font-size="8.6" font-weight="600">x·y=k</text>
      <line x1="${padL + 60}" y1="12" x2="${padL + 74}" y2="12" stroke="${c.forest}" stroke-width="2" stroke-dasharray="4 2" />
      <text x="${padL + 78}" y="15" fill="${c.forest}" font-family="'IBM Plex Mono', monospace" font-size="8.6" font-weight="700">JUPITER LIVE (${jupPoints.length}/5 · ${num(jupiterCurve.latencyMs, 0)}ms)</text>
      <rect x="${W - padR - 118}" y="7" width="8" height="8" fill="${c.forest}" opacity="0.22" stroke="${c.forest}" stroke-width="0.7" />
      <text x="${W - padR - 106}" y="14.5" fill="${c.inkMuted}" font-family="'IBM Plex Mono', monospace" font-size="8.3">SAFE BAND &le;${limitPct.toFixed(1)}%</text>
    `
    : `
      <line x1="${padL}" y1="12" x2="${padL + 14}" y2="12" stroke="${c.line}" stroke-width="2" />
      <text x="${padL + 18}" y="15" fill="${c.ink}" font-family="'IBM Plex Mono', monospace" font-size="8.6" font-weight="600">x·y=k (COINGECKO)</text>
      <rect x="${W - padR - 118}" y="7" width="8" height="8" fill="${c.forest}" opacity="0.22" stroke="${c.forest}" stroke-width="0.7" />
      <text x="${W - padR - 106}" y="14.5" fill="${c.inkMuted}" font-family="'IBM Plex Mono', monospace" font-size="8.3">SAFE BAND &le;${limitPct.toFixed(1)}%</text>
    `;

  els.slippageSvg.innerHTML = `
    <defs>
      <linearGradient id="slipAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${c.line}" stop-opacity="0.11" />
        <stop offset="100%" stop-color="${c.line}" stop-opacity="0.0" />
      </linearGradient>
    </defs>
    ${legendHtml}
    ${safeZoneHtml}
    ${gridHtml}
    ${xGridHtml}
    <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="${c.axis}" stroke-width="1.2" />
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="${c.axis}" stroke-width="1.2" />
    <polygon points="${areaPoints}" fill="url(#slipAreaGrad)" />
    <polyline points="${polyPoints}" fill="none" stroke="${c.line}" stroke-width="2" />
    ${clipMarkerHtml}
    ${orderMarkerHtml}
    ${ammDotsHtml}
    ${jupOverlayHtml}
    ${rightLabelsHtml}
  `;
}

/* ============================================================================
   RENDER: GROUNDED MEMO & LIVE HALLUCINATION STRESS-TEST
   ============================================================================ */

function findTokenIndex(haystack, token) {
  let start = 0;
  const startsWord = /^[A-Za-z0-9]/.test(token);
  const endsWord = /[A-Za-z0-9]$/.test(token);

  while (start < haystack.length) {
    const idx = haystack.indexOf(token, start);
    if (idx === -1) return -1;

    const prev = idx > 0 ? haystack[idx - 1] : '';
    const next = idx + token.length < haystack.length ? haystack[idx + token.length] : '';
    const badBefore = startsWord && /[A-Za-z0-9_$.]/.test(prev);
    const badAfter = endsWord && /[A-Za-z0-9_.]/.test(next);

    // Avoid highlighting inside bracketed [metric_key] tags
    const lastOpen = haystack.lastIndexOf('[', idx);
    const lastClose = haystack.lastIndexOf(']', idx);
    const insideBracket = lastOpen !== -1 && lastOpen > lastClose;

    if (!badBefore && !badAfter && !insideBracket) {
      return idx;
    }
    start = idx + 1;
  }
  return -1;
}

function highlightMemoClaims(memoText, claims) {
  const safeText = escapeHtml(memoText);
  if (!Array.isArray(claims) || claims.length === 0) {
    return safeText;
  }

  let remaining = memoText;
  let output = '';

  for (const claim of claims) {
    const token = String(claim.raw || '');
    if (!token) continue;
    const idx = findTokenIndex(remaining, token);
    if (idx === -1) continue;

    output += escapeHtml(remaining.slice(0, idx));
    const cls = claim.grounded ? 'claim-hl-ok' : 'claim-hl-bad';
    const tip = claim.grounded
      ? `GROUNDED: ${claim.reason || claim.matchedMetric || 'Verified'}`
      : `HALLUCINATION CAUGHT: ${claim.reason || 'Not found in CoinGecko provenance'}`;
    output += `<span class="${cls}" title="${escapeHtml(tip)}">${escapeHtml(token)}</span>`;
    remaining = remaining.slice(idx + token.length);
  }
  output += escapeHtml(remaining);
  return output;
}

function renderGroundingResult(memoText, grounding) {
  state.currentGrounding = grounding;
  const passed = Boolean(grounding?.passed);
  const score = num(grounding?.scorePct, 0);
  const claims = Array.isArray(grounding?.claims) ? grounding.claims : [];

  els.groundingGateBadge.className = `badge mono ${passed ? 'badge-allow' : 'badge-block'}`;
  els.groundingGateBadge.textContent = passed
    ? `GROUNDED · ${score.toFixed(0)}% (${grounding.groundedCount}/${grounding.totalClaims})`
    : `FORGERY CAUGHT · ${grounding.ungroundedCount} FAKE`;

  els.memoHighlightedView.innerHTML = highlightMemoClaims(memoText, claims);

  els.claimsSummaryBar.innerHTML = `
    <span class="mono" style="color: ${passed ? 'var(--forest)' : 'var(--vermilion)'}; font-weight: 700;">
      ${passed ? 'PASS — 0 ungrounded numeric claims' : `FAIL — ${grounding.ungroundedCount} ungrounded claim(s) rejected`}
    </span>
    <span class="mono muted-xs" style="margin-left:8px;">${grounding.groundedCount}/${grounding.totalClaims} matched · ${score.toFixed(1)}%</span>
  `;

  // Put ungrounded claims first so judges immediately see the vermilion alerts
  const sortedClaims = [...claims].sort((a, b) => Number(a.grounded) - Number(b.grounded));
  els.claimsList.innerHTML = sortedClaims
    .map((c) => {
      const cls = c.grounded ? 'grounded' : 'ungrounded';
      const detail = c.grounded
        ? `[${c.matchedMetric || 'ok'}]`
        : c.expectedFormatted
          ? `FAKE (true: ${c.expectedFormatted})`
          : 'UNGROUNDED';
      return `
        <span class="claim-chip ${cls}" title="${escapeHtml(c.reason || '')}">
          <span>${escapeHtml(c.raw)}</span>
          <span style="opacity:0.85;margin-left:3px;">${escapeHtml(detail)}</span>
        </span>
      `;
    })
    .join('');

  if (state.currentAudit?.ledgerSummary) {
    renderLedgerKpis(state.currentAudit.ledgerSummary, grounding);
  }
}

/* ============================================================================
   RENDER: CLICK-TO-PROVE CRYPTOGRAPHIC PROVENANCE (INLINE + SLIDE-OVER DRAWER)
   ============================================================================ */

function buildProvenanceHtml(metricKey) {
  const receipt = state.currentAudit?.receipt;
  const entry = receipt?.provenance?.[metricKey];
  if (!entry) {
    return '<div class="empty-state mono">Metric provenance not found in current audit receipt.</div>';
  }

  const wireEntries = Array.isArray(receipt.wireEntries) ? receipt.wireEntries : [];
  const wire = wireEntries.find((w) => w.id === entry.wireId) || wireEntries[0] || null;
  const ch = wire?.challenge || null;
  const proof = wire?.paymentProof || null;

  const txSig = proof?.txSignature || proof?.transaction || '';

  const x402Block = ch
    ? `
      <div style="margin-top:10px;padding:9px 10px;border:1px solid var(--cobalt);background:var(--cobalt-soft);">
        <div class="mono" style="font-size:9.5px;font-weight:700;letter-spacing:0.08em;color:var(--cobalt);margin-bottom:6px;">
          x402 v${escapeHtml(ch.x402Version)} SOLANA PAYMENT CHALLENGE &amp; PROOF
        </div>
        <div class="jupiter-kv">
          <span>Network (CAIP-2)</span>
          <span class="mono">${escapeHtml(ch.network)}</span>
        </div>
        <div class="jupiter-kv">
          <span>Price</span>
          <span class="mono">${escapeHtml(ch.amountMicroUsdc)} micro-USDC ($${num(ch.amountUsdc).toFixed(3)})</span>
        </div>
        <div class="jupiter-kv">
          <span>USDC Mint</span>
          <span class="mono">${escapeHtml(shortAddr(ch.asset, 8, 6))}</span>
        </div>
        <div class="jupiter-kv">
          <span>CoinGecko payTo</span>
          <span class="mono">${escapeHtml(shortAddr(ch.payTo, 8, 6))}</span>
        </div>
        <div class="jupiter-kv">
          <span>Fee Payer</span>
          <span class="mono">${escapeHtml(shortAddr(ch.feePayer, 8, 6))}</span>
        </div>
        <div class="jupiter-kv" style="border-bottom:none;">
          <span>Fulfillment / Proof</span>
          <span class="mono" style="color: var(--cobalt);" title="${escapeHtml(txSig)}">${escapeHtml(txSig ? `tx ${shortAddr(txSig, 8, 6)}` : (wire?.fulfillmentSource || entry.paymentMode))}</span>
        </div>
      </div>
    `
    : wire?.sourceType === 'helius_rpc'
      ? `
      <div style="margin-top:10px;padding:9px 10px;border:1px solid var(--forest);background:var(--forest-soft);">
        <div class="mono" style="font-size:9.5px;font-weight:700;letter-spacing:0.08em;color:var(--forest);margin-bottom:6px;">
          HELIUS SOLANA MAINNET JSON-RPC 2.0 FORENSICS
        </div>
        <div class="jupiter-kv">
          <span>RPC Methods</span>
          <span class="mono">${escapeHtml((wire.rpcMethods || ['getAccountInfo', 'getTokenLargestAccounts', 'getTokenSupply']).join(', '))}</span>
        </div>
        <div class="jupiter-kv">
          <span>Endpoint</span>
          <span class="mono">${escapeHtml(wire.url || 'https://mainnet.helius-rpc.com/?api-key=<redacted>')}</span>
        </div>
        <div class="jupiter-kv" style="border-bottom:none;">
          <span>Fulfillment</span>
          <span class="mono" style="color: var(--forest);">${escapeHtml(wire.fulfillmentSource || 'helius_mainnet_rpc')} · ${num(wire.latencyMs, 0)}ms</span>
        </div>
      </div>
    `
      : '';

  return `
    <div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px;padding-bottom:8px;margin-bottom:8px;border-bottom:1.5px solid var(--rule-strong);">
      <div>
        <div style="font-weight:700;font-size:13px;">${escapeHtml(entry.label)}</div>
        <div class="mono muted-xs">[${escapeHtml(entry.key)}] · ${escapeHtml(entry.unit)}</div>
      </div>
      <div class="mono" style="font-size:17px;font-weight:700;color:var(--cobalt);">${escapeHtml(entry.formatted)}</div>
    </div>

    <div class="proof-kv-list mono">
      <div class="proof-kv">
        <span class="proof-k">CoinGecko x402 Endpoint</span>
        <span class="proof-v">${escapeHtml(entry.endpoint)}</span>
      </div>
      <div class="proof-kv">
        <span class="proof-k">JSON Pointer</span>
        <span class="proof-v">${escapeHtml(entry.jsonPointer)}</span>
      </div>
      <div class="proof-kv">
        <span class="proof-k">Raw Numeric Value</span>
        <span class="proof-v">${escapeHtml(String(entry.value))}</span>
      </div>
      <div class="proof-kv">
        <span class="proof-k">SHA-256 Raw Response Digest</span>
        <span class="proof-v hash">${escapeHtml(entry.rawSha256)}</span>
      </div>
      <div class="proof-kv">
        <span class="proof-k">Timestamp &amp; Wire ID</span>
        <span class="proof-v">${escapeHtml(entry.fetchedAt)} · ${escapeHtml(entry.wireId)}</span>
      </div>
    </div>

    ${x402Block}
  `;
}

function selectProvenanceMetric(metricKey, { openDrawer = true } = {}) {
  if (!state.currentAudit?.receipt?.provenance?.[metricKey]) return;
  state.selectedMetricKey = metricKey;

  const entry = state.currentAudit.receipt.provenance[metricKey];
  const html = buildProvenanceHtml(metricKey);

  els.provenanceInlineBody.innerHTML = html;
  els.drawerTitle.textContent = `${entry.label} [${entry.key}]`;
  els.drawerContent.innerHTML = html;
  els.openDrawerBtn.disabled = false;

  document.querySelectorAll('.metric-pill').forEach((btn) => {
    btn.classList.toggle('active-proof', btn.dataset.metricKey === metricKey);
  });

  if (openDrawer) {
    openProvenanceDrawer();
  }
}

function openProvenanceDrawer() {
  els.provenanceDrawerBackdrop.classList.remove('hidden');
  els.provenanceDrawer.classList.add('open');
  els.provenanceDrawer.setAttribute('aria-hidden', 'false');
}

function closeProvenanceDrawer() {
  els.provenanceDrawerBackdrop.classList.add('hidden');
  els.provenanceDrawer.classList.remove('open');
  els.provenanceDrawer.setAttribute('aria-hidden', 'true');
}

/* ============================================================================
   RENDER: LIVE x402 PROTOCOL WIRE INSPECTOR
   ============================================================================ */

function appendWireEntries(entries) {
  const list = Array.isArray(entries) ? entries : entries ? [entries] : [];
  let added = false;
  for (const entry of list) {
    if (!entry) continue;
    const id = entry.id || `${entry.x402Path}-${entry.fetchedAt}-${Math.random()}`;
    if (state.wireIdsSeen.has(id)) continue;
    state.wireIdsSeen.add(id);
    state.wireFeed.unshift(entry);
    added = true;
  }
  if (state.wireFeed.length > 40) {
    state.wireFeed.length = 40;
  }
  if (added) {
    renderWireFeed();
  }
}

function renderWireFeed() {
  const count = state.wireFeed.length;
  const x402Entries = state.wireFeed.filter((w) => w.sourceType !== 'helius_rpc');
  const heliusCount = count - x402Entries.length;
  const totalNominal = x402Entries.reduce(
    (sum, w) => sum + num(w.costUsdc > 0 ? w.costUsdc : w.simulatedX402CostUsdc, 0.005),
    0,
  );
  els.wireSummaryTag.textContent = `${x402Entries.length} x402 (${fmtUsdc(totalNominal)})${heliusCount > 0 ? ` · ${heliusCount} Helius RPC` : ''}`;

  if (count === 0) {
    els.wireTerminal.innerHTML = '<div class="wire-empty mono">Waiting for CoinGecko x402 / Helius RPC exchange…</div>';
    return;
  }

  els.wireTerminal.innerHTML = state.wireFeed
    .map((w) => {
      const shaShort = w.rawSha256 ? `${w.rawSha256.slice(0, 20)}…${w.rawSha256.slice(-8)}` : '—';

      if (w.sourceType === 'helius_rpc') {
        const methods = Array.isArray(w.rpcMethods)
          ? w.rpcMethods.join(' + ')
          : 'getAccountInfo + getTokenLargestAccounts';
        return `
          <div class="wire-entry">
            <div class="wire-line">
              <span class="wire-tag wire-tag-req">[RPC]</span>
              <span>HELIUS MAINNET · ${escapeHtml(w.x402Path || '/helius/rpc/mint-forensics')}</span>
              <span class="wire-dim" style="margin-left:auto;">${escapeHtml(shortTime(w.fetchedAt))}</span>
            </div>
            <div class="wire-line">
              <span class="wire-tag wire-tag-ok">[SOL]</span>
              <span>${escapeHtml(methods)}</span>
            </div>
            <div class="wire-line">
              <span class="wire-tag wire-tag-ok">[${escapeHtml(String(w.status || 200))}]</span>
              <span class="wire-dim" title="${escapeHtml(w.rawSha256 || '')}">SHA256:${escapeHtml(shaShort)} · ${num(w.latencyMs, 0)}ms · ${escapeHtml(w.fulfillmentSource || 'helius_mainnet_rpc')}</span>
            </div>
          </div>
        `;
      }

      const ch = w.challenge || {};
      const probedLabel = ch.probedLive ? 'LIVE 402 PROBE' : 'VERIFIED 402 SCHEMA';
      const microStr = ch.amountMicroUsdc || '5000';
      const usdcVal = num(ch.amountUsdc, 0.005).toFixed(3);
      const network = ch.network || 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
      const payTo = shortAddr(ch.payTo || '8XhngTRitTcUJMiaDJ6azw8GRSiFPpwhnmV3HYQLHUpL', 7, 5);
      const feePayer = shortAddr(ch.feePayer || 'D6ZhtNQ5nT9ZnTHUbqXZsTx5MH2rPFiBBggX4hY1WePM', 7, 5);
      const wireTxSig = w.paymentProof?.txSignature || w.paymentProof?.transaction || '';
      const fulfillDesc = wireTxSig
        ? `x402 Solana USDC Settled · tx ${shortAddr(wireTxSig, 8, 6)}`
        : w.paymentProof?.settled
          ? `x402 Solana USDC Settled · ${w.fulfillmentSource || 'coingecko_x402_solana_usdc'}`
          : `Fulfilled via ${w.fulfillmentSource || w.mode}`;

      return `
        <div class="wire-entry">
          <div class="wire-line">
            <span class="wire-tag wire-tag-req">[${escapeHtml(w.method || 'GET')}]</span>
            <span>/api/v3${escapeHtml(w.x402Path || '')}</span>
            <span class="wire-dim" style="margin-left:auto;">${escapeHtml(shortTime(w.fetchedAt))}</span>
          </div>
          <div class="wire-line">
            <span class="wire-tag wire-tag-402">[402]</span>
            <span>${escapeHtml(probedLabel)} · ${escapeHtml(microStr)} µUSDC ($${usdcVal}) · payTo ${escapeHtml(payTo)}</span>
          </div>
          <div class="wire-line">
            <span class="wire-tag wire-tag-req">[PAY]</span>
            <span class="wire-dim">${escapeHtml(fulfillDesc)} · CAIP-2 ${escapeHtml(shortAddr(network, 12, 5))} · feePayer ${escapeHtml(feePayer)}</span>
          </div>
          <div class="wire-line">
            <span class="wire-tag wire-tag-ok">[${escapeHtml(String(w.status || 200))}]</span>
            <span class="wire-dim" title="${escapeHtml(w.rawSha256 || '')}">SHA256:${escapeHtml(shaShort)} · ${num(w.latencyMs, 0)}ms · $${num(w.costUsdc, 0).toFixed(3)}</span>
          </div>
        </div>
      `;
    })
    .join('');
}

/* ============================================================================
   CORE WORKFLOWS: LOAD HEALTH, TRENDING, SEARCH, AUDIT, VERIFY MEMO
   ============================================================================ */

async function loadHealth() {
  try {
    const health = await apiJson('/api/health');
    state.health = health;
    const tierNote = health.hasCoinGeckoKey ? `CG ${health.coinGeckoTier}` : '';
    renderModeBadge(health.mode, tierNote);
    if (els.heliusStatusDot && els.heliusStatusLabel) {
      els.heliusStatusDot.className = `dot ${health.hasHeliusKey ? 'dot-emerald' : 'dot-amber'}`;
      els.heliusStatusLabel.textContent = health.hasHeliusKey ? 'HELIUS RPC LIVE' : 'HELIUS: SPECIMEN';
    }
    renderBudget(health.budget);
    renderLedgerKpis(health.ledgerSummary);
  } catch (err) {
    renderModeBadge('fixture', 'offline');
    showAuditError(`Health check failed: ${err.message}`);
  }
}

async function loadTrending() {
  els.refreshTrendingBtn.disabled = true;
  els.trendingSourceMeta.textContent = 'Refreshing live Solana trending pools…';
  try {
    const params = new URLSearchParams({ limit: '12' });
    if (state.selectedMode && state.selectedMode !== 'auto') {
      params.set('mode', state.selectedMode);
    }
    const data = await apiJson(`/api/trending?${params.toString()}`);
    renderTrendingPools(data);
    if (data.wireEntry) {
      appendWireEntries(data.wireEntry);
    }
  } catch (err) {
    els.trendingSourceMeta.textContent = `Error loading trending pools: ${err.message}`;
  } finally {
    els.refreshTrendingBtn.disabled = false;
  }
}

async function runPoolSearch({ silent = false } = {}) {
  const q = els.queryInput.value.trim();
  if (!q) {
    els.searchResultsBox.classList.add('hidden');
    return;
  }
  const reqSeq = ++state.searchSeq;
  if (!silent) els.searchPoolsBtn.disabled = true;

  try {
    // Mode-aware search: Spot/Memes -> Solana pools; RWA -> Tokenized Stocks; Perps -> ~465 Hyperliquid Perps
    if (state.activeDeskTab === 'rwa' || state.activeDeskTab === 'perps') {
      const scope = state.activeDeskTab === 'rwa' ? 'rwa' : 'perps';
      const params = new URLSearchParams({ q, scope, limit: '8' });
      const data = await apiJson(`/api/rwa-perp/search?${params.toString()}`);
      if (reqSeq !== state.searchSeq) return;
      const items = Array.isArray(data.results) ? data.results : [];
      if (items.length === 0) {
        els.searchResultsBox.innerHTML = `<div class="search-item muted-sm">No matching ${scope === 'rwa' ? 'RWA tokenized stocks' : 'Hyperliquid perps'} found for "${escapeHtml(q)}".</div>`;
      } else {
        els.searchResultsBox.innerHTML = items
          .map(
            (it) => `
            <div class="search-item" role="option" data-search-kind="${escapeHtml(it.kind)}" data-symbol="${escapeHtml(it.kind === 'rwa' ? it.symbol : it.market)}" data-underlying="${escapeHtml(it.underlying)}">
              <div>
                <div class="pool-pair">
                  ${escapeHtml(it.kind === 'rwa' ? `${it.underlying} (${it.symbol})` : it.market)}
                  <span class="intel-pill" style="margin-left:5px;">${escapeHtml(it.dex.toUpperCase())}</span>
                </div>
                <div class="pool-dex mono">${escapeHtml(it.name)}</div>
              </div>
              <div class="mono" style="text-align:right;font-size:11px;">
                <div>${escapeHtml(fmtUsd(it.priceUsd))}</div>
                <div class="muted-xs">
                  ${it.fundingAprPct != null ? `APR ${escapeHtml(fmtPct(it.fundingAprPct, true))} · ` : ''}OI ${escapeHtml(fmtUsd(it.openInterestUsd, true))}
                </div>
              </div>
            </div>
          `,
          )
          .join('');
      }
      els.searchResultsBox.classList.remove('hidden');
      return;
    }

    const params = new URLSearchParams({ q, limit: '8' });
    if (state.selectedMode && state.selectedMode !== 'auto') {
      params.set('mode', state.selectedMode);
    }
    const data = await apiJson(`/api/search?${params.toString()}`);
    if (reqSeq !== state.searchSeq) return;
    if (data.wireEntry) appendWireEntries(data.wireEntry);
    const pools = Array.isArray(data.pools) ? data.pools : [];
    if (pools.length === 0) {
      els.searchResultsBox.innerHTML = `<div class="search-item muted-sm">No matching Solana pools found for "${escapeHtml(q)}".</div>`;
    } else {
      els.searchResultsBox.innerHTML = pools
        .map(
          (p) => `
          <div class="search-item" role="option" data-search-kind="spot" data-mint="${escapeHtml(p.mintAddress || p.symbol)}" data-fixture="${escapeHtml(p.fixtureId || '')}">
            <div>
              <div class="pool-pair">${escapeHtml(p.name)}</div>
              <div class="pool-dex mono">${escapeHtml(p.dexId)} · ${escapeHtml(shortAddr(p.mintAddress, 6, 5))}</div>
            </div>
            <div class="mono" style="text-align:right;font-size:11px;">
              <div>${escapeHtml(fmtUsd(p.priceUsd))}</div>
              <div class="muted-xs">Liq ${escapeHtml(fmtUsd(p.reserveUsd, true))}</div>
            </div>
          </div>
        `,
        )
        .join('');
    }
    els.searchResultsBox.classList.remove('hidden');
  } catch (err) {
    if (!silent) showAuditError(`Search failed: ${err.message}`);
  } finally {
    if (!silent) els.searchPoolsBtn.disabled = false;
  }
}

function scheduleLiveSearch() {
  if (state.searchTimer) clearTimeout(state.searchTimer);
  const q = els.queryInput.value.trim();
  if (q.length < 2) {
    els.searchResultsBox.classList.add('hidden');
    return;
  }
  state.searchTimer = setTimeout(() => {
    runPoolSearch({ silent: true });
  }, 220);
}

function renderAlpenglowBadge(ag) {
  if (!els.alpenglowStatusDot || !els.alpenglowStatusLabel || !ag?.available) return;
  const dotCls =
    ag.votorMode === 'CONSENSUS_TURBULENCE'
      ? 'dot-crimson'
      : ag.votorMode === 'ALPENGLOW_STANDARD'
        ? 'dot-amber'
        : 'dot-emerald';
  els.alpenglowStatusDot.className = `dot ${dotCls}`;
  els.alpenglowStatusLabel.textContent = `VOTOR · ${ag.finalityLagSlots}-SLOT (~${ag.estimatedFinalityMs}ms)`;
}

async function loadAlpenglowTelemetry() {
  try {
    const ag = await apiJson('/api/alpenglow');
    if (ag?.available) renderAlpenglowBadge(ag);
  } catch {
    if (els.alpenglowStatusLabel) els.alpenglowStatusLabel.textContent = 'VOTOR: OFFLINE';
  }
}

function renderEd25519Seal(audit) {
  const att = audit?.receipt?.attestation || audit?.attestation || null;
  if (!els.sealStatusBadge) return;
  els.sealVerifyNote.classList.add('hidden');
  els.sealVerifyNote.classList.remove('seal-ok', 'seal-bad');
  els.sealVerifyNote.textContent = '';

  if (!att || !att.signatureB64) {
    els.sealStatusBadge.className = 'badge mono';
    els.sealStatusBadge.textContent = 'UNSIGNED';
    els.sealMetaLine.textContent = 'Legacy unsigned receipt (run a fresh audit to stamp Ed25519 seal).';
    els.sealKeyId.textContent = '—';
    els.sealReceiptHash.textContent = '—';
    els.sealSigPreview.textContent = '—';
    els.verifySealBtn.disabled = true;
    els.tamperSealBtn.disabled = true;
    if (els.openEnvelopeBtn) els.openEnvelopeBtn.disabled = true;
    if (els.stampEnvelopeBtn) els.stampEnvelopeBtn.disabled = true;
    els.openAgentMcpBtn.disabled = !audit?.receipt;
    return;
  }

  const slotInfo = att.finalizedSlot
    ? ` · slot #${Number(att.finalizedSlot).toLocaleString('en-US')} (TTL +${att.ttlSlots || 25} slots)`
    : '';
  els.sealStatusBadge.className = 'badge mono badge-protocol';
  els.sealStatusBadge.textContent = att.finalizedSlot ? 'SLOT-BOUND ED25519' : 'ED25519 SEALED';
  els.sealMetaLine.textContent = `${att.schema}${slotInfo} · signed ${shortTime(att.signedAt)}`;
  els.sealKeyId.textContent = att.keyId || '—';
  els.sealReceiptHash.textContent = shortAddr(att.receiptSha256, 12, 8);
  els.sealReceiptHash.title = att.receiptSha256 || '';
  els.sealSigPreview.textContent = shortAddr(att.signatureB64, 12, 8);
  els.sealSigPreview.title = att.signatureB64 || '';
  els.verifySealBtn.disabled = false;
  els.tamperSealBtn.disabled = false;
  if (els.openEnvelopeBtn) els.openEnvelopeBtn.disabled = false;
  if (els.stampEnvelopeBtn) els.stampEnvelopeBtn.disabled = false;
  els.openAgentMcpBtn.disabled = false;

  if (audit?.receipt?.alpenglowTelemetry?.available) {
    renderAlpenglowBadge(audit.receipt.alpenglowTelemetry);
  }
}

async function openExecutionEnvelopeDossier() {
  const audit = state.currentAudit;
  if (!audit?.auditId) return;

  els.drawerTitle.textContent = `Solana Ed25519 Tx Envelope · ${audit.receipt?.token?.symbol || audit.auditId}`;
  els.drawerContent.innerHTML = '<div class="empty-state mono">Building Solana Ed25519SigVerify precompile + Memo + Jupiter envelope…</div>';
  openProvenanceDrawer();

  try {
    const data = await apiJson(`/api/execution-envelope/${encodeURIComponent(audit.auditId)}`);
    const env = data.envelope || {};
    const fr = data.freshness || {};
    const tx = env.compiledTransaction || {};
    els.drawerContent.innerHTML = `
      <div style="margin-bottom:10px;padding:9px 10px;border:1.5px solid ${fr.fresh ? 'var(--forest)' : 'var(--vermilion)'};background:${fr.fresh ? 'var(--forest-soft)' : 'var(--vermilion-soft)'};">
        <div class="mono" style="font-size:9.5px;font-weight:700;letter-spacing:0.08em;color:${fr.fresh ? 'var(--forest)' : 'var(--vermilion)'};margin-bottom:4px;">
          ALPENGLOW SLOT-TTL PASSPORT FRESHNESS
        </div>
        <div class="mono" style="font-size:11px;">${escapeHtml(fr.reason || 'Checked')}</div>
      </div>

      <div style="margin-bottom:10px;padding:9px 10px;border:1.5px solid var(--ink);background:var(--surface-sub);">
        <div class="mono" style="font-size:9.5px;font-weight:700;letter-spacing:0.08em;color:var(--ink);margin-bottom:6px;">
          LIVE SOLANA MAINNET VALIDATOR PROOF (ZERO-SOL simulateTransaction)
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
          <button data-sim-action="valid" class="btn btn-primary btn-xs mono" type="button">▶ SIMULATE ON MAINNET (0 SOL)</button>
          <button data-sim-action="tamper" class="btn btn-secondary btn-xs mono" type="button" style="border-color:var(--vermilion);color:var(--vermilion);">⚡ TEST 1-BIT TAMPER ON MAINNET</button>
        </div>
        <div data-sim-output class="mono" style="font-size:10.5px;color:var(--ink-muted);">
          Dry-runs the compiled ${escapeHtml(String(tx.byteLength ?? '—'))}B Solana v0 tx (<code>Ed25519SigVerify</code> + <code>Memo</code>) against real Solana Mainnet validators via Helius RPC.
        </div>
      </div>

      <div class="proof-kv-list mono" style="margin-bottom:10px;">
        <div class="proof-kv"><span class="proof-k">Ed25519 Precompile Program</span><span class="proof-v">Ed25519SigVerify111111111111111111111111111</span></div>
        <div class="proof-kv"><span class="proof-k">Precompile Signature Verified</span><span class="proof-v" style="color:var(--forest);font-weight:700;">${env.precompileSignatureVerified ? 'TRUE (Ed25519 VALID)' : 'SIGNED'}</span></div>
        <div class="proof-kv"><span class="proof-k">Compiled Solana v0 Wire Size</span><span class="proof-v">${escapeHtml(String(tx.byteLength ?? '—'))} / ${escapeHtml(String(tx.mtuBytes ?? 1232))} B (${tx.fitsSolanaMtu ? 'FITS MTU' : 'CHECK MTU'})</span></div>
        <div class="proof-kv"><span class="proof-k">Finalized Slot -> Valid Until</span><span class="proof-v">#${escapeHtml(String(env.finalizedSlot ?? '—'))} → #${escapeHtml(String(env.validUntilSlot ?? '—'))}</span></div>
        <div class="proof-kv"><span class="proof-k">Finalized Blockhash</span><span class="proof-v hash">${escapeHtml(env.finalizedBlockhash || '—')}</span></div>
      </div>

      <div class="proof-k mono">ATOMIC SOLANA INSTRUCTION ENVELOPE (PRECOMPILE + MEMO + JUPITER)</div>
      <pre class="mcp-pre">${escapeHtml(JSON.stringify(env.instructions, null, 2))}</pre>
    `;

    const simValidBtn = els.drawerContent.querySelector('[data-sim-action="valid"]');
    const simTamperBtn = els.drawerContent.querySelector('[data-sim-action="tamper"]');
    const simOut = els.drawerContent.querySelector('[data-sim-output]');

    async function runMainnetSimulation(tamper) {
      if (!simOut) return;
      if (simValidBtn) simValidBtn.disabled = true;
      if (simTamperBtn) simTamperBtn.disabled = true;
      simOut.innerHTML = `<span style="color:var(--cobalt);font-weight:700;">Submitting ${tamper ? '1-bit TAMPERED ' : ''}Solana v0 tx to live mainnet validator via Helius simulateTransaction…</span>`;
      try {
        const simRes = await apiJson('/api/simulate-envelope', {
          method: 'POST',
          body: JSON.stringify({
            auditId: audit.auditId,
            tamperPrecompileSig: tamper,
          }),
        });
        const sim = simRes.simulation || {};
        const cTx = simRes.compiledTransaction || {};
        if (!sim.simulated) {
          simOut.innerHTML = `<div style="margin-top:6px;padding:7px 8px;border:1px solid var(--ochre);background:var(--ochre-soft);color:var(--ochre);">${escapeHtml(sim.reason || sim.error || 'Live simulation unavailable')}</div>`;
          return;
        }
        const ok = Boolean(sim.passed);
        const expectedTamperReject = tamper && !ok && sim.precompileRejected;
        const accent = ok || expectedTamperReject ? 'var(--forest)' : 'var(--vermilion)';
        const bg = ok || expectedTamperReject ? 'var(--forest-soft)' : 'var(--vermilion-soft)';
        const headline = ok
          ? `MAINNET VALIDATOR PASS · Ed25519SigVerify + Memo EXECUTED (${Number(sim.unitsConsumed || 0).toLocaleString('en-US')} CU · ${sim.latencyMs}ms)`
          : expectedTamperReject
            ? `MAINNET VALIDATOR REJECTED 1-BIT FORGERY · InstructionError[0] BEFORE MEMO RAN (${sim.latencyMs}ms)`
            : `MAINNET VALIDATOR ERROR · ${JSON.stringify(sim.err)}`;
        const logsText =
          Array.isArray(sim.logs) && sim.logs.length
            ? sim.logs.join('\n')
            : sim.err
              ? `Validator Err: ${JSON.stringify(sim.err)}\n(Execution halted at ix[0] Ed25519SigVerify before ix[1] Memo could invoke.)`
              : '(No runtime logs)';
        simOut.innerHTML = `
          <div style="margin-top:6px;padding:8px 9px;border:1.5px solid ${accent};background:${bg};">
            <div style="font-size:10px;font-weight:700;letter-spacing:0.06em;color:${accent};margin-bottom:5px;">${escapeHtml(headline)}</div>
            <div style="font-size:10px;color:var(--ink);margin-bottom:6px;">
              Slot <strong>#${escapeHtml(String(sim.slot ?? '—'))}</strong> ·
              Wire <strong>${escapeHtml(String(cTx.byteLength ?? '—'))}B</strong> ·
              Precompile <strong>${sim.ed25519PrecompilePassed ? 'VERIFIED' : 'REJECTED'}</strong> ·
              Memo <strong>${sim.memoProgramPassed ? 'ANCHORED' : 'HALTED'}</strong> ·
              RPC SHA-256 <code>${escapeHtml(String(sim.rawSha256 || '').slice(0, 14))}…</code>
            </div>
            <pre class="mcp-pre" style="margin:0;max-height:150px;">${escapeHtml(logsText)}</pre>
          </div>
        `;
      } catch (simErr) {
        simOut.innerHTML = `<div class="inline-alert-error mono" style="margin-top:6px;">Simulation failed: ${escapeHtml(simErr.message)}</div>`;
      } finally {
        if (simValidBtn) simValidBtn.disabled = false;
        if (simTamperBtn) simTamperBtn.disabled = false;
      }
    }

    simValidBtn?.addEventListener('click', () => runMainnetSimulation(false));
    simTamperBtn?.addEventListener('click', () => runMainnetSimulation(true));
  } catch (err) {
    els.drawerContent.innerHTML = `<div class="inline-alert-error mono">Failed to load execution envelope: ${escapeHtml(err.message)}</div>`;
  }
}

async function runReceiptSealVerification({ tamper = false } = {}) {
  const receipt = state.currentAudit?.receipt;
  if (!receipt) return;

  const targetReceipt = tamper
    ? {
        ...receipt,
        verdict: 'ALLOW',
        approvedOrderUsd: 999999,
      }
    : receipt;

  els.verifySealBtn.disabled = true;
  els.tamperSealBtn.disabled = true;
  try {
    const res = await apiJson('/api/verify-receipt', {
      method: 'POST',
      body: JSON.stringify({ receipt: targetReceipt }),
    });
    const ok = Boolean(res.valid);
    els.sealStatusBadge.className = `badge mono ${ok ? 'badge-allow' : 'badge-block'}`;
    els.sealStatusBadge.textContent = ok ? 'ED25519 VALID' : 'TAMPER REJECTED';
    els.sealVerifyNote.classList.remove('hidden', 'seal-ok', 'seal-bad');
    els.sealVerifyNote.classList.add(ok ? 'seal-ok' : 'seal-bad');
    els.sealVerifyNote.textContent = tamper
      ? `FORGERY BLOCKED (mutated verdict→ALLOW, approved→$999,999): ${res.reason}`
      : `VERIFIED (${res.algorithm} key ${res.keyId}): ${res.reason}`;
  } catch (err) {
    els.sealVerifyNote.classList.remove('hidden', 'seal-ok');
    els.sealVerifyNote.classList.add('seal-bad');
    els.sealVerifyNote.textContent = `Verification error: ${err.message}`;
  } finally {
    els.verifySealBtn.disabled = false;
    els.tamperSealBtn.disabled = false;
  }
}

async function openAgentMcpDossier() {
  const audit = state.currentAudit;
  const targetId = audit?.auditId || 'latest';

  els.drawerTitle.textContent = audit?.receipt?.token?.symbol
    ? `MCP Agent View · ${audit.receipt.token.symbol}`
    : 'MCP Agent View · Server Spec';
  els.drawerContent.innerHTML = '<div class="empty-state mono">Loading live MCP JSON-RPC agent payload…</div>';
  openProvenanceDrawer();

  try {
    const data = await apiJson(`/api/agent-payload/${encodeURIComponent(targetId)}`);
    const dir = data.agentResponse?.agentDirective || {};
    els.drawerContent.innerHTML = `
      <div style="margin-bottom:10px;padding:9px 10px;border:1.5px solid var(--cobalt);background:var(--cobalt-soft);">
        <div class="mono" style="font-size:9.5px;font-weight:700;letter-spacing:0.08em;color:var(--cobalt);margin-bottom:5px;">
          MACHINE-ACTIONABLE AGENT DIRECTIVE (MCP tools/call: audit_solana_token)
        </div>
        <div class="jupiter-kv"><span>Recommended Action</span><span class="mono" style="font-weight:700;">${escapeHtml(dir.recommendedAction || '—')}</span></div>
        <div class="jupiter-kv"><span>Can Execute Swap</span><span class="mono" style="color:${dir.canExecuteSwap ? 'var(--forest)' : 'var(--vermilion)'};">${dir.canExecuteSwap ? 'TRUE' : 'FALSE (ABORT)'}</span></div>
        <div class="jupiter-kv"><span>Approved Input</span><span class="mono">${escapeHtml(fmtUsd(dir.approvedOrderUsd))}</span></div>
        <div class="jupiter-kv"><span>Sources Verified</span><span class="mono">${escapeHtml((dir.sourcesVerified || []).join(' + '))}</span></div>
        <div class="jupiter-kv" style="border-bottom:none;"><span>Ed25519 Seal</span><span class="mono">${dir.ed25519Sealed ? `SEALED (key ${escapeHtml(dir.ed25519KeyId)})` : 'UNSIGNED'}</span></div>
      </div>

      <div class="proof-k mono">LIVE MCP AGENT RESPONSE PAYLOAD</div>
      <pre class="mcp-pre">${escapeHtml(JSON.stringify(data.agentResponse, null, 2))}</pre>

      <div class="proof-k mono">MARKDOWN CLEARING BRIEF (CONTENT[1] FOR LLM CONTEXT)</div>
      <pre class="mcp-pre">${escapeHtml(data.agentSummaryMarkdown || '')}</pre>

      <div class="proof-k mono">MCP SERVER CONFIG (12 TOOLS · 7 RESOURCES · 3 PROMPTS)</div>
      <pre class="mcp-pre">${escapeHtml(JSON.stringify(data.mcpConfigSnippet, null, 2))}</pre>
    `;
  } catch {
    els.drawerContent.innerHTML = `
      <div class="proof-k mono">MCP SERVER CONFIG (12 TOOLS · 7 RESOURCES · 3 PROMPTS)</div>
      <pre class="mcp-pre">${escapeHtml(JSON.stringify({ mcpServers: { zoll: { url: `${window.location.origin}/mcp`, command: 'node', args: ['src/mcpServer.mjs'] } } }, null, 2))}</pre>
      <div class="empty-state mono">Run any pool audit to inspect the live machine-actionable MCP JSON-RPC response payload here.</div>
    `;
  }
}

function renderRwaPerpBand(receipt) {
  if (!els.rwaPerpBand || !els.rwaPerpGrid) return;
  const rp = receipt?.rwaPerpOracle;
  if (!rp || !rp.matched) {
    els.rwaPerpBand.classList.add('hidden');
    return;
  }

  els.rwaPerpBand.classList.remove('hidden');
  const m = rp.metrics || {};
  const hl = rp.hyperliquid || null;
  const rwa = rp.rwa || null;
  const cgD = rp.coingeckoDerivatives || null;

  const absDepeg = m.absSpotVsOracleDiffPct ?? 0;
  const absFund = Math.abs(hl?.fundingAprPct ?? 0);
  const badgeClass =
    (rp.isRwaToken && absDepeg >= 10) || absDepeg >= 5 || absFund >= 150
      ? 'badge-block'
      : absDepeg >= 2 || absFund >= 50
        ? 'badge-cap'
        : 'badge-allow';
  const badgeText =
    badgeClass === 'badge-block'
      ? 'ORACLE ALERT'
      : badgeClass === 'badge-cap'
        ? 'FUNDING / BASIS WARN'
        : rp.isRwaToken
          ? 'RWA + HIP-3 SYNCED'
          : 'HL PERP SYNCED';

  if (els.rwaPerpBadge) {
    els.rwaPerpBadge.className = `badge mono ${badgeClass}`;
    els.rwaPerpBadge.textContent = badgeText;
  }
  if (els.rwaPerpMeta) {
    const venues = [
      rwa ? `CoinGecko RWA (${rwa.symbol})` : null,
      hl ? `Hyperliquid ${hl.isHip3Rwa ? 'HIP-3' : 'Perps'} (${hl.market})` : null,
      cgD ? 'CoinGecko Derivatives' : null,
    ]
      .filter(Boolean)
      .join(' · ');
    els.rwaPerpMeta.textContent = venues || 'Cross-venue RWA & Perp Oracle';
  }

  const depegStr =
    m.spotVsOracleDiffPct !== null && m.spotVsOracleDiffPct !== undefined
      ? fmtPct(m.spotVsOracleDiffPct, true)
      : '—';
  const depegColor = absDepeg >= 5 ? 'var(--vermilion)' : absDepeg >= 2 ? 'var(--ochre)' : 'var(--forest)';
  const hlFundColor = absFund >= 150 ? 'var(--vermilion)' : absFund >= 50 ? 'var(--ochre)' : 'var(--ink)';

  els.rwaPerpGrid.innerHTML = `
    <div class="rwa-cell">
      <span class="rwa-k">${rwa ? 'CG RWA REF PRICE' : 'ORACLE REF PRICE'}</span>
      <strong class="rwa-v">${m.referencePriceUsd != null ? escapeHtml(fmtUsd(m.referencePriceUsd)) : '—'}</strong>
      <span class="rwa-sub" style="color:${depegColor};font-weight:700;">Spot depeg ${escapeHtml(depegStr)}</span>
    </div>
    <div class="rwa-cell">
      <span class="rwa-k">HYPERLIQUID MARKET</span>
      <strong class="rwa-v">${hl ? escapeHtml(hl.market) : 'Not listed'}</strong>
      <span class="rwa-sub">${hl ? `Mark ${escapeHtml(fmtUsd(hl.markPx))} · Basis ${escapeHtml(fmtPct(hl.basisPct, true))}` : 'No HL perp'}</span>
    </div>
    <div class="rwa-cell">
      <span class="rwa-k">HL FUNDING (APR / 1H)</span>
      <strong class="rwa-v" style="color:${hlFundColor};">${hl ? escapeHtml(fmtPct(hl.fundingAprPct, true)) : '—'}</strong>
      <span class="rwa-sub">${hl ? `${escapeHtml(hl.funding1hPct >= 0 ? '+' : '')}${escapeHtml(String(hl.funding1hPct))}% / 1h` : '—'}</span>
    </div>
    <div class="rwa-cell">
      <span class="rwa-k">HYPERLIQUID OI / VOL</span>
      <strong class="rwa-v">${hl ? escapeHtml(fmtUsd(hl.openInterestUsd, true)) : '—'}</strong>
      <span class="rwa-sub">${hl ? `24h Vol ${escapeHtml(fmtUsd(hl.volume24hUsd, true))}` : '—'}</span>
    </div>
    <div class="rwa-cell">
      <span class="rwa-k">CG GLOBAL OI / APR</span>
      <strong class="rwa-v">${cgD ? escapeHtml(fmtUsd(cgD.openInterestUsd, true)) : '—'}</strong>
      <span class="rwa-sub">${cgD ? `Funding ${escapeHtml(fmtPct(cgD.fundingAprPct, true))} · 24h OI ${escapeHtml(fmtPct(cgD.oiChange24hPct, true))}` : '—'}</span>
    </div>
  `;
}

function formatVenueLabel(v) {
  const s = String(v || '');
  if (s === 'HlPerp') return 'Hyperliquid';
  if (s === 'BinPerp') return 'Binance';
  if (s === 'BybitPerp') return 'Bybit';
  if (s === 'CG_RWA_SPOT') return 'CG RWA Spot';
  if (s.startsWith('HL_')) return `HL ${s.slice(3)}`;
  return s;
}

function formatArbTypePill(type) {
  if (type === '3_VENUE_FUNDING_CARRY') return '<span class="intel-pill intel-pill-green">3-VEN CARRY</span>';
  if (type === 'RWA_SPOT_VS_HIP3_PERP') return '<span class="intel-pill">RWA × HIP-3</span>';
  if (type === 'HIP3_CROSS_DEX_PERP') return '<span class="intel-pill intel-pill-warn">HIP-3 ARB</span>';
  return `<span class="intel-pill">${escapeHtml(type || 'ARB')}</span>`;
}

async function loadDeepAssetIntoInspector(symbol, target) {
  const isRwa = target === 'rwa';
  const titleEl = isRwa ? els.rwaInspectorTitle : els.perpsInspectorTitle;
  const subEl = isRwa ? els.rwaInspectorSub : els.perpsInspectorSub;
  const bodyEl = isRwa ? els.rwaInspectorBody : els.perpsInspectorBody;
  const auditBtn = isRwa ? els.rwaStampSolanaBtn : els.perpsStampSolanaBtn;
  if (!bodyEl) return;

  const cleanSym = String(symbol || '').trim();
  if (!cleanSym) return;
  if (isRwa) state.selectedRwaSymbol = cleanSym;
  else state.selectedPerpSymbol = cleanSym;

  if (titleEl) titleEl.textContent = `${isRwa ? 'RWA DOSSIER' : 'PERP INSPECTOR'} · ${cleanSym.toUpperCase()}`;
  if (subEl) subEl.textContent = 'Querying live Hyperliquid L2 book, 7d funding history, 24h vol & arbitrage…';
  bodyEl.innerHTML = `<div class="empty-state mono">Computing live L2 CLOB slippage, 7d funding regime &amp; cross-venue arbitrage for <strong>${escapeHtml(cleanSym)}</strong>…</div>`;

  const clipUsd = Math.max(100, num(els.orderSizeInput?.value, 10000));
  try {
    const params = new URLSearchParams({
      symbol: cleanSym,
      orderSizeUsd: String(clipUsd),
    });
    const d = await apiJson(`/api/rwa-perp/deep?${params.toString()}`);
    const hl = d.hyperliquid || null;
    const rwa = d.rwa || null;
    const cgD = d.coingeckoDerivatives || null;
    const ob = d.orderbook || {};
    const fh = d.fundingHistory || {};
    const vol = d.volatility24h || {};
    const arb = d.arbitrage || {};
    const bestArb = arb.bestSpatialOpportunity;
    const cc = arb.cashAndCarry;
    const fa = arb.fundingArb;
    const venues = Array.isArray(d.rwaVenues) ? d.rwaVenues : [];

    const displaySym = hl?.market || d.underlyingSymbol || cleanSym;
    if (titleEl) titleEl.textContent = `${isRwa ? 'RWA DOSSIER' : 'PERP INSPECTOR'} · ${displaySym}`;
    if (subEl) {
      const tags = [
        rwa ? `CoinGecko RWA (${rwa.symbol})` : null,
        hl ? `Hyperliquid ${hl.isHip3Rwa ? `HIP-3 ${hl.dex.toUpperCase()}` : 'Main Perp'}` : null,
        cgD ? 'CG Derivatives' : null,
      ].filter(Boolean);
      subEl.textContent = tags.join(' · ') || 'Cross-venue dossier';
    }

    if (auditBtn) {
      const solQuery = rwa ? `${rwa.symbol}x` : d.underlyingSymbol || cleanSym.replace(/^[a-z]+:/i, '');
      auditBtn.dataset.auditTarget = solQuery;
      auditBtn.textContent = `AUDIT ${solQuery} ON SOLANA ↗`;
      auditBtn.classList.remove('hidden');
    }

    const refPrice = rwa?.referencePriceUsd || hl?.oraclePx || cgD?.currentPriceUsd || null;
    const slipRows = (ob.slippageLadder || [])
      .map(
        (r) => `
          <tr>
            <td><strong>${escapeHtml(fmtUsd(r.orderSizeUsd, true))}</strong></td>
            <td class="num">${escapeHtml(String(r.buyImpactBps))} bps${r.buyFullyFilled ? '' : ' <span style="color:var(--vermilion);">(part)</span>'}</td>
            <td class="num">${escapeHtml(String(r.sellImpactBps))} bps${r.sellFullyFilled ? '' : ' <span style="color:var(--vermilion);">(part)</span>'}</td>
          </tr>
        `,
      )
      .join('');

    const rwaVenueRows = venues
      .slice(0, 6)
      .map(
        (v) => `
          <tr>
            <td><strong>${escapeHtml(v.market)}</strong><div class="intel-asset-sub">${escapeHtml(v.pair)}</div></td>
            <td class="num">${escapeHtml(fmtUsd(v.lastPriceUsd))}</td>
            <td class="num">${escapeHtml(fmtUsd(v.volume24hUsd, true))}</td>
            <td class="num">${v.spreadPct != null ? `${escapeHtml(String(v.spreadPct))}%` : '—'}</td>
          </tr>
        `,
      )
      .join('');

    bodyEl.innerHTML = `
      <div class="deep-kpi-grid mono">
        <div class="deep-kpi">
          <span>${rwa ? 'CG RWA REF' : 'HL ORACLE'}</span>
          <strong>${refPrice != null ? escapeHtml(fmtUsd(refPrice)) : '—'}</strong>
          <small>${hl ? `Mark ${escapeHtml(fmtUsd(hl.markPx))} (${escapeHtml(fmtPct(hl.basisPct, true))})` : 'No HL perp'}</small>
        </div>
        <div class="deep-kpi">
          <span>HL FUNDING (APR)</span>
          <strong style="color:${Math.abs(hl?.fundingAprPct ?? 0) >= 50 ? 'var(--vermilion)' : 'var(--ink)'};">${hl ? escapeHtml(fmtPct(hl.fundingAprPct, true)) : '—'}</strong>
          <small>${fh.available ? `${escapeHtml(fh.regime)} · 7d ${escapeHtml(fmtPct(fh.avgPeriodAprPct, true))}` : 'No history'}</small>
        </div>
        <div class="deep-kpi">
          <span>HYPERLIQUID OI</span>
          <strong>${hl ? escapeHtml(fmtUsd(hl.openInterestUsd, true)) : '—'}</strong>
          <small>${hl ? `24h Vol ${escapeHtml(fmtUsd(hl.volume24hUsd, true))}` : '—'}</small>
        </div>
        <div class="deep-kpi">
          <span>L2 BOOK SPREAD</span>
          <strong>${ob.available ? `${escapeHtml(String(ob.spreadBps))} bps` : '—'}</strong>
          <small>${ob.available ? `${escapeHtml(ob.imbalanceSignal)} (${escapeHtml(String(ob.imbalance50bps))})` : 'No L2 book'}</small>
        </div>
        <div class="deep-kpi">
          <span>DEPTH ±50 BPS</span>
          <strong>${ob.available ? escapeHtml(fmtUsd((ob.depthUsd?.bid50bps || 0) + (ob.depthUsd?.ask50bps || 0), true)) : '—'}</strong>
          <small>${ob.available ? `B ${escapeHtml(fmtUsd(ob.depthUsd?.bid50bps, true))} · A ${escapeHtml(fmtUsd(ob.depthUsd?.ask50bps, true))}` : '—'}</small>
        </div>
        <div class="deep-kpi">
          <span>24H REALIZED VOL</span>
          <strong>${vol.available ? escapeHtml(fmtPct(vol.realizedVolAprPct)) : '—'}</strong>
          <small>${vol.available ? `Rng ${escapeHtml(fmtPct(vol.rangePct))} · VWAP ${escapeHtml(fmtUsd(vol.vwapPx))}` : cgD ? `CG OI ${escapeHtml(fmtUsd(cgD.openInterestUsd, true))}` : '—'}</small>
        </div>
      </div>

      ${bestArb ? `
        <div class="deep-card ${bestArb.actionable ? 'deep-card-ok' : ''} mono">
          <div class="deep-card-head">DEX / CEX / HYPERLIQUID SPATIAL ARB · ${escapeHtml(bestArb.verdict)}</div>
          <div style="font-size:11px;line-height:1.55;">
            Buy <strong>${escapeHtml(bestArb.buyVenue)}</strong> (${escapeHtml(fmtUsd(bestArb.buyPriceUsd))}) → Sell <strong>${escapeHtml(bestArb.sellVenue)}</strong> (${escapeHtml(fmtUsd(bestArb.sellPriceUsd))})<br/>
            Gross <strong>+${escapeHtml(String(bestArb.grossSpreadBps))} bps</strong> · Friction ${escapeHtml(String(bestArb.totalFrictionBps))} bps →
            <strong style="color:${bestArb.actionable ? 'var(--forest)' : 'var(--vermilion)'};">Net ${bestArb.netEdgeBps >= 0 ? '+' : ''}${escapeHtml(String(bestArb.netEdgeBps))} bps (${escapeHtml(fmtUsd(bestArb.estimatedNetProfitUsd))} on ${escapeHtml(fmtUsd(bestArb.orderSizeUsd, true))})</strong>
          </div>
        </div>
      ` : ''}

      ${fa ? `
        <div class="deep-card ${fa.actionable ? 'deep-card-ok' : ''} mono">
          <div class="deep-card-head">3-VENUE FUNDING CARRY ARB (HYPERLIQUID × BINANCE × BYBIT)</div>
          <div style="font-size:11px;line-height:1.55;">
            Long <strong>${escapeHtml(formatVenueLabel(fa.longVenue))}</strong> (${escapeHtml(fmtPct(fa.longAprPct, true))}) / Short <strong>${escapeHtml(formatVenueLabel(fa.shortVenue))}</strong> (${escapeHtml(fmtPct(fa.shortAprPct, true))})<br/>
            Spread <strong>${escapeHtml(fmtPct(fa.spreadAprPct, true))} APR</strong> · Breakeven <strong>${escapeHtml(String(fa.breakevenHours ?? '—'))}h</strong> · Est. 7d Net <strong>${escapeHtml(fmtUsd(fa.projected7dNetUsd))}</strong>
          </div>
        </div>
      ` : ''}

      ${cc ? `
        <div class="deep-card mono">
          <div class="deep-card-head">SPOT ↔ PERP CASH-AND-CARRY (${escapeHtml(cc.strategy)})</div>
          <div style="font-size:11px;line-height:1.55;">
            Entry basis <strong>${escapeHtml(String(cc.entryBasisBps))} bps</strong> · Funding <strong>${escapeHtml(fmtPct(cc.fundingAprPct, true))} APR</strong> · Friction ${escapeHtml(String(cc.roundTripFrictionBps))} bps · Breakeven <strong>${cc.breakevenHoldDays != null ? `${escapeHtml(String(cc.breakevenHoldDays))}d` : '—'}</strong> · Est. 30d Net <strong>${escapeHtml(fmtUsd(cc.projected30dNetUsd))}</strong>
          </div>
        </div>
      ` : ''}

      ${slipRows ? `
        <div class="deep-card">
          <div class="deep-card-head mono">HYPERLIQUID 20-LEVEL CLOB SLIPPAGE LADDER</div>
          <table class="intel-table mono" style="font-size:11px;">
            <thead><tr><th>CLIP SIZE</th><th class="num">BUY IMPACT</th><th class="num">SELL IMPACT</th></tr></thead>
            <tbody>${slipRows}</tbody>
          </table>
        </div>
      ` : ''}

      ${rwaVenueRows ? `
        <div class="deep-card">
          <div class="deep-card-head mono">COINGECKO MULTI-VENUE CEX / DEX RWA LIQUIDITY (${venues.length} VENUES)</div>
          <table class="intel-table mono" style="font-size:11px;">
            <thead><tr><th>VENUE / PAIR</th><th class="num">PRICE</th><th class="num">24H VOL</th><th class="num">SPREAD</th></tr></thead>
            <tbody>${rwaVenueRows}</tbody>
          </table>
        </div>
      ` : ''}
    `;
  } catch (err) {
    bodyEl.innerHTML = `<div class="inline-alert-error mono">Failed to load deep dossier for ${escapeHtml(cleanSym)}: ${escapeHtml(err.message)}</div>`;
  }
}

async function loadRwaDesk({ force = false } = {}) {
  if (!els.rwaStocksTbody) return;
  if (!state.rwaBoardData || force) {
    if (els.refreshRwaDeskBtn) els.refreshRwaDeskBtn.disabled = true;
    try {
      state.rwaBoardData = await apiJson('/api/rwa-perp?assetType=stock&limit=20');
    } catch (err) {
      els.rwaStocksTbody.innerHTML = `<tr><td colspan="7" class="table-empty">Failed to load RWA board: ${escapeHtml(err.message)}</td></tr>`;
      return;
    } finally {
      if (els.refreshRwaDeskBtn) els.refreshRwaDeskBtn.disabled = false;
    }
  }

  const board = state.rwaBoardData || {};
  const stocks = Array.isArray(board.rwaStocks) ? board.rwaStocks : [];
  const counts = board.counts || {};
  if (els.rwaDeskMeta) {
    els.rwaDeskMeta.textContent = `${counts.coingeckoRwas ?? stocks.length} CoinGecko RWAs · ${counts.hyperliquidHip3TotalPerps ?? '—'} Hyperliquid HIP-3 Perps (xyz/flx/vntl/hyna/km) · $0 x402 cost`;
  }

  if (stocks.length === 0) {
    els.rwaStocksTbody.innerHTML = '<tr><td colspan="7" class="table-empty">No tokenized stocks available.</td></tr>';
    return;
  }

  els.rwaStocksTbody.innerHTML = stocks
    .map((s) => {
      const hl = s.hyperliquid;
      const solSym = `${s.symbol}x`;
      const diff = s.rwaVsHlOracleDiffPct;
      const diffStr = diff != null ? fmtPct(diff, true) : '—';
      const diffColor = diff != null && Math.abs(diff) >= 1 ? 'var(--ochre)' : 'var(--forest)';
      return `
        <tr data-rwa-row="${escapeHtml(solSym)}">
          <td>
            <div class="intel-asset-cell">
              <span class="intel-asset-sym">${escapeHtml(s.symbol)} <span class="intel-pill">${escapeHtml(solSym)}</span></span>
              <span class="intel-asset-sub">${escapeHtml(s.name)}</span>
            </div>
          </td>
          <td class="num"><strong>${escapeHtml(fmtUsd(s.referencePriceUsd))}</strong></td>
          <td class="num">
            ${hl ? `<strong>${escapeHtml(fmtUsd(hl.oraclePx))}</strong><div class="intel-asset-sub">${escapeHtml(hl.market)}</div>` : '<span style="color:var(--ink-muted);">—</span>'}
          </td>
          <td class="num" style="color:${Math.abs(hl?.fundingAprPct ?? 0) >= 50 ? 'var(--vermilion)' : 'var(--ink)'};font-weight:700;">
            ${hl ? escapeHtml(fmtPct(hl.fundingAprPct, true)) : '—'}
          </td>
          <td class="num">${hl ? escapeHtml(fmtUsd(hl.openInterestUsd, true)) : escapeHtml(fmtUsd(s.marketCapUsd, true))}</td>
          <td class="num" style="color:${diffColor};font-weight:700;">${escapeHtml(diffStr)}</td>
          <td class="num">
            <div class="intel-actions">
              <button type="button" class="btn btn-mini mono" data-rwa-inspect="${escapeHtml(solSym)}">L2</button>
              <button type="button" class="btn btn-mini btn-cobalt mono" data-rwa-solana-audit="${escapeHtml(solSym)}">AUDIT</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  if (!state.selectedRwaSymbol && stocks[0]) {
    loadDeepAssetIntoInspector(`${stocks[0].symbol}x`, 'rwa');
  }
}

function renderPerpsSubtabTable() {
  if (!els.perpsTableHost) return;
  const scan = state.perpScannerData || {};
  const board = state.rwaBoardData || {};
  const tab = state.activePerpSubtab || 'arb';

  if (tab === 'arb') {
    const arbs = Array.isArray(scan.crossVenueArbOpportunities) ? scan.crossVenueArbOpportunities : [];
    const rows = arbs
      .map((a) => {
        const edgeText =
          a.netEdgeBps != null
            ? `${a.netEdgeBps >= 0 ? '+' : ''}${a.netEdgeBps} bps`
            : `${a.projected7dCarryBps >= 0 ? '+' : ''}${a.projected7dCarryBps} bps (7d)`;
        const subText =
          a.breakevenHours != null
            ? `${a.breakevenHours}h BE · ${fmtPct(a.spreadAprPct, true)}`
            : `${a.grossSpreadBps ?? '—'} gr · ${a.estimatedFrictionBps ?? '—'} fee`;
        return `
          <tr>
            <td>
              <div class="intel-asset-cell">
                <span class="intel-asset-sym">${escapeHtml(a.symbol)}</span>
                ${formatArbTypePill(a.type)}
              </div>
            </td>
            <td>
              <div class="intel-legs">
                <span><strong>L</strong> ${escapeHtml(formatVenueLabel(a.buyVenue))}</span>
                <span style="color:var(--ink-muted);"><strong>S</strong> ${escapeHtml(formatVenueLabel(a.sellVenue))}</span>
              </div>
            </td>
            <td class="num" style="color:${a.actionable ? 'var(--forest)' : 'var(--ink-muted)'};font-weight:700;">${escapeHtml(edgeText)}</td>
            <td class="num"><span style="font-size:10px;color:var(--ink-muted);">${escapeHtml(subText)}</span></td>
            <td class="num"><button type="button" class="btn btn-mini mono" data-perp-inspect="${escapeHtml(a.symbol)}">L2</button></td>
          </tr>
        `;
      })
      .join('');
    els.perpsTableHost.innerHTML = `
      <table class="intel-table mono">
        <thead><tr><th>ASSET</th><th>LEGS</th><th class="num">NET EDGE</th><th class="num">BE / GROSS</th><th class="num">L2</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="table-empty">No cross-venue arbitrage signals right now.</td></tr>'}</tbody>
      </table>
    `;
    return;
  }

  if (tab === 'funding3') {
    const list = Array.isArray(scan.topFundingArbSpreads) ? scan.topFundingArbSpreads : [];
    const rows = list
      .map(
        (f) => `
          <tr>
            <td>
              <div class="intel-asset-cell">
                <span class="intel-asset-sym">${escapeHtml(f.coin)}</span>
                <span class="intel-asset-sub">OI ${escapeHtml(fmtUsd(f.hlOiUsd, true))}</span>
              </div>
            </td>
            <td class="num">${f.hlAprPct != null ? escapeHtml(fmtPct(f.hlAprPct, true)) : '—'}</td>
            <td class="num">${f.binanceAprPct != null ? escapeHtml(fmtPct(f.binanceAprPct, true)) : '—'}</td>
            <td class="num">${f.bybitAprPct != null ? escapeHtml(fmtPct(f.bybitAprPct, true)) : '—'}</td>
            <td class="num" style="color:var(--forest);font-weight:700;">${escapeHtml(fmtPct(f.maxVenueSpreadAprPct, true))}</td>
            <td class="num"><button type="button" class="btn btn-mini mono" data-perp-inspect="${escapeHtml(f.coin)}">DEEP L2</button></td>
          </tr>
        `,
      )
      .join('');
    els.perpsTableHost.innerHTML = `
      <table class="intel-table mono">
        <thead><tr><th>COIN</th><th class="num">HYPERLIQUID</th><th class="num">BINANCE</th><th class="num">BYBIT</th><th class="num">MAX SPREAD</th><th class="num">INSPECT</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="table-empty">No 3-venue funding data available.</td></tr>'}</tbody>
      </table>
    `;
    return;
  }

  if (tab === 'squeezes') {
    const list = Array.isArray(scan.extremeFundingSqueezes) ? scan.extremeFundingSqueezes : [];
    const rows = list
      .map(
        (q) => `
          <tr>
            <td>
              <div class="intel-asset-cell">
                <span class="intel-asset-sym">${escapeHtml(q.market)}</span>
                <span class="intel-pill ${q.fundingAprPct < 0 ? 'intel-pill-red' : 'intel-pill-warn'}">${q.fundingAprPct < 0 ? 'SHORTS PAY' : 'LONGS PAY'}</span>
              </div>
            </td>
            <td class="num">${escapeHtml(fmtUsd(q.oraclePx))}</td>
            <td class="num" style="color:${Math.abs(q.fundingAprPct) >= 50 ? 'var(--vermilion)' : 'var(--ink)'};font-weight:700;">${escapeHtml(fmtPct(q.fundingAprPct, true))}</td>
            <td class="num">${escapeHtml(fmtPct(q.basisPct, true))}</td>
            <td class="num">${escapeHtml(fmtUsd(q.openInterestUsd, true))}</td>
            <td class="num"><button type="button" class="btn btn-mini mono" data-perp-inspect="${escapeHtml(q.market)}">DEEP L2</button></td>
          </tr>
        `,
      )
      .join('');
    els.perpsTableHost.innerHTML = `
      <table class="intel-table mono">
        <thead><tr><th>MARKET</th><th class="num">ORACLE</th><th class="num">FUNDING APR</th><th class="num">BASIS</th><th class="num">HL OI</th><th class="num">INSPECT</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="table-empty">No extreme funding squeezes detected.</td></tr>'}</tbody>
      </table>
    `;
    return;
  }

  if (tab === 'preipo') {
    const list = Array.isArray(scan.hip3PreIpoAndMacro) ? scan.hip3PreIpoAndMacro : [];
    const rows = list
      .map(
        (m) => `
          <tr>
            <td>
              <div class="intel-asset-cell">
                <span class="intel-asset-sym">${escapeHtml(m.market)}</span>
                <span class="intel-pill">HIP-3 ${escapeHtml(m.dex.toUpperCase())}</span>
              </div>
            </td>
            <td class="num">${escapeHtml(fmtUsd(m.oraclePx))}</td>
            <td class="num">${escapeHtml(fmtPct(m.basisPct, true))}</td>
            <td class="num">${escapeHtml(fmtPct(m.fundingAprPct, true))}</td>
            <td class="num">${escapeHtml(fmtUsd(m.openInterestUsd, true))}</td>
            <td class="num"><button type="button" class="btn btn-mini mono" data-perp-inspect="${escapeHtml(m.market)}">DEEP L2</button></td>
          </tr>
        `,
      )
      .join('');
    els.perpsTableHost.innerHTML = `
      <table class="intel-table mono">
        <thead><tr><th>PRE-IPO / MACRO</th><th class="num">ORACLE</th><th class="num">BASIS</th><th class="num">FUNDING APR</th><th class="num">HL OI</th><th class="num">INSPECT</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="table-empty">No HIP-3 pre-IPO/macro markets active.</td></tr>'}</tbody>
      </table>
    `;
    return;
  }

  // topoi
  const list = Array.isArray(board.topHyperliquidPerps) ? board.topHyperliquidPerps : [];
  const rows = list
    .map(
      (p) => `
        <tr>
          <td><strong>${escapeHtml(p.market)}</strong></td>
          <td class="num">${escapeHtml(fmtUsd(p.oraclePx))}</td>
          <td class="num">${escapeHtml(fmtPct(p.basisPct, true))}</td>
          <td class="num">${escapeHtml(fmtPct(p.fundingAprPct, true))}</td>
          <td class="num"><strong>${escapeHtml(fmtUsd(p.openInterestUsd, true))}</strong></td>
          <td class="num">${escapeHtml(fmtUsd(p.volume24hUsd, true))}</td>
          <td class="num"><button type="button" class="btn btn-mini mono" data-perp-inspect="${escapeHtml(p.market)}">DEEP L2</button></td>
        </tr>
      `,
    )
    .join('');
  els.perpsTableHost.innerHTML = `
    <table class="intel-table mono">
      <thead><tr><th>PERP</th><th class="num">ORACLE</th><th class="num">BASIS</th><th class="num">FUND APR</th><th class="num">HL OI</th><th class="num">24H VOL</th><th class="num">INSPECT</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="table-empty">No Hyperliquid perps loaded.</td></tr>'}</tbody>
    </table>
  `;
}

async function loadPerpsDesk({ force = false } = {}) {
  if (!els.perpsTableHost) return;
  if (!state.perpScannerData || !state.rwaBoardData || force) {
    if (els.refreshPerpsDeskBtn) els.refreshPerpsDeskBtn.disabled = true;
    try {
      const [scan, board] = await Promise.all([
        apiJson('/api/rwa-perp/scanner?limit=15'),
        apiJson('/api/rwa-perp?assetType=stock&limit=15'),
      ]);
      state.perpScannerData = scan;
      state.rwaBoardData = board;
    } catch (err) {
      els.perpsTableHost.innerHTML = `<div class="inline-alert-error mono">Failed to load Perps radar: ${escapeHtml(err.message)}</div>`;
      return;
    } finally {
      if (els.refreshPerpsDeskBtn) els.refreshPerpsDeskBtn.disabled = false;
    }
  }

  const c = state.perpScannerData?.counts || {};
  if (els.perpsDeskMeta) {
    els.perpsDeskMeta.textContent = `${c.hyperliquidMainPerps ?? '—'} HL Main · ${c.hyperliquidHip3Perps ?? '—'} HIP-3 (xyz/flx/vntl/hyna/km) · ${c.predictedFundingAssets ?? '—'} 3-Venue Funding · ${c.coingeckoDerivatives ?? '—'} CG Underlyings`;
  }
  renderPerpsSubtabTable();
  if (!state.selectedPerpSymbol) {
    loadDeepAssetIntoInspector('SOL', 'perps');
  }
}

function switchDeskTab(tab) {
  const next = tab === 'rwa' || tab === 'perps' ? tab : 'spot';
  const changed = state.activeDeskTab !== next;
  state.activeDeskTab = next;
  els.searchResultsBox.classList.add('hidden');
  showAuditError('');
  if (changed && els.queryInput) {
    els.queryInput.value = '';
  }

  document.querySelectorAll('[data-desk-tab]').forEach((btn) => {
    const active = btn.dataset.deskTab === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  if (els.clearingDeskMain) els.clearingDeskMain.classList.toggle('hidden', next !== 'spot');
  if (els.rwaDeskSection) els.rwaDeskSection.classList.toggle('hidden', next !== 'rwa');
  if (els.perpsDeskSection) els.perpsDeskSection.classList.toggle('hidden', next !== 'perps');

  if (els.specimenBarSpot) els.specimenBarSpot.classList.toggle('hidden', next !== 'spot');
  if (els.specimenBarRwa) els.specimenBarRwa.classList.toggle('hidden', next !== 'rwa');
  if (els.specimenBarPerps) els.specimenBarPerps.classList.toggle('hidden', next !== 'perps');

  if (next === 'spot') {
    if (els.queryInputLabel) els.queryInputLabel.textContent = 'INSTRUMENT / MINT';
    els.queryInput.placeholder = 'Type Solana mint, meme, or ticker (e.g. SOL, JUP, BONK, WIF)…';
    if (els.runAuditBtnLabel) els.runAuditBtnLabel.textContent = 'STAMP AUDIT · $0.015';
    if (els.deskModeMeta) els.deskModeMeta.textContent = '11-CHECK CLEARING · COINGECKO x402 + HELIUS + HYPERLIQUID';
  } else if (next === 'rwa') {
    if (els.queryInputLabel) els.queryInputLabel.textContent = 'RWA / TOKENIZED STOCK';
    els.queryInput.placeholder = 'Search tokenized stock or RWA (e.g. NVDA, NVDAx, TSLA, AAPL, CRCL, MSTR)…';
    if (els.runAuditBtnLabel) els.runAuditBtnLabel.textContent = 'INSPECT RWA · $0';
    if (els.deskModeMeta) els.deskModeMeta.textContent = 'COINGECKO /rwas × HYPERLIQUID HIP-3 EQUITIES + DEX/CEX ARB';
    loadRwaDesk();
  } else {
    if (els.queryInputLabel) els.queryInputLabel.textContent = 'PERP / HIP-3 MARKET';
    els.queryInput.placeholder = 'Search ~465+ Hyperliquid perps (e.g. SOL, BTC, HYPE, APE, vntl:OPENAI, km:US500)…';
    if (els.runAuditBtnLabel) els.runAuditBtnLabel.textContent = 'ANALYZE PERP · $0';
    if (els.deskModeMeta) els.deskModeMeta.textContent = 'HYPERLIQUID L2 CLOB · 3-VENUE FUNDING · CROSS-VENUE ARB';
    loadPerpsDesk();
  }
}

function hydrateAuditView(audit) {
  state.currentAudit = audit;
  state.currentMemo = audit.memo || '';

  renderVerdictHero(audit);
  renderRwaPerpBand(audit.receipt);
  renderRiskMatrix(audit.receipt);
  renderSlippageCurve(
    audit.receipt,
    audit.jupiterSlippageCurve || audit.jupiterGuard?.liveSlippageCurve || null,
  );
  renderEd25519Seal(audit);

  els.memoTextarea.value = state.currentMemo;
  els.injectFakeBtn.disabled = false;
  els.resetMemoBtn.disabled = false;
  els.verifyMemoBtn.disabled = false;
  renderGroundingResult(state.currentMemo, audit.grounding);

  if (audit.budget) renderBudget(audit.budget);
  if (audit.ledgerSummary) renderLedgerKpis(audit.ledgerSummary, audit.grounding);
  if (audit.wireEntries) appendWireEntries(audit.wireEntries);

  // Pre-select primary reserve metric in inline provenance panel without forcing drawer open
  const defaultKey = audit.receipt?.provenance?.reserve_usd
    ? 'reserve_usd'
    : Object.keys(audit.receipt?.provenance || {})[0];
  if (defaultKey) {
    selectProvenanceMetric(defaultKey, { openDrawer: false });
  }
}

async function executeAudit({ mintOrQuery = '', fixtureId = '' } = {}) {
  if (state.isAuditing) return;
  showAuditError('');

  const query = String(mintOrQuery || '').trim();
  const fixture = String(fixtureId || '').trim();
  if (!query && !fixture) {
    showAuditError('Enter a Solana token mint/symbol or click one of the 3 quick fixtures.');
    return;
  }

  const orderSizeUsd = Math.max(50, num(els.orderSizeInput.value, 10000));
  const maxSlipPct = Math.max(0.1, Math.min(50, num(els.slippageInput.value, 1.5)));
  const maxSlippageBps = Math.round(maxSlipPct * 100);

  const body = {
    orderSizeUsd,
    maxSlippageBps,
  };
  if (fixture) {
    body.fixtureId = fixture;
  } else {
    body.mintOrQuery = query;
  }
  if (state.selectedMode && state.selectedMode !== 'auto') {
    body.mode = state.selectedMode;
  }

  setAuditingLoading(true);
  try {
    const result = await apiJson('/api/audit', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    hydrateAuditView(result);
    renderModeBadge(result.mode, fixture ? 'fixture' : '');
  } catch (err) {
    showAuditError(`Audit failed: ${err.message}`);
  } finally {
    setAuditingLoading(false);
  }
}

async function runMemoVerification(memoText) {
  if (!state.currentAudit) return;
  const text = String(memoText ?? '').trim();
  if (!text) return;

  els.verifyMemoBtn.disabled = true;
  try {
    const res = await apiJson('/api/verify-memo', {
      method: 'POST',
      body: JSON.stringify({
        auditId: state.currentAudit.auditId,
        receipt: state.currentAudit.receipt,
        memoText: text,
      }),
    });
    renderGroundingResult(text, res.grounding || res);
  } catch (err) {
    showAuditError(`Grounding verification failed: ${err.message}`);
  } finally {
    els.verifyMemoBtn.disabled = false;
  }
}

function injectHallucinatedNumber() {
  if (!state.currentAudit) return;
  let text = els.memoTextarea.value || state.currentMemo;
  if (!text) return;

  // Replace the primary pool reserve or first dollar figure with an obviously fabricated value
  const reserveFormatted = state.currentAudit.receipt?.provenance?.reserve_usd?.formatted;
  if (reserveFormatted && text.includes(reserveFormatted)) {
    text = text.replace(reserveFormatted, '$99,420,000');
  } else if (/\$[\d,]+(?:\.\d+)?/.test(text)) {
    text = text.replace(/\$[\d,]+(?:\.\d+)?/, '$88,888,888');
  } else {
    text += '\n\nUnverified claim: Deep liquidity of $99,420,000 guarantees 0.01% slippage.';
  }

  els.memoTextarea.value = text;
  runMemoVerification(text);
}

/* ============================================================================
   EVENT BINDINGS & BOOTSTRAP
   ============================================================================ */

function syncChipActive(selector, attr, targetVal) {
  document.querySelectorAll(selector).forEach((chip) => {
    chip.classList.toggle('active', num(chip.dataset[attr]) === num(targetVal));
  });
}

async function copyTextWithFeedback(text, btn) {
  const original = btn ? btn.textContent : '';
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    if (btn) {
      btn.textContent = 'COPIED ✓';
      setTimeout(() => {
        btn.textContent = original;
      }, 1400);
    }
  } catch {
    if (btn) {
      btn.textContent = 'COPY FAILED';
      setTimeout(() => {
        btn.textContent = original;
      }, 1400);
    }
  }
}

function hydrateAgentConnectUrls() {
  const origin = window.location.origin || 'http://127.0.0.1:4020';
  const mcpUrl = `${origin}/mcp`;
  const llmsUrl = `${origin}/llms.txt`;
  if (els.agentMcpUrl) els.agentMcpUrl.textContent = mcpUrl;
  if (els.agentLlmsLink) {
    els.agentLlmsLink.textContent = llmsUrl;
    els.agentLlmsLink.href = llmsUrl;
  }
  if (els.agentStdioCmd) {
    els.agentStdioCmd.textContent = 'node src/mcpServer.mjs · POST /api/audit';
  }
}

async function pingLiveMcpEndpoint() {
  if (!els.pingMcpBtn || !els.mcpPingBadge) return;
  els.pingMcpBtn.disabled = true;
  els.mcpPingBadge.className = 'badge mono badge-protocol';
  els.mcpPingBadge.textContent = 'PINGING /mcp…';
  try {
    const [toolsRes, resRes, promptsRes] = await Promise.all([
      apiJson('/mcp', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }),
      apiJson('/mcp', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} }),
      }),
      apiJson('/mcp', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'prompts/list', params: {} }),
      }),
    ]);
    const toolCount = toolsRes?.result?.tools?.length ?? 0;
    const resCount = resRes?.result?.resources?.length ?? 0;
    const promptCount = promptsRes?.result?.prompts?.length ?? 0;
    els.mcpPingBadge.className = 'badge mono badge-allow';
    els.mcpPingBadge.textContent = `MCP LIVE · ${toolCount} TOOLS · ${resCount} RESOURCES · ${promptCount} PROMPTS`;
  } catch (err) {
    els.mcpPingBadge.className = 'badge mono badge-block';
    els.mcpPingBadge.textContent = `MCP ERROR: ${err.message}`;
  } finally {
    els.pingMcpBtn.disabled = false;
  }
}

function bindEvents() {
  els.modeSelect.addEventListener('change', () => {
    state.selectedMode = els.modeSelect.value;
    renderModeBadge(state.selectedMode);
    loadTrending();
  });

  if (els.themeToggleBtn) {
    els.themeToggleBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'carbon' ? 'paper' : 'carbon';
      applyTheme(next);
    });
  }

  // Order size chips
  document.querySelectorAll('.size-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const val = chip.dataset.size;
      els.orderSizeInput.value = val;
      syncChipActive('.size-chip', 'size', val);
    });
  });

  els.orderSizeInput.addEventListener('input', () => {
    syncChipActive('.size-chip', 'size', els.orderSizeInput.value);
  });

  // Slippage chips
  document.querySelectorAll('.slip-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const val = chip.dataset.slip;
      els.slippageInput.value = val;
      syncChipActive('.slip-chip', 'slip', val);
    });
  });

  els.slippageInput.addEventListener('input', () => {
    syncChipActive('.slip-chip', 'slip', els.slippageInput.value);
  });

  // 3-Tab Swiss Desk Switcher (Solana Spot/Memes · RWA Stocks · Perps & Arb)
  document.querySelectorAll('[data-desk-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchDeskTab(btn.dataset.deskTab);
    });
  });

  // Primary mode-aware form submit (Enter or CTA button generates for active tab!)
  els.auditForm.addEventListener('submit', (e) => {
    e.preventDefault();
    els.searchResultsBox.classList.add('hidden');
    const q = els.queryInput.value.trim();
    if (!q) {
      showAuditError(
        state.activeDeskTab === 'rwa'
          ? 'Type a tokenized stock or RWA ticker (e.g. NVDA, NVDAx, TSLA, AAPL).'
          : state.activeDeskTab === 'perps'
            ? 'Type a Hyperliquid perp ticker (e.g. SOL, BTC, HYPE, APE, vntl:OPENAI).'
            : 'Enter a Solana mint/ticker or click one of the 3 calibration specimens.',
      );
      return;
    }
    if (state.activeDeskTab === 'rwa') {
      loadDeepAssetIntoInspector(q, 'rwa');
    } else if (state.activeDeskTab === 'perps') {
      loadDeepAssetIntoInspector(q, 'perps');
    } else {
      executeAudit({ mintOrQuery: q });
    }
  });

  // Live typing autocomplete in the search bar + explicit FIND button
  els.queryInput.addEventListener('input', () => scheduleLiveSearch());
  els.queryInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') els.searchResultsBox.classList.add('hidden');
  });
  els.searchPoolsBtn.addEventListener('click', () => runPoolSearch());

  els.searchResultsBox.addEventListener('click', (e) => {
    const item = e.target.closest('.search-item');
    if (!item) return;
    const kind = item.dataset.searchKind || 'spot';
    els.searchResultsBox.classList.add('hidden');
    if (kind === 'rwa') {
      const sym = item.dataset.symbol || item.dataset.underlying || '';
      els.queryInput.value = sym;
      loadDeepAssetIntoInspector(sym, 'rwa');
    } else if (kind === 'perp') {
      const sym = item.dataset.symbol || item.dataset.underlying || '';
      els.queryInput.value = sym;
      loadDeepAssetIntoInspector(sym, 'perps');
    } else {
      const mint = item.dataset.mint || '';
      const fixture = item.dataset.fixture || '';
      els.queryInput.value = mint;
      executeAudit({ mintOrQuery: mint, fixtureId: fixture });
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.dispatch-query')) {
      els.searchResultsBox.classList.add('hidden');
    }
  });

  // 3 Quick-Demo Calibration Specimen buttons (strictly [data-fixture])
  document.querySelectorAll('[data-fixture]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fixtureId = btn.dataset.fixture;
      if (!fixtureId) return;
      switchDeskTab('spot');
      els.queryInput.value = fixtureId;
      executeAudit({ fixtureId });
    });
  });

  // Quick RWA Tokenized Stock buttons
  document.querySelectorAll('[data-quick-rwa]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sym = btn.dataset.quickRwa;
      if (!sym) return;
      els.queryInput.value = sym;
      loadDeepAssetIntoInspector(sym, 'rwa');
    });
  });

  // Quick Perp buttons
  document.querySelectorAll('[data-quick-perp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sym = btn.dataset.quickPerp;
      if (!sym) return;
      els.queryInput.value = sym;
      loadDeepAssetIntoInspector(sym, 'perps');
    });
  });

  // RWA Desk table & sync handlers
  if (els.refreshRwaDeskBtn) {
    els.refreshRwaDeskBtn.addEventListener('click', () => loadRwaDesk({ force: true }));
  }
  if (els.rwaStocksTbody) {
    els.rwaStocksTbody.addEventListener('click', (e) => {
      const inspectBtn = e.target.closest('[data-rwa-inspect]');
      if (inspectBtn) {
        const sym = inspectBtn.getAttribute('data-rwa-inspect');
        els.queryInput.value = sym;
        loadDeepAssetIntoInspector(sym, 'rwa');
        return;
      }
      const auditBtn = e.target.closest('[data-rwa-solana-audit]');
      if (auditBtn) {
        const sym = auditBtn.getAttribute('data-rwa-solana-audit');
        switchDeskTab('spot');
        els.queryInput.value = sym;
        executeAudit({ mintOrQuery: sym });
      }
    });
  }
  if (els.rwaStampSolanaBtn) {
    els.rwaStampSolanaBtn.addEventListener('click', () => {
      const target = els.rwaStampSolanaBtn.dataset.auditTarget;
      if (!target) return;
      switchDeskTab('spot');
      els.queryInput.value = target;
      executeAudit({ mintOrQuery: target });
    });
  }

  // Perps & Arb Terminal subtabs, table & sync handlers
  document.querySelectorAll('[data-perp-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activePerpSubtab = btn.dataset.perpSubtab || 'arb';
      document.querySelectorAll('[data-perp-subtab]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderPerpsSubtabTable();
    });
  });
  if (els.refreshPerpsDeskBtn) {
    els.refreshPerpsDeskBtn.addEventListener('click', () => loadPerpsDesk({ force: true }));
  }
  if (els.perpsTableHost) {
    els.perpsTableHost.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-perp-inspect]');
      if (!btn) return;
      const sym = btn.getAttribute('data-perp-inspect');
      els.queryInput.value = sym;
      loadDeepAssetIntoInspector(sym, 'perps');
    });
  }
  if (els.perpsStampSolanaBtn) {
    els.perpsStampSolanaBtn.addEventListener('click', () => {
      const target = els.perpsStampSolanaBtn.dataset.auditTarget;
      if (!target) return;
      switchDeskTab('spot');
      els.queryInput.value = target;
      executeAudit({ mintOrQuery: target });
    });
  }

  // Trending table 1-click Audit buttons (event delegation)
  els.trendingTbody.addEventListener('click', (e) => {
    const btn = e.target.closest('.trending-audit-btn');
    if (!btn) return;
    const idx = Number(btn.dataset.poolIndex);
    const pool = state.trendingPools[idx];
    if (!pool) return;
    els.queryInput.value = pool.mintAddress || pool.symbol || pool.name;
    executeAudit({
      mintOrQuery: pool.mintAddress || pool.symbol,
      fixtureId: pool.fixtureId || '',
    });
  });

  els.refreshTrendingBtn.addEventListener('click', () => loadTrending());

  // Click-to-Prove metric pills (both in 10-check matrix & provenance index)
  document.addEventListener('click', (e) => {
    const pill = e.target.closest('.metric-pill');
    if (!pill || !pill.dataset.metricKey) return;
    selectProvenanceMetric(pill.dataset.metricKey, { openDrawer: true });
  });

  // Drawer controls
  els.openDrawerBtn.addEventListener('click', () => {
    if (state.selectedMetricKey) openProvenanceDrawer();
  });
  els.closeDrawerBtn.addEventListener('click', () => closeProvenanceDrawer());
  els.provenanceDrawerBackdrop.addEventListener('click', () => closeProvenanceDrawer());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeProvenanceDrawer();
  });

  // Hallucination stress-test controls
  els.verifyMemoBtn.addEventListener('click', () => {
    runMemoVerification(els.memoTextarea.value);
  });

  els.injectFakeBtn.addEventListener('click', () => {
    injectHallucinatedNumber();
  });

  els.resetMemoBtn.addEventListener('click', () => {
    if (!state.currentMemo) return;
    els.memoTextarea.value = state.currentMemo;
    runMemoVerification(state.currentMemo);
  });

  if (els.headerMcpBtn) {
    els.headerMcpBtn.addEventListener('click', () => {
      openAgentMcpDossier();
    });
  }

  // Point Your Agent Here controls
  if (els.pingMcpBtn) {
    els.pingMcpBtn.addEventListener('click', () => pingLiveMcpEndpoint());
  }
  if (els.copyMcpUrlBtn) {
    els.copyMcpUrlBtn.addEventListener('click', () => {
      copyTextWithFeedback(`${window.location.origin}/mcp`, els.copyMcpUrlBtn);
    });
  }
  if (els.copyLlmsUrlBtn) {
    els.copyLlmsUrlBtn.addEventListener('click', () => {
      copyTextWithFeedback(`${window.location.origin}/llms.txt`, els.copyLlmsUrlBtn);
    });
  }
  if (els.copyStdioBtn) {
    els.copyStdioBtn.addEventListener('click', () => {
      copyTextWithFeedback('node src/mcpServer.mjs', els.copyStdioBtn);
    });
  }
  if (els.copyMcpConfigBtn) {
    els.copyMcpConfigBtn.addEventListener('click', () => {
      const cfg = {
        mcpServers: {
          zoll: {
            url: `${window.location.origin}/mcp`,
            command: 'node',
            args: ['src/mcpServer.mjs'],
          },
        },
      };
      copyTextWithFeedback(JSON.stringify(cfg, null, 2), els.copyMcpConfigBtn);
    });
  }
  if (els.copyCurlBtn) {
    els.copyCurlBtn.addEventListener('click', () => {
      const cmd = `curl -s -X POST ${window.location.origin}/api/audit -H "Content-Type: application/json" -d '{"mintOrQuery":"JUP","orderSizeUsd":2500,"maxSlippageBps":150}'`;
      copyTextWithFeedback(cmd, els.copyCurlBtn);
    });
  }

  // Ed25519 Seal & Agent MCP View controls
  els.verifySealBtn.addEventListener('click', () => {
    runReceiptSealVerification({ tamper: false });
  });
  els.tamperSealBtn.addEventListener('click', () => {
    runReceiptSealVerification({ tamper: true });
  });
  if (els.openEnvelopeBtn) {
    els.openEnvelopeBtn.addEventListener('click', () => {
      openExecutionEnvelopeDossier();
    });
  }
  if (els.stampEnvelopeBtn) {
    els.stampEnvelopeBtn.addEventListener('click', () => {
      openExecutionEnvelopeDossier();
    });
  }
  els.openAgentMcpBtn.addEventListener('click', () => {
    openAgentMcpDossier();
  });

  // Wire inspector clear button
  els.clearWireBtn.addEventListener('click', () => {
    state.wireFeed = [];
    state.wireIdsSeen.clear();
    renderWireFeed();
  });
}

async function init() {
  let savedTheme = 'paper';
  try {
    savedTheme = localStorage.getItem('x402_alpha_guard_theme') || 'paper';
  } catch {
    savedTheme = 'paper';
  }
  applyTheme(savedTheme);
  hydrateAgentConnectUrls();
  bindEvents();
  await Promise.all([loadHealth(), loadAlpenglowTelemetry(), loadTrending()]);

  // If the ledger already has a recent audit, restore it cleanly without charging another audit
  try {
    const ledger = await apiJson('/api/ledger');
    if (Array.isArray(ledger.recentAudits) && ledger.recentAudits.length > 0) {
      const latestId = ledger.recentAudits[0].auditId;
      if (latestId) {
        const stored = await apiJson(`/api/audit/${encodeURIComponent(latestId)}`);
        if (stored?.receipt) {
          hydrateAuditView({
            ...stored,
            budget: ledger.budget,
            ledgerSummary: ledger,
          });
        }
      }
    }
  } catch {
    // Fresh session — wait for user click
  }
}

init();
