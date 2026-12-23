'use client';

import { contract, rpc, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import deployment from './deployment.json';

export const NET = deployment;
export const PRICE_DECIMALS = 14;
export const TOKEN_DECIMALS = 7;
export const EXPLORER = 'https://stellar.expert/explorer/testnet';

export const server = new rpc.Server(NET.rpcUrl);

export type Signer = (txXdr: string, opts?: { networkPassphrase?: string; address?: string }) => Promise<{ signedTxXdr: string; signerAddress?: string }>;

// ------------------------------------------------------------------ types (as decoded by the SDK)

export type Tag<T extends string> = { tag: T; values?: unknown };
export type Direction = Tag<'Above' | 'Below'>;
export type Side = Tag<'Yes' | 'No'>;
export type Status = Tag<'Open' | 'ResolvedYes' | 'ResolvedNo' | 'Void'>;

export interface Market {
  id: bigint;
  creator: string;
  asset: string;
  threshold: bigint;
  direction: Direction;
  lock_time: bigint;
  resolve_time: bigint;
  yes_pool: bigint;
  no_pool: bigint;
  status: Status;
  settle_price: bigint;
  settle_timestamp: bigint;
  settle_sources: number;
}

export interface Position { yes: bigint; no: bigint; claimed: boolean }

export interface SourceReading {
  source: { tag: 'Reflector' | 'RedStone' | 'Chainlink'; values: unknown[] };
  ok: boolean;
  fresh: boolean;
  price: bigint;
  timestamp: bigint;
}

export interface MarketConfig {
  guard: string;
  token: string;
  resolve_window: bigint;
  price_tolerance: bigint;
  min_lock_gap: bigint;
  max_horizon: bigint;
}

// ------------------------------------------------------------------ clients

// Clients are built from the contract spec stored on chain, so they always match the
// deployed contracts (the same thing `stellar contract bindings typescript` generates).
const cache = new Map<string, Promise<contract.Client>>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = contract.Client & Record<string, (args?: any, opts?: any) => Promise<contract.AssembledTransaction<any>>>;

async function client(contractId: string, publicKey?: string, sign?: Signer): Promise<AnyClient> {
  if (!contractId) throw new Error('Contract IDs are not configured: run scripts/deploy.sh first.');
  const key = contractId;
  if (!cache.has(key)) {
    cache.set(key, contract.Client.from({ contractId, rpcUrl: NET.rpcUrl, networkPassphrase: NET.networkPassphrase }));
  }
  const base = await cache.get(key)!;
  // Rebuild with the signer/publicKey but reuse the fetched spec.
  return new contract.Client(base.spec, {
    contractId,
    rpcUrl: NET.rpcUrl,
    networkPassphrase: NET.networkPassphrase,
    publicKey,
    signTransaction: sign,
  }) as AnyClient;
}

export const marketClient = (pk?: string, sign?: Signer) => client(NET.market, pk, sign);
export const guardClient = () => client(NET.guard);
export const tokenClient = (pk?: string, sign?: Signer) => client(NET.token, pk, sign);

/** Read-only call: simulate and return the decoded result (unwrapping Result types). */
export async function read<T>(c: Promise<AnyClient>, method: string, args?: object, errors: Record<number, string> = MARKET_ERRORS): Promise<T> {
  const cl = await c;
  const tx = await cl[method](args);
  const r = tx.result as unknown;
  if (r && typeof r === 'object' && 'isOk' in (r as object) && typeof (r as { isOk: unknown }).isOk === 'function') {
    const res = r as { isOk(): boolean; unwrap(): T; unwrapErr(): { message?: string } };
    if (!res.isOk()) throw new Error(errorText(res.unwrapErr()?.message ?? String(res.unwrapErr()), errors));
    return res.unwrap();
  }
  return r as T;
}

/** Signed call: simulate, sign with the wallet, submit, and return the tx hash. */
export async function write(c: Promise<AnyClient>, method: string, args: object): Promise<{ hash: string; result: unknown }> {
  const cl = await c;
  let tx: contract.AssembledTransaction<unknown>;
  try {
    tx = await cl[method](args);
  } catch (e) {
    throw new Error(errorText(String((e as Error).message ?? e)));
  }
  if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) {
    throw new Error(errorText(tx.simulation.error));
  }
  const r = tx.result as unknown;
  if (r && typeof r === 'object' && 'isOk' in (r as object) && !(r as { isOk(): boolean }).isOk()) {
    const err = (r as { unwrapErr(): { message?: string } }).unwrapErr();
    throw new Error(errorText(err?.message ?? String(err)));
  }
  try {
    const sent = await tx.signAndSend();
    const hash = sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash ?? '';
    return { hash, result: sent.result };
  } catch (e) {
    throw new Error(errorText(String((e as Error).message ?? e)));
  }
}

// ------------------------------------------------------------------ errors

const MARKET_ERRORS: Record<number, string> = {
  1: 'Market not found',
  2: 'The price guard has no sources configured for that asset',
  3: 'Threshold must be above zero',
  4: 'Invalid times: lock must be in the future and before resolve, with the minimum gap',
  5: 'Amount must be above zero',
  6: 'Staking is closed: the market is locked',
  7: 'Market is already settled',
  8: 'Too early: the resolve time has not been reached',
  9: 'The resolve window has closed; void the market to refund stakes',
  10: 'The resolve window is still open',
  11: 'The market has not settled yet',
  12: 'Nothing to claim',
  13: 'Already claimed',
  14: 'The price guard cannot answer yet (too few fresh sources, no reading since resolve time, or they disagree). Try again in a minute.',
};

