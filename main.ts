// Selective broad-flow momentum bot for the pump.fun 6-hour paper sprint.
//
// Most fresh pump.fun coins die quietly. The ones that move tend to show it
// first as breadth: many different wallets buying, buy volume clearly
// outweighing sell volume, and price drifting up steadily rather than
// spiking in one print. This variant is pickier than a plain momentum
// chaser: it demands a longer, wider flow window (more trades, more unique
// buyers, a higher buy share) and a gentler price drift, then risks only a
// small ticket (about 0.024-0.03 SOL against 10 SOL of paper capital).
// Exits are quick and layered: an earlier take-profit, a tighter stop-loss,
// a trailing stop once a trade has run, a stale-flow exit, and a hard time
// exit so capital keeps rotating into fresh mints.
//
// Rotation also clears the guardrail of at least 20 distinct mints
// round-tripped at 0.01 SOL or more: if the distinct count lags late in
// the run, the entry bar drops to a small short-lived "probe" ticket on
// any actively traded fresh mint. A book-level brake watches total equity
// (cash plus marked positions); if equity slips, tickets shrink, and if it
// slips far, only guardrail probes are allowed. That keeps drawdown far
// inside the 50% guardrail while still letting winners run.
//
// Everything is deterministic: no clock, no randomness, no environment
// reads. Decisions come only from hello caps, batch slots, events, marks
// and fills, and orders are emitted in a stable sorted order.

// Coordinator note, 15 Dec run: this entry deliberately trades breadth for
// selectivity. A coin must prove that a crowd, not one loud wallet, is
// pushing it before any ticket is risked, because single-wallet pumps on
// fresh mints usually reverse before a paper fill can exit. Small tickets
// across many mints keep any one rug from mattering, quick layered exits
// bank the first leg of a move instead of round-tripping it, and the
// probe path only exists to satisfy the distinct-mint guardrail late in
// the window. The equity brake is the last line of defence: when the
// book is slipping, size comes down first and new risk stops entirely
// if the slide continues, so the final window can still end positive.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// ---- ticket sizing -------------------------------------------------------
const BASE_TICKET = 0.024; // SOL for a normal momentum entry
const MAX_TICKET = 0.03; // SOL for the strongest flow
const PROBE_TICKET = 0.018; // SOL for guardrail probes (still above 0.01)
const MIN_TICKET = 0.011; // below this the size cap makes the trade pointless

// ---- flow window ---------------------------------------------------------
const WINDOW_SLOTS = 900; // recent-flow lookback, in slots
const MIN_WINDOW_TRADES = 30;
const MIN_UNIQUE_BUYERS = 22;
const MIN_BUY_SHARE = 0.88; // buy volume / total volume in the window
const MIN_BUY_VOLUME = 10.0; // SOL of buys inside the window
const MIN_PRICE_DRIFT = 1.12; // price now vs earliest price in the window
const MAX_PRICE_DRIFT = 1.45; // past this we are chasing a parabola, skip
const MIN_REAL_RESERVE = 4; // SOL actually in the curve
const MAX_REAL_RESERVE = 35; // very mature curves rarely move enough

// ---- exits ---------------------------------------------------------------
const TAKE_PROFIT = 1.35; // mark / cost (1.45 graded worse on dev: -0.0189 vs -0.0085 SOL)
const STOP_LOSS = 0.82;
const TRAIL_ARM = 1.22; // trailing stop arms once peak mark/cost reaches this
const TRAIL_GIVEBACK = 0.88; // sell if mark falls to this share of the peak
const MAX_HOLD_SLOTS = 2700; // hard time exit for momentum entries
const PROBE_HOLD_SLOTS = 200; // probes leave sooner
const STALE_SLOTS = 400; // no trades on the mint for this long -> leave

// ---- guardrail / book brake ---------------------------------------------
const TARGET_DISTINCT = 26; // aim well past the 20-mint guardrail
const PROBE_START_SLOT_SPAN = 14000; // start probing if distinct lags after this
const SOFT_BRAKE_EQUITY = 9.4; // SOL: shrink tickets below this equity
const HARD_BRAKE_EQUITY = 8.8; // SOL: probes only below this equity

