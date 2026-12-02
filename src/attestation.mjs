/**
 * Ed25519 Cryptographic Clearing Certificate Signer & Verifier (Zero Deps, Node 24).
 *
 * Signs a deterministic canonical JSON representation of each AuditReceipt
 * (committing to verdict, risk score, order caps, 8-check statuses, Helius
 * forensics, wire SHA-256 digests, and the full SHA-256 provenance digest)
 * using Node's built-in Ed25519 (`node:crypto`).
 *
 * Downstream execution agents or auditors can verify any signed certificate
 * independently via `verifyAuditReceipt(receipt)` without trusting the caller.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from './types.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_KEY_PATH = path.resolve(__dirname, '..', 'data', 'ed25519-attestation-key.json');

export const CLEARING_CERT_SCHEMA = 'zoll/clearing-certificate/v1';
export const DEFAULT_PASSPORT_TTL_SLOTS = 25; // ~5.5s-10s under Alpenglow 150-220ms slots
export const SOLANA_ED25519_PROGRAM_ID = 'Ed25519SigVerify111111111111111111111111111';
export const SOLANA_MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
// Public, permanently funded System-Program-owned mainnet account used solely as a
// read-only dry-run feePayer for zero-SOL `simulateTransaction` (sigVerify: false) when
// the caller does not supply their own wallet address. Override via SOLANA_SIMULATION_FEE_PAYER.
export const DEFAULT_SIMULATION_FEE_PAYER =
  process.env.SOLANA_SIMULATION_FEE_PAYER || '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9';
export const SOLANA_TX_MTU_BYTES = 1232;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map([...BASE58_ALPHABET].map((ch, idx) => [ch, BigInt(idx)]));

/**
 * Pure Node 24 Base58 encoder (zero external dependencies).
 *
 * @param {Uint8Array | Buffer} input
 * @returns {string}
 */
export function base58Encode(input) {
  const bytes = Buffer.from(input);
  if (bytes.length === 0) return '';
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) leadingZeros += 1;

  let value = 0n;
  for (const b of bytes) {
    value = (value << 8n) | BigInt(b);
  }
  const chars = [];
  while (value > 0n) {
    const rem = Number(value % 58n);
    chars.push(BASE58_ALPHABET[rem]);
    value /= 58n;
  }
  for (let i = 0; i < leadingZeros; i += 1) chars.push('1');
  return chars.reverse().join('');
}

/**
 * Pure Node 24 Base58 decoder (zero external dependencies).
 *
 * @param {string} str
 * @param {number} [expectedLength]
 * @returns {Buffer}
 */
export function base58Decode(str, expectedLength = null) {
  const clean = String(str ?? '').trim();
  if (!clean) throw new Error('Invalid Base58 string: empty');

  let leadingZeros = 0;
  while (leadingZeros < clean.length && clean[leadingZeros] === '1') leadingZeros += 1;

  let value = 0n;
  for (let i = 0; i < clean.length; i += 1) {
    const digit = BASE58_MAP.get(clean[i]);
    if (digit === undefined) {
      throw new Error(`Invalid Base58 character "${clean[i]}"`);
    }
    value = value * 58n + digit;
  }

  const tail = [];
  while (value > 0n) {
    tail.push(Number(value & 0xffn));
    value >>= 8n;
  }
  tail.reverse();

  const out = Buffer.concat([Buffer.alloc(leadingZeros, 0), Buffer.from(tail)]);
  if (expectedLength !== null && out.length !== expectedLength) {
    throw new Error(`Decoded Base58 length ${out.length} does not match expected ${expectedLength} bytes`);
  }
  return out;
}

/**
 * Solana ShortVec (`compact-u16`) wire encoder.
 *
 * @param {number} value
 * @returns {Buffer}
 */
export function encodeCompactU16(value) {
  let rem = Math.trunc(Number(value));
  if (!Number.isFinite(rem) || rem < 0 || rem > 0xffff) {
    throw new Error(`compact-u16 out of range: ${value}`);
  }
  const out = [];
  for (;;) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return Buffer.from(out);
}

/**
 * Deterministic recursive key-sorted JSON serializer for canonical signing.
 *
 * @param {any} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  const pairs = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`);
  return `{${pairs.join(',')}}`;
}

/**
 * Build the deterministic canonical clearing payload committed to by the Ed25519 signature.
 *
 * @param {any} receipt
 */
