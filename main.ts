// pump-fun-paper-bot-sprint: launch sniper for the Pump.fun 6H Paper Bot Sprint
// (u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8).
// The grader runs `node /bot/main.ts` (Node 22.23.4, type stripping, no build step,
// no network, no environment secrets). The strategy lives in strategy.ts; the wire
// shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte under vendor/.
// The bot answers one reply per batch on stdout and writes nothing to stderr
// unless the shim throws a protocol error.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
