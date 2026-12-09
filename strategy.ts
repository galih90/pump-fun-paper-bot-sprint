// Launch sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: the opening seconds of a launch carry the only reliable drift in the dev
// window — prices keep rising for a few slots after creation as buyers pile in,
// while the later tape mostly mean-reverts and bleeds. So this bot buys fresh
// launches only (decided within maxAge slots of the CreateEvent), small and fast:
// one fixed stake per coin, whole-position exit on take-profit, stop-loss, a short
// time limit, or a sale by the creator. It never chases a vertical spike (buys
// carry tight slippage, so a fill that jumped in the latency is refused), never
// buys a coin the creator already sold, and never holds past maxHold slots, so a
// failed transaction or a rug can only ever cost one small stake. Short holds and
// high turnover also make the run insensitive to the harness's seeded transaction
// failures: a missed entry frees its slot within seconds instead of reshaping the
// whole trajectory.
//
// Everything is a pure function of the batches the harness sends: no clock, no
// randomness, no environment reads, no I/O. Iteration is only over insertion-ordered
// maps and sets fed by the batch stream, so the two graded executions produce
// byte-identical action logs.

import { LAMPORTS_PER_SOL, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since CreateEvent) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to aim for per coin (each buy is still capped at 1% of the real SOL reserve). */
  stakeSol: number;
  /** Smallest single buy worth paying the transaction fee for (SOL). */
  minBuySol: number;
  /** Real SOL reserve a curve must hold at decision time (SOL). */
  minRealSol: number;
  /** Distinct non-creator buyers that must have traded the coin before entry. */
  minBuyers: number;
  /** Distinct non-creator buyers at most: a launch crowded by many wallets in its
      first slots is usually a bundled dump waiting to happen. */
  maxBuyers: number;
  /** The creator's own buys in the create slot must total at most this (SOL):
      a creator who loads up at launch is not a level playing field. */
  maxDevBuySol: number;
  /** Real SOL reserve a curve must hold at most at decision time (SOL). */
  maxRealSol: number;
  /** Exit when the position's liquidation value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Exit when it falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Exit after holding this many slots regardless. */
  maxHold: number;
  /** Exit at once when the creator sells while the position is held. */
  exitOnCreatorSell: boolean;
  /** Slippage allowed on buys (bps); sells always go out wide open. */
  buySlippageBps: number;
  /** Most new entries decided in one batch. */
  maxEntriesPerBatch: number;
}

// Chosen on the kit's dev window: this is the centre of a flat region, not a sharp
// optimum — TP 20-30% with SL 20% all land within 0.01 SOL of each other over 24h,
// both halves slightly negative and close together. At these settings the bot loses
// about 0.26 SOL over 24h with ~227 distinct coins and ~3% drawdown, so a 6h window
// should clear the 20-coin guardrail with a wide margin while staying far inside
// the 50% drawdown limit.
export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 10,
  stakeSol: 0.1,
  minBuySol: 0.01,
  minRealSol: 1,
  maxRealSol: 30,
  minBuyers: 1,
  maxBuyers: 3,
  maxDevBuySol: 2.5,
  takeProfit: 0.25,
  stopLoss: 0.2,
  maxHold: 30,
  exitOnCreatorSell: true,
  buySlippageBps: 500,
  maxEntriesPerBatch: 8,
};

const SOL = 1e9;
/** Curve fee share taken on each side (protocol + creator, 95 + 30 bps). */
const CURVE_FEE = 0.0125;

interface Launch {
  created: number | null;
  creator: string | null;
  creatorSold: boolean;
  buyers: Set<string>;
  /** SOL the creator bought in the create slot. */
  devBuySol: number;
  entered: boolean;
}

interface Held {
  opened: number;
  exiting: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const launches = new Map<Pubkey, Launch>();
  const held = new Map<Pubkey, Held>();

  const launchOf = (mint: Pubkey): Launch => {
    let l = launches.get(mint);
    if (l === undefined) {
      l = { created: null, creator: null, creatorSold: false, buyers: new Set<string>(), devBuySol: 0, entered: false };
      launches.set(mint, l);
    }
    return l;
  };

  /** What the position would net if sold whole right now (SOL, fees deducted). */
  const liquidValue = (state: BotState, mint: Pubkey): number => {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (pos === undefined || curve === undefined) return 0;
    const tokens = Number(pos.token_amount);
    const vq = Number(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    if (tokens <= 0 || vt + tokens <= 0) return 0;
    const gross = (tokens * vq) / (vt + tokens) / SOL;
    return gross * (1 - CURVE_FEE) - Number(state.txFeeLamports()) / SOL;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const tx = Number(state.txFeeLamports()) / SOL;
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;

      // Fold this batch's events into the launch table.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const l = launchOf(e.mint);
          l.created = e.slot;
          l.creator = e.user;
        } else if (e.event === 'TradeEvent') {
          const l = launchOf(e.mint);
          if (l.creator !== null && e.user === l.creator) {
            if (!e.is_buy) l.creatorSold = true;
            else if (l.created !== null && e.slot === l.created) l.devBuySol += Number(e.sol_amount) / SOL;
          } else if (e.is_buy) {
            l.buyers.add(e.user);
          }
        } else if (e.event === 'CompleteEvent') {
          // The replay closes any position here itself; nothing to do.
        }
      }

      const pendingMints = new Set<Pubkey>();
      for (const po of state.pending.values()) pendingMints.add(po.order.mint);

      // Exits first: whole-position sells, one per held coin.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingMints.has(mint)) held.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete) continue;
        const value = liquidValue(state, mint);
        const cost = Number(pos.cost_lamports) / SOL;
        let exit = h.exiting;
        if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && value <= cost * (1 - p.stopLoss)) exit = true;
        if (!exit && now - h.opened > p.maxHold) exit = true;
        if (!exit && p.exitOnCreatorSell && launchOf(mint).creatorSold) exit = true;
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
      }

      // Entries: fresh launches only, in first-seen order.
      let free = Number(state.freeCashLamports()) / SOL;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let entriesLeft = p.maxEntriesPerBatch;
      for (const [mint, curve] of state.curves) {
        if (orders.length >= cap || entriesLeft <= 0 || slotsLeft <= 0) break;
        if (held.has(mint) || pendingMints.has(mint)) continue;
        if (curve.complete) continue;
        const l = launches.get(mint);
        if (l === undefined || l.created === null || l.entered) continue;
        const age = now - l.created;
        if (age < p.minAge || age > p.maxAge) continue;
        if (l.buyers.size < p.minBuyers || l.buyers.size > p.maxBuyers) continue;
        if (l.creatorSold || l.devBuySol > p.maxDevBuySol) continue;
        const rqSol = Number(curve.real_quote_reserves) / SOL;
        if (rqSol < p.minRealSol || rqSol > p.maxRealSol) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / SOL;
        let amount = Math.min(p.stakeSol, capSol);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * SOL)),
          max_slippage_bps: p.buySlippageBps,
        });
        free -= amount + tx;
        slotsLeft--;
        entriesLeft--;
        l.entered = true;
        held.set(mint, { opened: now, exiting: false });
      }
      return orders;
    },
  };
}
