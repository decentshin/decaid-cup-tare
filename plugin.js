/* cup-tare.reaplugin: tares the scale each time a dosing cup is put on it.
 *
 *   off      the machine sleeps or makes a drink, or the user paused it; the scale is not being read
 *   armed    waiting for a cup: a weight that rises by at least a cup's weight and then holds still
 *   taring   the tare was sent; waiting for the scale to read zero
 *   weighing beans are going in; nothing is tared until the cup is lifted off, however heavy they get
 *   locked   the beans were weighed and lifted off: nothing is tared and Dose is not touched until an
 *            espresso was made or the user asks for a new dose, so an espresso cup is left alone
 *
 * Lifting off a cup without beans returns to armed. Small settled changes while armed (moving the scale, drift)
 * only move the starting point. A tared cup that comes back is not tared again if it holds beans.
 *
 * The last cup and its beans are remembered. When the scale has lost its zero in between (a drink, a
 * restart, a tare by hand), a cup that comes back is told apart by its weight: with the same beans it
 * is not tared and the beans are shown under Dose; empty, it is tared as usual.
 *
 * While locked, the cup with the same beans may come back (and be topped up). With "Multiple dose" on,
 * the empty dosing cup may come back too, and starts a new weighing.
 *
 * Two more options, both off by default, act when a cup with beans is lifted off: the measured weight is
 * written to Dose, and Drink moves with it so that the ratio stays the same.
 */