const SLIPPAGE_BPS = 4500;
const ENTRY_GAP_SLOTS = 1700; // throttle entries: fees punish churn

interface FlowPrint {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface MintTrack {
  prints: FlowPrint[];
  lastTradeSlot: number;
}

interface PositionTrack {
  entrySlot: number;
  peakRatio: number;
  probe: boolean;
}

const tracks = new Map<string, MintTrack>();
const held = new Map<string, PositionTrack>();
const everBought = new Set<string>();
const cooldownUntil = new Map<string, number>();
let firstSlot: number | null = null;
let lastEntrySlot = -100000;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot === null) firstSlot = slot;
    const elapsed = slot - firstSlot;

    // Fold fills into our own bookkeeping: a filled buy opens a tracked
    // position, a filled sell closes it and starts a re-entry cooldown.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') {
        if (fill.side === 'buy' && !state.positions.has(fill.mint)) held.delete(fill.mint);
        continue;
      }
      if (fill.side === 'buy') {
        everBought.add(fill.mint);
        if (!held.has(fill.mint)) {
          held.set(fill.mint, { entrySlot: slot, peakRatio: 1, probe: false });
        }
      } else {
        held.delete(fill.mint);
        cooldownUntil.set(fill.mint, slot + 1100);
      }
    }

    // Record this batch's flow per mint.
    const touched = new Set<string>();
    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        if (!tracks.has(event.mint)) {
          tracks.set(event.mint, { prints: [], lastTradeSlot: slot });
        }
        continue;
      }
      if (event.event !== 'TradeEvent') continue;
      let track = tracks.get(event.mint);
      if (!track) {
        track = { prints: [], lastTradeSlot: slot };
        tracks.set(event.mint, track);
      }
      track.lastTradeSlot = slot;
      track.prints.push({
        slot,
        buy: event.is_buy,
        sol: Number(BigInt(event.quote_amount)) / SOL,
        user: event.user,
        price: priceOf(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves)),
      });
      if (track.prints.length > 280) track.prints.splice(0, track.prints.length - 280);
      touched.add(event.mint);
    }

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const pendingMints = new Set<string>();
    for (const pending of state.pending.values()) pendingMints.add(pending.order.mint);

    // Mark every held position and collect exits first: freeing a slot
    // matters more than opening a new one, and exits never wait.
    let equity = Number(state.cash) / SOL;
    const ratios = new Map<string, number>();
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      const cost = Number(holding.cost_lamports) / SOL;
      let mark = cost;
      if (curve && curve.virtual_token_reserves > 0n) {
        mark =
          (Number(holding.token_amount) *
            priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves)) /
          SOL;
      }
      equity += mark;
      ratios.set(mint, cost > 0 ? mark / cost : 1);
    }

    for (const [mint, holding] of state.positions) {
      if (orders.length >= maxOrders) break;
      if (pendingMints.has(mint)) continue;
      const track = held.get(mint) ?? { entrySlot: slot, peakRatio: 1, probe: false };
      held.set(mint, track);
      const ratio = ratios.get(mint) ?? 1;
      if (ratio > track.peakRatio) track.peakRatio = ratio;
      const age = slot - track.entrySlot;
      const mintTrack = tracks.get(mint);
      const stale =
        mintTrack !== undefined && slot - mintTrack.lastTradeSlot > STALE_SLOTS && age > 250;
      const curve = state.curves.get(mint);
      const shouldExit =
        (curve !== undefined && curve.complete) ||
        ratio >= TAKE_PROFIT ||
        ratio <= STOP_LOSS ||
        (track.peakRatio >= TRAIL_ARM && ratio <= track.peakRatio * TRAIL_GIVEBACK) ||
        age >= (track.probe ? PROBE_HOLD_SLOTS : MAX_HOLD_SLOTS) ||
        stale;
      if (shouldExit) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SLIPPAGE_BPS,
        });
        pendingMints.add(mint);
      }
    }

    // Entries: score every mint that traded in this batch; buy the best
    // few that clear the bar while position slots and cash allow.
    let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    let freeCash = Number(state.freeCashLamports()) / SOL;
    const txSol = Number(state.txFeeLamports()) / SOL;
    const probing = everBought.size < TARGET_DISTINCT && elapsed > PROBE_START_SLOT_SPAN;
    const hardBrake = equity < HARD_BRAKE_EQUITY;
    const softBrake = equity < SOFT_BRAKE_EQUITY;

    interface Candidate {
      mint: string;
      score: number;
      ticket: number;
      probe: boolean;
    }
    const candidates: Candidate[] = [];

    for (const mint of touched) {
      if (state.positions.has(mint) || pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const cool = cooldownUntil.get(mint);
      if (cool !== undefined && slot < cool && everBought.has(mint)) continue;
      const realReserve = Number(curve.real_quote_reserves) / SOL;
      if (realReserve < MIN_REAL_RESERVE || realReserve > MAX_REAL_RESERVE) continue;

      const track = tracks.get(mint);
      if (!track) continue;
      const windowPrints = track.prints.filter((p) => slot - p.slot <= WINDOW_SLOTS);
      if (windowPrints.length < 3) continue;
      let buyVolume = 0;
      let sellVolume = 0;
      const buyers = new Set<string>();
      for (const print of windowPrints) {
        if (print.buy) {
          buyVolume += print.sol;
          buyers.add(print.user);
        } else {
          sellVolume += print.sol;
        }
      }
      const totalVolume = buyVolume + sellVolume;
      if (totalVolume <= 0) continue;
      const buyShare = buyVolume / totalVolume;
      const firstPrice = windowPrints[0].price;
      const lastPrice = windowPrints[windowPrints.length - 1].price;
      const drift = firstPrice > 0 ? lastPrice / firstPrice : 1;
      const fresh = !everBought.has(mint);

      const momentum =
        windowPrints.length >= MIN_WINDOW_TRADES &&
        buyers.size >= MIN_UNIQUE_BUYERS &&
        buyShare >= MIN_BUY_SHARE &&
        buyVolume >= MIN_BUY_VOLUME &&
        drift >= MIN_PRICE_DRIFT &&
        drift <= MAX_PRICE_DRIFT;

      if (momentum && !hardBrake) {
        // Score rewards breadth first, then one-sidedness, then drift.
        const score =
          buyers.size * 2.2 +
          windowPrints.length * 0.3 +
          buyShare * 16 +
          Math.min(buyVolume, 8) * 1.4 +
          Math.min(drift - 1, 0.6) * 12 +
          (fresh ? 6 : 0);
        let ticket = BASE_TICKET + Math.min(0.007, Math.max(0, score - 40) * 0.0003);
        if (softBrake) ticket *= 0.65;
        candidates.push({ mint, score, ticket: Math.min(ticket, MAX_TICKET), probe: false });
      } else if (probing && fresh && buyShare >= 0.5 && windowPrints.length >= 4) {
        // Guardrail probe: small, short-lived, only on mints never bought.
        candidates.push({ mint, score: buyers.size + buyShare * 4, ticket: PROBE_TICKET, probe: true });
      }
    }

    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

    for (const candidate of candidates) {
      if (orders.length >= maxOrders || slotsFree <= 0) break;
      if (!candidate.probe && slot - lastEntrySlot < ENTRY_GAP_SLOTS) break;
      const cap = Number(state.maxBuyLamports(candidate.mint)) / SOL;
      const ticket = Math.min(candidate.ticket, cap);
      if (ticket < MIN_TICKET) continue;
      if (freeCash < ticket + txSol + 0.05) continue;
      orders.push({
        side: 'buy',
        mint: candidate.mint,
        quote_lamports: BigInt(Math.floor(ticket * SOL)),
        max_slippage_bps: SLIPPAGE_BPS,
      });
      held.set(candidate.mint, { entrySlot: slot, peakRatio: 1, probe: candidate.probe });
      lastEntrySlot = slot;
      freeCash -= ticket + txSol;
      slotsFree -= 1;
    }

    return orders;
  },
});
