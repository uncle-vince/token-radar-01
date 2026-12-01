// Launch Radar — a token launch radar for make.fun competition token-radar-01.
//
// What this program does, in one pass and with no network:
//   1. Reads the sealed DefiLlama snapshot (grader: /input/snapshot.json).
//   2. Calibrates a value model from the snapshot itself: protocols whose token
//      already trades reveal, per category, what the market pays per dollar of
//      TVL (market cap / TVL). Those multiples are the only pricing input.
//   3. Applies the multiples to protocols that record no token yet, adjusting
//      for 7-day TVL momentum, for how long the protocol has run with no token,
//      and for chain breadth. The result is each protocol's implied value.
//   4. Writes /output/board.json (the ranked board), /output/data.js (the same
//      board plus tokened comparables, for the dashboard), copies dashboard/
//      and screenshots/ into /output, and writes /output/dossier.json last.
//
// Run locally:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
// Deterministic: no clock, no randomness, every list sorted before use, so two
// runs over the same snapshot write identical bytes.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

// ------------------------------------------------------------------ snapshot

interface ProtocolRec {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  floor_usd: number;
  protocols: ProtocolRec[];
  watchlist: string[];
}

function loadSnapshot(path: string): Snapshot {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing its protocols or watchlist array');
  }
  return raw;
}

/** A protocol counts as pre-token when DefiLlama records no token for it. */
function recordsNoToken(p: ProtocolRec): boolean {
  return p.gecko_id === null && p.symbol === null;
}

// A launch candidate is more than "no token recorded". The snapshot's own
// watchlist rule (see the kit's input guide) also leaves out wrapped, staked
// and bridged products of tokens that already trade, and exchange reserve
// pages whose TVL is not product demand. This board applies that same rule at
// every TVL level, not just above the $50M floor: WBTC, USDT0, Coinbase Bridge
// and Bybit all record no token in the snapshot, and none of them is a launch
// waiting to happen, so none of them belongs on a launch radar.
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

function isLaunchCandidate(p: ProtocolRec): boolean {
  if (!recordsNoToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return false;
  return true;
}

// --------------------------------------------------------------------- model
//
// implied = TVL x categoryMultiple x momentumFactor x ageFactor x breadthFactor
//
// categoryMultiple: median mcap/TVL of the category's tokened peers in this
//   snapshot, shrunk toward the global median when a category has few peers
//   (weight 4), so a thin category cannot produce a wild multiple.
// momentumFactor: the 7-day TVL change, clamped to +/-30%, scaled by 1.5 —
//   a protocol growing +10% in a week is worth 15% more than a flat one.
// ageFactor: years tracked with no token, saturating: years/(years+2) mapped
//   onto 0.80..1.20. Longevity without a token is evidence of real demand.
// breadthFactor: +2% per extra chain beyond the first, capped at +10%.

interface Calibration {
  globalMultiple: number;
  byCategory: Map<string, { multiple: number; peers: number }>;
}

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function calibrate(protocols: ProtocolRec[]): Calibration {
  const ratiosByCategory = new Map<string, number[]>();
  const allRatios: number[] = [];
  for (const p of protocols) {
    if (recordsNoToken(p) || p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    // Winsorize each peer ratio: a tokened peer with a tiny TVL denominator
    // (one prediction market in this snapshot sits near 400x) would otherwise
    // drag its whole category's multiple to an absurd level on its own.
    const ratio = Math.min(3, Math.max(0.005, p.mcap_usd / p.tvl_usd));
    allRatios.push(ratio);
    const key = p.category ?? 'Uncategorised';
    const bucket = ratiosByCategory.get(key) ?? [];
    bucket.push(ratio);
    ratiosByCategory.set(key, bucket);
  }
  const globalMultiple = medianOf(allRatios);
  const byCategory = new Map<string, { multiple: number; peers: number }>();
  for (const [key, ratios] of ratiosByCategory) {
    const shrunk = (ratios.length * medianOf(ratios) + 4 * globalMultiple) / (ratios.length + 4);
    byCategory.set(key, { multiple: shrunk, peers: ratios.length });
  }
  return { globalMultiple, byCategory };
}

function multipleFor(cal: Calibration, category: string | null): { multiple: number; peers: number } {
  const hit = cal.byCategory.get(category ?? 'Uncategorised');
  return hit ?? { multiple: cal.globalMultiple, peers: 0 };
}

function yearsListed(p: ProtocolRec, asOf: string): number | null {
  if (p.listed_at === null) return null;
  const days = (Date.parse(asOf) - Date.parse(p.listed_at)) / 86_400_000;
  if (!Number.isFinite(days)) return null;
  return Math.min(8, Math.max(0, days / 365.25));
}

interface ValueParts {
  multiple: number;
  peers: number;
  momentum: number;
  age: number;
  breadth: number;
  years: number | null;
  implied: number;
}

function valueOf(p: ProtocolRec, cal: Calibration, asOf: string): ValueParts {
  const { multiple, peers } = multipleFor(cal, p.category);
  const change = p.change_7d === null ? 0 : Math.min(30, Math.max(-30, p.change_7d));
  const momentum = 1 + (change / 100) * 1.5;
  const years = yearsListed(p, asOf);
  const age = years === null ? 0.95 : 0.8 + 0.4 * (years / (years + 2));
  const breadth = 1 + 0.02 * Math.min(5, Math.max(0, p.chains.length - 1));
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * momentum * age * breadth));
  return { multiple, peers, momentum, age, breadth, years, implied };
}