export function buildCanonicalReceiptPayload(receipt) {
  const provenanceDigest = sha256Hex(canonicalJson(receipt?.provenance ?? {}));
  const reasonsDigest = sha256Hex(canonicalJson(receipt?.reasons ?? []));
  const wireDigests = Array.isArray(receipt?.wireEntries)
    ? receipt.wireEntries.map((w) => ({
        id: w?.id ?? '',
        sourceType: w?.sourceType ?? 'coingecko_x402',
        x402Path: w?.x402Path ?? '',
        rawSha256: w?.rawSha256 ?? '',
      }))
    : [];

  const checkDigests = Array.isArray(receipt?.checks)
    ? receipt.checks.map((c) => ({
        id: c?.id ?? '',
        status: c?.status ?? '',
        score: c?.score ?? 0,
        weight: c?.weight ?? 0,
      }))
    : [];

  const alpenglow = receipt?.alpenglowTelemetry ?? null;
  const rawSlot = alpenglow?.finalizedSlot;
  const finalizedSlot =
    rawSlot !== null &&
    rawSlot !== undefined &&
    Number.isFinite(Number(rawSlot)) &&
    Number(rawSlot) > 0
      ? Math.round(Number(rawSlot))
      : null;
  const validUntilSlot =
    finalizedSlot !== null ? finalizedSlot + DEFAULT_PASSPORT_TTL_SLOTS : null;

  return {
    schema: CLEARING_CERT_SCHEMA,
    auditId: receipt?.auditId ?? '',
    auditedAt: receipt?.auditedAt ?? '',
    verdict: receipt?.verdict ?? '',
    riskScore: receipt?.riskScore ?? 0,
    riskBand: receipt?.riskBand ?? '',
    orderSizeUsd: receipt?.orderSizeUsd ?? 0,
    maxSlippageBps: receipt?.maxSlippageBps ?? 0,
    approvedOrderUsd: receipt?.approvedOrderUsd ?? 0,
    maxSafeClipUsd: receipt?.maxSafeClipUsd ?? 0,
    estimatedLossPreventedUsd: receipt?.estimatedLossPreventedUsd ?? 0,
    finalizedSlot,
    validUntilSlot,
    finalizedBlockhash: alpenglow?.finalizedBlockhash ?? null,
    token: receipt?.token ?? null,
    primaryPool: receipt?.primaryPool ?? null,
    heliusForensics: receipt?.heliusForensics ?? null,
    checks: checkDigests,
    reasonsDigest,
    provenanceDigest,
    wireDigests,
  };
}

/**
 * Load an existing Ed25519 keypair from disk (inside gitignored `data/`) or generate one.
 *
 * @param {{ persist?: boolean, keyPath?: string }} [options]
 */
