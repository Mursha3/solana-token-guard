// Token Guard core: grounded Solana token checks.
// Runs unchanged in Node 18+ and in the browser (uses global fetch only).
// Every number in a report is a "fact" that carries the URL of the data behind it.

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function isMint(s) {
  return typeof s === 'string' && BASE58.test(s.trim());
}

export function makeConfig(env = {}) {
  const key = env.COINGECKO_API_KEY || '';
  const tier = (env.COINGECKO_API_TIER || 'demo').toLowerCase();
  let onchainBase, coinsBase, headers = {};
  if (key && tier === 'pro') {
    onchainBase = 'https://pro-api.coingecko.com/api/v3/onchain';
    coinsBase = 'https://pro-api.coingecko.com/api/v3';
    headers = { 'x-cg-pro-api-key': key };
  } else if (key) {
    onchainBase = 'https://api.coingecko.com/api/v3/onchain';
    coinsBase = 'https://api.coingecko.com/api/v3';
    headers = { 'x-cg-demo-api-key': key };
  } else {
    // Keyless fallback: CoinGecko's public onchain API (GeckoTerminal), same paths and schema.
    onchainBase = 'https://api.geckoterminal.com/api/v2';
    coinsBase = 'https://api.coingecko.com/api/v3';
  }
  return {
    onchainBase,
    coinsBase,
    cgHeaders: headers,
    keyed: Boolean(key),
    // The official mainnet RPC refuses browser origins (403), so browsers start with PublicNode.
    rpcUrls: env.SOLANA_RPC_URL
      ? [env.SOLANA_RPC_URL]
      : typeof window !== 'undefined'
        ? ['https://solana-rpc.publicnode.com']
        : ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com'],
    get rpcUrl() {
      return this.rpcUrls[0];
    },
    jupiterQuoteUrl: env.JUPITER_QUOTE_URL || 'https://lite-api.jup.ag/swap/v1/quote',
    retries: 3,
    cgPerMinute: key && tier === 'pro' ? 400 : 25,
    fetchImpl: env.fetchImpl || ((...a) => fetch(...a)),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Client-side rate limiter for CoinGecko hosts (free tiers allow about 30 calls a minute).
const callLog = new Map();
async function throttle(cfg, url) {
  let host;
  try {
    host = new URL(url).host;
  } catch {
    return;
  }
  if (!/coingecko\.com|geckoterminal\.com/.test(host)) return;
  const limit = cfg.cgPerMinute ?? 25;
  for (;;) {
    const now = Date.now();
    const log = (callLog.get(host) || []).filter((t) => now - t < 60_000);
    if (log.length < limit) {
      log.push(now);
      callLog.set(host, log);
      return;
    }
    await sleep(60_000 - (now - log[0]) + 50);
  }
}

const BACKOFF = [2000, 5000, 10000, 15000];

async function getJson(cfg, url, opts = {}) {
  let lastErr;
  for (let i = 0; i <= cfg.retries; i++) {
    try {
      await throttle(cfg, url);
      const res = await cfg.fetchImpl(url, opts);
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(res.status === 429 ? `Rate limited by ${new URL(url).host}; try again in a minute` : `HTTP ${res.status} from ${redact(url)}`);
        if (i < cfg.retries) await sleep(BACKOFF[i] ?? 15000);
        continue;
      }
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} from ${redact(url)}`), { fatal: true });
      return await res.json();
    } catch (e) {
      if (e && e.fatal) throw e;
      // Browsers report a 429 without CORS headers as a network error ("Failed to fetch").
      lastErr = /fetch/i.test(e?.message || '') ? new Error(`Network or rate-limit error from ${new URL(url).host}; try again in a minute`) : e;
      if (i < cfg.retries) await sleep(BACKOFF[i] ?? 15000);
    }
  }
  throw lastErr;
}

function redact(url) {
  let host = '';
  try { host = new URL(url).host; } catch { /* not a URL */ }
  if (/coingecko\.com$|geckoterminal\.com$|jup\.ag$/.test(host)) return String(url).replace(/(api[_-]?key=)[^&]+/i, '$1***');
  return publicRpcLabel(url); // RPC URLs may carry a key in the path
}

// Bidi overrides and zero-width characters are used to spoof tickers (e.g. U+202E flips "TWO" into "OWT").
const SPOOF_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
export function hasSpoofChars(s) {
  return typeof s === 'string' && new RegExp(SPOOF_CHARS.source).test(s);
}
export function safeText(s) {
  if (s === null || s === undefined) return s;
  return String(s).replace(SPOOF_CHARS, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);
}

// Private RPC URLs often carry an API key in the path or query; never print it in sources.
export function publicRpcLabel(url) {
  try {
    const u = new URL(url);
    const keyed = u.search || u.pathname.replace(/\/+$/, '').length > 1;
    return keyed ? `${u.protocol}//${u.host}/(key hidden)` : `${u.protocol}//${u.host}`;
  } catch {
    return 'custom RPC';
  }
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// ---------- facts (grounding) ----------

export class Facts {
  constructor() {
    this.items = [];
    this.sources = [];
  }
  source(name, url) {
    const clean = redact(url);
    let idx = this.sources.findIndex((s) => s.url === clean);
    if (idx === -1) {
      this.sources.push({ name, url: clean });
      idx = this.sources.length - 1;
    }
    return idx + 1;
  }
  add(id, label, value, srcRef, fmt) {
    const f = { id, label, value, display: fmt ? fmt(value) : String(value), ref: srcRef };
    this.items.push(f);
    return f;
  }
  get(id) {
    return this.items.find((f) => f.id === id);
  }
}

export const fmtUsd = (v) => {
  if (v === null || v === undefined) return 'n/a';
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  if (a >= 1) return `$${v.toFixed(2)}`;
  if (a === 0) return '$0';
  return `$${v.toPrecision(3)}`;
};
export const fmtPct = (v) => (v === null || v === undefined ? 'n/a' : `${Number(v).toFixed(2)}%`);

// ---------- data fetchers ----------

export async function fetchOnchainToken(cfg, mint) {
  const url = `${cfg.onchainBase}/networks/solana/tokens/${mint}?include=top_pools`;
  return { url, json: await getJson(cfg, url, { headers: cfg.cgHeaders }) };
}

export async function fetchOnchainTokenInfo(cfg, mint) {
  const url = `${cfg.onchainBase}/networks/solana/tokens/${mint}/info`;
  return { url, json: await getJson(cfg, url, { headers: cfg.cgHeaders }) };
}

export async function fetchCoin(cfg, coinId) {
  const url = `${cfg.coinsBase}/coins/${encodeURIComponent(coinId)}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`;
  return { url, json: await getJson(cfg, url, { headers: cfg.cgHeaders }) };
}

export async function fetchTokenPrices(cfg, mints) {
  const url = `${cfg.onchainBase}/simple/networks/solana/token_price/${mints.join(',')}`;
  const json = await getJson(cfg, url, { headers: cfg.cgHeaders });
  const raw = json?.data?.attributes?.token_prices || {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) out[k] = num(v);
  // keys may come back lower-cased; map back to the requested mints
  for (const m of mints) {
    if (out[m] === undefined) {
      const hit = Object.keys(raw).find((k) => k.toLowerCase() === m.toLowerCase());
      if (hit) out[m] = num(raw[hit]);
    }
  }
  return { url, prices: out };
}

export async function fetchNewPools(cfg, page = 1) {
  const url = `${cfg.onchainBase}/networks/solana/new_pools?include=base_token&page=${page}`;
  return { url, json: await getJson(cfg, url, { headers: cfg.cgHeaders }) };
}

export async function rpc(cfg, method, params) {
  let lastErr;
  for (const url of cfg.rpcUrls) {
    try {
      const json = await getJson({ ...cfg, retries: Math.min(cfg.retries, 1) }, url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (json.error) throw new Error(`Solana RPC ${method}: ${json.error.message}`);
      cfg.lastRpcUrl = url;
      return json.result;
    } catch (e) {
      lastErr = e; // try the next endpoint
    }
  }
  throw lastErr;
}

export async function fetchMintAccount(cfg, mint) {
  const result = await rpc(cfg, 'getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  const v = result?.value;
  if (!v) return null;
  const parsed = v.data?.parsed;
  if (!parsed || parsed.type !== 'mint') return { notMint: true, owner: v.owner };
  return {
    program: v.owner,
    decimals: parsed.info.decimals,
    supplyRaw: parsed.info.supply,
    mintAuthority: parsed.info.mintAuthority,
    freezeAuthority: parsed.info.freezeAuthority,
    slot: result.context?.slot,
  };
}

export async function fetchJupiterQuote(cfg, inputMint, outputMint, amountRaw, slippageBps = 50) {
  const url = `${cfg.jupiterQuoteUrl}?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountRaw}&slippageBps=${slippageBps}`;
  return { url, json: await getJson(cfg, url) };
}

// ---------- human links ----------

export const links = {
  solscanToken: (m) => `https://solscan.io/token/${m}`,
  geckoTerminalToken: (m) => `https://www.geckoterminal.com/solana/tokens/${m}`,
  coingeckoCoin: (id) => `https://www.coingecko.com/en/coins/${id}`,
};

// ---------- inspect ----------

export const DEFAULT_RULES = {
  minLiquidityUsd: 10000,
  maxTop10Pct: 50,
  minPoolAgeHours: 24,
  maxFdvToLiquidity: 200,
  minGtScore: 30,
};

/**
 * Inspect one SPL token. Returns { token, facts, checks, verdict, memo }.
 * Data: CoinGecko onchain API (token, info, pools), CoinGecko coins API (when listed),
 * Solana RPC getAccountInfo (authorities verified onchain).
 */
export async function inspectToken(cfg, mint, rules = {}) {
  rules = { ...DEFAULT_RULES, ...rules };
  mint = String(mint).trim();
  if (!isMint(mint)) throw new Error(`Not a Solana address: ${mint}`);
  const facts = new Facts();
  const notes = [];

  const [tokRes, infoRes, mintRes] = await Promise.allSettled([
    fetchOnchainToken(cfg, mint),
    fetchOnchainTokenInfo(cfg, mint),
    fetchMintAccount(cfg, mint),
  ]);

  const token = { mint, name: null, symbol: null, coingeckoId: null };

  // Onchain market data
  if (tokRes.status === 'fulfilled') {
    const a = tokRes.value.json?.data?.attributes || {};
    const s = facts.source('CoinGecko onchain API: token', tokRes.value.url);
    token.name = a.name;
    token.symbol = a.symbol;
    token.coingeckoId = a.coingecko_coin_id || null;
    facts.add('price', 'Price', num(a.price_usd), s, fmtUsd);
    facts.add('fdv', 'Fully diluted value', num(a.fdv_usd), s, fmtUsd);
    if (num(a.market_cap_usd) !== null) facts.add('mcap', 'Market cap', num(a.market_cap_usd), s, fmtUsd);
    const pools = (tokRes.value.json?.included || []).filter((x) => x.type === 'pool');
    const poolReserves = pools.map((p) => num(p.attributes?.reserve_in_usd)).filter((x) => x !== null);
    if (num(a.total_reserve_in_usd) !== null) facts.add('liquidity', 'Liquidity (all pools)', num(a.total_reserve_in_usd), s, fmtUsd);
    else if (poolReserves.length) facts.add('liquidity', 'Liquidity (sum of top pools)', poolReserves.reduce((x, y) => x + y, 0), s, fmtUsd);
    else facts.add('liquidity', 'Liquidity (all pools)', null, s, fmtUsd);
    facts.add('vol24', 'Volume 24h', num(a.volume_usd?.h24), s, fmtUsd);
    if (pools.length) {
      const top = pools[0].attributes || {};
      facts.add('topPool', 'Top pool', `${top.name} (${fmtUsd(num(top.reserve_in_usd))})`, s);
      const created = pools.map((p) => p.attributes?.pool_created_at).filter(Boolean).map((d) => Date.parse(d));
      if (created.length) {
        const oldest = Math.min(...created);
        const hours = (Date.now() - oldest) / 36e5;
        facts.add('poolAgeH', 'Oldest top pool age', hours, s, (h) => (h >= 48 ? `${(h / 24).toFixed(0)} days` : `${h.toFixed(1)} h`));
      }
      const ch = num(top.price_change_percentage?.h24);
      if (ch !== null) facts.add('chg24', 'Price change 24h (top pool)', ch, s, fmtPct);
    }
  } else {
    notes.push(`Market data unavailable: ${tokRes.reason?.message || tokRes.reason}`);
  }

  // Token info: holders, authorities as indexed, honeypot flag, score
  if (infoRes.status === 'fulfilled') {
    const a = infoRes.value.json?.data?.attributes || {};
    const s = facts.source('CoinGecko onchain API: token info', infoRes.value.url);
    token.name = token.name || a.name;
    token.symbol = token.symbol || a.symbol;
    token.coingeckoId = token.coingeckoId || a.coingecko_coin_id || null;
    if (a.holders?.count != null) facts.add('holders', 'Holders', num(a.holders.count), s, (v) => v.toLocaleString('en-US'));
    const top10 = num(a.holders?.distribution_percentage?.top_10);
    if (top10 !== null) facts.add('top10', 'Top 10 holders share', top10, s, fmtPct);
    if (a.gt_score != null) facts.add('gtScore', 'GeckoTerminal trust score', num(a.gt_score), s, (v) => `${v.toFixed(0)}/100`);
    if (a.is_honeypot) facts.add('honeypot', 'Honeypot flag', a.is_honeypot, s);
    if (a.categories?.length) facts.add('categories', 'Categories', a.categories.join(', '), s);
    if (a.twitter_handle) facts.add('twitter', 'X account', `@${a.twitter_handle}`, s);
  } else {
    notes.push(`Token info unavailable: ${infoRes.reason?.message || infoRes.reason}`);
  }

  // Onchain authorities straight from the Solana mint account
  let mintAcc = null;
  if (mintRes.status === 'fulfilled' && mintRes.value && !mintRes.value.notMint) {
    mintAcc = mintRes.value;
    const s = facts.source('Solana RPC getAccountInfo (mint account)', `${publicRpcLabel(cfg.lastRpcUrl || cfg.rpcUrl)}#getAccountInfo:${mint}`);
    facts.add('mintAuth', 'Mint authority (onchain)', mintAcc.mintAuthority || 'revoked', s);
    facts.add('freezeAuth', 'Freeze authority (onchain)', mintAcc.freezeAuthority || 'revoked', s);
    facts.add('decimals', 'Decimals', mintAcc.decimals, s);
    facts.add(
      'program',
      'Token program',
      mintAcc.program === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' ? 'Token-2022' : 'SPL Token',
      s,
    );
  } else if (mintRes.status === 'fulfilled' && mintRes.value?.notMint) {
    throw new Error(`${mint} is not a token mint (owner ${mintRes.value.owner})`);
  } else {
    notes.push(`Solana RPC unavailable: ${mintRes.reason?.message || 'account not found'}`);
  }

  // CoinGecko coin page when the token is listed
  if (token.coingeckoId) {
    try {
      const c = await fetchCoin(cfg, token.coingeckoId);
      const s = facts.source('CoinGecko API: coin', c.url);
      const m = c.json?.market_data || {};
      if (m.market_cap_rank != null) facts.add('rank', 'CoinGecko market cap rank', m.market_cap_rank, s, (v) => `#${v}`);
      if (m.price_change_percentage_7d != null) facts.add('chg7d', 'Price change 7d', num(m.price_change_percentage_7d), s, fmtPct);
      if (m.ath_change_percentage?.usd != null) facts.add('fromAth', 'Distance from all-time high', num(m.ath_change_percentage.usd), s, fmtPct);
    } catch (e) {
      notes.push(`CoinGecko coin data unavailable: ${e.message}`);
    }
  }

  token.rawName = token.name ?? null;
  token.rawSymbol = token.symbol ?? null;
  token.name = safeText(token.name);
  token.symbol = safeText(token.symbol);
  const checks = runChecks(facts, token, rules);
  const verdict = verdictOf(checks);
  const report = { token, facts: facts.items, sources: facts.sources, checks, verdict, notes, rules, generatedAt: new Date().toISOString() };
  report.memo = renderMemo(report);
  return report;
}

export function runChecks(facts, token, rules) {
  const v = (id) => facts.get(id)?.value;
  const listed = Boolean(token.coingeckoId);
  const out = [];
  const add = (id, title, status, detail, evidence = []) => out.push({ id, title, status, detail, evidence });

  if (token.rawName !== undefined || token.rawSymbol !== undefined) {
    const spoof = hasSpoofChars(token.rawName) || hasSpoofChars(token.rawSymbol);
    add('spoof', 'Name spoofing', spoof ? 'fail' : 'pass', spoof ? `Name or ticker hides invisible or direction-flipping characters: ${safeText(token.rawSymbol)} / ${safeText(token.rawName)}` : 'No hidden characters in name or ticker');
  }

  const mintAuth = v('mintAuth');
  if (mintAuth === undefined) add('mint', 'Supply can be inflated', 'unknown', 'Mint account not read');
  else if (mintAuth === 'revoked') add('mint', 'Supply can be inflated', 'pass', 'Mint authority is revoked', ['mintAuth']);
  else add('mint', 'Supply can be inflated', listed ? 'warn' : 'fail', `Mint authority is live: ${mintAuth}${listed ? ' (listed on CoinGecko)' : ''}`, ['mintAuth']);

  const freeze = v('freezeAuth');
  if (freeze === undefined) add('freeze', 'Balances can be frozen', 'unknown', 'Mint account not read');
  else if (freeze === 'revoked') add('freeze', 'Balances can be frozen', 'pass', 'Freeze authority is revoked', ['freezeAuth']);
  else add('freeze', 'Balances can be frozen', listed ? 'warn' : 'fail', `Freeze authority is live: ${freeze}${listed ? ' (normal for regulated stablecoins)' : ''}`, ['freezeAuth']);

  const liq = v('liquidity');
  if (liq == null) add('liq', 'Enough liquidity', 'unknown', 'No liquidity data');
  else add('liq', 'Enough liquidity', liq >= rules.minLiquidityUsd ? 'pass' : 'fail', `${fmtUsd(liq)} vs minimum ${fmtUsd(rules.minLiquidityUsd)}`, ['liquidity']);

  const top10 = v('top10');
  if (top10 == null) add('conc', 'Holder concentration', 'unknown', 'No holder data');
  else add('conc', 'Holder concentration', top10 <= rules.maxTop10Pct ? 'pass' : 'warn', `Top 10 hold ${fmtPct(top10)} (limit ${rules.maxTop10Pct}%)`, ['top10']);

  const age = v('poolAgeH');
  if (age == null) add('age', 'Pool age', 'unknown', 'No pool age data');
  else add('age', 'Pool age', age >= rules.minPoolAgeHours ? 'pass' : 'warn', `Oldest top pool is ${facts.get('poolAgeH').display} old`, ['poolAgeH']);

  const fdv = v('fdv');
  if (fdv != null && liq) {
    const ratio = fdv / liq;
    add('fdvliq', 'Valuation vs liquidity', ratio <= rules.maxFdvToLiquidity ? 'pass' : 'warn', `FDV is ${ratio.toFixed(0)}x liquidity (limit ${rules.maxFdvToLiquidity}x)`, ['fdv', 'liquidity']);
  }

  const hp = v('honeypot');
  if (hp === 'yes') add('honeypot', 'Honeypot', 'fail', 'Flagged as a honeypot (sells may fail)', ['honeypot']);
  else if (hp === 'no') add('honeypot', 'Honeypot', 'pass', 'Not flagged as a honeypot', ['honeypot']);

  const score = v('gtScore');
  if (score != null) add('score', 'Trust score', score >= rules.minGtScore ? 'pass' : 'warn', `${score.toFixed(0)}/100 (minimum ${rules.minGtScore})`, ['gtScore']);

  return out;
}

export const CORE_CHECKS = ['mint', 'freeze', 'liq'];

export function verdictOf(checks) {
  const fails = checks.filter((c) => c.status === 'fail').length;
  const warns = checks.filter((c) => c.status === 'warn').length;
  const unknown = checks.filter((c) => c.status === 'unknown').length;
  // Missing data is never a good sign: unknown core facts cap the verdict at CAUTION.
  const coreUnknown = checks.some((c) => c.status === 'unknown' && CORE_CHECKS.includes(c.id));
  if (fails) return { level: 'high-risk', label: 'HIGH RISK', fails, warns, unknown };
  if (warns >= 2 || unknown >= 2 || coreUnknown) return { level: 'caution', label: 'CAUTION', fails, warns, unknown };
  return { level: 'lower-risk', label: 'LOWER RISK', fails, warns, unknown };
}

const ICON = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', unknown: '----' };

export function renderMemo(r) {
  const t = r.token;
  const lines = [];
  lines.push(`# ${t.name || 'Unknown token'} (${t.symbol || '?'}): ${r.verdict.label}`);
  lines.push('');
  lines.push(`Mint: \`${t.mint}\` | [Solscan](${links.solscanToken(t.mint)}) | [GeckoTerminal](${links.geckoTerminalToken(t.mint)})${t.coingeckoId ? ` | [CoinGecko](${links.coingeckoCoin(t.coingeckoId)})` : ''}`);
  lines.push(`Generated ${r.generatedAt}. Not financial advice: a checklist of verifiable facts.`);
  lines.push('');
  lines.push('## Checks');
  for (const c of r.checks) lines.push(`- **${ICON[c.status]}** ${c.title}: ${c.detail}${c.evidence.length ? ' ' + [...new Set(c.evidence.map((id) => refOf(r, id)))].join('') : ''}`);
  lines.push('');
  lines.push('## Data');
  for (const f of r.facts) lines.push(`- ${f.label}: ${f.display} [${f.ref}]`);
  if (r.notes.length) {
    lines.push('');
    lines.push('## Gaps');
    for (const n of r.notes) lines.push(`- ${n}`);
  }
  lines.push('');
  lines.push('## Sources');
  r.sources.forEach((s, i) => lines.push(`[${i + 1}] ${s.name}: ${s.url}`));
  lines.push('');
  lines.push('Market data by CoinGecko (https://www.coingecko.com/en/api). Onchain authorities read from Solana mainnet.');
  return lines.join('\n');
}

function refOf(r, factId) {
  const f = r.facts.find((x) => x.id === factId);
  return f ? `[${f.ref}]` : '';
}

// ---------- swap check ----------

/**
 * Compare a Jupiter quote with CoinGecko market prices before an agent trades.
 * amount is in UI units of inputMint (e.g. 0.5 SOL).
 * Returns { verdict: 'ok'|'warn'|'block', deviationPct, ... , memo }.
 */
export async function checkSwap(cfg, inputMint, outputMint, amount, opts = {}) {
  const maxDeviationPct = opts.maxDeviationPct ?? 2;
  const slippageBps = opts.slippageBps ?? 50;
  if (!isMint(inputMint) || !isMint(outputMint)) throw new Error('inputMint and outputMint must be Solana addresses');
  const amt = Number(amount);
  if (!(amt > 0)) throw new Error('amount must be a positive number');
  const facts = new Facts();

  const [inAcc, outAcc] = await Promise.all([fetchMintAccount(cfg, inputMint), fetchMintAccount(cfg, outputMint)]);
  if (!inAcc || inAcc.notMint || !outAcc || outAcc.notMint) throw new Error('Could not read both mint accounts on Solana');
  const rpcSrc = facts.source('Solana RPC getAccountInfo (decimals)', `${publicRpcLabel(cfg.lastRpcUrl || cfg.rpcUrl)}#getAccountInfo`);
  facts.add('inDecimals', 'Input decimals', inAcc.decimals, rpcSrc);
  facts.add('outDecimals', 'Output decimals', outAcc.decimals, rpcSrc);

  const amountRaw = BigInt(Math.round(amt * 10 ** inAcc.decimals)).toString();
  const [quote, px] = await Promise.all([
    fetchJupiterQuote(cfg, inputMint, outputMint, amountRaw, slippageBps),
    fetchTokenPrices(cfg, [inputMint, outputMint]),
  ]);
  const qs = facts.source('Jupiter quote API', quote.url);
  const ps = facts.source('CoinGecko onchain API: token prices', px.url);

  const outUi = Number(quote.json.outAmount) / 10 ** outAcc.decimals;
  const minOutUi = Number(quote.json.otherAmountThreshold) / 10 ** outAcc.decimals;
  const impact = num(quote.json.priceImpactPct);
  facts.add('outAmount', 'Quoted output', outUi, qs, (v) => v.toPrecision(8));
  facts.add('minOut', 'Minimum output after slippage', minOutUi, qs, (v) => v.toPrecision(8));
  if (impact !== null) facts.add('impact', 'Quoted price impact', impact * 100, qs, fmtPct);
  const route = (quote.json.routePlan || []).map((r) => r.swapInfo?.label).filter(Boolean).join(' > ');
  if (route) facts.add('route', 'Route', route, qs);

  const pIn = px.prices[inputMint];
  const pOut = px.prices[outputMint];
  facts.add('priceIn', 'Market price (input)', pIn ?? null, ps, fmtUsd);
  facts.add('priceOut', 'Market price (output)', pOut ?? null, ps, fmtUsd);

  let verdict = 'warn';
  let deviationPct = null;
  const reasons = [];
  if (pIn && pOut) {
    const valueIn = amt * pIn;
    const valueOut = outUi * pOut;
    deviationPct = (valueOut / valueIn - 1) * 100;
    facts.add('valueIn', 'Market value sent', valueIn, ps, fmtUsd);
    facts.add('valueOut', 'Market value received', valueOut, ps, fmtUsd);
    facts.add('deviation', 'Quote vs market', deviationPct, ps, fmtPct);
    if (deviationPct < -maxDeviationPct) {
      verdict = 'block';
      reasons.push(`Quote is ${fmtPct(-deviationPct)} worse than CoinGecko market value (limit ${maxDeviationPct}%)`);
    } else {
      verdict = 'ok';
      reasons.push(`Quote is within ${maxDeviationPct}% of CoinGecko market value`);
    }
  } else {
    reasons.push('No CoinGecko price for one side; cannot verify the quote');
  }
  if (outAcc.freezeAuthority) reasons.push(`Output token has a live freeze authority (${outAcc.freezeAuthority})`);
  if (outAcc.mintAuthority) reasons.push(`Output token has a live mint authority (${outAcc.mintAuthority})`);
  if (verdict === 'ok' && (outAcc.freezeAuthority || outAcc.mintAuthority) && opts.strict) verdict = 'warn';

  const res = { inputMint, outputMint, amount: amt, verdict, deviationPct, reasons, facts: facts.items, sources: facts.sources, generatedAt: new Date().toISOString() };
  res.memo = [
    `# Swap check: ${verdict.toUpperCase()}`,
    '',
    `${amt} of \`${inputMint}\` -> \`${outputMint}\``,
    '',
    ...reasons.map((x) => `- ${x}`),
    '',
    '## Data',
    ...facts.items.map((f) => `- ${f.label}: ${f.display} [${f.ref}]`),
    '',
    '## Sources',
    ...facts.sources.map((s, i) => `[${i + 1}] ${s.name}: ${s.url}`),
    '',
    'Market prices by CoinGecko (https://www.coingecko.com/en/api).',
  ].join('\n');
  return res;
}

// ---------- new pool scout ----------

/**
 * Screen the newest Solana pools. Returns { candidates, dropped, brief }.
 * Each kept token passed every hard rule; dropped ones carry their reasons.
 */
export async function scoutNewPools(cfg, opts = {}) {
  const rules = { ...DEFAULT_RULES, minLiquidityUsd: 5000, minPoolAgeHours: 0, ...(opts.rules || {}) };
  const limit = opts.limit ?? 8;
  const seen = opts.seen || new Set();
  const { url, json } = await fetchNewPools(cfg, 1);
  const pools = (json.data || []).filter((p) => !seen.has(p.id));
  const byToken = new Map();
  for (const p of pools) {
    const base = p.relationships?.base_token?.data?.id?.replace(/^solana_/, '');
    if (!base || base === SOL_MINT || base === USDC_MINT || byToken.has(base)) continue;
    byToken.set(base, p);
  }
  const candidates = [];
  const dropped = [];
  // Cheap pre-filter on pool data before spending API calls
  const queue = [];
  const symCount = new Map();
  for (const p of byToken.values()) {
    const sym = String(p.attributes?.name || '').split(' / ')[0].trim().toUpperCase();
    symCount.set(sym, (symCount.get(sym) || 0) + 1);
  }
  for (const [mint, p] of byToken) {
    const a = p.attributes || {};
    const sym = String(a.name || '').split(' / ')[0].trim().toUpperCase();
    const copycat = symCount.get(sym) > 1 ? [`Copycat: ${symCount.get(sym)} new tokens use the ticker ${safeText(sym)} in this batch`] : [];
    if (hasSpoofChars(a.name)) {
      dropped.push({ mint, pool: safeText(a.name), poolId: p.id, reasons: ['Name hides invisible or direction-flipping characters (ticker spoofing)', ...copycat] });
      continue;
    }
    p.copycat = copycat;
    const reserve = num(a.reserve_in_usd);
    if (reserve !== null && reserve < rules.minLiquidityUsd) {
      dropped.push({ mint, pool: safeText(a.name), poolId: p.id, reasons: [`Liquidity ${fmtUsd(reserve)} < ${fmtUsd(rules.minLiquidityUsd)}`, ...copycat] });
      continue;
    }
    queue.push([mint, p]);
  }
  for (const [mint, p] of queue.slice(0, limit)) {
    try {
      const r = await inspectToken(cfg, mint, rules);
      const hard = r.checks.filter((c) => c.status === 'fail' || (c.status === 'unknown' && CORE_CHECKS.includes(c.id)));
      const entry = { mint, pool: safeText(p.attributes?.name), poolId: p.id, verdict: r.verdict.label, report: r };
      if (hard.length) dropped.push({ ...entry, reasons: [...hard.map((c) => (c.status === 'unknown' ? `${c.title}: ${c.detail}` : c.detail)), ...p.copycat] });
      else candidates.push({ ...entry, reasons: [...r.checks.filter((c) => c.status !== 'pass').map((c) => `${c.status}: ${c.detail}`), ...p.copycat] });
    } catch (e) {
      dropped.push({ mint, pool: safeText(p.attributes?.name), poolId: p.id, reasons: [`Could not inspect: ${e.message}`] });
    }
  }
  for (const [mint, p] of queue.slice(limit)) dropped.push({ mint, pool: safeText(p.attributes?.name), poolId: p.id, reasons: ['Not inspected this run (rate budget)'], deferred: true });
  for (const p of pools) seen.add(p.id);
  const brief = renderScoutBrief({ url, candidates, dropped, scanned: pools.length });
  return { source: url, scanned: pools.length, candidates, dropped, brief, generatedAt: new Date().toISOString() };
}

export function renderScoutBrief({ url, candidates, dropped, scanned }) {
  const L = [];
  L.push(`New Solana pools scanned: ${scanned}. Passed hard rules: ${candidates.length}. Dropped: ${dropped.filter((d) => !d.deferred).length}.`);
  for (const c of candidates) {
    const f = (id) => c.report.facts.find((x) => x.id === id)?.display ?? 'n/a';
    L.push(`- ${c.report.token.symbol || '?'} (${c.pool}) ${c.verdict}: liquidity ${f('liquidity')}, top10 ${f('top10')}, age ${f('poolAgeH')}. ${links.geckoTerminalToken(c.mint)}`);
    for (const r of c.reasons) L.push(`    ${r}`);
  }
  const shown = dropped.filter((d) => !d.deferred).slice(0, 5);
  if (shown.length) {
    L.push('Dropped (first 5):');
    for (const d of shown) L.push(`- ${d.pool || d.mint}: ${d.reasons.join('; ')}`);
  }
  L.push(`Source: ${url}. Market data by CoinGecko.`);
  return L.join('\n');
}
