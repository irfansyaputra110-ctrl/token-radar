// The token radar's model (radar-2): one sealed snapshot of the protocol universe in, one ranked
// board out. Every figure on the board is derived from the snapshot's own numbers; no protocol name
// is ever special-cased, and the same code scores every row.
//
// The model in one paragraph. Protocols whose token already trades teach the model what a launched
// token is worth per dollar of TVL: for each DefiLlama category, take the median market-cap/TVL
// multiple of its tokenized protocols (multiples winsorized to [0.02, 5] so one broken record cannot
// bend a category), shrink small samples toward the global median, and fall back to the global median
// where a category has fewer than four tokenized peers. A pre-token protocol's implied value is then
//
//   implied = TVL x category multiple x growth multiplier x tokenless multiplier
//
// where the growth multiplier rewards a rising seven-day TVL (clamped to [-50%, +100%], weight 0.6)
// and the tokenless multiplier rewards a long record of running with no token at all: a protocol that
// has held real TVL for years without issuing is a launch the market has had time to want. The board
// covers the whole watchlist and adds every clean pre-token protocol below the floor that the same
// exclusions the watchlist itself uses leave standing: the radar scans the whole snapshot, not a list.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them. */
export interface ModelConstants {
  /** Winsorize bounds for a tokenized protocol's market-cap/TVL multiple before any median. */
  multiple_lo: number;
  multiple_hi: number;
  /** A category needs at least this many tokenized protocols before its own median is used at all. */
  min_category_peers: number;
  /** Shrinkage: a category median counts for n/(n+k) of the blend, the global median for the rest. */
  shrink_k: number;
  /** Growth: clamp change_7d to [growth_floor, growth_cap] per cent, then scale by growth_weight. */
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  /** Tokenless: multiplier runs from tokenless_floor up by tokenless_range over tokenless_days. */
  tokenless_floor: number;
  tokenless_range: number;
  tokenless_days: number;
  /** Age assumed when the snapshot records no listing date. */
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  multiple_lo: 0.02,
  multiple_hi: 5,
  min_category_peers: 4,
  shrink_k: 4,
  growth_weight: 0.6,
  growth_floor: -50,
  growth_cap: 100,
  tokenless_floor: 0.7,
  tokenless_range: 0.5,
  tokenless_days: 1460,
  unknown_age_days: 365,
};

/** The model's version label: the dashboard names it and the board's rows carry it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the dashboard's Live view carries, by market cap. */
export const LIVE_ROWS = 30;

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  on_watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    category_peers: number;
    growth_pct: number;
    growth_multiplier: number;
    tokenless_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's view of one board row: the row itself, farm plan included, so page and board agree. */
export interface RadarRow extends BoardRow {}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  multiple: number | null;
}

/** One category's calibrated multiple, for the dashboard's method panel. */
export interface CategoryMultiple {
  category: string;
  peers: number;
  multiple: number;
}

/** Everything the dashboard needs: the board, the live set, the calibration table, and the model. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_multiple: number;
  tokenized_peers: number;
  universe_size: number;
  categories: CategoryMultiple[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a non-empty list of numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories that are a wrapped, staked, bridged or exchange product of another protocol, never a launch of their own. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** A name carrying a whole word wrapped, staked or staking is a product of the asset it wraps or stakes. */
const PRODUCT_NAME = /\b(wrapped|staked|staking)\b/i;

/** A name that begins with an exchange's name is that exchange's product. */
const EXCHANGE_NAME = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/**
 * Whether a pre-token protocol is a launch candidate of its own rather than a product of a token that
 * already trades: the same exclusions the snapshot's watchlist definition states, applied to any size.
 */
export function isLaunchCandidate(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (PRODUCT_NAME.test(p.name)) return false;
  if (EXCHANGE_NAME.test(p.name)) return false;
  return true;
}

/** The calibration the tokenized universe teaches: one multiple per category, plus the global one. */
export interface Calibration {
  global: number;
  peers: number;
  byCategory: Map<string, { multiple: number; peers: number }>;
}

