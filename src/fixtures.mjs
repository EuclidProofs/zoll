/**
 * Verified CoinGecko x402 v2 challenge sample and deterministic Solana JSON:API
 * fixtures for offline tests and instant demos.
 *
 * Includes 3 canonical regimes:
 * - `healthy_liquid`   (ALLOW): deep blue-chip Solana DEX liquidity (JUP/USDC)
 * - `medium_cap_size`  (CAP_SIZE): mid-cap long-tail pool where $10k exceeds 100 bps slippage
 * - `rug_wash_trap`    (BLOCK): thin liquidity, extreme bot churn, blow-off top, community sus reports
 */

import { SOLANA_CAIP2, SOLANA_USDC_MINT } from './types.mjs';

const ANCHOR_MS = Date.now();

function hoursAgoIso(hours) {
  return new Date(ANCHOR_MS - Math.round(hours * 3600 * 1000)).toISOString();
}

/**
 * Exact verified live CoinGecko x402 v2 HTTP 402 `payment-required` JSON schema
 * (probed live 2026-12-01 against https://pro-api.coingecko.com/api/v3/x402/...).
 */
export const SAMPLE_X402_CHALLENGE_PAYLOAD = Object.freeze({
  x402Version: 2,
  resource: {
    url: 'https://pro-api.coingecko.com/api/v3/x402/onchain/networks/solana/trending_pools',
    description: 'CoinGecko Pro Onchain API via x402 micropayment ($0.005 USDC)',
    mimeType: 'application/json',
  },
  accepts: [
    {
      scheme: 'exact',
      network: 'eip155:8453',
      amount: '5000',
      asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      payTo: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
      maxTimeoutSeconds: 60,
    },
    {
      scheme: 'exact',
      network: SOLANA_CAIP2,
      amount: '5000',
      asset: SOLANA_USDC_MINT,
      payTo: '8XhngTRitTcUJMiaDJ6azw8GRSiFPpwhnmV3HYQLHUpL',
      maxTimeoutSeconds: 60,
      extra: {
        feePayer: 'D6ZhtNQ5nT9ZnTHUbqXZsTx5MH2rPFiBBggX4hY1WePM',
      },
    },
  ],
});

