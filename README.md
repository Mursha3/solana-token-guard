# Token Guard

**Grounded Solana token due diligence and a swap guard for AI agents.** Before you or your agent buys a token, Token Guard reads live CoinGecko market data and the token's mint account on Solana, then returns a verdict where every number links to the data behind it.

- **Live demo:** https://mursha3.github.io/solana-token-guard/web/ (no install, runs in the browser, served straight from this repo)
- **Demo video (90 s):** [YouTube](https://youtu.be/35Ypswx4E0U) (also in the repo: [docs/demo.mp4](docs/demo.mp4))
- **Track:** Long Tail hackathon, AI Agents (Coingecko x Superteam)
- **Built:** 13 to 15 Dec 2026, from scratch during the hackathon

![Inspect a token](docs/inspect.png)

## The problem

AI trading agents are good at talking and bad at numbers. Ask one about a token and it will happily invent liquidity, holder counts or "audits". Rugs on Solana usually show up in a few verifiable facts: a live mint authority, a live freeze authority, thin liquidity, a handful of wallets holding most of the supply, a pool that is two hours old. Token Guard checks exactly those facts and nothing it cannot cite.

## What it does

| Tool | What you get |
|---|---|
| `inspect_token` | Verdict (HIGH RISK / CAUTION / LOWER RISK), pass/warn/fail checks, and a Markdown memo in which every figure has a `[n]` link to the API response it came from |
| `check_swap` | Before an agent trades: compares a live Jupiter quote with CoinGecko market prices and returns `ok`, `warn` or `block` with the gap in percent |
| `scout_new_pools` | Screens the newest Solana pools, drops thin liquidity, live mint or freeze authority, honeypots and spoofed tickers, flags copycat tickers, and writes a short brief with reasons |
| `watch` (CLI) | Runs the scout on its own every N minutes, de-duplicates pools, saves daily briefs and posts hits to Discord or Telegram |

Three ways to use it:

1. **MCP server** for Claude Code, Claude Desktop, Cursor or any MCP client, so the agent answers from data, not memory.
2. **CLI** for scripts and cron (`token-guard inspect <mint>` exits with code 2 on HIGH RISK, `swap-check` exits 2 on `block`, so a bot can gate trades on it).
3. **Web app** with read-only Phantom connect: scan the tokens in your wallet and inspect each one.

Design rules:

- **No figure without a source.** Each fact carries the URL of the response it came from; the memo ends with a numbered source list.
- **Missing data is never a good sign.** If liquidity, mint or freeze authority cannot be read, the verdict is capped at CAUTION and the scout drops the token.
- **Onchain truth wins.** Mint and freeze authority are read from the mint account on Solana, not from an index.
- **Read-only.** It never asks for a signature or a private key.

## Quick start

```bash
git clone https://github.com/Mursha3/solana-token-guard
cd solana-token-guard
cp .env.example .env          # optional: add a CoinGecko API key
node bin/token-guard.js inspect JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN
node bin/token-guard.js swap-check SOL JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN 0.5
node bin/token-guard.js scout
node bin/token-guard.js watch --every 15     # autonomous mode
npm test                                     # offline tests, no network
```

Node 18 or newer. **No dependencies**: nothing to `npm install`.

### Use it from Claude Code (MCP)

```bash
claude mcp add token-guard -- node /path/to/solana-token-guard/bin/mcp-server.js
```

Then ask: *"Is it safe to swap 2 SOL into DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263? Check it first."* The agent calls `inspect_token` and `check_swap` and quotes the cited figures.

For Claude Desktop or Cursor, add to the MCP config:

```json
{ "mcpServers": { "token-guard": { "command": "node", "args": ["/path/to/solana-token-guard/bin/mcp-server.js"] } } }
```

### Web app

Open the [live demo](https://mursha3.github.io/solana-token-guard/web/), or serve `web/` locally (`npm run build:web`, then any static server). Wallet scans need an RPC that allows `getTokenAccountsByOwner` from a browser; paste a free Helius or QuickNode URL under "Own Solana RPC". It is stored only in your browser.

## How Coingecko API is used

All market and holder data comes from CoinGecko. With a key in `.env`, Token Guard calls the CoinGecko API (`api.coingecko.com` for Demo keys, `pro-api.coingecko.com` for paid plans). Without a key it uses CoinGecko's public onchain API (GeckoTerminal), which has the same paths and response format.

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/tokens/{address}?include=top_pools` | Price, FDV, market cap, total liquidity, 24h volume, top pools and their age |
| `GET /onchain/networks/solana/tokens/{address}/info` | Holder count, top-10 holder share, trust score, honeypot flag, categories, socials |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | Market prices for the swap check |
| `GET /onchain/networks/solana/new_pools?include=base_token` | Newest pools for the scout |
| `GET /coins/{id}` | Market-cap rank, 7-day change and distance from the all-time high for listed tokens |

A built-in rate limiter keeps calls under the free tier limit, and 429 responses are retried with backoff. Data is attributed in every memo and on every page, following the CoinGecko attribution guide.

## How Solana is used

- **Onchain data:** `getAccountInfo` on the mint account gives the mint authority, freeze authority, decimals and token program (SPL Token or Token-2022). These decide the two most important checks.
- **Wallets:** the web app connects Phantom read-only and lists the wallet's SPL and Token-2022 holdings with `getTokenAccountsByOwner`, so you can check what you already hold.
- **Trading:** `check_swap` uses Jupiter, Solana's swap aggregator, to get the real executable quote and blocks trades that are worse than market by more than your limit.

RPC: `SOLANA_RPC_URL` in `.env`; by default the official mainnet RPC with PublicNode as fallback (the official RPC refuses browser requests, so the web app uses PublicNode).

## Screenshots

| A pool minutes old: HIGH RISK | Swap check |
|---|---|
| ![High risk](docs/inspect-high-risk.png) | ![Swap check](docs/swap-check.png) |

| New pool scout (copycat tickers flagged) |
|---|
| ![Scout](docs/scout.png) |

## Configuration

See [`.env.example`](.env.example). All settings are optional.

| Variable | Purpose |
|---|---|
| `COINGECKO_API_KEY` | CoinGecko key; without it the public onchain API is used |
| `COINGECKO_API_TIER` | `demo` (default) or `pro` |
| `SOLANA_RPC_URL` | Your own Solana RPC |
| `DISCORD_WEBHOOK_URL` | Watch mode posts briefs here |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Watch mode posts briefs here |

## Checks and thresholds

| Check | Pass | Otherwise |
|---|---|---|
| Name spoofing | no hidden characters | fail if the name or ticker hides bidi or zero-width characters (U+202E turns "TWO" into "OWT") |
| Mint authority | revoked | fail (warn if listed on CoinGecko) |
| Freeze authority | revoked | fail (warn if listed, as with regulated stablecoins) |
| Liquidity | at least $10k ($5k in the scout) | fail |
| Top 10 holders | at most 50% | warn |
| Oldest top pool | at least 24 h | warn |
| FDV / liquidity | at most 200x | warn |
| Honeypot flag | `no` | fail on `yes` |
| Trust score | at least 30 | warn |

Verdict: any fail gives HIGH RISK; two warnings or missing core data give CAUTION; otherwise LOWER RISK. It is never called "safe": this is a checklist of verifiable facts, not financial advice.

## Project layout

```
src/core.js         data fetchers, checks, memo, swap check, scout (runs in Node and the browser)
bin/token-guard.js  CLI and watch mode
bin/mcp-server.js   MCP server over stdio, no SDK needed
web/index.html      static web app (copies src/core.js via npm run build:web)
test/               offline tests with a fake fetch
```

## License

MIT
