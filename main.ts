const SCALE = 1000000000000n;
const START = 1000000000000n;
const STEP_MS = 900000;
const CORE_PCT = { ETH: 50, SOL: 25, RAY: 25 };
const ASSET_ORDER = { ETH: 0, SOL: 1, RAY: 2 };
const STOP_PCT = 0.035;
const TRAIL_PCT = 0.06;
const REENTRY_COOLDOWN = 24;
const REENTRY_RET = 0.025;
const REENTRY_DD_MAX = 0.025;

let btc = START;
let firstT = null;
let fills = 0;
let peakEquity = 1;
const qty = new Map();
const latest = new Map();
const closes = new Map();
const ema32 = new Map();
const entryRef = new Map();
const peakRef = new Map();
const coreDone = new Map();
const exited = new Map();
const cooldownUntil = new Map();
let pending = [];

function value(q, p) {
  return (q * p) / SCALE;
}

function afterFee(x) {
  return (x * 9970n) / 10000n;
}

function equity() {
  let e = btc;
  for (const [asset, q] of qty.entries()) {
    if (q > 0n) e += value(q, latest.get(asset));
  }
  return e;
}

function pendingBuySpend() {
  let s = 0n;
  for (const p of pending) if (p.side === "buy") s += p.amount;
  return s;
}

function pendingSellQty(asset) {
  let s = 0n;
  for (const p of pending) if (p.side === "sell" && p.asset === asset) s += p.amount;
  return s;
}

function hasPending(asset) {
  return pending.some((p) => p.asset === asset);
}

function hasUnobservedLaterPending(asset, step) {
  const here = ASSET_ORDER[asset] || 0;
  return pending.some((p) => p.step === step - 1 && (ASSET_ORDER[p.asset] || 0) > here);
}

function applyFills(asset, step, open) {
  const next = [];
  for (const p of pending) {
    if (p.step < step - 1) continue;
    if (p.asset === asset && p.step === step - 1) {
      if (p.side === "buy") {
        const bought = (afterFee(p.amount) * SCALE) / open;
        if (bought > 0n) {
          btc -= p.amount;
          qty.set(asset, (qty.get(asset) || 0n) + bought);
          fills += 1;
          const openNum = Number(open) / 1000000000000;
          entryRef.set(asset, openNum);
          peakRef.set(asset, openNum);
        } else if (p.core) {
          coreDone.set(asset, false);
        }
      } else {
        const gross = value(p.amount, open);
        btc += afterFee(gross);
        const left = (qty.get(asset) || 0n) - p.amount;
        qty.set(asset, left > 0n ? left : 0n);
        fills += 1;
        if ((qty.get(asset) || 0n) === 0n) {
          entryRef.delete(asset);
          peakRef.delete(asset);
        }
      }
      continue;
    }
    next.push(p);
  }
  pending = next;
}

function maxPrior(arr, n) {
  let m = -Infinity;
  for (let i = Math.max(0, arr.length - n - 1); i < arr.length - 1; i++) {
    if (arr[i] > m) m = arr[i];
  }
  return m;
}

function decide(candle) {
  const asset = candle.asset;
  const t = candle.t;
  if (firstT === null) firstT = t;
  const step = Math.round((t - firstT) / STEP_MS);
  const open = BigInt(candle.open);
  const close = BigInt(candle.close);
  applyFills(asset, step, open);
  latest.set(asset, close);
  const closeNum = Number(close) / 1000000000000;
  if (!closes.has(asset)) closes.set(asset, []);
  closes.get(asset).push(closeNum);
  const prevEma = ema32.get(asset);
  ema32.set(asset, prevEma === undefined ? closeNum : prevEma + (2 / 33) * (closeNum - prevEma));

  const eq = equity();
  const eqNum = Number(eq) / 1000000000000;
  if (eqNum > peakEquity) peakEquity = eqNum;
  const drawdown = peakEquity > 0 ? 1 - eqNum / peakEquity : 0;
  const held = (qty.get(asset) || 0n) > 0n;

  if (held) {
    const peak = Math.max(peakRef.get(asset) || closeNum, closeNum);
    peakRef.set(asset, peak);
    const entry = entryRef.get(asset) || closeNum;
    if (!hasPending(asset) && (closeNum < entry * (1 - STOP_PCT) || closeNum < peak * (1 - TRAIL_PCT))) {
      const heldQty = (qty.get(asset) || 0n) - pendingSellQty(asset);
      if (heldQty > 0n) {
        pending.push({ asset, side: "sell", amount: heldQty, step, core: false });
        exited.set(asset, true);
        cooldownUntil.set(asset, step + REENTRY_COOLDOWN);
        return { action: "sell", pct: 100 };
      }
    }
    return { action: "hold" };
  }

  if (hasPending(asset)) return { action: "hold" };
  if (hasUnobservedLaterPending(asset, step)) return { action: "hold" };

  if (!coreDone.get(asset)) {
    const pct = CORE_PCT[asset] || 20;
    const spend = (eq * BigInt(pct)) / 100n;
    if (spend <= btc - pendingBuySpend()) {
      pending.push({ asset, side: "buy", amount: spend, step, core: true });
      coreDone.set(asset, true);
      return { action: "buy", pct };
    }
    return { action: "hold" };
  }

  if (fills === 0 && step >= 280 && asset === "ETH") {
    const spend = (eq * 20n) / 100n;
    if (spend <= btc - pendingBuySpend()) {
      pending.push({ asset, side: "buy", amount: spend, step, core: false });
      return { action: "buy", pct: 20 };
    }
  }

  const hist = closes.get(asset);
  if (
    exited.get(asset) &&
    step > (cooldownUntil.get(asset) || -1) &&
    drawdown < REENTRY_DD_MAX &&
    hist.length > 64 &&
    closeNum > ema32.get(asset) &&
    Math.log(closeNum / hist[hist.length - 33]) > REENTRY_RET &&
    closeNum > maxPrior(hist, 64)
  ) {
    const spend = (eq * 20n) / 100n;
    if (spend <= btc - pendingBuySpend()) {
      pending.push({ asset, side: "buy", amount: spend, step, core: false });
      return { action: "buy", pct: 20 };
    }
  }

  return { action: "hold" };
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx = buffer.indexOf("\n");
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (line.length > 0) {
      let out;
      try {
        out = decide(JSON.parse(line));
      } catch (e) {
        out = { action: "hold" };
      }
      process.stdout.write(JSON.stringify(out) + "\n");
    }
    idx = buffer.indexOf("\n");
  }
});
process.stdin.on("end", () => {
  const line = buffer.trim();
  if (line.length > 0) {
    let out;
    try {
      out = decide(JSON.parse(line));
    } catch (e) {
      out = { action: "hold" };
    }
    process.stdout.write(JSON.stringify(out) + "\n");
  }
});