function createPlugin(host) {
  "use strict";

  const ID = "cup-tare.reaplugin";
  const VERSION = "0.1.5";
  const TARE_URL = "http://127.0.0.1:8080/api/v1/scale/tare";
  const WORKFLOW_URL = "http://127.0.0.1:8080/api/v1/workflow";
  const SCALE_URL = "ws://127.0.0.1:8080/ws/v1/scale/snapshot";

  const STILL_G = 0.3;               // a weight "holds still" while it stays within this range
  const HEAVIEST_CUP_G = 400;        // heavier things (a hand, a portafilter) are not dosing cups
  const CUP_MATCH_G = 3;             // how close a cup must be to the "dosing cup weight" setting
  const SAME_BEANS_G = 1;            // how close the beans must be to the last ones to count as the same
  const EMPTY_MATCH_G = 0.5;         // how close an empty cup must be to the last one to end the lock
  const SHOW_STEP_G = 0.15;          // smaller changes of the beans are noise and are not shown
  const MIN_BEANS_G = 5;             // less than this in the cup counts as empty
  const MAX_DOSE_G = 30;             // the most that Streamline accepts as a dose
  const FRESH_MS = 1500;             // the beans must have held still this shortly before the lift
  const NOTE_MS = 5000;              // how long the result of setting Dose stays under it
  const TARE_WAIT_MS = 4000;         // how long the scale gets to follow a tare
  const TARE_TRIES = 2;
  const FORGET_MS = 10 * 60 * 1000;  // weighing ends when the weight has not moved for this long
  const LONG_GAP_MS = 5 * 60 * 1000; // no machine data for this long counts as having been asleep
  const TICK_MS = 500;
  const MAKING_DRINK = ["espresso", "hotWater", "steam"];

  let settings = { cupWeight: 0, lightest: 30, settleMs: 1000, setDose: false, keepRatio: false, multiple: false };
  let loaded = false;

  let phase = "off";
  let failed = false;       // the last tare was not followed by the scale
  let connected = false;    // a scale is connected
  let paused = false;       // the user switched it off until the next wake-up
  let resumed = false;      // the scale came back while beans were being weighed
  let base = 0;             // the settled weight without a cup; null: take the next settled weight
  let hold = null;          // the current still stretch: { min, max, sum, n, since }
  let weight = null;        // the latest weight
  let cup = 0;              // weight of the cup that was tared
  let beans = 0;            // settled weight of the beans so far
  let last = null;          // the last weighing: { cup, beans }
  let shift = 0;            // what the scale reads for the empty cup, when it came back full and was not tared
  let unsure = false;       // zero after a lift: the empty cup came back, or someone tared by hand
  let beansAt = 0;          // when the beans last held still at that weight
  let doseRun = 0;          // raised to drop an older write to Dose
  let written = null;       // the last { dose, drink, ratio } written, so that rounding does not move the ratio
  let note = null;          // { text, until }: shown as the message for a moment
  let locked = null;        // { grams }: the beans that were weighed; ends with an espresso or a new dose
  let kept = false;         // the cup came back with the same beans
  let newZero = false;      // locked, and zero after a lift: the empty cup, or the empty scale was tared by hand
  let shown = 0;            // the weight of the beans as shown under Dose
  let lifted = false;       // the tared cup was lifted off and may come back
  let tare = null;          // { from, sentAt, tries }

  let machine = null;       // the machine's last state
  let machineAt = 0;

  let socket = null;        // transport handle
  let socketRun = 0;        // raised to drop an old connection
  let feedNew = false;      // no status has come over this connection yet
  let retryMs = 1000;
  let retryTimer = null;
  let tickTimer = null;
  let served = "";          // the status text the skin was last told about

  const log = (msg) => host.log("[cup-tare] " + msg);
  const now = () => Date.now();

  function number(value, fallback, min, max) {
    const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  }

  const isOn = (value) => value === true || value === "true";

  // ---- phases

  function go(next) {
    if (phase !== next) log(phase + " -> " + next);
    if (next !== "armed" && next !== "locked") note = null;
    phase = next;
    if (next === "off") closeSocket();
    changed();
  }

  // `from` is the weight that counts as an empty scale: 0 after a wake-up or a tap,
  // null after a drink, so that whatever is on the scale then is left alone
  function arm(from) {
    failed = paused = lifted = resumed = unsure = kept = newZero = false;
    shift = shown = 0;
    base = from;
    hold = null;
    tare = null;
    beans = 0;
    go(locked ? "locked" : "armed");
    openSocket();
  }

  // The user wants to weigh again. What the scale reads without a cup is still known, so that
  // it also works with the empty dosing cup already on the scale.
  function newDose() {
    const wasLifted = lifted;
    locked = null;
    arm(base);
    lifted = wasLifted;
  }

  function isCup(rise) {
    if (settings.cupWeight > 0) return Math.abs(rise - settings.cupWeight) <= CUP_MATCH_G;
    return rise >= settings.lightest && rise <= HEAVIEST_CUP_G;
  }

  function sendTare(level, rise) {
    cup = rise;
    beans = 0;
    failed = lifted = resumed = unsure = kept = false;
    shift = shown = 0;
    hold = null;
    // the scale already reads zero with this cup on it
    if (Math.abs(level) <= 0.2) return go("weighing");
    tare = { from: level, sentAt: now(), tries: (tare ? tare.tries : 0) + 1 };
    log("tare a cup of " + rise.toFixed(1) + " g, try " + tare.tries);
    go("taring");
    Promise.resolve()
      .then(() => fetch(TARE_URL, { method: "PUT" }))
      .then((r) => { if (!r || !r.ok) log("tare refused: " + (r && r.status)); })
      .catch((e) => log("tare failed: " + e));
  }

  // the settled weight, or null while it still moves
  function settled(ms) {
    if (!hold) return null;
    const t = now() - hold.since;
    // a scale that only reports changes sends too few readings, so it gets twice the time
    return t >= ms && (hold.n >= 3 || t >= ms * 2) ? hold.sum / hold.n : null;
  }

  function onWeight(w) {
    weight = w;
    if (hold && Math.max(hold.max, w) - Math.min(hold.min, w) <= STILL_G) {
      hold.min = Math.min(hold.min, w);
      hold.max = Math.max(hold.max, w);
      hold.sum += w;
      hold.n++;
    } else {
      hold = { min: w, max: w, sum: w, n: 1, since: now() };
    }
    look();
  }

  function look() {
    if (!connected || weight === null) return;

    if (phase === "locked") return lookLocked();

    if (phase === "armed") {
      const level = settled(settings.settleMs);
      if (level === null) return;
      if (base === null) { base = level; return; }
      const rise = level - base;
      // the scale is still zeroed for the cup that was lifted off
      if (lifted && Math.abs(level) <= 1 && rise > cup / 2) {       // back and empty
        sendTare(level, cup);
        unsure = true;
        return;
      }
      if (lifted && level > 1 && isSameCupWithBeans(level)) {
        lifted = false;
        beans = level;
        return go("weighing");
      }
      if (isLastCupFull(rise)) {
        cup = last.cup;
        shift = base + cup;
        beans = rise - cup;
        lifted = false;
        return go("weighing");
      }
      if (isCup(rise)) return sendTare(level, rise);
      // something else was put on: leave the starting point where it was
      if (rise >= settings.lightest || (settings.cupWeight > 0 && rise >= settings.cupWeight / 2)) return;
      base = level;
      return;
    }

    if (phase === "taring") {
      // the reading jumped most of the way to zero, from above or from below: the tare is done
      if (Math.abs(weight - tare.from) > Math.abs(tare.from) * 0.6) {
        tare = null;
        hold = null;
        return go("weighing");
      }
      if (now() - tare.sentAt < TARE_WAIT_MS) return;
      if (tare.tries < TARE_TRIES) return sendTare(weight, cup);
      log("the scale did not follow the tare");
      const level = weight;
      arm(level); // leave this cup alone and wait for the next one
      failed = true;
      return changed();
    }

    if (phase === "weighing") {
      if (weight - shift <= -cup * 0.5) {
        const had = beans;
        const fresh = now() - beansAt <= FRESH_MS;
        const notTared = shift !== 0;
        const same = (notTared || kept) && last !== null && Math.abs(had - last.beans) <= SAME_BEANS_G;
        if (had >= MIN_BEANS_G && !same) last = fresh ? { cup, beans: had } : null;
        // With "Set Dose" on, more than a dose is a mistake to correct, not a result to keep
        if (had >= MIN_BEANS_G && fresh && !same && !(settings.setDose && had > MAX_DOSE_G)) {
          locked = { grams: Math.round(had * 10) / 10 };
        }
        arm(notTared ? shift - cup : weight);
        beans = had;
        lifted = !notTared;
        if (settings.setDose && !same) useAsDose(had, fresh);
        return;
      }
      const reading = settled(500);
      if (reading === null) return;
      const level = reading - shift;
      if (resumed) {
        // the same beans are still there: go on. Otherwise the scale was restarted and has a new zero
        resumed = false;
        if (beans < MIN_BEANS_G || Math.abs(level - beans) > CUP_MATCH_G) return arm(0);
      }
      // the zero was a tare by hand, and only now the cup is back: start again from that zero
      if (unsure && beans < 1 && last && last.cup > MAX_DOSE_G + CUP_MATCH_G
          && (Math.abs(level - last.cup) <= CUP_MATCH_G || isLastCupFull(level))) return arm(0);
      beans = level;
      beansAt = now();
      if (Math.abs(beans - shown) >= SHOW_STEP_G) shown = beans;
      changed();
      if (now() - hold.since > FORGET_MS) arm(null);
    }
  }

  // The beans are weighed. Only the dosing cup may come back; anything else, such as an
  // espresso cup, is neither tared nor weighed.
  function lookLocked() {
    const level = settled(settings.settleMs);
    if (level === null) return;
    if (base === null) { base = level; return; }
    // it was a tare by hand: the cup that comes back now stands on the new zero
    if (newZero && (isLastCupFull(level) || isLastCupEmpty(level))) {
      base = 0;
      lifted = newZero = false;
    }
    const rise = level - base;
    if (isLastCupFull(rise)) {
      const zeroKept = lifted && Math.abs(level - last.beans) <= SAME_BEANS_G;
      cup = last.cup;
      shift = zeroKept ? 0 : base + cup;
      beans = shown = level - shift;
      lifted = false;
      kept = true;
      go("weighing");
      return show("Same beans. Dose kept");
    }
    if (settings.multiple && isLastCupEmpty(rise)) {
      const zeroKept = lifted && Math.abs(level) <= 1;
      sendTare(level, last.cup);
      unsure = zeroKept; // or someone tared the empty scale by hand
      return;
    }
    if (rise <= EMPTY_MATCH_G) { base = level; newZero = false; } // drift, or something was taken off
    else if (lifted && Math.abs(level) <= 1) newZero = true;
  }

  const isLastCupEmpty = (rise) => last !== null && Math.abs(rise - last.cup) <= EMPTY_MATCH_G;
  const isLastCupFull = (rise) => last !== null && Math.abs(rise - last.cup - last.beans) <= SAME_BEANS_G;

  // With a dosing cup weight set, a heavier reading can only be beans. Without one, more than a
  // dose of beans could also be another cup, unless it is the weight that was just measured.
  function isSameCupWithBeans(level) {
    return settings.cupWeight > 0 || level <= settings.lightest || Math.abs(level - beans) <= CUP_MATCH_G;
  }

  // ---- Dose and Drink

  const resting = () => phase === "armed" || phase === "locked";

  function show(text) {
    note = { text, until: now() + NOTE_MS };
    changed();
  }

  // The drink for a new dose at the current ratio, or null when there is none to keep (no dose, or
  // stop-at-weight is off). The same rounding as Streamline: a tenth of a gram.
  function drinkFor(dose, oldDose, oldDrink) {
    if (!(oldDose > 0) || !(oldDrink > 0)) return null;
    const mine = written && written.dose === oldDose && written.drink === oldDrink;
    const ratio = mine ? written.ratio : oldDrink / oldDose;
    const drink = Math.round(dose * ratio * 10) / 10;
    return drink >= 1 && drink <= 2000 ? { drink, ratio } : null;
  }

  async function useAsDose(grams, fresh) {
    const dose = Math.round(grams * 10) / 10;
    // still pouring when the cup was lifted: the last weight is not the whole dose
    if (!fresh) { log("lifted before the beans held still"); return show("Lifted early. Not saved"); }
    if (dose < 1) return; // an empty cup
    if (dose < MIN_BEANS_G) return show("Under " + MIN_BEANS_G + " g limit: " + dose.toFixed(1) + " g");
    if (dose > MAX_DOSE_G) {
      log("not a dose: " + dose + " g");
      return show(overLimit(dose));
    }
    const run = ++doseRun;
    try {
      const got = await fetch(WORKFLOW_URL, { method: "GET" });
      if (!got || !got.ok) throw new Error("read " + (got && got.status));
      const context = (await got.json()).context || {};
      if (!loaded || run !== doseRun) return;
      if (MAKING_DRINK.includes(machine)) return log("a drink has started; Dose not changed");
      const oldDose = Number(context.targetDoseWeight);
      if (oldDose !== dose) {
        const patch = { context: { targetDoseWeight: dose } };
        const next = settings.keepRatio ? drinkFor(dose, oldDose, Number(context.targetYield)) : null;
        if (next) {
          patch.context.targetYield = next.drink;
          // the weight the machine stops at must match the Drink on screen
          patch.profile = { target_weight: next.drink };
        }
        const put = await fetch(WORKFLOW_URL, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
        });
        if (!put || !put.ok) throw new Error("write " + (put && put.status));
        written = next ? { dose, drink: next.drink, ratio: next.ratio } : null;
        log("dose " + dose + " g" + (next ? ", drink " + next.drink + " g" : ""));
        if (!loaded) return;
        host.emit("changed", { what: "workflow" }); // Streamline reads Dose and Drink again
      }
      if (run === doseRun && resting()) show("Dose set: " + dose.toFixed(1) + " g");
    } catch (e) {
      log("dose not set: " + e);
      if (!loaded || run !== doseRun) return;
      if (phase === "locked") newDose(); // there is no dose to protect
      if (resting()) show("Dose not set");
    }
  }

  // ---- the scale's live weight, read only while it is needed

  function openSocket() {
    if (!loaded || phase === "off") return;
    if (!tickTimer) tick();
    if (socket || retryTimer) return;
    const run = ++socketRun;
    socket = "opening";
    Promise.resolve()
      .then(() => host.transport.open({ kind: "websocket", url: SCALE_URL }))
      .then((opened) => {
        if (run !== socketRun) return host.transport.close(opened.handle);
        socket = opened.handle;
        feedNew = true;
        retryMs = 1000;
        host.transport.onEvent(opened.handle, (event) => {
          if (run !== socketRun) return;
          if (event.type === "data") onMessage(event.data);
          else if (event.type === "close") lost(run);
        });
      })
      .catch((e) => { log("scale feed: " + e); lost(run); });
  }

  function lost(run) {
    if (run !== socketRun) return;
    socketRun++;
    socket = null;
    scaleGone();
    if (phase === "off") return;
    retryTimer = setTimeout(() => { retryTimer = null; openSocket(); }, retryMs);
    retryMs = Math.min(30000, retryMs * 2);
  }

  function closeSocket() {
    const handle = socket;
    socketRun++;
    socket = null;
    connected = false;
    weight = null;
    hold = null;
    if (retryTimer) clearTimeout(retryTimer);
    if (tickTimer) clearTimeout(tickTimer);
    retryTimer = tickTimer = null;
    if (handle && handle !== "opening") Promise.resolve().then(() => host.transport.close(handle)).catch(() => {});
  }

  function scaleGone() {
    connected = false;
    weight = null;
    hold = null;
    changed();
  }

  function onMessage(text) {
    let m;
    try { m = JSON.parse(text); } catch (e) { return; }
    if (!m) return;
    // the first status only tells whether a scale is there; a later one means it was switched on again
    const first = feedNew;
    if (m.status) feedNew = false;
    if (m.status === "disconnected") return scaleGone();
    if (m.status === "connected") {
      connected = true;
      hold = null;
      weight = null;
      // a scale that was just switched on starts from its own zero
      if (!first && (resting() || phase === "taring")) arm(0);
      else if (phase === "weighing" && shift) arm(0);
      else if (phase === "weighing") resumed = true;
      return changed();
    }
    if (typeof m.weight === "number" && Number.isFinite(m.weight)) {
      connected = true;
      onWeight(m.weight);
    }
  }

  function tick() {
    tickTimer = null;
    if (!loaded || phase === "off") return;
    look();
    if (note && now() >= note.until) { note = null; changed(); }
    if (phase !== "off" && !tickTimer) tickTimer = setTimeout(tick, TICK_MS);
  }

  // ---- the machine

  function onMachine(state) {
    if (typeof state !== "string") return;
    const before = now() - machineAt > LONG_GAP_MS ? null : machine;
    machine = state;
    machineAt = now();
    if (state === "espresso") locked = null; // the weighed beans are used; steam and hot water keep the lock
    if (state === "sleeping" || MAKING_DRINK.includes(state)) {
      if (phase !== "off") go("off");
    } else if (before === null || before === "sleeping") {
      log("machine is awake");
      last = locked = null;
      arm(0);
    } else if (MAKING_DRINK.includes(before) && !paused) {
      arm(null);
    }
  }

  // ---- Streamline

  // Two places under Dose: a short line under the label (about 16 characters fit), which can be
  // tapped, and a pill under the value for messages (24 characters at most).
  function lineText() {
    if (phase === "off") return paused ? "Auto tare off" : "Auto tare";
    if (!connected) return "No scale yet";
    if (failed) return "Try again";
    return { armed: "Place cup", taring: "Taring", weighing: "Add beans", locked: "New dose" }[phase];
  }

  function messageText() {
    if (phase === "off" || !connected) return "";
    if (failed) return "Tare failed";
    if (note && phase !== "taring") return note.text;
    if (phase === "locked") return (settings.setDose ? "Dose locked: " : "Beans weighed: ") + locked.grams.toFixed(1) + " g";
    if (phase !== "weighing") return "";
    if (!shift && shown < 1) return "Dosing cup tared";
    if (settings.setDose && shown > MAX_DOSE_G) return overLimit(shown);
    return "Beans settled: " + shown.toFixed(1) + " g";
  }

  const overLimit = (grams) => "Over " + MAX_DOSE_G + " g limit: " + grams.toFixed(1) + " g";

  function changed() {
    const text = lineText() + "|" + messageText();
    if (!loaded || text === served) return;
    served = text;
    host.emit("changed", { what: "skin" });
  }

  function skinAnswer() {
    const isLocked = phase === "locked" && connected;
    const message = messageText();
    const surfaces = [{
      id: "cup-tare", kind: "tile-line", tile: "dose", text: lineText(), active: phase !== "off",
      // a tap pauses it, starts it again, retries a failed tare, or ends the lock
      action: isLocked && !failed ? { type: "call", endpoint: "new-dose", field: "on", value: 1 }
        : { type: "call", endpoint: "arm", field: "on", value: phase === "off" || failed ? 1 : 0 },
    }];
    // Streamline draws the largest size that the text fits in
    if (message) surfaces.push({ id: "message", kind: "tile-hint", tile: "dose", text: message, size: "large", active: true });
    return { version: 1, live: { endpoint: "changed" }, surfaces };
  }

  function reply(request, status, body) {
    return { requestId: request.requestId, status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  }

  return {
    id: ID,
    version: VERSION,

    onLoad(values) {
      const s = values || {};
      settings = {
        cupWeight: number(s.CupWeight, 0, 0, 1000),
        lightest: number(s.LightestCup, 30, 5, HEAVIEST_CUP_G),
        settleMs: number(s.SettleTime, 1, 0.3, 10) * 1000,
        setDose: isOn(s.SetDose),
        keepRatio: isOn(s.KeepRatio),
        multiple: isOn(s.MultipleDose),
      };
      loaded = true;
    },

    onUnload() {
      loaded = false;
      phase = "off";
      closeSocket();
    },

    onEvent(event) {
      if (loaded && event && event.name === "stateUpdate") {
        const p = event.payload;
        onMachine(p && p.state && p.state.state);
      }
    },

    __httpRequestHandler(request) {
      if (request.endpoint === "skin") return reply(request, 200, skinAnswer());
      if (request.endpoint === "status") {
        return reply(request, 200, { phase, paused, failed, scaleConnected: connected, weight, startingWeight: base, cup, beans, last, locked, machine, settings });
      }
      if (request.endpoint === "arm") {
        if (request.method !== "POST") return reply(request, 405, { error: "use POST" });
        const on = Number(request.body && request.body.on);
        if (on !== 0 && on !== 1) return reply(request, 400, { error: "on must be 0 or 1" });
        if (on && MAKING_DRINK.includes(machine)) return reply(request, 409, { error: "the machine is making a drink" });
        if (on) { last = locked = null; arm(0); }
        else { paused = true; failed = false; go("off"); }
        return reply(request, 200, { phase });
      }
      if (request.endpoint === "new-dose") {
        if (request.method !== "POST") return reply(request, 405, { error: "use POST" });
        if (phase !== "locked") return reply(request, 409, { error: "no dose is locked" });
        newDose();
        return reply(request, 200, { phase });
      }
      return reply(request, 404, { error: "not found" });
    },
  };
}