// --------------------------------------------------------------- farm plans
//
// Every plan is built from the protocol's own figures: its category decides
// the archetype, its first chain decides the gas profile, and its TVL band
// decides the suggested capital. Each step names an action, a cost and a time.

const L2_CHAINS = new Set(['Arbitrum', 'Base', 'Optimism', 'zkSync Era', 'Linea', 'Scroll', 'Mantle', 'Blast', 'Ink', 'Monad', 'Berachain', 'Soneium', 'Unichain', 'Mode', 'Taiko', 'Starknet']);

function gasProfile(chains: string[]): { label: string; perTx: string } {
  const first = chains[0] ?? 'Ethereum';
  if (first === 'Ethereum') return { label: 'Ethereum mainnet', perTx: '$6-18 per transaction at typical gas' };
  if (first === 'Solana') return { label: 'Solana', perTx: 'about $0.05 per transaction' };
  if (L2_CHAINS.has(first)) return { label: `${first} (an Ethereum L2)`, perTx: '$0.10-0.80 per transaction' };
  return { label: first, perTx: '$0.20-2.00 per transaction' };
}

function capitalBand(tvl: number): string {
  if (tvl >= 500_000_000) return '$1,000-2,500';
  if (tvl >= 100_000_000) return '$500-1,500';
  if (tvl >= 20_000_000) return '$250-750';
  return '$100-400';
}

function money(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  return `$${Math.round(n / 1_000) }K`;
}

type Archetype = 'lending' | 'dex' | 'vault' | 'bridge' | 'staking' | 'rwa' | 'stable' | 'perps' | 'chain' | 'generic';

function archetypeFor(category: string | null): Archetype {
  switch (category) {
    case 'Lending': return 'lending';
    case 'Dexs': return 'dex';
    case 'Bridge': case 'Cross Chain Bridge': case 'Canonical Bridge': return 'bridge';
    case 'Liquid Staking': case 'Liquid Restaking': case 'Restaking': case 'Staking Pool': return 'staking';
    case 'RWA': return 'rwa';
    case 'CDP': return 'stable';
    case 'Derivatives': return 'perps';
    case 'Chain': return 'chain';
    case 'Yield': case 'Yield Aggregator': case 'Risk Curators': case 'Onchain Capital Allocator':
    case 'CeDeFi': case 'Basis Trading': case 'Collateral Markets': case 'Governance Incentives':
      return 'vault';
    default: return 'generic';
  }
}