export function buildSamplePaymentRequiredB64(x402Path = '/x402/onchain/networks/solana/trending_pools') {
  const payload = {
    ...SAMPLE_X402_CHALLENGE_PAYLOAD,
    resource: {
      ...SAMPLE_X402_CHALLENGE_PAYLOAD.resource,
      url: `https://pro-api.coingecko.com/api/v3${x402Path}`,
    },
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

export const SAMPLE_X402_PAYMENT_REQUIRED_B64 = buildSamplePaymentRequiredB64();

export const SOL_PRICE_FIXTURE = Object.freeze({
  solana: {
    usd: 184.5,
    usd_24h_change: 2.35,
  },
});

const HEALTHY_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const MEDIUM_MINT = 'So1TaiL7x9Qm3vKpN8wR4bE2cF6hJ5kL9mN2pQ4rS8uV';
const RUG_MINT = 'RugTr4p9xK2mV7nB4cQ8wZ1pL6jH3fD5sA2eG9yT7uX1';

const healthyPrimaryPool = {
  id: 'solana_C1MgLjobLoHPydAzJbPPAgN21c3j8M3Q2pS4mK9xJUP1',
  type: 'pool',
  meta: { fixtureId: 'healthy_liquid' },
  attributes: {
    address: 'C1MgLjobLoHPydAzJbPPAgN21c3j8M3Q2pS4mK9xJUP1',
    name: 'JUP / USDC',
    pool_created_at: hoursAgoIso(10080),
    base_token_price_usd: '0.8425',
    quote_token_price_usd: '1.0000',
    fdv_usd: '842500000',
    market_cap_usd: '312000000',
    reserve_in_usd: '18420000',
    price_change_percentage: {
      m5: '0.12',
      m15: '0.28',
      m30: '0.41',
      h1: '0.75',
      h6: '1.90',
      h24: '4.15',
    },
    volume_usd: {
      m5: '165000',
      m15: '490000',
      m30: '980000',
      h1: '1920000',
      h6: '11200000',
      h24: '41800000',
    },
    transactions: {
      m5: { buys: 94, sells: 86, buyers: 78, sellers: 71 },
      m15: { buys: 274, sells: 248, buyers: 221, sellers: 204 },
      m30: { buys: 540, sells: 492, buyers: 418, sellers: 389 },
      h1: { buys: 1120, sells: 1010, buyers: 840, sellers: 765 },
      h6: { buys: 6420, sells: 5980, buyers: 4610, sellers: 4320 },
      h24: { buys: 24800, sells: 23100, buyers: 17900, sellers: 16800 },
    },
    sentiment_vote_positive_percentage: 92,
    sentiment_vote_negative_percentage: 8,
    community_sus_report: 0,
  },
  relationships: {
    base_token: { data: { id: `solana_${HEALTHY_MINT}`, type: 'token' } },
    quote_token: { data: { id: `solana_${SOLANA_USDC_MINT}`, type: 'token' } },
    dex: { data: { id: 'orca', type: 'dex' } },
  },
};

const healthySecondaryPool = {
  id: 'solana_9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtJUP2',
  type: 'pool',
  meta: { fixtureId: 'healthy_liquid' },
  attributes: {
    address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtJUP2',
    name: 'JUP / SOL',
    pool_created_at: hoursAgoIso(9840),
    base_token_price_usd: '0.8434',
    quote_token_price_usd: '184.50',
    fdv_usd: '843400000',
    market_cap_usd: '312300000',
    reserve_in_usd: '9650000',
    price_change_percentage: {
      m5: '0.10',
      m15: '0.26',
      m30: '0.39',
      h1: '0.72',
      h6: '1.85',
      h24: '4.10',
    },
    volume_usd: {
      m5: '92000',
      m15: '268000',
      m30: '520000',
      h1: '1040000',
      h6: '6100000',
      h24: '22900000',
    },
    transactions: {
      h1: { buys: 620, sells: 580, buyers: 470, sellers: 445 },
      h24: { buys: 13800, sells: 13100, buyers: 10200, sellers: 9700 },
    },
    sentiment_vote_positive_percentage: 92,
    sentiment_vote_negative_percentage: 8,
    community_sus_report: 0,
  },
  relationships: {
    base_token: { data: { id: `solana_${HEALTHY_MINT}`, type: 'token' } },
    dex: { data: { id: 'raydium', type: 'dex' } },
  },
};

const mediumPrimaryPool = {
  id: 'solana_7kP3mQ9vL2wR8bN4cX6jH5fD1sA3eG9yT7uM4nSOLT1',
  type: 'pool',
  meta: { fixtureId: 'medium_cap_size' },
  attributes: {
    address: '7kP3mQ9vL2wR8bN4cX6jH5fD1sA3eG9yT7uM4nSOLT1',
    name: 'SOLTAIL / SOL',
    pool_created_at: hoursAgoIso(432),
    base_token_price_usd: '0.0420',
    quote_token_price_usd: '184.50',
    fdv_usd: '14800000',
    market_cap_usd: '9200000',
    reserve_in_usd: '370000',
    price_change_percentage: {
      m5: '-0.45',
      m15: '-1.10',
      m30: '0.80',
      h1: '2.40',
      h6: '8.20',
      h24: '16.50',
    },
    volume_usd: {
      m5: '4200',
      m15: '13800',
      m30: '27500',
      h1: '52000',
      h6: '310000',
      h24: '1295000',
    },
    transactions: {
      m5: { buys: 21, sells: 19, buyers: 11, sellers: 10 },
      m15: { buys: 64, sells: 58, buyers: 31, sellers: 28 },
      m30: { buys: 132, sells: 118, buyers: 58, sellers: 52 },
      h1: { buys: 268, sells: 234, buyers: 112, sellers: 98 },
      h6: { buys: 1480, sells: 1340, buyers: 615, sellers: 560 },
      h24: { buys: 5640, sells: 5120, buyers: 2350, sellers: 2140 },
    },
    sentiment_vote_positive_percentage: 72,
    sentiment_vote_negative_percentage: 28,
    community_sus_report: 0,
  },
  relationships: {
    base_token: { data: { id: `solana_${MEDIUM_MINT}`, type: 'token' } },
    dex: { data: { id: 'raydium', type: 'dex' } },
  },
};

const mediumSecondaryPool = {
  id: 'solana_5mN8qR2vW4kL9pX3cB7jH1fD6sA2eG8yT4uK3vSOLT2',
  type: 'pool',
  meta: { fixtureId: 'medium_cap_size' },
  attributes: {
    address: '5mN8qR2vW4kL9pX3cB7jH1fD6sA2eG8yT4uK3vSOLT2',
    name: 'SOLTAIL / USDC',
    pool_created_at: hoursAgoIso(360),
    base_token_price_usd: '0.0425',
    quote_token_price_usd: '1.0000',
    fdv_usd: '14976000',
    market_cap_usd: '9300000',
    reserve_in_usd: '112000',
    price_change_percentage: {
      m5: '-0.30',
      m15: '-0.95',
      m30: '0.90',
      h1: '2.55',
      h6: '8.40',
      h24: '16.90',
    },
    volume_usd: {
      h1: '14200',
      h24: '340000',
    },
    transactions: {
      h1: { buys: 76, sells: 64, buyers: 38, sellers: 32 },
      h24: { buys: 1490, sells: 1320, buyers: 720, sellers: 640 },
    },
    sentiment_vote_positive_percentage: 72,
    sentiment_vote_negative_percentage: 28,
    community_sus_report: 0,
  },
  relationships: {
    base_token: { data: { id: `solana_${MEDIUM_MINT}`, type: 'token' } },
    dex: { data: { id: 'meteora', type: 'dex' } },
  },
};

const rugPrimaryPool = {
  id: 'solana_3xK9mV7nB4cQ8wZ1pL6jH3fD5sA2eG9yT7uX1nRUGP1',
  type: 'pool',
  meta: { fixtureId: 'rug_wash_trap' },
  attributes: {
    address: '3xK9mV7nB4cQ8wZ1pL6jH3fD5sA2eG9yT7uX1nRUGP1',
    name: 'HYPERPUMP / SOL',
    pool_created_at: hoursAgoIso(3.2),
    base_token_price_usd: '0.00284',
    quote_token_price_usd: '184.50',
    fdv_usd: '28400000',
    market_cap_usd: '28400000',
    reserve_in_usd: '14200',
    price_change_percentage: {
      m5: '-18.40',
      m15: '-34.20',
      m30: '-22.50',
      h1: '-14.80',
      h6: '482.50',
      h24: '482.50',
    },
    volume_usd: {
      m5: '1150',
      m15: '3400',
      m30: '8900',
      h1: '19800',
      h6: '412000',
      h24: '412000',
    },
    transactions: {
      m5: { buys: 62, sells: 138, buyers: 5, sellers: 7 },
      m15: { buys: 210, sells: 390, buyers: 12, sellers: 18 },
      m30: { buys: 580, sells: 740, buyers: 28, sellers: 32 },
      h1: { buys: 1420, sells: 1180, buyers: 64, sellers: 52 },
      h6: { buys: 5420, sells: 4860, buyers: 220, sellers: 206 },
      h24: { buys: 5420, sells: 4860, buyers: 220, sellers: 206 },
    },
    sentiment_vote_positive_percentage: 19,
    sentiment_vote_negative_percentage: 81,
    community_sus_report: 14,
  },
  relationships: {
    base_token: { data: { id: `solana_${RUG_MINT}`, type: 'token' } },
    dex: { data: { id: 'pumpswap', type: 'dex' } },
  },
};

const rugSecondaryPool = {
  id: 'solana_8pL2jH9fD4sA7eG1yT5uX3nB6cQ2wZ8mV4kR9pRUGP2',
  type: 'pool',
  meta: { fixtureId: 'rug_wash_trap' },
  attributes: {
    address: '8pL2jH9fD4sA7eG1yT5uX3nB6cQ2wZ8mV4kR9pRUGP2',
    name: 'HYPERPUMP / USDC',
    pool_created_at: hoursAgoIso(2.1),
    base_token_price_usd: '0.00312',
    quote_token_price_usd: '1.0000',
    fdv_usd: '31200000',
    market_cap_usd: '31200000',
    reserve_in_usd: '3400',
    price_change_percentage: {
      m5: '-12.00',
      m15: '-26.40',
      h1: '-9.10',
      h24: '510.00',
    },
    volume_usd: {
      h1: '4200',
      h24: '68000',
    },
    transactions: {
      h1: { buys: 310, sells: 290, buyers: 16, sellers: 14 },
      h24: { buys: 920, sells: 880, buyers: 42, sellers: 38 },
    },
    sentiment_vote_positive_percentage: 19,
    sentiment_vote_negative_percentage: 81,
    community_sus_report: 14,
  },
  relationships: {
    base_token: { data: { id: `solana_${RUG_MINT}`, type: 'token' } },
    dex: { data: { id: 'raydium', type: 'dex' } },
  },
};

function buildTokenPayload({ id, address, name, symbol, decimals, priceUsd, fdvUsd, marketCapUsd, reserveUsd, volume24h, topPools }) {
  return {
    data: {
      id: `solana_${address}`,
      type: 'token',
      meta: { fixtureId: id },
      attributes: {
        address,
        name,
        symbol,
        decimals,
        price_usd: String(priceUsd),
        fdv_usd: String(fdvUsd),
        market_cap_usd: String(marketCapUsd),
        total_reserve_in_usd: String(reserveUsd),
        volume_usd: { h24: String(volume24h) },
      },
      relationships: {
        top_pools: {
          data: topPools.map((p) => ({ id: p.id, type: 'pool' })),
        },
      },
    },
    included: topPools,
  };
}

export const FIXTURES = Object.freeze({
  healthy_liquid: {
    id: 'healthy_liquid',
    label: 'JUP (Healthy Blue-Chip Liquidity)',
    expectedVerdict: 'ALLOW',
    defaultOrderSizeUsd: 10000,
    defaultMaxSlippageBps: 100,
    mint: HEALTHY_MINT,
    symbol: 'JUP',
    name: 'Jupiter',
    tokenData: buildTokenPayload({
      id: 'healthy_liquid',
      address: HEALTHY_MINT,
      name: 'Jupiter',
      symbol: 'JUP',
      decimals: 6,
      priceUsd: 0.8425,
      fdvUsd: 842500000,
      marketCapUsd: 312000000,
      reserveUsd: 28070000,
      volume24h: 64700000,
      topPools: [healthyPrimaryPool, healthySecondaryPool],
    }),
    poolsData: {
      data: [healthyPrimaryPool, healthySecondaryPool],
      included: [
        {
          id: `solana_${HEALTHY_MINT}`,
          type: 'token',
          attributes: { address: HEALTHY_MINT, name: 'Jupiter', symbol: 'JUP', decimals: 6 },
        },
      ],
    },
    solPriceData: SOL_PRICE_FIXTURE,
  },

  medium_cap_size: {
    id: 'medium_cap_size',
    label: 'SOLTAIL (Mid-Cap Long-Tail — Cap Size)',
    expectedVerdict: 'CAP_SIZE',
    defaultOrderSizeUsd: 10000,
    defaultMaxSlippageBps: 100,
    mint: MEDIUM_MINT,
    symbol: 'SOLTAIL',
    name: 'SolTail AI Protocol',
    tokenData: buildTokenPayload({
      id: 'medium_cap_size',
      address: MEDIUM_MINT,
      name: 'SolTail AI Protocol',
      symbol: 'SOLTAIL',
      decimals: 6,
      priceUsd: 0.042,
      fdvUsd: 14800000,
      marketCapUsd: 9200000,
      reserveUsd: 482000,
      volume24h: 1635000,
      topPools: [mediumPrimaryPool, mediumSecondaryPool],
    }),
    poolsData: {
      data: [mediumPrimaryPool, mediumSecondaryPool],
      included: [
        {
          id: `solana_${MEDIUM_MINT}`,
          type: 'token',
          attributes: { address: MEDIUM_MINT, name: 'SolTail AI Protocol', symbol: 'SOLTAIL', decimals: 6 },
        },
      ],
    },
    solPriceData: SOL_PRICE_FIXTURE,
  },

  rug_wash_trap: {
    id: 'rug_wash_trap',
    label: 'HYPERPUMP (Thin LP + Bot Wash Trap — Block)',
    expectedVerdict: 'BLOCK',
    defaultOrderSizeUsd: 5000,
    defaultMaxSlippageBps: 100,
    mint: RUG_MINT,
    symbol: 'HYPERPUMP',
    name: 'HyperPump Meme 9000',
    tokenData: buildTokenPayload({
      id: 'rug_wash_trap',
      address: RUG_MINT,
      name: 'HyperPump Meme 9000',
      symbol: 'HYPERPUMP',
      decimals: 6,
      priceUsd: 0.00284,
      fdvUsd: 28400000,
      marketCapUsd: 28400000,
      reserveUsd: 17600,
      volume24h: 480000,
      topPools: [rugPrimaryPool, rugSecondaryPool],
    }),
    poolsData: {
      data: [rugPrimaryPool, rugSecondaryPool],
      included: [
        {
          id: `solana_${RUG_MINT}`,
          type: 'token',
          attributes: { address: RUG_MINT, name: 'HyperPump Meme 9000', symbol: 'HYPERPUMP', decimals: 6 },
        },
      ],
    },
    solPriceData: SOL_PRICE_FIXTURE,
  },
});

export const FIXTURE_IDS = Object.freeze(Object.keys(FIXTURES));

export const TRENDING_FIXTURE_POOLS = Object.freeze({
  data: [healthyPrimaryPool, mediumPrimaryPool, rugPrimaryPool],
  included: [
    {
      id: `solana_${HEALTHY_MINT}`,
      type: 'token',
      attributes: { address: HEALTHY_MINT, name: 'Jupiter', symbol: 'JUP', decimals: 6 },
    },
    {
      id: `solana_${MEDIUM_MINT}`,
      type: 'token',
      attributes: { address: MEDIUM_MINT, name: 'SolTail AI Protocol', symbol: 'SOLTAIL', decimals: 6 },
    },
    {
      id: `solana_${RUG_MINT}`,
      type: 'token',
      attributes: { address: RUG_MINT, name: 'HyperPump Meme 9000', symbol: 'HYPERPUMP', decimals: 6 },
    },
  ],
});

/**
 * Retrieve a fixture by exact id.
 * @param {string} fixtureId
 */
export function getFixtureById(fixtureId) {
  if (!fixtureId) return null;
  return FIXTURES[String(fixtureId).trim()] ?? null;
}

/**
 * Match a query string (fixtureId, mint address, or token symbol) to one of the 3 canonical fixtures.
 * Defaults to `medium_cap_size` if no match and `fallback` is true.
 * @param {string} query
 * @param {boolean} [fallback=false]
 */
export function matchFixtureByQuery(query, fallback = false) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return fallback ? FIXTURES.healthy_liquid : null;
  if (FIXTURES[q]) return FIXTURES[q];
  for (const fx of Object.values(FIXTURES)) {
    if (
      fx.mint.toLowerCase() === q ||
      fx.symbol.toLowerCase() === q ||
      fx.name.toLowerCase().includes(q) ||
      q.includes(fx.symbol.toLowerCase())
    ) {
      return fx;
    }
  }
  return fallback ? FIXTURES.medium_cap_size : null;
}
