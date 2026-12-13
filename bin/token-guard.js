#!/usr/bin/env node
// Token Guard CLI: inspect | swap-check | scout | watch
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeConfig, inspectToken, checkSwap, scoutNewPools, SOL_MINT, USDC_MINT } from '../src/core.js';
import { loadEnv } from '../src/env.js';
import { notify } from '../src/notify.js';

const HELP = `Token Guard: grounded Solana token checks (CoinGecko API + Solana RPC)

Usage:
  token-guard inspect <mint> [--json]
  token-guard swap-check <inputMint|SOL|USDC> <outputMint|SOL|USDC> <amount> [--max-deviation 2] [--json]
  token-guard scout [--limit 8] [--json]
  token-guard watch [--every 15] [--limit 8] [--state .token-guard-state.json] [--out briefs] [--always]

Env (.env): COINGECKO_API_KEY, COINGECKO_API_TIER (demo|pro), SOLANA_RPC_URL,
            DISCORD_WEBHOOK_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID`;

const alias = (m) => ({ SOL: SOL_MINT, USDC: USDC_MINT }[String(m).toUpperCase()] || m);

function parse(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[k] = next; i++; } else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parse(rest);
  const env = loadEnv();
  const cfg = makeConfig(env);

  if (!cmd || cmd === 'help' || flags.help) return console.log(HELP);

  if (cmd === 'inspect') {
    if (!pos[0]) throw new Error('inspect needs a mint address');
    const r = await inspectToken(cfg, alias(pos[0]));
    console.log(flags.json ? JSON.stringify(r, null, 2) : r.memo);
    process.exitCode = r.verdict.level === 'high-risk' ? 2 : 0;
    return;
  }

  if (cmd === 'swap-check') {
    if (pos.length < 3) throw new Error('swap-check needs <inputMint> <outputMint> <amount>');
    const r = await checkSwap(cfg, alias(pos[0]), alias(pos[1]), pos[2], {
      maxDeviationPct: flags['max-deviation'] ? Number(flags['max-deviation']) : 2,
      strict: Boolean(flags.strict),
    });
    console.log(flags.json ? JSON.stringify(r, null, 2) : r.memo);
    process.exitCode = r.verdict === 'block' ? 2 : 0;
    return;
  }

  if (cmd === 'scout') {
    const r = await scoutNewPools(cfg, { limit: Number(flags.limit || 8) });
    console.log(flags.json ? JSON.stringify(stripReports(r), null, 2) : r.brief);
    return;
  }

  if (cmd === 'watch') {
    const every = Math.max(3, Number(flags.every || 15));
    const statePath = flags.state || '.token-guard-state.json';
    const outDir = flags.out || 'briefs';
    mkdirSync(outDir, { recursive: true });
    const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { seen: [] };
    const seen = new Set(state.seen);
    console.log(`Watching new Solana pools every ${every} min. Ctrl+C to stop.`);
    for (;;) {
      try {
        const r = await scoutNewPools(cfg, { limit: Number(flags.limit || 8), seen });
        const stamp = new Date().toISOString();
        const file = join(outDir, `${stamp.slice(0, 10)}.md`);
        appendFileSync(file, `\n## ${stamp}\n\n${r.brief}\n`);
        console.log(`[${stamp}] scanned ${r.scanned}, passed ${r.candidates.length} -> ${file}`);
        if (r.candidates.length || flags.always) {
          const sent = await notify(env, `Token Guard scout ${stamp}\n${r.brief}`);
          if (sent.length) console.log('  notified:', sent.map((s) => `${s.channel}:${s.status}`).join(', '));
        }
        writeFileSync(statePath, JSON.stringify({ seen: [...seen].slice(-2000) }));
      } catch (e) {
        console.error(`[${new Date().toISOString()}] scout failed: ${e.message}`);
      }
      await new Promise((res) => setTimeout(res, every * 60_000));
    }
  }

  console.log(HELP);
  process.exitCode = 1;
}

function stripReports(r) {
  const slim = (x) => ({ ...x, report: x.report ? { verdict: x.report.verdict, checks: x.report.checks, sources: x.report.sources } : undefined });
  return { ...r, candidates: r.candidates.map(slim), dropped: r.dropped.map(slim) };
}

main().catch((e) => {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
});
