// Runs the plugin against a simulated scale, machine and clock. No tablet is needed: `node --test`
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const TARED = 'Dosing cup tared';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const SOURCE = read('plugin.js'), MANIFEST = JSON.parse(read('manifest.json'));

async function setup({ settings = {}, tareWorks = true, tareDelay = 200, everyMs = 100, noise = 0.05, context = { targetDoseWeight: 18, targetYield: 36 }, workflowStatus = 200 } = {}) {
  let time = 1_000_000, timers = [], ids = 0, seed = 7;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5;
  const later = (fn, ms) => { timers.push({ id: ++ids, at: time + ms, fn }); return ids; };
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  const s = { load: 0, zero: 0, on: false, tares: [], emits: [], opens: 0, sock: null, state: null, writes: [], reads: 0, context: { ...context } };
  const reading = () => Math.round((s.load - s.zero + rnd() * noise) * 100) / 100;
  const send = m => s.sock?.({ type: 'data', dataType: 'text', data: JSON.stringify(m) });
  const host = {
    log() {}, emit: (n, p) => s.emits.push([n, p]),
    transport: {
      open: async o => { assert.equal(o.kind, 'websocket'); s.opens++; return { handle: 'h' + s.opens }; },
      onEvent: (h, cb) => { s.sock = cb; if (s.on) send({ status: 'connected' }); },
      close: async () => { s.sock = null; },
    },
  };
  const fetch = async (url, o) => {
    if (url.endsWith('/api/v1/workflow')) {
      if (o.method === 'GET') { s.reads++; return { ok: true, status: 200, json: async () => ({ context: { ...s.context }, profile: { title: 'P' } }) }; }
      assert.equal(o.method, 'PUT'); const body = JSON.parse(o.body); s.writes.push(body);
      if (workflowStatus === 200) Object.assign(s.context, body.context);
      return { ok: workflowStatus === 200, status: workflowStatus };
    }
    assert.match(url, /\/api\/v1\/scale\/tare$/); assert.equal(o.method, 'PUT');
    s.tares.push(Math.round(s.load - s.zero));
    if (tareWorks) later(() => { s.zero = s.load; }, tareDelay);
    return { ok: true, status: 200 };
  };
  class Clock extends Date { static now() { return time; } }
  const create = new Function('fetch', 'setTimeout', 'clearTimeout', 'Date', SOURCE + '\nreturn createPlugin;')(fetch, later, id => { timers = timers.filter(t => t.id !== id); }, Clock);
  const p = create(host); p.onLoad(settings);
  let nextWeight = time, nextMachine = time;
  const run = async (sec, each) => {
    const end = time + sec * 1000, from = time;
    while (time < end) {
      time += 50; each?.((time - from) / (sec * 1000));
      const due = timers.filter(t => t.at <= time); timers = timers.filter(t => t.at > time); due.forEach(t => t.fn());
      if (s.state && time >= nextMachine) { nextMachine = time + 250; p.onEvent({ name: 'stateUpdate', payload: { state: { state: s.state } } }); }
      if (s.on && time >= nextWeight) { nextWeight = time + everyMs; send({ weight: reading(), weightFlow: 0 }); }
      await flush();
    }
  };
  return Object.assign(s, {
    p, run, reading,
    power: on => { s.on = on; if (on) s.zero = s.load; send({ status: on ? 'connected' : 'disconnected' }); },
    put: (g, sec = 0.3) => { const a = s.load; return run(sec, k => { s.load = a + g * k; }); },
    get: (endpoint, method = 'GET', body = null) => { const r = p.__httpRequestHandler({ requestId: '1', endpoint, method, body, query: {} }); return { status: r.status, body: JSON.parse(r.body) }; },
    // the message under the value, or else the line under the label
    text: () => JSON.parse(p.__httpRequestHandler({ endpoint: 'skin' }).body).surfaces.at(-1).text,
    line: () => JSON.parse(p.__httpRequestHandler({ endpoint: 'skin' }).body).surfaces[0].text,
    phase: () => JSON.parse(p.__httpRequestHandler({ endpoint: 'status' }).body).phase,
  });
}
// asleep, woken, scale switched on, moved to the countertop
async function awake(o) {
  const s = await setup(o); s.state = 'sleeping'; await s.run(2); s.state = 'idle'; await s.run(2);
  s.power(true); await s.run(1); return s;
}