/** Derive every category multiple from the snapshot's tokenized protocols, per the model above. */
export function calibrate(snapshot: Snapshot, model: ModelConstants = MODEL): Calibration {
  const clampMult = (m: number): number => Math.min(model.multiple_hi, Math.max(model.multiple_lo, m));
  const all: number[] = [];
  const groups = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const m = clampMult(p.mcap_usd / p.tvl_usd);
    all.push(m);
    const key = p.category ?? 'Uncategorized';
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [m]);
    else list.push(m);
  }
  const global = all.length > 0 ? median(all) : 1;
  const byCategory = new Map<string, { multiple: number; peers: number }>();
  for (const [category, values] of groups) {
    const n = values.length;
    const multiple = n >= model.min_category_peers ? (n * median(values) + model.shrink_k * global) / (n + model.shrink_k) : global;
    byCategory.set(category, { multiple, peers: n });
  }
  return { global, peers: all.length, byCategory };
}

/** The multiple one protocol's category carries; the global median when its category has no peers. */
function multipleFor(cal: Calibration, p: SnapshotProtocol): { multiple: number; peers: number } {
  const hit = cal.byCategory.get(p.category ?? 'Uncategorized');
  return hit === undefined ? { multiple: cal.global, peers: 0 } : hit;
}

/** The multipliers and the implied value one protocol gets under `model` and `cal`. */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  cal: Calibration,
  model: ModelConstants = MODEL,
): { implied: number; multiple: number; peers: number; growthPct: number; growthMult: number; tokenlessMult: number; age: number | null } {
  const age = ageDays(asOf, p.listed_at);
  const { multiple, peers } = multipleFor(cal, p);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, finite(p.change_7d, 0)));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const tokenlessMult = model.tokenless_floor + (Math.min(Math.max(ageForModel, 0), model.tokenless_days) / model.tokenless_days) * model.tokenless_range;
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * growthMult * tokenlessMult));
  return { implied, multiple, peers, growthPct, growthMult, tokenlessMult, age };
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/**
 * The protocols the board ranks, strongest first, with ranks 1..n: the whole watchlist, then every
 * clean pre-token protocol below the floor, scored by the one model.
 */
export function buildBoard(snapshot: Snapshot, cal: Calibration, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const onWatchlist = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && p.tvl_usd < snapshot.floor_usd && isLaunchCandidate(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => ({ p, ...impliedValue(p, snapshot.as_of, cal, model) }));
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    on_watchlist: onWatchlist.has(s.p.slug),
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      category_multiple: round4(s.multiple),
      category_peers: s.peers,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      tokenless_multiplier: round4(s.tokenlessMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age),
  }));
}

// ---------------------------------------------------------------- the farm plan

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** One transaction's gas on a chain, by the chain's fee tier: the snapshot names chains, the tiers are the model's. */
function gasFor(chain: string): { label: string; usd: number } {
  switch (chain) {
    case 'Ethereum':
      return { label: 'about $12 of gas on Ethereum', usd: 12 };
    case 'Solana':
      return { label: 'under $0.10 of fees on Solana', usd: 0.1 };
    case 'Base':
    case 'Optimism':
      return { label: 'about $0.25 of gas', usd: 0.25 };
    case 'Arbitrum':
      return { label: 'about $0.30 of gas', usd: 0.3 };
    case 'BNB Chain':
      return { label: 'about $0.30 of gas on BNB Chain', usd: 0.3 };
    case 'Polygon':
      return { label: 'about $0.05 of gas on Polygon', usd: 0.05 };
    case 'Avalanche':
      return { label: 'about $0.40 of gas on Avalanche', usd: 0.4 };
    default:
      return { label: 'about $1 of gas', usd: 1 };
  }
}

/** How much capital one farm position needs, from the protocol's own TVL: deeper protocols absorb more. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 250_000_000) return 150;
  if (p.tvl_usd >= 50_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** Which family a category farms like; drives the plan's core action and weekly action. */
function familyOf(p: SnapshotProtocol): 'lending' | 'liquidity' | 'derivatives' | 'curator' | 'stable' | 'chain' | 'general' {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'lending';
  if (c.includes('dex') || c.includes('yield') || c.includes('farm') || c.includes('liquidity') || c.includes('index')) return 'liquidity';
  if (c.includes('derivative') || c.includes('option') || c.includes('synthetic') || c.includes('prediction')) return 'derivatives';
  if (c.includes('curator') || c.includes('allocator')) return 'curator';
  if (c.includes('stable') || c.includes('rwa') || c.includes('basis')) return 'stable';
  if (c === 'chain') return 'chain';
  return 'general';
}

