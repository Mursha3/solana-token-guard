// Offline tests: all network calls are served by a fake fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { publicRpcLabel, hasSpoofChars, safeText, makeConfig, inspectToken, checkSwap, scoutNewPools, runChecks, verdictOf, Facts, isMint, SOL_MINT, DEFAULT_RULES } from '../src/core.js';

const MINT = 'Dd9S6SrrYYx3RrKisakFoeiJkgXDmQMRp9RmNJ3Ppump';
const OUT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

function fakeFetch(routes) {
  return async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    for (const [match, payload] of routes) {
      if (typeof match === 'function' ? match(url, body) : String(url).includes(match)) {
        const data = typeof payload === 'function' ? payload(url, body) : payload;
        return { ok: true, status: 200, json: async () => data };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

const mintAccount = (mintAuthority, freezeAuthority, decimals = 6) => ({
  jsonrpc: '2.0',
  result: {
    context: { slot: 1 },
    value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: { parsed: { type: 'mint', info: { decimals, supply: '1000', mintAuthority, freezeAuthority } } } },
  },
});

test('isMint accepts base58 addresses only', () => {
  assert.equal(isMint(SOL_MINT), true);
  assert.equal(isMint('not-an-address'), false);
  assert.equal(isMint('0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl'), false);
});

test('fresh token with live mint authority and thin liquidity is HIGH RISK, every check cites evidence', async () => {
  const cfg = makeConfig({
    fetchImpl: fakeFetch([
      ['/info', { data: { attributes: { name: 'Rug', symbol: 'RUG', holders: { count: 12, distribution_percentage: { top_10: '93.1' } }, gt_score: 10, is_honeypot: 'unknown' } } }],
      [`/tokens/${MINT}?include=top_pools`, {
        data: { attributes: { name: 'Rug', symbol: 'RUG', price_usd: '0.00001', fdv_usd: '50000', total_reserve_in_usd: '1200', volume_usd: { h24: '300' } } },
        included: [{ type: 'pool', attributes: { name: 'RUG / SOL', reserve_in_usd: '1200', pool_created_at: new Date(Date.now() - 36e5).toISOString(), price_change_percentage: { h24: '400' } } }],
      }],
      [(u, b) => b && b.method === 'getAccountInfo', mintAccount('Creator111111111111111111111111111111111111', null)],
    ]),
  });
  cfg.retries = 0;
  const r = await inspectToken(cfg, MINT);
  assert.equal(r.verdict.label, 'HIGH RISK');
  const byId = Object.fromEntries(r.checks.map((c) => [c.id, c.status]));
  assert.equal(byId.mint, 'fail');
  assert.equal(byId.freeze, 'pass');
  assert.equal(byId.liq, 'fail');
  assert.equal(byId.conc, 'warn');
  assert.equal(byId.age, 'warn');
  for (const f of r.facts) assert.ok(f.ref >= 1 && f.ref <= r.sources.length, `fact ${f.id} has a source`);
  assert.match(r.memo, /## Sources/);
  assert.match(r.memo, /CoinGecko/);
});

test('verdict thresholds', () => {
  assert.equal(verdictOf([{ status: 'pass' }, { status: 'warn' }]).label, 'LOWER RISK');
  assert.equal(verdictOf([{ status: 'warn' }, { status: 'warn' }]).label, 'CAUTION');
  assert.equal(verdictOf([{ status: 'fail' }]).label, 'HIGH RISK');
  // unknown liquidity on a fresh token must not read as lower risk
  assert.equal(verdictOf([{ id: 'mint', status: 'pass' }, { id: 'liq', status: 'unknown' }]).label, 'CAUTION');
});

test('listed token with freeze authority is a warning, not a failure', () => {
  const f = new Facts();
  const s = f.source('x', 'https://x');
  f.add('mintAuth', 'm', 'revoked', s);
  f.add('freezeAuth', 'f', 'Issuer1111111111111111111111111111111111111', s);
  const checks = runChecks(f, { coingeckoId: 'usd-coin' }, DEFAULT_RULES);
  assert.equal(checks.find((c) => c.id === 'freeze').status, 'warn');
});

function swapCfg(outAmount) {
  const cfg = makeConfig({
    fetchImpl: fakeFetch([
      [(u, b) => b && b.method === 'getAccountInfo' && b.params[0] === SOL_MINT, mintAccount(null, null, 9)],
      [(u, b) => b && b.method === 'getAccountInfo', mintAccount(null, null, 6)],
      ['/quote', { outAmount: String(outAmount), otherAmountThreshold: String(Math.floor(outAmount * 0.995)), priceImpactPct: '0.001', routePlan: [{ swapInfo: { label: 'Whirlpool' } }] }],
      ['/token_price/', { data: { attributes: { token_prices: { [SOL_MINT]: '100', [OUT]: '0.5' } } } }],
    ]),
  });
  cfg.retries = 0;
  return cfg;
}

test('swap at market price is ok', async () => {
  // 1 SOL = $100 -> 200 tokens at $0.5; quote 199 tokens = -0.5%
  const r = await checkSwap(swapCfg(199_000_000), SOL_MINT, OUT, 1);
  assert.equal(r.verdict, 'ok');
  assert.ok(Math.abs(r.deviationPct + 0.5) < 1e-9);
});

test('swap 10% below market is blocked', async () => {
  const r = await checkSwap(swapCfg(180_000_000), SOL_MINT, OUT, 1);
  assert.equal(r.verdict, 'block');
  assert.match(r.reasons[0], /worse than CoinGecko/);
});

test('scout drops thin pools before spending API calls', async () => {
  const cfg = makeConfig({
    fetchImpl: fakeFetch([
      ['/new_pools', { data: [
        { id: 'solana_P1', attributes: { name: 'A / SOL', reserve_in_usd: '100' }, relationships: { base_token: { data: { id: `solana_${MINT}` } } } },
        { id: 'solana_P2', attributes: { name: 'SOL / USDC', reserve_in_usd: '1000000' }, relationships: { base_token: { data: { id: `solana_${SOL_MINT}` } } } },
      ] }],
    ]),
  });
  cfg.retries = 0;
  const seen = new Set();
  const r = await scoutNewPools(cfg, { seen });
  assert.equal(r.candidates.length, 0);
  assert.equal(r.dropped.length, 1);
  assert.match(r.dropped[0].reasons[0], /Liquidity/);
  assert.equal(seen.size, 2);
  const again = await scoutNewPools(cfg, { seen });
  assert.equal(again.scanned, 0, 'seen pools are skipped on the next run');
});

test('MCP server lists three tools and rejects unknown methods', async () => {
  const { handle } = await import('../bin/mcp-server.js');
  const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.serverInfo.name, 'token-guard');
  const list = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((t) => t.name), ['inspect_token', 'check_swap', 'scout_new_pools']);
  const bad = await handle({ jsonrpc: '2.0', id: 3, method: 'nope' });
  assert.equal(bad.error.code, -32601);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});

test('ticker spoofing with a right-to-left override is caught and made visible', async () => {
  const name = '\u202eOWT';
  assert.equal(hasSpoofChars(name), true);
  assert.equal(safeText(name), '[U+202E]OWT');
  assert.equal(hasSpoofChars('BONK'), false);
  const cfg = makeConfig({
    fetchImpl: fakeFetch([
      ['/new_pools', { data: [
        { id: 'solana_S1', attributes: { name: `${name} / SOL`, reserve_in_usd: '90000' }, relationships: { base_token: { data: { id: `solana_${MINT}` } } } },
        { id: 'solana_C1', attributes: { name: 'BRUME / SOL', reserve_in_usd: '10' }, relationships: { base_token: { data: { id: 'solana_C1111111111111111111111111111111111111111' } } } },
        { id: 'solana_C2', attributes: { name: 'BRUME / SOL', reserve_in_usd: '20' }, relationships: { base_token: { data: { id: 'solana_C2222222222222222222222222222222222222222' } } } },
      ] }],
    ]),
  });
  cfg.retries = 0;
  const r = await scoutNewPools(cfg, {});
  const spoofed = r.dropped.find((d) => d.mint === MINT);
  assert.match(spoofed.reasons[0], /spoofing/);
  assert.equal(spoofed.pool, '[U+202E]OWT / SOL');
  assert.ok(r.dropped.filter((d) => d.pool === 'BRUME / SOL').every((d) => d.reasons.some((x) => /Copycat: 2/.test(x))));
});

test('a private RPC key never appears in a source link', () => {
  assert.equal(publicRpcLabel('https://mainnet.helius-rpc.com/?api-key=SECRET123'), 'https://mainnet.helius-rpc.com/(key hidden)');
  assert.equal(publicRpcLabel('https://x.solana-mainnet.quiknode.pro/SECRET456/'), 'https://x.solana-mainnet.quiknode.pro/(key hidden)');
  assert.equal(publicRpcLabel('https://api.mainnet-beta.solana.com'), 'https://api.mainnet-beta.solana.com');
});

test('missing token-level liquidity falls back to the sum of its pools, so a thin brand-new token still fails', async () => {
  const cfg = makeConfig({
    fetchImpl: fakeFetch([
      ['/info', { data: { attributes: { gt_score: 21 } } }],
      [`/tokens/${MINT}?include=top_pools`, {
        data: { attributes: { name: 'New', symbol: 'NEW', price_usd: '0.000001', fdv_usd: '1600', total_reserve_in_usd: null } },
        included: [
          { type: 'pool', attributes: { name: 'NEW / SOL', reserve_in_usd: '1000', pool_created_at: new Date().toISOString() } },
          { type: 'pool', attributes: { name: 'NEW / USDC', reserve_in_usd: '300' } },
        ],
      }],
      [(u, b) => b && b.method === 'getAccountInfo', mintAccount(null, null)],
    ]),
  });
  cfg.retries = 0;
  const r = await inspectToken(cfg, MINT);
  const liq = r.facts.find((f) => f.id === 'liquidity');
  assert.equal(liq.value, 1300);
  assert.equal(liq.label, 'Liquidity (sum of top pools)');
  assert.equal(r.checks.find((c) => c.id === 'liq').status, 'fail');
  assert.equal(r.verdict.label, 'HIGH RISK');
});