test('manifest and plugin agree', () => {
  assert.equal(new Function(SOURCE + '\nreturn createPlugin;')()({}).id, MANIFEST.id);
  assert.equal(new Function(SOURCE + '\nreturn createPlugin;')()({}).version, MANIFEST.version);
});

test('the whole routine: wake, scale on, move it, cup, tare, beans, lift', async () => {
  const s = await setup();
  s.state = 'sleeping'; await s.run(3); assert.equal(s.opens, 0, 'the scale is not read while asleep');
  s.state = 'idle'; await s.run(2); assert.equal(s.text(), 'No scale yet');
  s.power(true); await s.run(1); assert.equal(s.text(), 'Place cup');
  await s.run(2, k => { s.load = Math.sin(k * 25) * 40; });      // carried and set down
  s.load = 1.8; await s.run(3);                                  // settles off zero
  await s.run(5, k => { s.load = 1.8 + k * 0.9; });              // drifts
  assert.deepEqual(s.tares, []);
  await s.put(107); await s.run(2.5);
  assert.equal(s.tares.length, 1); assert.equal(s.text(), TARED); assert.ok(Math.abs(s.reading()) < 0.5);
  await s.put(12, 4); await s.run(3); await s.put(6, 3); await s.run(5);
  assert.equal(s.tares.length, 1, 'beans are never tared'); assert.ok(Math.abs(s.reading() - 18) < 0.5);
  await s.put(-125); await s.run(2);
  assert.match(s.text(), /^Beans weighed: 1[78]\.\d g$/); assert.equal(s.reads + s.writes.length, 0, 'Dose is left alone by default');
  await s.put(150); await s.run(3); assert.equal(s.tares.length, 1, 'an espresso cup is not tared');
  s.state = 'espresso'; await s.run(20); s.state = 'idle'; await s.run(3); await s.put(-150); await s.run(2); assert.equal(s.text(), 'Place cup');
  await s.put(107); await s.run(3); assert.equal(s.text(), TARED, 'the scale is still zeroed for the dosing cup'); assert.ok(Math.abs(s.reading()) < 0.5);
});

test('scale switched on before the app wakes', async () => {
  const s = await setup(); s.state = 'sleeping'; s.power(true); await s.run(2); s.state = 'idle'; await s.run(2);
  await s.put(60); await s.run(2); assert.equal(s.tares.length, 1);
});

test('scale restarts while the plugin waits', async () => {
  const s = await awake(); await s.put(5); await s.run(2); s.power(false); await s.run(3); assert.equal(s.text(), 'No scale yet');
  s.power(true); await s.run(2); await s.put(80); await s.run(2); assert.equal(s.tares.length, 1); assert.equal(s.phase(), 'weighing');
});

test('app started while the machine is already awake', async () => {
  const s = await setup(); s.state = 'idle'; s.power(true); await s.run(2); await s.put(90); await s.run(2); assert.equal(s.tares.length, 1);
});

test('beans without a cup, or in a cup the scale already zeroed, are not tared', async () => {
  const s = await awake(); await s.put(18, 4); await s.run(5); assert.deepEqual(s.tares, []);
});

test('a portafilter or a leaning hand is not tared', async () => {
  const s = await awake(); await s.put(620); await s.run(4); await s.put(-620); await s.run(2); assert.deepEqual(s.tares, []);
  await s.put(107); await s.run(2); assert.equal(s.tares.length, 1);
});

test('with a dosing cup weight, only that cup is tared', async () => {
  const s = await awake({ settings: { CupWeight: 107 } });
  await s.put(240); await s.run(3); await s.put(-240); await s.run(2); assert.deepEqual(s.tares, []);
  await s.put(125); await s.run(3); assert.deepEqual(s.tares, [], 'a cup that already holds beans'); await s.put(-125); await s.run(2);
  await s.put(108); await s.run(2); assert.equal(s.tares.length, 1);
});

test('a light cup works with its weight set', async () => {
  const s = await awake({ settings: { CupWeight: 14 } }); await s.put(14); await s.run(2.5); assert.equal(s.tares.length, 1); assert.equal(s.phase(), 'weighing');
  await s.put(15, 3); await s.run(3); assert.equal(s.tares.length, 1); assert.ok(Math.abs(s.reading() - 15) < 0.5);
});

test('lifting an empty cup starts the wait again', async () => {
  const s = await awake(); await s.put(200); await s.run(2); assert.equal(s.tares.length, 1);
  await s.put(-200); await s.run(2); assert.equal(s.text(), 'Place cup');
  await s.put(107); await s.run(2); assert.equal(s.tares.length, 2); assert.ok(Math.abs(s.reading()) < 0.5);
  await s.put(18, 4); await s.run(3); assert.equal(s.tares.length, 2); assert.ok(Math.abs(s.reading() - 18) < 0.5);
});