export function loadOrCreateAttestationKeypair(options = {}) {
  const persist = options.persist !== undefined ? Boolean(options.persist) : true;
  const keyPath = options.keyPath || DEFAULT_KEY_PATH;

  if (persist && keyPath && fs.existsSync(keyPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
      if (saved?.privateKeyPem && saved?.publicKeyPem) {
        const privateKey = crypto.createPrivateKey(saved.privateKeyPem);
        const publicKey = crypto.createPublicKey(saved.publicKeyPem);
        const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
        const publicKeySpkiB64 = Buffer.from(spkiDer).toString('base64');
        const keyId = sha256Hex(spkiDer).slice(0, 16);
        return {
          keyId,
          publicKey,
          privateKey,
          publicKeySpkiB64,
          publicKeyPem: saved.publicKeyPem,
        };
      }
    } catch {
      // Fall through and regenerate keypair
    }
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
  const publicKeySpkiB64 = Buffer.from(spkiDer).toString('base64');
  const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const keyId = sha256Hex(spkiDer).slice(0, 16);

  if (persist && keyPath) {
    try {
      fs.mkdirSync(path.dirname(keyPath), { recursive: true });
      fs.writeFileSync(
        keyPath,
        JSON.stringify(
          {
            algorithm: 'Ed25519',
            keyId,
            publicKeyPem,
            privateKeyPem,
            createdAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        { encoding: 'utf8', mode: 0o600 },
      );
    } catch {
      // Non-fatal in read-only or ephemeral environments
    }
  }

  return {
    keyId,
    publicKey,
    privateKey,
    publicKeySpkiB64,
    publicKeyPem,
  };
}

/**
 * Sign an AuditReceipt with an Ed25519 attestation keypair.
 *
 * @param {any} receipt
 * @param {ReturnType<typeof loadOrCreateAttestationKeypair>} keypair
 */
export function signAuditReceipt(receipt, keypair) {
  const payloadObj = buildCanonicalReceiptPayload(receipt);
  const canonical = canonicalJson(payloadObj);
  const receiptSha256 = sha256Hex(canonical);
  const signatureBuf = crypto.sign(null, Buffer.from(canonical, 'utf8'), keypair.privateKey);
  const signatureB64 = signatureBuf.toString('base64');

  // Extract raw 32-byte Ed25519 public key from SPKI DER (last 32 bytes of 44-byte Ed25519 SPKI)
  const spkiDer = Buffer.from(keypair.publicKeySpkiB64, 'base64');
  const rawPubkeyBytes = spkiDer.subarray(spkiDer.length - 32);

  return {
    schema: CLEARING_CERT_SCHEMA,
    algorithm: 'Ed25519',
    keyId: keypair.keyId,
    publicKeySpkiB64: keypair.publicKeySpkiB64,
    publicKeyHex: rawPubkeyBytes.toString('hex'),
    finalizedSlot: payloadObj.finalizedSlot,
    validUntilSlot: payloadObj.validUntilSlot,
    finalizedBlockhash: payloadObj.finalizedBlockhash,
    ttlSlots: payloadObj.finalizedSlot !== null ? DEFAULT_PASSPORT_TTL_SLOTS : null,
    reasonsDigest: payloadObj.reasonsDigest,
    provenanceDigest: payloadObj.provenanceDigest,
    receiptSha256,
    signatureB64,
    signedAt: new Date().toISOString(),
  };
}

/**
 * Check whether a slot-bound Alpenglow Clearing Passport is still fresh against
 * the current finalized Solana slot.
 *
 * Derives `finalizedSlot` and `validUntilSlot` from `buildCanonicalReceiptPayload(receipt)`
 * (never trusting unauthenticated `attestation.validUntilSlot`) and fails closed
 * whenever the live finalized slot is unavailable.
 *
 * @param {any} receipt
 * @param {number|null|undefined} currentFinalizedSlot
 */
export function checkPassportFreshness(receipt, currentFinalizedSlot) {
  const payloadObj = buildCanonicalReceiptPayload(receipt);
  const finalizedSlot = payloadObj.finalizedSlot;
  const validUntilSlot = payloadObj.validUntilSlot;
  const att = receipt?.attestation ?? null;

  if (finalizedSlot === null || validUntilSlot === null) {
    return {
      slotBound: false,
      fresh: true,
      finalizedSlot: null,
      validUntilSlot: null,
      currentFinalizedSlot:
        typeof currentFinalizedSlot === 'number' && Number.isFinite(currentFinalizedSlot)
          ? Math.round(currentFinalizedSlot)
          : null,
      slotsRemaining: null,
      reason: 'Certificate is not slot-bound (offline/legacy mode).',
    };
  }

  if (
    currentFinalizedSlot === null ||
    currentFinalizedSlot === undefined ||
    typeof currentFinalizedSlot !== 'number' ||
    !Number.isFinite(currentFinalizedSlot) ||
    currentFinalizedSlot <= 0
  ) {
    return {
      slotBound: true,
      fresh: false,
      finalizedSlot,
      validUntilSlot,
      currentFinalizedSlot: null,
      slotsRemaining: null,
      reason: `UNVERIFIABLE: Live finalized Solana slot unavailable — failing closed on slot-bound passport (#${finalizedSlot}..#${validUntilSlot}).`,
    };
  }

  const cur = Math.round(currentFinalizedSlot);
  const slotsRemaining = validUntilSlot - cur;
  const attSlotTampered = Boolean(
    att &&
      typeof att === 'object' &&
      ((att.finalizedSlot ?? null) !== finalizedSlot ||
        (att.validUntilSlot ?? null) !== validUntilSlot),
  );
  const fresh = !attSlotTampered && cur <= validUntilSlot;

  let reason;
  if (attSlotTampered) {
    reason = `TAMPERED: Attestation slot metadata disagrees with signed canonical payload (#${finalizedSlot}..#${validUntilSlot}).`;
  } else if (fresh) {
    reason = `FRESH: ${slotsRemaining} Alpenglow slot(s) remaining before passport expires (#${validUntilSlot}).`;
  } else {
    reason = `EXPIRED: Passport expired ${Math.abs(slotsRemaining)} slot(s) ago (validUntilSlot #${validUntilSlot} < current #${cur}) — re-audit before executing swap!`;
  }

  return {
    slotBound: true,
    fresh,
    finalizedSlot,
    validUntilSlot,
    currentFinalizedSlot: cur,
    slotsRemaining,
    reason,
  };
}

/**
 * Construct a ready-to-bundle Solana Execution Envelope pairing:
 * 1. Native Solana `Ed25519SigVerify` precompile instruction bytes (exact 16-byte header + 64B sig + 32B pubkey + compact attested message)
 * 2. Solana `Memo` program cryptographic clearing receipt anchor
 * 3. Guarded Jupiter swap execution specification (refused on BLOCK or expired passport)
 *
 * Allows a Treasury Signer Agent or Squads policy to verify Zoll's Ed25519
 * Clearing Passport atomically inside the Solana swap transaction itself.
 *
 * @param {any} receipt
 * @param {any} jupiterGuard
 * @param {ReturnType<typeof loadOrCreateAttestationKeypair>} [keypair]
 * @param {{ freshness?: ReturnType<typeof checkPassportFreshness>|null }} [options]
 */
export function buildSolanaEd25519SwapEnvelope(
  receipt,
  jupiterGuard,
  keypair = null,
  options = {},
) {
  const { freshness = null } = options && typeof options === 'object' ? options : {};
  const att = receipt?.attestation ?? null;
  if (!att || !att.publicKeySpkiB64) {
    return {
      ok: false,
      allowed: false,
      error: 'Receipt must carry an Ed25519 attestation seal before building an execution envelope.',
    };
  }

  if (!keypair?.privateKey) {
    return {
      ok: false,
      allowed: false,
      error: 'Signing keypair required',
    };
  }

  const isBlocked = receipt?.verdict === 'BLOCK' || !jupiterGuard?.allowed;
  const isExpired = Boolean(freshness && freshness.fresh === false);
  const allowed = Boolean(!isBlocked && !isExpired);

  const spkiDer = Buffer.from(att.publicKeySpkiB64, 'base64');
  const pubkey32 = spkiDer.subarray(spkiDer.length - 32);

  // Derive slot bounds from canonical payload so forged attestation metadata cannot leak into precompile bytes
  const payloadObj = buildCanonicalReceiptPayload(receipt);
  const slotStr = payloadObj.finalizedSlot ?? 0;
  const expStr = payloadObj.validUntilSlot ?? 0;
  const fullSha = String(att.receiptSha256 || '');
  const inMint = jupiterGuard?.inputMint || '';
  const slipPart =
    receipt.verdict === 'BLOCK'
      ? ''
      : `|slipBps=${jupiterGuard?.dynamicSlippageBps ?? receipt.maxSlippageBps}`;

  // Compact on-chain message signed for the Solana Ed25519SigVerify precompile (fits easily in 1232B tx MTU)
  const compactMsg = `zoll:v1|${receipt.auditId}|${receipt.verdict}|inMint=${inMint}|${receipt.token?.address || 'unknown'}|maxUsd=${receipt.approvedOrderUsd}${slipPart}|slot=${slotStr}|exp=${expStr}|sha=${fullSha}`;
  const msgBytes = Buffer.from(compactMsg, 'utf8');

  const sig64 = crypto.sign(null, msgBytes, keypair.privateKey);

  // Exact Solana Ed25519SigVerify precompile instruction binary layout:
  // [0] num_signatures (u8=1), [1] padding (u8=0)
  // [2..3] signature_offset (u16le=16), [4..5] signature_ix_idx (u16le=0xffff)
  // [6..7] pubkey_offset (u16le=80), [8..9] pubkey_ix_idx (u16le=0xffff)
  // [10..11] msg_offset (u16le=112), [12..13] msg_size (u16le=msgBytes.length), [14..15] msg_ix_idx (u16le=0xffff)
  // [16..79] 64-byte Ed25519 signature
  // [80..111] 32-byte Ed25519 public key
  // [112..] UTF-8 compact clearing message
  const header = Buffer.alloc(16);
  header.writeUInt8(1, 0);
  header.writeUInt8(0, 1);
  header.writeUInt16LE(16, 2);
  header.writeUInt16LE(0xffff, 4);
  header.writeUInt16LE(80, 6);
  header.writeUInt16LE(0xffff, 8);
  header.writeUInt16LE(112, 10);
  header.writeUInt16LE(msgBytes.length, 12);
  header.writeUInt16LE(0xffff, 14);

  const ed25519IxData = Buffer.concat([header, sig64, pubkey32, msgBytes]);

  // Verify our generated Solana precompile payload directly with Node's Ed25519 verifier
  const publicKeyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
  const precompileSignatureVerified =
    publicKeyObj.asymmetricKeyType === 'ed25519' &&
    crypto.verify(null, msgBytes, publicKeyObj, sig64);

  const memoText = `zoll:v1:${receipt.auditId}:${receipt.verdict}:slot=${slotStr}:exp=${expStr}:sha=${fullSha}:key=${att.keyId}`;

  let swapInstruction;
  if (allowed) {
    swapInstruction = {
      index: 2,
      role: 'GUARDED_JUPITER_SWAP',
      programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
      inputMint: jupiterGuard.inputMint,
      outputMint: jupiterGuard.outputMint,
      approvedInputUsd: jupiterGuard.approvedOrderUsd,
      dynamicSlippageBps: jupiterGuard.dynamicSlippageBps,
      quoteSource: jupiterGuard.quote?.source ?? 'jupiter_live',
      quoteUrl: jupiterGuard.quote?.quoteUrl ?? null,
    };
  } else if (isBlocked) {
    swapInstruction = {
      index: 2,
      role: 'SWAP_REFUSED_HARD_BLOCK',
      programId: null,
      reason: jupiterGuard?.reason ?? 'Hard BLOCK veto — no Jupiter swap instruction emitted.',
    };
  } else {
    swapInstruction = {
      index: 2,
      role: 'SWAP_REFUSED_EXPIRED_PASSPORT',
      programId: null,
      reason:
        freshness?.reason ||
        'Alpenglow Clearing Passport expired or unverifiable — re-audit before executing swap.',
    };
  }

  const baseEnvelope = {
    ok: true,
    allowed,
    verdict: receipt.verdict,
    auditId: receipt.auditId,
    finalizedSlot: payloadObj.finalizedSlot,
    validUntilSlot: payloadObj.validUntilSlot,
    finalizedBlockhash: payloadObj.finalizedBlockhash,
    precompileSignatureVerified,
    instructions: [
      {
        index: 0,
        role: 'CRYPTOGRAPHIC_CLEARING_GATE',
        programId: SOLANA_ED25519_PROGRAM_ID,
        accounts: [],
        dataBase64: ed25519IxData.toString('base64'),
        dataByteLength: ed25519IxData.length,
        attestedMessage: compactMsg,
        publicKeyHex: pubkey32.toString('hex'),
        publicKeyBase58: base58Encode(pubkey32),
        keyId: att.keyId,
      },
      {
        index: 1,
        role: 'ONCHAIN_RECEIPT_ANCHOR',
        programId: SOLANA_MEMO_PROGRAM_ID,
        accounts: [base58Encode(pubkey32)],
        dataUtf8: memoText,
        dataBase64: Buffer.from(memoText, 'utf8').toString('base64'),
      },
      swapInstruction,
    ],
  };

  const compiledTransaction = compileSolanaEnvelopeTransaction(baseEnvelope, keypair, {
    recentBlockhash: payloadObj.finalizedBlockhash,
  });

  return {
    ...baseEnvelope,
    compiledTransaction,
  };
}

/**
 * Compile a spec-exact Solana Versioned Transaction (`v0`, zero dependencies)
 * bundling `Ed25519SigVerify111111111111111111111111111` (ix[0]) +
 * `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` (ix[1]), ready for live
 * Solana Mainnet `simulateTransaction` (zero SOL spent) or wallet signing.
 *
 * @param {any} envelope
 * @param {ReturnType<typeof loadOrCreateAttestationKeypair>} keypair
 * @param {{ recentBlockhash?: string | null, feePayer?: string | null, tamperPrecompileSig?: boolean }} [options]
 */
export function compileSolanaEnvelopeTransaction(envelope, keypair, options = {}) {
  if (!envelope?.ok || !Array.isArray(envelope.instructions) || envelope.instructions.length < 2) {
    return {
      ok: false,
      error: 'Valid envelope with Ed25519SigVerify + Memo instructions is required.',
    };
  }
  if (!keypair?.privateKey || !keypair?.publicKeySpkiB64) {
    return {
      ok: false,
      error: 'Signing keypair is required to compile Solana v0 transaction.',
    };
  }

  const edIx = envelope.instructions[0];
  const memoIx = envelope.instructions[1];
  const spkiDer = Buffer.from(keypair.publicKeySpkiB64, 'base64');
  const zollPubkey32 = spkiDer.subarray(spkiDer.length - 32);
  const zollPubkeyBase58 = base58Encode(zollPubkey32);

  let feePayerBase58 =
    typeof options.feePayer === 'string' && options.feePayer.trim()
      ? options.feePayer.trim()
      : DEFAULT_SIMULATION_FEE_PAYER;
  let feePayer32;
  try {
    feePayer32 = base58Decode(feePayerBase58, 32);
  } catch {
    feePayerBase58 = DEFAULT_SIMULATION_FEE_PAYER;
    feePayer32 = base58Decode(feePayerBase58, 32);
  }

  const ed25519Program32 = base58Decode(SOLANA_ED25519_PROGRAM_ID, 32);
  const memoProgram32 = base58Decode(SOLANA_MEMO_PROGRAM_ID, 32);

  // Use provided recentBlockhash or envelope.finalizedBlockhash (32B Base58); fallback to zero hash
  let blockhashStr =
    typeof options.recentBlockhash === 'string' && options.recentBlockhash.trim()
      ? options.recentBlockhash.trim()
      : typeof envelope.finalizedBlockhash === 'string' && envelope.finalizedBlockhash.trim()
        ? envelope.finalizedBlockhash.trim()
        : null;
  let blockhash32 = Buffer.alloc(32, 0);
  if (blockhashStr) {
    try {
      blockhash32 = base58Decode(blockhashStr, 32);
    } catch {
      blockhashStr = base58Encode(blockhash32);
    }
  } else {
    blockhashStr = base58Encode(blockhash32);
  }

  const edData = Buffer.from(edIx.dataBase64 || '', 'base64');
  const tampered = Boolean(options.tamperPrecompileSig);
  if (tampered && edData.length >= 80) {
    // Flip 1 bit in the 64-byte Ed25519 signature inside ix[0] (offset 16..79)
    edData[16] ^= 0x01;
  }
  const memoData = Buffer.from(memoIx.dataBase64 || '', 'base64');

  // Solana v0 Versioned Message binary layout:
  // [0x80] version prefix (v0)
  // [numRequiredSignatures=1, numReadonlySigned=0, numReadonlyUnsigned=2]
  // [compact_u16(3), feePayer(32B), Ed25519SigVerify(32B), Memo(32B)]
  // [recentBlockhash(32B)]
  // [compact_u16(2), ix0, ix1]
  // [compact_u16(0)] (no address table lookups)
  const compileIx = (programIdIndex, accountIndices, dataBuf) =>
    Buffer.concat([
      Buffer.from([programIdIndex]),
      encodeCompactU16(accountIndices.length),
      Buffer.from(accountIndices),
      encodeCompactU16(dataBuf.length),
      dataBuf,
    ]);

  const compiledIx0 = compileIx(1, [], edData);
  const compiledIx1 = compileIx(2, [], memoData);

  const messageBytes = Buffer.concat([
    Buffer.from([0x80]), // VersionedMessage::V0
    Buffer.from([1, 0, 2]), // header: 1 writable signer, 0 readonly signed, 2 readonly unsigned
    encodeCompactU16(3),
    feePayer32,
    ed25519Program32,
    memoProgram32,
    blockhash32,
    encodeCompactU16(2),
    compiledIx0,
    compiledIx1,
    encodeCompactU16(0), // addressTableLookups = []
  ]);

  const txSig64 =
    feePayerBase58 === zollPubkeyBase58
      ? crypto.sign(null, messageBytes, keypair.privateKey)
      : Buffer.alloc(64, 0);
  const txBytes = Buffer.concat([encodeCompactU16(1), txSig64, messageBytes]);

  return {
    ok: true,
    version: 'v0',
    tamperedPrecompileSig: tampered,
    feePayer: feePayerBase58,
    zollAttestationPubkey: zollPubkeyBase58,
    recentBlockhash: blockhashStr,
    txSignatureBase58: base58Encode(txSig64),
    instructionCount: 2,
    programs: [SOLANA_ED25519_PROGRAM_ID, SOLANA_MEMO_PROGRAM_ID],
    byteLength: txBytes.length,
    mtuBytes: SOLANA_TX_MTU_BYTES,
    fitsSolanaMtu: txBytes.length <= SOLANA_TX_MTU_BYTES,
    transactionBase64: txBytes.toString('base64'),
  };
}

/**
 * Cryptographically verify an Ed25519-signed AuditReceipt.
 * Recomputes the canonical payload, SHA-256 provenance digest, reasons digest,
 * slot-TTL metadata binding, receipt SHA-256, keyId derivation, optional trusted
 * key pinning, and Ed25519 signature over the exact canonical bytes.
 *
 * @param {any} receipt
 * @param {{ trustedPublicKeySpkiB64?: string, trustedKeyId?: string }} [options]
 */
export function verifyAuditReceipt(receipt, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const trustedPublicKeySpkiB64 =
    typeof opts.trustedPublicKeySpkiB64 === 'string' && opts.trustedPublicKeySpkiB64.trim()
      ? opts.trustedPublicKeySpkiB64.trim()
      : null;
  const trustedKeyId =
    typeof opts.trustedKeyId === 'string' && opts.trustedKeyId.trim()
      ? opts.trustedKeyId.trim()
      : null;
  const trustedKeyPinned = Boolean(trustedPublicKeySpkiB64 || trustedKeyId);

  const att = receipt?.attestation ?? null;
  if (!att || typeof att !== 'object') {
    return {
      valid: false,
      algorithm: 'Ed25519',
      keyId: null,
      keyIdMatch: false,
      trustedKeyPinned,
      trustedKeyMatch: trustedKeyPinned ? false : null,
      slotMetadataMatch: false,
      provenanceDigestMatch: false,
      receiptSha256Match: false,
      signatureValid: false,
      reason: 'Missing Ed25519 attestation block on receipt',
    };
  }

  if (att.algorithm !== 'Ed25519' || !att.publicKeySpkiB64 || !att.signatureB64) {
    return {
      valid: false,
      algorithm: att.algorithm ?? 'unknown',
      keyId: att.keyId ?? null,
      keyIdMatch: false,
      trustedKeyPinned,
      trustedKeyMatch: trustedKeyPinned ? false : null,
      slotMetadataMatch: false,
      provenanceDigestMatch: false,
      receiptSha256Match: false,
      signatureValid: false,
      reason: 'Incomplete Ed25519 attestation fields (algorithm, publicKeySpkiB64, signatureB64 required)',
    };
  }

  try {
    const spkiDer = Buffer.from(String(att.publicKeySpkiB64), 'base64');
    const derivedKeyId = sha256Hex(spkiDer).slice(0, 16);
    const keyIdMatch = derivedKeyId === att.keyId;

    const publicKey = crypto.createPublicKey({
      key: spkiDer,
      format: 'der',
      type: 'spki',
    });

    if (publicKey.asymmetricKeyType !== 'ed25519') {
      return {
        valid: false,
        algorithm: 'Ed25519',
        keyId: att.keyId ?? null,
        derivedKeyId,
        keyIdMatch: false,
        trustedKeyPinned,
        trustedKeyMatch: trustedKeyPinned ? false : null,
        slotMetadataMatch: false,
        provenanceDigestMatch: false,
        receiptSha256Match: false,
        signatureValid: false,
        reason: `INVALID KEY TYPE: Expected Ed25519 public key (got ${publicKey.asymmetricKeyType ?? 'unknown'}).`,
      };
    }

    let trustedKeyMatch = trustedKeyPinned ? true : null;
    if (trustedPublicKeySpkiB64) {
      const trustedSpkiDer = Buffer.from(trustedPublicKeySpkiB64, 'base64');
      const expectedTrustedKeyId = sha256Hex(trustedSpkiDer).slice(0, 16);
      const spkiMatches =
        spkiDer.length === trustedSpkiDer.length &&
        crypto.timingSafeEqual(spkiDer, trustedSpkiDer);
      if (!spkiMatches || derivedKeyId !== expectedTrustedKeyId) {
        trustedKeyMatch = false;
      }
    }
    if (trustedKeyId) {
      if (derivedKeyId !== trustedKeyId || att.keyId !== trustedKeyId) {
        trustedKeyMatch = false;
      }
    }

    const payloadObj = buildCanonicalReceiptPayload(receipt);
    const canonical = canonicalJson(payloadObj);
    const computedReceiptSha256 = sha256Hex(canonical);
    const provenanceDigestMatch = payloadObj.provenanceDigest === att.provenanceDigest;
    const receiptSha256Match = computedReceiptSha256 === att.receiptSha256;
    const slotMetadataMatch =
      (att.finalizedSlot ?? null) === payloadObj.finalizedSlot &&
      (att.validUntilSlot ?? null) === payloadObj.validUntilSlot &&
      (att.finalizedBlockhash ?? null) === payloadObj.finalizedBlockhash;

    const sigBuf = Buffer.from(String(att.signatureB64), 'base64');
    const signatureValid = crypto.verify(
      null,
      Buffer.from(canonical, 'utf8'),
      publicKey,
      sigBuf,
    );

    const trustedOk = !trustedKeyPinned || trustedKeyMatch === true;
    const valid = Boolean(
      trustedOk &&
        keyIdMatch &&
        slotMetadataMatch &&
        provenanceDigestMatch &&
        receiptSha256Match &&
        signatureValid,
    );

    let reason = 'Ed25519 signature, slot-TTL metadata, receipt SHA-256, and provenance digest verified cleanly.';
    if (!trustedOk) {
      reason = 'UNTRUSTED KEY: Receipt Ed25519 public key or keyId does not match pinned Zoll attestation key.';
    } else if (!keyIdMatch) {
      reason = 'INVALID KEY: Attestation keyId does not match Ed25519 public key.';
    } else if (!slotMetadataMatch) {
      reason = 'TAMPERED: Attestation slot-TTL metadata (finalizedSlot, validUntilSlot, or finalizedBlockhash) does not match signed canonical payload.';
    } else if (!provenanceDigestMatch) {
      reason = 'TAMPERED: Provenance digest mismatch (one or more CoinGecko/Helius metrics were altered after signing).';
    } else if (!receiptSha256Match) {
      reason = 'TAMPERED: Clearing Certificate canonical SHA-256 mismatch (verdict, risk score, reasons, or order cap was altered after signing).';
    } else if (!signatureValid) {
      reason = 'INVALID SIGNATURE: Ed25519 cryptographic signature failed verification.';
    }

    return {
      valid,
      algorithm: 'Ed25519',
      keyId: att.keyId,
      derivedKeyId,
      keyIdMatch,
      trustedKeyPinned,
      trustedKeyMatch,
      slotMetadataMatch,
      provenanceDigestMatch,
      receiptSha256Match,
      signatureValid,
      computedReceiptSha256,
      signedReceiptSha256: att.receiptSha256,
      reason,
    };
  } catch (err) {
    return {
      valid: false,
      algorithm: 'Ed25519',
      keyId: att.keyId ?? null,
      keyIdMatch: false,
      trustedKeyPinned,
      trustedKeyMatch: trustedKeyPinned ? false : null,
      slotMetadataMatch: false,
      provenanceDigestMatch: false,
      receiptSha256Match: false,
      signatureValid: false,
      reason: `Verification error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