const CORE_ACTIONS: Record<Archetype, (p: ProtocolRec, cap: string) => string[]> = {
  lending: (p, cap) => [
    `Supply ${cap} of a major stablecoin or ETH as collateral in ${p.name}'s largest market; one deposit transaction, then enable the asset as collateral in the same session (about 15 minutes).`,
    `Borrow 30-40% against the collateral and re-supply the borrowed asset once, keeping the health factor above 1.8; two more transactions, and check the position weekly for 10 minutes.`,
  ],
  dex: (p, cap) => [
    `Swap ${cap} through ${p.name} across 4-6 trades of $50-300 each rather than one large trade, so volume builds across several days (about 10 minutes per session).`,
    `Add $150-400 of two-sided liquidity to the busiest pool and leave it for at least 4 weeks; one deposit transaction, and rebalance only if the price leaves the range.`,
  ],
  vault: (p, cap) => [
    `Deposit ${cap} into ${p.name}'s flagship vault and hold the vault shares in the same wallet; one deposit transaction, about 10 minutes including the approval.`,
    `Split a second $100-300 into a different vault or curator strategy on ${p.name} after 2 weeks, so activity spans two strategies and two separate weeks.`,
  ],
  bridge: (p, cap) => [
    `Bridge ${cap} to a second chain through ${p.name} and bridge at least half back 7-10 days later, so both directions and both chains record real transfers.`,
    `Repeat with a $50-150 transfer in a later week and leave a small balance ($20-50) sitting on the destination chain instead of sweeping it clean.`,
  ],
  staking: (p, cap) => [
    `Stake ${cap} through ${p.name} and hold the receipt token in the same wallet for at least 6 weeks; one staking transaction, about 10 minutes including the approval.`,
    `Use $100-250 of the receipt token in one integrated vault or lending market that ${p.name} lists, adding a second protocol touch without unstaking the core position.`,
  ],
  rwa: (p, cap) => [
    `Complete ${p.name}'s onboarding or KYC if the product asks for it (15-30 minutes, no fee), then deposit ${cap} into its main yield product and hold the position.`,
    `Make a second, smaller deposit of $100-250 after 3-4 weeks and keep statements or receipts; RWA products reward duration and verified identity over trade count.`,
  ],
  stable: (p, cap) => [
    `Mint or buy ${cap} of ${p.name}'s stablecoin against collateral and hold it; if minting, keep the collateral ratio at least 50 points above the liquidation line.`,
    `Put $100-300 of the stablecoin to work in one listed farm or lending market for 4+ weeks, and repay or redeem a small part once so the full lifecycle is on record.`,
  ],
  perps: (p, cap) => [
    `Deposit ${cap} as margin on ${p.name} and open 3-5 small trades a week ($50-150 notional each, low leverage), closing each within a day or two; about 15 minutes a session.`,
    `Provide $150-400 to the platform's liquidity or house vault if one is offered, and keep trading lightly for 6-8 weeks rather than one heavy week.`,
  ],
  chain: (p, cap) => [
    `Bridge ${cap} onto ${p.name}'s chain and keep a working balance there; use two or three native apps (a swap, a lend, a mint) in the first week, about 30 minutes total.`,
    `Return for one short session a week for 8 weeks (a swap or a claim each time) so the wallet shows a long, ordinary history on the chain, not a single burst.`,
  ],
  generic: (p, cap) => [
    `Make ${p.name}'s core deposit or stake of ${cap} from the funded wallet and hold it; one transaction plus its approval, about 10 minutes in a single session.`,
    `Add a second, different action after 2 weeks (a smaller deposit, a vote, or a claim) of $50-200, so the wallet's history is not a single transaction.`,
  ],
};

function farmPlan(p: ProtocolRec): string[] {
  const gas = gasProfile(p.chains);
  const cap = capitalBand(p.tvl_usd);
  const core = CORE_ACTIONS[archetypeFor(p.category)](p, cap);
  const steps = [
    `Set up one wallet on ${gas.label} and fund it with ${cap} plus gas money; on this chain gas runs ${gas.perTx}. Budget 20-30 minutes and use this one wallet consistently - splitting across many wallets risks a sybil flag.`,
    core[0]!,
    core[1]!,
    `Keep the position live for 8-12 weeks with a 10-minute weekly check: top up or rebalance only when needed, and let no week pass with a zero balance, because duration is the cheapest signal to earn.`,
    `Log every transaction hash and date in a simple note as you go (2 minutes per session); if ${p.name} ever opens a claim or eligibility check, a dated record settles disputes fast.`,
    `Review at week 12: if no token or points programme has appeared, withdraw in one transaction (${gas.perTx}) and rotate the capital to the next protocol on this board; total time so far is about 3-4 hours spread over the season.`,
  ];
  return steps.map((s) => (s.length > 600 ? s.slice(0, 597) + '...' : s));
}

// -------------------------------------------------------------------- board

interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  tvl_usd: number;
  category: string | null;
  chains: string[];
  change_7d: number | null;
  listed_at: string | null;
  watchlist: boolean;
  token_status: string;
}

const BOARD_SIZE = 240;

function buildBoard(snap: Snapshot, cal: Calibration) {
  const watch = new Set(snap.watchlist);
  const preToken = snap.protocols.filter(isLaunchCandidate);
  const scored = preToken.map((p) => ({ p, v: valueOf(p, cal, snap.as_of) }));
  scored.sort((a, b) => b.p.tvl_usd - a.p.tvl_usd || a.p.slug.localeCompare(b.p.slug));
  const chosen = scored.slice(0, BOARD_SIZE);
  for (const entry of scored) {
    if (watch.has(entry.p.slug) && !chosen.includes(entry)) chosen.push(entry);
  }
  chosen.sort((a, b) => b.v.implied - a.v.implied || b.p.tvl_usd - a.p.tvl_usd || a.p.slug.localeCompare(b.p.slug));
  const rows: BoardRow[] = chosen.map((entry, i) => ({
    slug: entry.p.slug,
    name: entry.p.name,
    rank: i + 1,
    implied_value_usd: entry.v.implied,
    farm_steps: farmPlan(entry.p),
    tvl_usd: entry.p.tvl_usd,
    category: entry.p.category,
    chains: entry.p.chains,
    change_7d: entry.p.change_7d,
    listed_at: entry.p.listed_at,
    watchlist: watch.has(entry.p.slug),
    token_status: 'records no token',
  }));
  const detail = new Map(chosen.map((entry) => [entry.p.slug, entry.v]));
  return { rows, detail };
}