test('beans that start falling during the tare are not tared again', async () => {
  const s = await awake({ tareDelay: 600 }); await s.put(107); while (!s.tares.length) await s.run(0.05);
  await s.put(18, 3); await s.run(4); assert.equal(s.tares.length, 1); assert.ok(s.reading() > 12);
});

test('a scale that ignores the tare is asked twice, then left alone', async () => {
  const s = await awake({ tareWorks: false }); await s.put(107); await s.run(15);
  assert.equal(s.tares.length, 2); assert.equal(s.text(), 'Tare failed');
});

test('never tares during a drink, and sleep stops it', async () => {
  for (const state of ['espresso', 'steam', 'hotWater', 'sleeping']) {
    const s = await awake(); s.state = state; await s.run(1); await s.put(107); await s.run(4);
    assert.deepEqual(s.tares, [], state);
    if (state === 'espresso') { s.state = 'idle'; await s.run(4); assert.deepEqual(s.tares, [], 'nor after the shot'); }
  }
});

test('a tap starts it for another coffee, also with the cup already on', async () => {
  const s = await awake(); s.state = 'espresso'; await s.run(1);
  assert.equal(s.get('arm', 'POST', { on: 1 }).status, 409);
  s.state = 'idle'; await s.run(1); await s.put(107); await s.run(1);
  assert.equal(s.get('arm', 'POST', { on: 1 }).status, 200); await s.run(3); assert.equal(s.tares.length, 1);
  assert.equal(s.get('arm', 'POST', { on: 0 }).body.phase, 'off');
  assert.equal(s.get('arm').status, 405); assert.equal(s.get('arm', 'POST', { on: 9 }).status, 400);
});

test('keeps waiting for a cup however long it takes', async () => {
  const s = await awake(); await s.run(1200); assert.equal(s.text(), 'Place cup'); await s.put(107); await s.run(2.5); assert.equal(s.tares.length, 1);
});

test('a slow scale that sends one reading a second', async () => {
  const s = await awake({ everyMs: 1000 }); await s.put(107); await s.run(5); assert.equal(s.tares.length, 1);
});

test('the feed is opened again after it drops', async () => {
  const s = await awake(); s.sock({ type: 'close' }); s.sock = null; await s.run(4); assert.ok(s.opens >= 2);
  await s.put(107); await s.run(3); assert.equal(s.tares.length, 1);
});

test('unloading closes the feed', async () => { const s = await awake(); s.p.onUnload(); await s.run(1); assert.equal(s.sock, null); });

// ---- Set Dose automatically, Change Drink to keep the ratio

const DOSE = { SetDose: true }, BOTH = { SetDose: true, KeepRatio: true };
// one weighing: cup on, tare, beans in, a moment's rest, cup off
async function weigh(s, beans, cup = 107, rest = 2) {
  await s.put(cup); await s.run(2.5); await s.put(beans, 4); await s.run(rest); await s.put(-cup - beans); await s.run(1.5);
}
const near = (a, b, d = 0.11) => assert.ok(Math.abs(a - b) <= d, a + ' is not close to ' + b);

test('Set Dose: lifting the cup writes the beans to Dose and leaves Drink alone', async () => {
  const s = await awake({ settings: DOSE });
  await s.put(107); await s.run(2.5); await s.put(20.3, 4); await s.run(3); assert.equal(s.writes.length, 0, 'not before the lift');
  await s.put(-127.3); await s.run(1.5);
  assert.equal(s.writes.length, 1); assert.deepEqual(Object.keys(s.writes[0]), ['context']); assert.deepEqual(Object.keys(s.writes[0].context), ['targetDoseWeight']);
  near(s.context.targetDoseWeight, 20.3); assert.equal(s.context.targetYield, 36);
  assert.ok(s.emits.some(([n, b]) => n === 'changed' && b.what === 'workflow'), 'Streamline is told');
  assert.match(s.text(), /^Dose set: 20\.[234] g$/); await s.run(6); assert.match(s.text(), /^Dose locked: 20\.[234] g$/);
});

test('Keep the ratio: Drink and the stop weight move with Dose', async () => {
  const s = await awake({ settings: BOTH }); await weigh(s, 20);
  const w = s.writes[0]; near(w.context.targetDoseWeight, 20);
  assert.equal(w.context.targetYield, Math.round(w.context.targetDoseWeight * 2 * 10) / 10); assert.deepEqual(w.profile, { target_weight: w.context.targetYield });
});