/** The family's core position, in the words a farmer can follow. */
function coreAction(p: SnapshotProtocol, family: string, capital: number, chain: string): string {
  const name = p.name;
  switch (family) {
    case 'lending':
      return `Supply $${capital} of USDC as collateral to ${name} on ${chain}, then borrow about 30% of it once so the position counts on both sides of the market`;
    case 'liquidity':
      return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain}, split evenly across both assets of the pair, and keep the LP position open`;
    case 'derivatives':
      return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position, half long and half short, so the account trades without directional risk`;
    case 'curator':
      return `Deposit $${capital} into the largest ${name} vault on ${chain} and keep the vault shares in the wallet that made the deposit`;
    case 'stable':
      return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold the position where the protocol's own app shows it`;
    case 'chain':
      return `Bridge $${capital} of USDC to ${chain} and make ${name}'s own app your first stop: one swap and one deposit there in the first session`;
    default:
      return `Deposit $${capital} of USDC into ${name} on ${chain} through its own app and keep the position open where its dashboard shows it`;
  }
}

/** The family's weekly qualifying action: the small repeat visit that keeps a farm alive. */
function weeklyAction(family: string): string {
  switch (family) {
    case 'lending':
      return 'repay a slice of the borrow and draw it again, or top the collateral up by a few dollars';
    case 'liquidity':
      return 'add a few dollars to the pool or claim and re-deposit the fees it earned';
    case 'derivatives':
      return 'roll the hedge once with a small trade so the account shows a fresh fill each week';
    case 'curator':
      return 'move a few dollars between two of its vaults or add a small second deposit';
    case 'stable':
      return 'mint or redeem a few dollars of the stable asset so the wallet shows fresh activity';
    case 'chain':
      return 'make one small swap or transfer on the chain so the wallet stays active there';
    default:
      return 'make one small deposit, withdrawal or claim so the wallet shows fresh activity';
  }
}

/**
 * A protocol's farm plan: six steps, each one string carrying its action, its cost and its time, every
 * figure derived from the protocol's own record (category, first chain, TVL band, age). The gate reads
 * 20 to 600 characters a step; the templates below land well inside that for every record shape.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = chainOf(p);
  const gas = gasFor(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const family = familyOf(p);
  const weeklyUsd = Math.max(1, Math.round(gas.usd * 2));
  const steps = [
    `Set up a fresh wallet that holds only the funds for this farm, back its seed phrase up offline, and fund it on ${chain}. Cost: ${gas.label} for the first transaction. Time: 10 minutes.`,
    `${coreAction(p, family, capital, chain)}. Cost: $${capital} of capital plus ${gas.label}. Time: 15 minutes to set up.`,
    `Return once a week and ${weeklyAction(family)} on ${p.name}. Cost: about $${weeklyUsd} of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${hold} days, so the wallet appears in more than one weekly snapshot of ${p.name}'s users. Cost: the $${capital} stays in the position for the whole window. Time: ${hold} days.`,
    `Check ${p.name}'s own points or rewards page from the link its official app publishes, and screenshot your balance there. Cost: nothing to check, and never pay anyone to claim for you. Time: 10 minutes.`,
    age !== null && age >= 365
      ? `Vote in one governance poll or join one community call ${p.name} runs, then log the wallet, the dates and every transaction hash in a farm log. Cost: nothing but the log. Time: 20 minutes, once.`
      : `Join ${p.name}'s official community channel and finish any onboarding quest it runs, then log the wallet, the dates and every transaction hash in a farm log. Cost: nothing but the log. Time: 20 minutes, once.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

// ---------------------------------------------------------------- the board and the page data

/** The live-token protocols, by market cap, for the dashboard's Live view: the market's own values. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      multiple: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const cal = calibrate(snapshot, model);
  const board = buildBoard(snapshot, cal, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !r.on_watchlist).length;
  const categories: CategoryMultiple[] = [...cal.byCategory.entries()]
    .map(([category, v]) => ({ category, peers: v.peers, multiple: round4(v.multiple) }))
    .sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    global_multiple: round4(cal.global),
    tokenized_peers: cal.peers,
    universe_size: snapshot.protocols.length,
    categories,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board,
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, values, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100 to 4,000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears on the board twice';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters once trimmed`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