function checkBoard(rows: BoardRow[], snap: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `row count ${rows.length} outside 100-4000`;
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.slug)) return `duplicate slug ${row.slug}`;
    seen.add(row.slug);
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug}: farm_steps count`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `${row.slug}: farm step length ${len}`;
    }
  }
  for (const slug of snap.watchlist) if (!seen.has(slug)) return `watchlist slug missing: ${slug}`;
  const byRank = [...rows].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return 'ranks are not exactly 1..N';
    if (i > 0 && byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return 'implied value rises with rank';
  }
  if (new Set(rows.map((r) => r.implied_value_usd)).size < 2) return 'all implied values equal';
  return null;
}

// ------------------------------------------------------------- dashboard data

function dashboardData(snap: Snapshot, cal: Calibration, rows: BoardRow[], detail: Map<string, ValueParts>) {
  const peers = snap.protocols
    .filter((p) => !recordsNoToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || a.slug.localeCompare(b.slug))
    .slice(0, 80)
    .map((p) => ({
      slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d,
      multiple: p.tvl_usd > 0 ? Math.round(((p.mcap_usd ?? 0) / p.tvl_usd) * 1000) / 1000 : null,
      symbol: p.symbol,
    }));
  const categories = [...cal.byCategory.entries()]
    .map(([category, v]) => ({ category, multiple: Math.round(v.multiple * 1000) / 1000, peers: v.peers }))
    .sort((a, b) => a.category.localeCompare(b.category));
  const boardRows = rows.map((r) => {
    const v = detail.get(r.slug)!;
    return {
      ...r,
      model: {
        multiple: Math.round(v.multiple * 1000) / 1000,
        peers: v.peers,
        momentum: Math.round(v.momentum * 1000) / 1000,
        age: Math.round(v.age * 1000) / 1000,
        breadth: Math.round(v.breadth * 1000) / 1000,
        years: v.years === null ? null : Math.round(v.years * 100) / 100,
      },
    };
  });
  return {
    as_of: snap.as_of,
    floor_usd: snap.floor_usd,
    generated_by: 'Launch Radar main.ts - category FDV/TVL model calibrated on the snapshot itself',
    stats: {
      protocols: snap.protocols.length,
      watchlist: snap.watchlist.length,
      board_rows: rows.length,
      pre_token_universe: snap.protocols.filter(isLaunchCandidate).length,
      tokened_peers: snap.protocols.length - snap.protocols.filter(recordsNoToken).length,
      global_multiple: Math.round(cal.globalMultiple * 1000) / 1000,
      board_tvl: rows.reduce((sum, r) => sum + r.tvl_usd, 0),
    },
    rows: boardRows,
    peers,
    categories,
  };
}

// ---------------------------------------------------------------------- main

function readArg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && process.argv[at + 1]) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
}

function copyTree(from: string, to: string): number {
  if (!existsSync(from)) return 0;
  mkdirSync(to, { recursive: true });
  let count = 0;
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(to, name));
    count++;
  }
  return count;
}

function main(): void {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const inputArg = readArg('input', '/input');
  const inputPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
  if (!existsSync(inputPath)) {
    process.stderr.write(`launch radar: no snapshot found at ${inputPath}\n`);
    process.exit(2);
  }
  const outDir = readArg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
  const snap = loadSnapshot(inputPath);
  const cal = calibrate(snap.protocols);
  const { rows, detail } = buildBoard(snap, cal);
  const problem = checkBoard(rows, snap);
  if (problem !== null) {
    process.stderr.write(`launch radar: board failed its own gate check: ${problem}\n`);
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'board.json'), JSON.stringify({ rows }, null, 1) + '\n');
  const data = dashboardData(snap, cal, rows, detail);
  writeFileSync(join(outDir, 'data.js'), `window.RADAR = ${JSON.stringify(data)};\n`);
  const dashCount = copyTree(join(here, 'dashboard'), join(outDir, 'dashboard'));
  const shotCount = copyTree(join(here, 'screenshots'), join(outDir, 'screenshots'));
  if (shotCount < 3) {
    process.stderr.write(`launch radar: screenshots/ holds ${shotCount} files, the gate needs 3\n`);
    process.exit(1);
  }
  const dossier = buildDossier(outDir, {
    text_max_bytes: 65_536,
    screenshots: { max: 4, max_bytes: 524_288 },
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  });
  writeFileSync(join(outDir, 'dossier.json'), dossier);
  process.stdout.write(
    `launch radar: ${snap.protocols.length} protocols, ${snap.watchlist.length} watchlist, ${rows.length} board rows, ` +
    `top row ${rows[0]!.slug} at ${money(rows[0]!.implied_value_usd)}, dashboard files ${dashCount}, screenshots ${shotCount}\n`,
  );
}

main();