test('Keep the ratio: uses the ratio at that moment, and does not wander over many doses', async () => {
  const s = await awake({ settings: { ...BOTH, MultipleDose: true }, noise: 0, context: { targetDoseWeight: 18, targetYield: 41 } });
  for (const g of [18.3, 17.7, 18.1, 17.9, 18.4, 17.6, 18.2, 18]) await weigh(s, g);
  assert.equal(s.context.targetDoseWeight, 18); assert.equal(s.context.targetYield, 41);
  s.context.targetYield = 54; await weigh(s, 20); assert.equal(s.context.targetYield, 60, 'the user changed the ratio to 1:3');
});

test('Keep the ratio alone does nothing', async () => { const s = await awake({ settings: { KeepRatio: true } }); await weigh(s, 20); assert.equal(s.reads + s.writes.length, 0); });

test('no ratio to keep: stop-at-weight off, or no dose yet', async () => {
  for (const context of [{ targetDoseWeight: 18, targetYield: 0 }, { targetDoseWeight: null, targetYield: 36 }]) {
    const s = await awake({ settings: BOTH, context }); await weigh(s, 20); near(s.context.targetDoseWeight, 20); assert.equal(s.context.targetYield, context.targetYield);
  }
});

test('an empty cup, too much weight, or a lift in mid-pour does not change Dose', async () => {
  let s = await awake({ settings: BOTH }); await weigh(s, 0.5); assert.equal(s.writes.length, 0); assert.equal(s.text(), 'Place cup');
  s = await awake({ settings: BOTH }); await weigh(s, 45); assert.equal(s.writes.length, 0); assert.match(s.text(), /^Over 30 g limit: 4[45]\.\d g$/);
  s = await awake({ settings: BOTH }); await weigh(s, 18, 107, 0); assert.equal(s.writes.length, 0); assert.equal(s.text(), 'Lifted early. Not saved');
});

test('the same dose is not written again; a topped-up cup is', async () => {
  const s = await awake({ settings: BOTH, noise: 0 }); await weigh(s, 18); assert.equal(s.writes.length, 0); assert.equal(s.text(), 'Dose set: 18.0 g');
  await s.put(125); await s.run(3); assert.equal(s.tares.length, 1); await s.put(1.5, 1); await s.run(2); await s.put(-126.5); await s.run(1.5);
  assert.deepEqual(s.writes.map(w => w.context), [{ targetDoseWeight: 19.5, targetYield: 39 }]);
});

test('the emptied cup coming back after grinding does not change Dose', async () => {
  const s = await awake({ settings: BOTH }); await weigh(s, 20); await s.put(107); await s.run(3); await s.put(-107); await s.run(2); assert.equal(s.writes.length, 1);
});

test('a refused write is shown and the next cup works as usual', async () => {
  const s = await awake({ settings: BOTH, workflowStatus: 503 }); await weigh(s, 20); assert.equal(s.text(), 'Dose not set');
  await s.run(6); await s.put(107); await s.run(3); assert.equal(s.text(), TARED);
});

test('a drink that starts with the cup on the scale leaves Dose alone', async () => {
  const s = await awake({ settings: BOTH }); await s.put(107); await s.run(2.5); await s.put(20, 4); await s.run(2);
  s.state = 'espresso'; await s.run(1); await s.put(-127); await s.run(2); s.state = 'idle'; await s.run(3); assert.equal(s.writes.length, 0);
});

// ---- the cup comes back

const back = async (s, g) => { await s.put(g); await s.run(3); };
const loseZero = {
  'a drink': async s => { s.state = 'espresso'; await s.run(2); s.zero = s.load; await s.run(20); s.state = 'idle'; await s.run(4); },
  'a scale restart': async s => { s.power(false); await s.run(3); s.power(true); await s.run(2); },
  'a tare by hand': async s => { s.zero = s.load; await s.run(3); },
};
const weighed = async (settings) => {
  const s = await awake({ settings: { MultipleDose: true, ...settings }, context: { targetDoseWeight: 17, targetYield: 34 } });
  await back(s, 107); await back(s, 18); await s.put(-125); await s.run(8); return s;
};