export const GUARD_ERRORS: Record<number, string> = {
  1: 'Not enough fresh oracle readings',
  2: 'The oracles disagree by more than the allowed spread',
  3: 'The guard has no sources for that asset',
  4: 'Asset already configured',
  5: 'Invalid configuration',
  6: 'No oracle reading since the resolve cut-off yet',
};

export function errorText(raw: string, errors: Record<number, string> = MARKET_ERRORS): string {
  const m = /Error\(Contract, #(\d+)\)/.exec(raw);
  if (m && errors[Number(m[1])]) return errors[Number(m[1])];
  if (/InsufficientBalance|Error\(Contract, #1\)/.test(raw)) return 'Insufficient balance';
  if (/Account not found/i.test(raw)) return 'Your account is not funded on testnet. Fund it with Friendbot first.';
  return raw.length > 300 ? raw.slice(0, 300) + '…' : raw;
}

// ------------------------------------------------------------------ formatting

export function fmtFixed(v: bigint, decimals: number, shown = 2): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = a / base;
  const frac = (a % base).toString().padStart(decimals, '0').slice(0, shown);
  return `${neg ? '-' : ''}${whole.toLocaleString('en-US')}${shown ? '.' + frac : ''}`;
}

export const fmtPrice = (v: bigint) => '$' + fmtFixed(v, PRICE_DECIMALS, v < 10n ** 15n ? 4 : 2);
export const fmtToken = (v: bigint) => fmtFixed(v, TOKEN_DECIMALS, 2);

export function parseFixed(s: string, decimals: number): bigint {
  const t = s.trim().replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error('Enter a positive number');
  const [w, f = ''] = t.split('.');
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

export const short = (a: string) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');

export function fmtTime(ts: bigint | number): string {
  return new Date(Number(ts) * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function countdown(target: number, now: number): string {
  let s = Math.max(0, Math.floor(target - now));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s.toString().padStart(2, '0')}s`;
}

export type Phase = 'open' | 'locked' | 'resolving' | 'expired' | 'yes' | 'no' | 'void';

export function phase(m: Market, now: number, window: number): Phase {
  switch (m.status.tag) {
    case 'ResolvedYes': return 'yes';
    case 'ResolvedNo': return 'no';
    case 'Void': return 'void';
  }
  if (now < Number(m.lock_time)) return 'open';
  if (now < Number(m.resolve_time)) return 'locked';
  if (now < Number(m.resolve_time) + window) return 'resolving';
  return 'expired';
}

export const PHASE_LABEL: Record<Phase, string> = {
  open: 'Open',
  locked: 'Locked',
  resolving: 'Resolving',
  expired: 'Awaiting void',
  yes: 'Settled: YES',
  no: 'Settled: NO',
  void: 'Void: refunds',
};

export function question(m: Market): string {
  const dir = m.direction.tag === 'Above' ? 'above' : 'below';
  return `Will ${m.asset} be ${dir} ${fmtPrice(m.threshold)} at ${fmtTime(m.resolve_time)}?`;
}

// ------------------------------------------------------------------ events → tx hashes

export interface TxEvent { kind: string; hash: string; ledger: number; when: string; detail: string }

/** Transactions that touched market `id`, from contract events (RPC keeps about 7 days). */
export async function marketTxs(id: bigint): Promise<TxEvent[]> {
  const latest = await server.getLatestLedger();
  const idXdr = nativeToScVal(id, { type: 'u64' }).toXDR('base64');
  const deployed = (NET as { deployLedger?: number }).deployLedger ?? 0;
  // RPC keeps ~120,960 ledgers; stay a little inside that.
  const start = Math.max(deployed, latest.sequence - 115_000, 1);
  const filters: rpc.Api.EventFilter[] = [{ type: 'contract', contractIds: [NET.market], topics: [['*', idXdr], ['*', idXdr, '*']] }];
  const out: TxEvent[] = [];
  // The RPC scans a bounded ledger range per call and returns a cursor where it
  // stopped; the cursor's first part is a TOID whose upper 32 bits are the ledger.
  const cursorLedger = (c: string) => Number(BigInt(c.split('-')[0]) >> 32n);
  try {
    let res = await server.getEvents({ startLedger: start, filters, limit: 100 });
    for (let page = 0; page < 40; page++) {
      for (const e of res.events) out.push(toTxEvent(e));
      if (!res.cursor || cursorLedger(res.cursor) >= res.latestLedger) break;
      res = await server.getEvents({ cursor: res.cursor, filters, limit: 100 });
    }
  } catch (e) {
    console.warn('getEvents failed', e);
  }
  return out;
}

/** Raw event data decodes enum variants as ['Name'], not { tag }. */
const tagOf = (x: unknown) => (Array.isArray(x) ? String(x[0]) : String((x as { tag?: string })?.tag ?? x));

function toTxEvent(e: rpc.Api.EventResponse): TxEvent {
  const kind = String(scValToNative(e.topic[0] as xdr.ScVal));
  let detail = '';
  try {
    const v = scValToNative(e.value as xdr.ScVal) as Record<string, unknown>;
    if (kind === 'deposit') detail = `${tagOf(v.side).toUpperCase()} ${fmtToken(v.amount as bigint)}`;
    if (kind === 'claimed') detail = fmtToken(v.amount as bigint);
    if (kind === 'resolved') detail = `${tagOf(v.status) === 'ResolvedYes' ? 'YES' : 'NO'} at ${fmtPrice(v.price as bigint)}, ${v.sources} sources`;
    if (kind === 'voided') detail = Number(v.reason) === 0 ? 'one side empty' : 'no guard answer in window';
  } catch { /* keep going */ }
  return { kind, hash: e.txHash, ledger: e.ledger, when: e.ledgerClosedAt, detail };
}
