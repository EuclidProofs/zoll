<div align="center">

<img src="public/logo.svg" alt="Zoll Customs Seal" width="76" height="76" />

# Zoll

**Solana Pre-Trade Customs & Cryptographic x402 Clearing House**

*Zero-hallucination 11-check risk clearance, Alpenglow Votor finalized-slot forensics, CoinGecko RWA & Hyperliquid Perp Oracle, Ed25519 Clearing Passports, and live mainnet-simulated Solana `Ed25519SigVerify` swap envelopes for autonomous AI trading agents.*

[![CI](https://github.com/EuclidProofs/zoll/actions/workflows/ci.yml/badge.svg)](https://github.com/EuclidProofs/zoll/actions/workflows/ci.yml)
![Node 24 Zero-Dep](https://img.shields.io/badge/Node.js-24%2B%20Zero--Dep-111111?style=flat)
![Solana Alpenglow](https://img.shields.io/badge/Solana-Alpenglow%20Votor%20(SIMD--0326)-006b3c?style=flat)
![CoinGecko x402 v2](https://img.shields.io/badge/CoinGecko-x402%20v2%20%2B%20RWA%20%2B%20Perps-e03100?style=flat)
![Hyperliquid API](https://img.shields.io/badge/Hyperliquid-Main%20%2B%205%20HIP--3%20DEXs-006b3c?style=flat)
![MCP Server](https://img.shields.io/badge/MCP-15%20Tools%20%C2%B7%209%20Resources%20%C2%B7%203%20Prompts-0044cc?style=flat)
![License: MIT](https://img.shields.io/badge/License-MIT-6e6a60?style=flat)

</div>

---

## Overview

**Zoll** *(Swiss/German for Customs)* is a non-custodial pre-trade clearing bureau built for autonomous Solana trading agents in the post-**Alpenglow (SIMD-0326)** era.

Before an AI agent routes a long-tail swap to Jupiter, it spends **$0.015** in CoinGecko x402 data to receive a deterministic **10-check clearance verdict (`ALLOW` / `CAP_SIZE` / `BLOCK`)** sealed into a **slot-bound Ed25519 Clearing Passport** with **SHA-256 payload provenance**, a **0%-hallucination Polygraph gate**, and a ready-to-bundle **Solana `Ed25519SigVerify` precompile execution envelope**.

> **Zero LLM math.** Every slippage curve, wash-churn ratio, on-chain SPL authority check, finalized vault diff, and round-trip honeypot test is computed deterministically in Node 24 with zero required runtime dependencies.

<p align="center">
  <img src="assets/zoll-clearing-desk.png" alt="Zoll Swiss Clearing Desk UI — Archival Paper & Perforated Clearing Slip" width="100%" />
</p>

---

## Built for Solana's Alpenglow Era (SIMD-0326 Votor)

Anza's **Alpenglow** upgrade slashed Solana finality from `12.8s` to **`100–220ms`** and moved validator votes off-chain into BLS certificates. **Zoll** turns sub-second finalized state into four concrete pre-trade superpowers for autonomous agents:

1. **Ghost Liquidity Finalized Vault Diff (Check #9):** Reads the pool's actual on-chain SPL/Token-2022 vaults at `commitment: "finalized"` via Helius RPC and diffs live finalized vault USD against CoinGecko's indexed `reserve_in_usd`. Catches active LP rug pulls during the indexer lag window (`>30%` vault drain triggers an instant **HARD `BLOCK`**).
2. **Consensus-Aware Votor Telemetry Gate (Check #9):** Measures live `processed` vs. `confirmed` vs. `finalized` slot lag, `0%` on-chain vote bloat, and non-vote TPS in real time (`ALPENGLOW_FAST_TRACK` vs. `ALPENGLOW_STANDARD` vs. `CONSENSUS_TURBULENCE`), adjusting risk scoring if consensus handovers degrade.
3. **Slot-Bound Ed25519 Clearing Passports + Live Mainnet-Simulated `Ed25519SigVerify` Precompile Envelopes:** Pins every Ed25519 Clearing Certificate to the exact `finalizedSlot` & `finalizedBlockhash` with a strict **`+25`-slot TTL**, compiles a zero-dependency Solana **`v0` Versioned Transaction** (`Ed25519SigVerify111111111111111111111111111` + `Memo` anchor + guarded Jupiter swap), and verifies it directly against live Solana mainnet validators via zero-SOL **`simulateTransaction`** (`POST /api/simulate-envelope` or MCP `simulateOnMainnet: true`) — including a 1-bit signature tamper proof that real mainnet validators reject with `InstructionError[0]`.
4. **Live Round-Trip `Buy → Sell` Honeypot Proof (Check #10):** Quotes a live `$1,000` Buy (`USDC → Token`) via Jupiter and immediately quotes the reverse Sell (`Token → USDC`), proving capital retention and triggering a **HARD `BLOCK`** on sell-trap honeypots or `≥45%` round-trip friction.

<p align="center">
  <img src="assets/zoll-alpenglow-envelope.png" alt="Zoll Alpenglow Slot-TTL Freshness & Solana Ed25519SigVerify Precompile Envelope" width="100%" />
</p>

---

## Architecture & Agent Lifecycle

```mermaid
flowchart LR
    Agent["Autonomous Solana Agent<br/>(Claude / OpenClaw / LangGraph / Bot)"] -->|"POST /mcp or stdio"| MCP["Zoll MCP & REST Gateway<br/>12 Tools · 7 Resources · 3 Prompts"]
    MCP --> BG["BudgetGuard<br/>Hard Caps: $0.025/audit · $0.50/session"]
    BG --> CG["CoinGecko x402 v2<br/>3 Calls ($0.015) · SHA-256 Bound"]
    BG --> HEL["Helius Mainnet RPC<br/>SPL/Token-2022 + Top-10 + Alpenglow + Finalized Vaults"]
    BG --> JUP["Jupiter Quote API<br/>5-Point Live Ladder + Round-Trip Honeypot Probe"]
    CG & HEL & JUP --> ENG["10-Check Deterministic Risk Engine<br/>ALLOW / CAP_SIZE / BLOCK"]
    ENG --> SEAL["Slot-Bound Ed25519 Signer<br/>zoll/clearing-certificate/v1 (TTL +25 slots)"]
    ENG --> POLY["Hallucination Polygraph<br/>0% Ungrounded Numeric Claims"]
    SEAL --> ENV["Solana Atomic Execution Envelope<br/>Ed25519SigVerify + Memo + Guarded Jupiter Swap"]
    ENV -->|"agentDirective + Signed Receipt"| Agent
```

---

## 11 Deterministic Pre-Trade Checks

| # | Check | Data Source | Weight | What It Catches |
| --- | --- | --- | --- | --- |
| **01** | **Liquidity / FDV & Pool Age** | CoinGecko x402 | `24%` | Thin pools (`<$5k` hard floor), low Reserve/FDV ratios, sub-24h pools |
| **02** | **AMM Slippage & Max Safe Clip** | CoinGecko x402 + Jupiter Live | `20%` | Exact `x·y=k` price impact + live 5-point Jupiter multi-pool ladder |
| **03** | **Wash-Volume & Bot Churn** | CoinGecko x402 | `22%` | Fake 24h turnover (`vol/reserve`) & abnormal tx-per-trader churn (`≥8×` thin-pool veto) |
| **04** | **Momentum Blow-Off Trap** | CoinGecko x402 | `12%` | Pump-and-dump reversals (`+80%+` 24h collapsing sharply in 5m/15m) |
| **05** | **Cross-Pool Divergence** | CoinGecko x402 | `10%` | Severe price spread across Solana DEX pools & single-pool fragmentation |
| **06** | **Community & Security Signals** | CoinGecko x402 | `12%` | Community suspicion reports (`≥10` hard veto) & negative sentiment |
| **07** | **SPL Authority & Extensions** | Helius Mainnet RPC | `16%` | Active `mintAuthority`, `freezeAuthority` (hard veto), Token-2022 `permanentDelegate` (hard veto), transfer fees & hooks |
| **08** | **On-Chain Holder Concentration** | Helius Mainnet RPC | `12%` | Insider-bundled supply via live `Top-1`, `Top-5`, and `Top-10` account shares |
| **09** | **Alpenglow Finality & Vault Sync** | Helius Mainnet RPC | `10%` | Live Votor slot lag (`ALPENGLOW_FAST_TRACK`) & **Ghost Liquidity** finalized vault pulls (`>30%` hard veto) |
| **10** | **Round-Trip Honeypot Proof** | Jupiter Live Quote API | `14%` | Live `$1,000` Buy→Sell capital retention; hard-blocks `NO_SELL_ROUTE` or `≥45%` sell-tax traps |
| **11** | **RWA & Hyperliquid Perp Oracle** | CoinGecko `/rwas` & `/derivatives` + Hyperliquid Public API | `10%` | Cross-checks Solana tokenized stocks (`NVDAx`, `TSLAx`, `AAPLx`) & perp-listed coins against CoinGecko RWA reference prices, Global Perp OI/funding, and Hyperliquid Main + HIP-3 `xyz` equity perps (`≥10%` RWA depeg **hard veto**, funding squeezes & OI flushes) |

### Dual-Curve Technical Blueprint (`x·y=k` vs. Live Jupiter Multi-Pool Route)

<p align="center">
  <img src="assets/zoll-jupiter-blueprint.png" alt="Zoll Tufte-Clean AMM Depth & Live Jupiter Slippage Blueprint + 5-Column Ladder" width="100%" />
</p>

---

## Point Your Agent Here (MCP + Discovery)

Zoll exposes **4 automatic discovery channels** so any autonomous agent immediately learns every tool, schema, and playbook:

- **Streamable HTTP MCP (JSON-RPC 2.0):** `POST http://127.0.0.1:4020/mcp`
- **Local Stdio MCP:** `node src/mcpServer.mjs`
- **Agent Discovery Manifest:** `GET http://127.0.0.1:4020/llms.txt`
- **Programmatic Descriptor:** `GET http://127.0.0.1:4020/.well-known/agent.json`

### Plug into Claude Desktop / Cursor / OpenClaw / Antigravity

```json
{
  "mcpServers": {
    "zoll": {
      "url": "http://127.0.0.1:4020/mcp",
      "command": "node",
      "args": ["src/mcpServer.mjs"]
    }
  }
}
```

### Complete MCP Surface (15 Tools · 9 Resources · 3 Prompts)

<details open>
<summary><strong>15 MCP Tools (<code>tools/list</code>)</strong></summary>

| Tool | Purpose |
| --- | --- |
| `audit_solana_token` | Full 11-check CoinGecko + Helius + Alpenglow + Jupiter + Hyperliquid/RWA audit, slot-bound Ed25519 certificate, `agentDirective`, and grounded memo |
| `scan_trending_solana_pools` | Live Solana trending pool tape with deterministic pre-audit `previewRiskScore` & `maxRiskScore` filter |
| `search_solana_pools` | Search Solana DEX pools by ticker, name, or mint address (including tokenized stocks like `NVDAx`, `TSLAx`) |
| `inspect_spl_contract` | Zero-x402-cost (`$0`) live Helius SPL / Token-2022 honeypot & Top-10 holder pre-check |
| `inspect_rwa_and_perp_oracle` | Zero-x402-cost (`$0`) CoinGecko RWA/Derivatives + Hyperliquid (Main & 5 HIP-3 DEXs: `xyz`, `flx`, `vntl`, `hyna`, `km`) oracle, funding APR, basis & OI lookup |
| `analyze_perp_and_rwa_microstructure` | Zero-x402-cost (`$0`) Deep Hyperliquid 20-level L2 CLOB depth & `$10k–$1M` slippage ladder, 7d funding regime, 3-venue predicted funding (HL/Binance/Bybit), 24h realized vol/VWAP, CoinGecko multi-venue RWA tickers, and fee/slippage-adjusted DEX/CEX/Perp spatial, cash-and-carry & funding arbitrage |
| `scan_perp_funding_and_rwa_alpha` | Zero-x402-cost (`$0`) Autonomous cross-venue scanner across ~460+ Hyperliquid markets (crypto, equities, pre-IPO `OPENAI`/`ANTHROPIC`/`SPACEX`, macro `US500`/`USBOND`) + CoinGecko RWAs/Derivatives for ranked arbitrage edges, 3-venue funding carry, squeezes & OI surges |
| `simulate_slippage_ladder` | Exact AMM slippage ladder, Max Safe Clip, and TWAP split-order chunking (`chunksNeeded`, `recommendedChunkUsd`) |
| `compare_solana_candidates` | Audit and rank 1–5 candidate tokens side-by-side within `BudgetGuard` |
| `sweep_trending_alpha` | Autonomous Top-N trending sweep bucketed into `SAFE_TO_TRADE`, `CAPPED`, and `REJECTED_TRAPS` |
| `get_alpenglow_telemetry` | Live Solana mainnet Alpenglow Votor finality lag, slot time, non-vote TPS, and finalized blockhash |
| `build_verified_swap_envelope` | Compiles native Solana `Ed25519SigVerify` precompile + `Memo` anchor + guarded Jupiter swap with live slot-TTL freshness check |
| `verify_memo_grounding` | Adversarial Hallucination Polygraph gate validating every numeric claim against SHA-256 provenance |
| `verify_signed_receipt` | Independent Ed25519 cryptographic verifier for any signed `zoll/clearing-certificate/v1` receipt |
| `get_x402_spend_ledger` | Live Cost-of-Intelligence ROI ledger (x402 USDC spent vs. traps blocked & estimated loss prevented) |

</details>

<details>
<summary><strong>9 MCP Resources (<code>resources/read</code>) &amp; 3 Built-In Prompts (<code>prompts/get</code>)</strong></summary>

**Resources:**
- `zoll://ledger/summary` — Live ROI spend & `BudgetGuard` limits
- `zoll://trending/solana` — Live Solana trending pool tape
- `zoll://audit/latest` — Latest slot-bound Ed25519 Clearing Certificate
- `zoll://alpenglow/telemetry` — Live Alpenglow Votor consensus telemetry
- `zoll://policy/thresholds` — Exact 11-check weights, hard-veto rules, and AMM slippage formula
- `zoll://attestation/pubkey` — Zoll's Ed25519 public key (`keyId`, SPKI base64, PEM) for offline verification
- `zoll://system/health` — Live CoinGecko, Helius, Ed25519, and `BudgetGuard` status
- `zoll://rwa-perp/board` — Live CoinGecko RWA Stocks × Hyperliquid HIP-3 & Main Perps board
- `zoll://hyperliquid/funding-scanner` — Live DEX/CEX/HL arbitrage edges, 3-venue funding spreads, squeezes & pre-IPO perps

**Prompts:**
- `pre_trade_due_diligence` — 4-step institutional clearance workflow (`inspect_spl_contract` → `audit_solana_token` → `verify_signed_receipt` → `verify_memo_grounding`)
- `sweep_solana_trending_safely` — Autonomous trending sweep within `BudgetGuard`
- `verify_and_execute_handoff` — Multi-agent wallet-signer Ed25519 verification checklist

</details>

---

## Quick Start (Zero Required Dependencies)

Requires **Node.js 22+** (verified on Node 24). No `npm install` needed to run the server, dashboard, MCP server, or full test suite.

```bash
git clone https://github.com/EuclidProofs/zoll.git
cd zoll
cp .env.example .env
# Optional: add COINGECKO_API_KEY and HELIUS_API_KEY in .env for live mainnet data
# (works immediately offline/public-hybrid even without keys)

# 1. Start the Clearing Desk UI + REST API + Streamable HTTP MCP (/mcp & /llms.txt)
npm start
# -> http://127.0.0.1:4020

# 2. Or start the MCP Server over stdio directly
npm run mcp

# 3. Run the 26-test security, verification & secret-hygiene suite
npm test
```

### Execution Modes (`X402_MODE`)

| Mode | Behavior |
| --- | --- |
| `auto` *(default)* | Uses live Solana USDC x402 when `SOLANA_PRIVATE_KEY` + optional `@x402/*` deps are configured; otherwise uses `COINGECKO_API_KEY` (Demo/Pro auto-detected) + live `HTTP 402` challenge probe; falls back cleanly to public hybrid / fixtures |
| `x402` | Real Solana mainnet USDC micropayments (`$0.005`/call) gated by `BudgetGuard` |
| `api_key` | CoinGecko Pro/Demo key + real `HTTP 402` x402 challenge header capture |
| `public_hybrid` | Public GeckoTerminal + CoinGecko market data + live `402` probe |
| `fixture` | 100% deterministic offline calibration specimens (`healthy_liquid`, `medium_cap_size`, `rug_wash_trap`) |

---

## Security & Non-Custodial Architecture

- **Non-custodial by design:** Zoll computes guarded Jupiter quotes and compiles verifiable `Ed25519SigVerify` instruction envelopes—your agent's own wallet/multisig retains full custody of signing keys.
- **Hard `BudgetGuard` circuit breaker:** Enforces isolated per-audit (`$0.025`) and per-session (`$0.50`) USDC spending caps *before* signing any x402 payment (with single-refund protection against non-2xx double-refunds), returning HTTP `402 BUDGET_EXCEEDED` on breach.
- **Pinned Ed25519 & fail-closed slot TTL:** Receipt verification pins Zoll's trusted Ed25519 SPKI key with `crypto.timingSafeEqual`, authenticates `finalizedSlot`, `validUntilSlot`, `finalizedBlockhash`, and `reasonsDigest` inside the signed canonical payload, fails closed on missing/stale slots, and refuses swap envelopes on expired passports.
- **Strict secret redaction & localhost CORS:** `.env` and `data/` (local ledger & Ed25519 key) are gitignored; Helius RPC URLs are always redacted to `?api-key=<redacted>` across wire logs, provenance records, and error messages; HTTP CORS is restricted to exact `localhost` / `127.0.0.1` origins and the spend ledger rejects duplicate `auditId` overwrites (`409 AUDIT_ID_CONFLICT`).
- **Verified CI:** `tests/test_guard.mjs` runs **26 automated tests** covering x402 v2 header decoding, `BudgetGuard` concurrency & single-refund invariants, 11-check scoring (including CoinGecko RWA/Derivatives + Hyperliquid Main & 5 HIP-3 DEX oracle depeg veto), deep Hyperliquid L2 CLOB slippage + 7d funding regime + fee/slippage-adjusted DEX/CEX/HL arbitrage, adversarial Hallucination Polygraph evasion resistance, Jupiter Guard, Helius SPL/Token-2022 + Ghost Liquidity + Alpenglow Votor parsing, Round-Trip Honeypot detection, Ed25519 pubkey pinning & slot-TTL tamper detection, zero-dep Solana `v0` `Ed25519SigVerify` precompile compilation & `simulateTransaction` validator proofs, MCP stdio + HTTP `/mcp` + `/llms.txt`, and a repo-wide secret & local-path leak scan.

---

## License

MIT — see [LICENSE](LICENSE).