for (const CupWeight of [0, 107]) {
  const mode = CupWeight ? 'cup weight set' : 'any cup';
  test(`back with the same beans, zero kept (${mode})`, async () => {
    const s = await weighed({ CupWeight }); await back(s, 125);
    assert.equal(s.tares.length, 1); assert.ok(Math.abs(s.reading() - 18) < 0.5);
  });
  test(`back empty, zero kept (${mode})`, async () => {
    const s = await weighed({ CupWeight }); await back(s, 107); assert.ok(Math.abs(s.reading()) < 0.5); assert.equal(s.text(), TARED);
    await back(s, 18); assert.equal(s.tares.length, 1); assert.ok(Math.abs(s.reading() - 18) < 0.5);
  });
  for (const [name, lose] of Object.entries(loseZero)) {
    test(`back with the same beans after ${name} (${mode})`, async () => {
      const s = await weighed({ CupWeight, SetDose: true }); const writes = s.writes.length;
      await lose(s); await back(s, 124.6);
      assert.equal(s.tares.length, 1, 'not tared'); if (name !== 'a drink') assert.equal(s.text(), 'Same beans. Dose kept'); await s.run(4); assert.match(s.text(), /^Beans settled: 1[78]\.\d g$/);
      assert.ok(Math.abs(parseFloat(s.text().slice(15)) - 17.6) < 0.3, s.text());
      await s.put(-124.6); await s.run(3); assert.equal(s.writes.length, writes, 'the same beans leave Dose alone');
      await back(s, 124.6); await s.run(4); assert.match(s.text(), /^Beans settled/, 'and once more'); await s.put(-124.6, 0.3); await s.run(3);
      await back(s, 107); assert.equal(s.tares.length, 2, 'the empty cup is tared'); assert.equal(s.text(), TARED);
    });
    test(`back empty after ${name} (${mode})`, async () => {
      const s = await weighed({ CupWeight }); await lose(s); await back(s, 107);
      assert.equal(s.tares.length, 2); assert.equal(s.text(), TARED); assert.ok(Math.abs(s.reading()) < 0.5);
      await back(s, 18); assert.equal(s.tares.length, 2); assert.ok(Math.abs(s.reading() - 18) < 0.5);
    });
  }
}

test('the same beans, then topped up: shown, and written to Dose', async () => {
  const s = await weighed({ SetDose: true }); await loseZero['a scale restart'](s); await back(s, 125); await back(s, 2); await s.run(4);
  assert.match(s.text(), /^Beans settled: (20\.\d|19\.9) g$/); await s.put(-127); await s.run(2); assert.ok(Math.abs(s.context.targetDoseWeight - 20) < 0.3);
});

test('a light cup that comes back empty: a dose as heavy as the cup is not tared', async () => {
  const s = await awake({ settings: { CupWeight: 20 } }); await back(s, 20); await back(s, 18); await s.put(-38); await s.run(4);
  await back(s, 20); await back(s, 20); assert.equal(s.tares.length, 1);
});

test('the last cup is forgotten after sleep and after a tap', async () => {
  let s = await weighed({}); s.state = 'sleeping'; await s.run(2); s.zero = s.load; s.state = 'idle'; await s.run(3);
  await back(s, 125); assert.equal(s.tares.length, 2);
  s = await weighed({}); s.zero = s.load; s.get('arm', 'POST', { on: 0 }); s.get('arm', 'POST', { on: 1 }); await s.run(2);
  await back(s, 125); assert.equal(s.tares.length, 2);
});

// ---- the lock: an espresso cup does not change Dose

const shot = async (s, coffee = 36) => { s.state = 'espresso'; await s.run(1); s.zero = s.load; await s.put(coffee, 25); s.state = 'idle'; await s.run(3); };
const lockedAt = async (settings = {}, beans = 18) => {
  const s = await awake({ settings: { ...DOSE, ...settings }, context: { targetDoseWeight: 17, targetYield: 34 } });
  await weigh(s, beans); await s.run(6); assert.match(s.text(), /^Dose locked: /); return s;
};
const hasNewDose = s => s.line() === 'New dose' && s.get('skin').body.surfaces[0].action.endpoint === 'new-dose';

