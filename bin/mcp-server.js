#!/usr/bin/env node
// Token Guard MCP server (stdio, zero dependencies).
// Gives any MCP client (Claude Code, Claude Desktop, Cursor, Solana Agent Kit hosts)
// three grounded tools: inspect_token, check_swap, scout_new_pools.
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeConfig, inspectToken, checkSwap, scoutNewPools, SOL_MINT, USDC_MINT } from '../src/core.js';
import { loadEnv } from '../src/env.js';

const cfg = makeConfig(loadEnv());
const alias = (m) => ({ SOL: SOL_MINT, USDC: USDC_MINT }[String(m).toUpperCase()] || m);

export const TOOLS = [
  {
    name: 'inspect_token',
    description:
      'Due-diligence check of a Solana SPL token. Reads CoinGecko market and holder data and the mint account on Solana (mint/freeze authority). Returns a verdict (HIGH RISK / CAUTION / LOWER RISK), pass/warn/fail checks, and a memo where every figure cites its source URL. Quote numbers only from this output.',
    inputSchema: {
      type: 'object',
      properties: { mint: { type: 'string', description: 'Token mint address (base58), or SOL / USDC' } },
      required: ['mint'],
    },
  },
  {
    name: 'check_swap',
    description:
      'Call BEFORE executing a Solana swap. Compares a live Jupiter quote with CoinGecko market prices and returns ok / warn / block with the deviation in percent. Do not execute when the verdict is block.',
    inputSchema: {
      type: 'object',
      properties: {
        inputMint: { type: 'string', description: 'Mint you sell (or SOL / USDC)' },
        outputMint: { type: 'string', description: 'Mint you buy (or SOL / USDC)' },
        amount: { type: 'number', description: 'Amount of inputMint in UI units, e.g. 0.5' },
        maxDeviationPct: { type: 'number', description: 'Block when the quote is worse than market by more than this (default 2)' },
      },
      required: ['inputMint', 'outputMint', 'amount'],
    },
  },
  {
    name: 'scout_new_pools',
    description:
      'Screen the newest Solana pools from CoinGecko onchain data and drop obvious risks (thin liquidity, live mint or freeze authority, honeypot). Returns a short brief with reasons and links.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'Max tokens to inspect in depth (default 6)' } },
    },
  },
];

export async function callTool(name, args = {}) {
  if (name === 'inspect_token') {
    const r = await inspectToken(cfg, alias(args.mint));
    return `${r.memo}\n\n<json>${JSON.stringify({ verdict: r.verdict, checks: r.checks })}</json>`;
  }
  if (name === 'check_swap') {
    const r = await checkSwap(cfg, alias(args.inputMint), alias(args.outputMint), args.amount, { maxDeviationPct: args.maxDeviationPct ?? 2 });
    return `${r.memo}\n\n<json>${JSON.stringify({ verdict: r.verdict, deviationPct: r.deviationPct, reasons: r.reasons })}</json>`;
  }
  if (name === 'scout_new_pools') {
    const r = await scoutNewPools(cfg, { limit: args.limit ?? 6 });
    return r.brief;
  }
  throw new Error(`Unknown tool: ${name}`);
}

const PROTOCOL = '2025-06-18';

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: params?.protocolVersion || PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'token-guard', version: '0.1.0' },
        instructions: 'Grounded Solana token checks. Cite the [n] sources from tool output; never invent figures.',
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call':
      try {
        const text = await callTool(params?.name, params?.arguments || {});
        return reply({ content: [{ type: 'text', text }] });
      } catch (e) {
        return reply({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
      }
    default:
      if (id === undefined || id === null) return null; // notification
      return fail(-32601, `Method not found: ${method}`);
  }
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rl = createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      return;
    }
    const out = await handle(msg);
    if (out) process.stdout.write(JSON.stringify(out) + '\n');
  });
}

export { handle };