for (const MultipleDose of [false, true]) for (const CupWeight of [0, 107]) {
  const mode = `Multiple dose ${MultipleDose ? 'on' : 'off'}, ${CupWeight ? 'cup weight set' : 'any cup'}`, set = { MultipleDose, CupWeight };
  // 117 g is the cup that caused it: on the dosing cup's zero it looks like 10 g of beans
  for (const espressoCup of [25, 60, 95, 112, 117, 135, 220]) test(`an espresso cup of ${espressoCup} g changes nothing (${mode})`, async () => {
    const s = await lockedAt(set), tares = s.tares.length;
    await back(s, espressoCup); await s.put(-espressoCup); await s.run(2); await back(s, espressoCup);
    assert.equal(s.tares.length, tares); assert.match(s.text(), /^Dose locked: /);
    await shot(s); await s.put(-espressoCup - 36); await s.run(3); assert.equal(s.writes.length, 1);
    await back(s, 107); assert.equal(s.tares.length, tares + 1, 'the next dosing cup is tared');
    await back(s, 20); await s.put(-127); await s.run(2); near(s.context.targetDoseWeight, 20, 0.3); assert.equal(s.writes.length, 2);
  });
  test(`an espresso cup as heavy as the dosing cup does not change Dose (${mode})`, async () => {
    const s = await lockedAt(set); await back(s, 107); await shot(s, 20); await s.put(-127); await s.run(3); assert.equal(s.writes.length, 1);
    const l = await lockedAt(set); await back(l, 107); await l.put(-107); await l.run(3); assert.match(l.text(), /^Dose locked: /, 'and lifted off again');
  });
  test(`the same beans come back: Dose is kept, topping up works (${mode})`, async () => {
    const s = await lockedAt(set); s.context.targetDoseWeight = 17.5; await back(s, 125); assert.equal(s.text(), 'Same beans. Dose kept');
    await s.put(-125); await s.run(2); assert.equal(s.context.targetDoseWeight, 17.5, 'a Dose set by hand is kept');
    await back(s, 125); await back(s, 2); await s.put(-127); await s.run(2); near(s.context.targetDoseWeight, 20, 0.3);
  });
  test(`New dose unlocks, with the scale empty or the cup already on (${mode})`, async () => {
    for (const first of [true, false]) {
      const s = await lockedAt({ ...set, MultipleDose: false }); assert.ok(hasNewDose(s)); if (first) await back(s, 107);
      assert.equal(s.get('new-dose', 'POST', { on: 1 }).status, 200); assert.ok(!hasNewDose(s)); await s.run(2);
      if (!first) await back(s, 107); assert.equal(s.text(), TARED);
      await back(s, 21); await s.put(-128); await s.run(2); near(s.context.targetDoseWeight, 21, 0.3);
      assert.equal(s.get('new-dose').status, 405);
    }
  });
  test(`steam and hot water keep the lock (${mode})`, async () => {
    for (const state of ['steam', 'hotWater']) {
      const s = await lockedAt(set), tares = s.tares.length; s.state = state; await s.run(5); s.state = 'idle'; await s.run(3);
      await back(s, 150); assert.equal(s.tares.length, tares); assert.match(s.text(), /^Dose locked: /);
    }
  });
}

test('Multiple dose off: the empty dosing cup does not start a new weighing', async () => {
  const s = await lockedAt(); await back(s, 107); await back(s, 17); await s.put(-124); await s.run(3); assert.equal(s.writes.length, 1);
});

test('Multiple dose on: several doses in a row, the last one counts', async () => {
  const s = await lockedAt({ MultipleDose: true }); for (const g of [18.6, 17.4, 19]) await weigh(s, g);
  assert.equal(s.writes.length, 4); near(s.context.targetDoseWeight, 19, 0.3);
});

test('New dose is refused when nothing is locked, and waking up ends the lock', async () => {
  const s = await awake(); assert.equal(s.get('new-dose', 'POST', { on: 1 }).status, 409);
  const l = await lockedAt(); l.state = 'sleeping'; await l.run(2); l.zero = l.load; l.state = 'idle'; await l.run(3); assert.equal(l.text(), 'Place cup');
});

test('less than the limit is said, and does not lock', async () => {
  const s = await awake({ settings: DOSE }); await weigh(s, 3.2); assert.match(s.text(), /^Under 5 g limit: 3\.\d g$/);
  await s.run(6); assert.equal(s.text(), 'Place cup'); assert.equal(s.writes.length, 0);
});

test('the weight under Dose does not flicker, and the texts fit in Streamline', async () => {
  const s = await awake({ settings: DOSE, noise: 0.2 }); await back(s, 107); await back(s, 18.25); s.emits.length = 0; await s.run(20);
  assert.ok(s.emits.length <= 1, s.emits.length + ' updates');
  for (const [, x] of read('plugin.js').matchAll(/show\("([^"]*)"\)/g)) assert.ok(x.length <= 24, x);
  assert.ok('Over 30 g limit: 100.0 g'.length <= 24);
});
