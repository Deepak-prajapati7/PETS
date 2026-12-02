'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  PetEngine,
  STATES,
  REQUIRED_ANIMATIONS,
  TUNING,
  createStats,
  decayStats,
  applyOfflineDecay,
} = require('../src/pet-engine');

const PET = {
  frameWidth: 48,
  frameHeight: 48,
  scale: 3,
  bottomPadding: 8,
  animations: Object.fromEntries(
    REQUIRED_ANIMATIONS.map((name) => [name, { file: `${name}.png`, frames: 1, fps: 4 }])
  ),
};

const WINDOW = { width: 284, height: 244 };
const BOUNDS = { x: 0, y: 0, width: 1000, height: 800 };

function setup(options = {}) {
  let now = 1_000_000;
  let randomCalls = 0;
  const randomValues = options.randomValues || null;
  const random = () => {
    if (randomValues) {
      const value = randomValues[randomCalls % randomValues.length];
      randomCalls += 1;
      return value;
    }
    return options.random === undefined ? 0.42 : options.random;
  };

  const engine = new PetEngine({
    pet: options.pet || PET,
    stats: options.stats || { hunger: 80, happiness: 80 },
    windowSize: WINDOW,
    bounds: BOUNDS,
    now: () => now,
    random,
  });

  function advance(ms, stepMs = 50) {
    let remaining = ms;
    let snapshot = engine.getSnapshot(now);
    while (remaining > 0) {
      const delta = Math.min(stepMs, remaining);
      now += delta;
      remaining -= delta;
      snapshot = engine.tick(now);
    }
    return snapshot;
  }

  return {
    engine,
    advance,
    now: () => now,
    tick: (ms = 0) => {
      now += ms;
      return engine.tick(now);
    },
  };
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

test('createStats fills missing values and clamps ranges', () => {
  assert.deepEqual(createStats(), { hunger: 100, happiness: 100 });
  assert.deepEqual(createStats({ hunger: 120, happiness: -20 }), { hunger: 100, happiness: 0 });
  assert.deepEqual(createStats({ hunger: 'nope', happiness: 42.26 }), { hunger: 100, happiness: 42.3 });
});

test('awake stats decay over time and sleeping slows decay', () => {
  const start = { hunger: 100, happiness: 100 };
  const awake = decayStats(start, 40_000);
  assert.ok(Math.abs(awake.hunger - 99) < 1e-9);
  assert.ok(Math.abs(awake.happiness - (100 - 40_000 / 70_000)) < 1e-9);

  const asleep = decayStats(start, 40_000, { sleeping: true });
  assert.ok(Math.abs(asleep.hunger - (100 - 0.2)) < 1e-9);
  assert.ok(asleep.happiness > awake.happiness);
});

test('stats never decay below zero', () => {
  const decayed = decayStats({ hunger: 1, happiness: 1 }, 10 * 60 * 60 * 1000);
  assert.equal(decayed.hunger, 0);
  assert.equal(decayed.happiness, 0);
});

test('offline decay is capped and never kills a pet', () => {
  const oneHour = 60 * 60 * 1000;
  const short = applyOfflineDecay({ hunger: 100, happiness: 100 }, oneHour);
  assert.equal(short.hunger, 85);
  assert.equal(short.happiness, 88);

  const longAbsence = applyOfflineDecay({ hunger: 100, happiness: 100 }, 365 * 24 * oneHour);
  assert.equal(longAbsence.hunger, 45);
  assert.equal(longAbsence.happiness, 55);

  const alreadyLow = applyOfflineDecay({ hunger: 2, happiness: 1 }, 7 * 24 * oneHour);
  assert.equal(alreadyLow.hunger, 0);
  assert.equal(alreadyLow.happiness, 0);

  assert.deepEqual(applyOfflineDecay({ hunger: 60, happiness: 70 }, 0), { hunger: 60, happiness: 70 });
});

test('engine ticks accumulate decay instead of rounding it away', () => {
  const { engine, advance } = setup();
  const before = engine.stats.hunger;
  advance(30_000, 32);
  assert.ok(engine.stats.hunger < before - 0.5);
  assert.ok(engine.stats.hunger > before - 1.5);
});

// ---------------------------------------------------------------------------
// Placement and walking
// ---------------------------------------------------------------------------

test('a new pet starts centered on the bottom of the work area', () => {
  const { engine } = setup();
  assert.equal(engine.y, 800 - WINDOW.height);
  assert.equal(engine.x, (1000 - WINDOW.width) / 2);
  assert.equal(engine.state, STATES.IDLE);
  assert.equal(engine.innerX, Math.round((WINDOW.width - 144) / 2));
});

test('walking moves the window and flips at the right screen edge', () => {
  const { engine, now, tick } = setup();
  const startX = engine.x;
  engine.startWalk(now(), 1);
  engine.stateUntil = now() + 10_000;
  tick(1000);
  assert.ok(engine.x > startX);
  assert.equal(engine.state, STATES.WALK_RIGHT);

  engine.x = BOUNDS.width - WINDOW.width - 2;
  tick(200);
  assert.equal(engine.x, BOUNDS.width - WINDOW.width);
  assert.equal(engine.state, STATES.WALK_LEFT);
});

test('walking flips at the left screen edge too', () => {
  const { engine, now, tick } = setup();
  engine.startWalk(now(), -1);
  engine.stateUntil = now() + 10_000;
  engine.x = 2;
  tick(200);
  assert.equal(engine.x, 0);
  assert.equal(engine.state, STATES.WALK_RIGHT);
});

test('a walking pet turns around instead of walking through another pet', () => {
  const { engine, now, advance } = setup();
  engine.startWalk(now(), 1);
  engine.stateUntil = now() + 10_000;
  engine.nextDecisionAt = engine.stateUntil;

  const rect = engine.getSpriteRect();
  engine.setObstacles([
    { left: rect.right - 20, right: rect.right + 124, top: rect.top, bottom: rect.bottom },
  ]);

  const startX = engine.x;
  advance(200, 50);
  assert.equal(engine.state, STATES.WALK_LEFT);
  assert.ok(engine.x < startX, 'expected the pet to walk away from the other pet');
});

test('a walking pet can still walk away from an overlapping pet', () => {
  const { engine, now, advance } = setup();
  engine.startWalk(now(), 1);
  engine.stateUntil = now() + 10_000;
  engine.nextDecisionAt = engine.stateUntil;

  const rect = engine.getSpriteRect();
  engine.setObstacles([
    { left: rect.left - 100, right: rect.left + 20, top: rect.top, bottom: rect.bottom },
  ]);

  const startX = engine.x;
  advance(200, 50);
  assert.equal(engine.state, STATES.WALK_RIGHT);
  assert.ok(engine.x > startX);
});

test('a pet jumping above another does not block its walk', () => {
  const { engine, now, advance } = setup();
  engine.startWalk(now(), 1);
  engine.stateUntil = now() + 10_000;
  engine.nextDecisionAt = engine.stateUntil;

  const rect = engine.getSpriteRect();
  engine.setObstacles([
    { left: rect.right - 20, right: rect.right + 124, top: rect.top - 300, bottom: rect.top - 100 },
  ]);

  const startX = engine.x;
  advance(200, 50);
  assert.equal(engine.state, STATES.WALK_RIGHT);
  assert.ok(engine.x > startX);
});

test('walking stops and becomes idle after its timer', () => {
  const { engine, now, advance } = setup();
  engine.startWalk(now(), 1);
  engine.stateUntil = now() + 500;
  engine.nextDecisionAt = engine.stateUntil;
  advance(700);
  assert.equal(engine.state, STATES.IDLE);
});

test('the decision timer picks a walk using random weights', () => {
  const { engine, now, tick } = setup({ random: 0.1 });
  assert.ok(engine.stats.hunger > TUNING.hungerThreshold);
  engine.nextDecisionAt = now();
  tick(1);
  assert.ok([STATES.WALK_LEFT, STATES.WALK_RIGHT].includes(engine.state));
});

test('low hunger produces the hungry animation and speech bubble', () => {
  const { engine, now, tick } = setup({ random: 0.1, stats: { hunger: 12, happiness: 70 } });
  engine.nextDecisionAt = now();
  tick(1);
  assert.equal(engine.state, STATES.HUNGRY);
  const snapshot = engine.getSnapshot(now());
  assert.equal(snapshot.hungry, true);
  assert.match(snapshot.bubble.text, /hungry/i);
});

// ---------------------------------------------------------------------------
// Feed / play / petting
// ---------------------------------------------------------------------------

test('feeding drops food, walks to it, eats it and adds hunger', () => {
  const { engine, now, advance } = setup({ stats: { hunger: 40, happiness: 50 } });
  assert.equal(engine.feed(now()), true);
  assert.ok(engine.food);
  assert.equal(engine.food.landed, false);

  let snapshot = engine.getSnapshot(now());
  let sawEating = false;
  for (let i = 0; i < 120 && snapshot.state !== STATES.HAPPY; i += 1) {
    snapshot = advance(100, 100);
    if (snapshot.state === STATES.EAT) sawEating = true;
  }

  assert.ok(sawEating, 'expected the pet to reach the food and eat');
  assert.equal(engine.food, null);
  assert.equal(snapshot.state, STATES.HAPPY);
  // A small amount of hunger decays while the pet is eating.
  assert.ok(Math.abs(snapshot.stats.hunger - 75) <= 0.2);
  assert.ok(snapshot.stats.happiness >= 54);
  assert.match(snapshot.bubble.text, /Yum/i);
});

test('feeding walks the pet to the snack instead of sliding it there', () => {
  const left = setup({ random: 0 });
  assert.equal(left.engine.feed(left.now()), true);
  const walking = left.advance(200);
  assert.equal(walking.state, STATES.WALK_LEFT);
  assert.equal(walking.facing, -1);
  assert.ok(walking.innerX < left.engine.centeredInnerX(), 'expected a step toward the snack');

  const right = setup({ random: 0.99 });
  assert.equal(right.engine.feed(right.now()), true);
  const other = right.advance(200);
  assert.equal(other.state, STATES.WALK_RIGHT);
  assert.equal(other.facing, 1);
  assert.ok(other.innerX > right.engine.centeredInnerX(), 'expected a step toward the snack');
});

test('the snack stays visible and shrinks while the pet chews it', () => {
  const { engine, now, advance } = setup({ random: 0 });
  engine.feed(now());

  let snapshot = engine.getSnapshot(now());
  for (let i = 0; i < 40 && snapshot.state !== STATES.EAT; i += 1) snapshot = advance(100);
  assert.equal(snapshot.state, STATES.EAT);
  assert.ok(snapshot.food, 'the food should still be on screen while eating');
  assert.equal(snapshot.food.beingEaten, true);
  assert.equal(snapshot.food.scale, 1);

  const chewing = advance(1200, 100);
  assert.equal(chewing.state, STATES.EAT);
  assert.ok(chewing.food.scale < 1, 'expected the snack to shrink as it is eaten');

  const done = advance(TUNING.eatMs, 100);
  assert.equal(done.food, null);
  assert.equal(done.state, STATES.HAPPY);
});

test('after eating, the pet walks back to center instead of sliding in idle', () => {
  const { engine, now, advance } = setup({ random: 0 });
  engine.feed(now());

  let snapshot = engine.getSnapshot(now());
  for (let i = 0; i < 60 && snapshot.state !== STATES.HAPPY; i += 1) snapshot = advance(100);
  assert.equal(snapshot.state, STATES.HAPPY);
  assert.ok(snapshot.innerX < engine.centeredInnerX());

  // Once the happy reaction finishes, returning to center uses a walk animation.
  const returning = advance(TUNING.happyReactionMs + 100, 100);
  assert.equal(returning.state, STATES.WALK_RIGHT);

  const settled = advance(2000, 100);
  assert.equal(settled.innerX, engine.centeredInnerX());
  assert.equal(settled.state, STATES.IDLE);
});

test('feeding is ignored while already eating', () => {
  const { engine, now } = setup();
  engine.setState(STATES.EAT, now(), 1000);
  assert.equal(engine.feed(now()), false);
});

test('running moves faster than walking and settles back to idle', () => {
  const walk = setup({ random: 0.8 });
  walk.engine.startWalk(walk.now(), 1);
  const walkStart = walk.engine.x;
  walk.advance(1000, 100);
  const walked = walk.engine.x - walkStart;

  const run = setup({ random: 0.8 });
  assert.equal(run.engine.run(run.now()), true);
  assert.equal(run.engine.running, true);
  const runStart = run.engine.x;
  run.advance(1000, 100);
  const ran = run.engine.x - runStart;

  assert.ok(ran > walked * 2, `expected running (${ran}) to be much faster than walking (${walked})`);

  run.advance(6000, 100);
  assert.equal(run.engine.running, false);
  assert.equal(run.engine.state, STATES.IDLE);
});

test('jumping lifts the pet off the ground and lands again', () => {
  const { engine, now, advance } = setup();
  const groundY = engine.groundY;

  assert.equal(engine.jump(now()), true);
  assert.equal(engine.jumping, true);

  const airborne = advance(150, 50);
  assert.ok(airborne.y < groundY, 'expected the pet window to rise');

  const landed = advance(2000, 50);
  assert.equal(engine.jumping, false);
  assert.equal(landed.y, groundY);
  assert.ok(landed.stats.happiness >= 80);
});


test('jumping and running are ignored while the pet is being dragged', () => {
  const { engine, now } = setup();
  engine.pickUp(now());
  assert.equal(engine.jump(now()), false);
  assert.equal(engine.run(now()), false);
});

test('play spawns a bouncing ball, chases it and ends happy', () => {
  const { engine, now, advance } = setup({ stats: { hunger: 70, happiness: 60 } });
  assert.equal(engine.play(now()), true);
  assert.ok(engine.ball);
  const startHappiness = engine.stats.happiness;

  advance(3000);
  assert.equal(engine.state, STATES.PLAY);
  assert.ok(engine.ball.x >= 0 && engine.ball.x <= WINDOW.width);
  assert.ok(engine.ball.y >= 0 && engine.ball.y <= WINDOW.height);
  assert.notEqual(engine.innerX, Math.round((WINDOW.width - 144) / 2));

  advance(7000);
  assert.equal(engine.state, STATES.HAPPY);
  assert.equal(engine.ball, null);
  assert.ok(engine.stats.happiness > startHappiness);
});

test('the user can grab, drag and release the ball', () => {
  const { engine, now } = setup();
  engine.play(now());
  assert.equal(engine.grabBall(now()), true);
  assert.equal(engine.moveBall(-50, 5000), true);
  assert.equal(engine.ball.x, engine.ball.radius);
  assert.equal(engine.ball.y, WINDOW.height - engine.bottomPadding - engine.ball.radius);
  assert.equal(engine.releaseBall(), true);
  assert.equal(engine.ball.grabbed, false);
  assert.ok(engine.ball.vy < 0);
});

test('clicking a pet triggers a happy reaction and hearts', () => {
  const { engine, now } = setup({ stats: { hunger: 80, happiness: 60 } });
  const result = engine.pet(now());
  assert.deepEqual(result, { hearts: true });
  assert.equal(engine.state, STATES.HAPPY);
  assert.ok(engine.stats.happiness > 60);

  // A second click inside the cooldown is ignored.
  assert.deepEqual(engine.pet(now() + 100), { hearts: false });
});

test('petting a hungry pet clears the old hungry speech bubble', () => {
  const { engine, now } = setup({ stats: { hunger: 8, happiness: 50 } });
  engine.enterHungry(now());
  assert.match(engine.getSnapshot(now()).bubble.text, /hungry/i);

  const result = engine.pet(now() + 50);
  assert.deepEqual(result, { hearts: true });
  assert.equal(engine.state, STATES.HAPPY);
  assert.equal(engine.getSnapshot(now() + 50).bubble, null);
});

test('remind shows a break message with a happy reaction', () => {
  const { engine, now } = setup();

  assert.equal(engine.remind('Time for a break!', now()), true);
  const snapshot = engine.getSnapshot(now());
  assert.equal(snapshot.state, STATES.HAPPY);
  assert.equal(snapshot.bubble.text, 'Time for a break!');
});

test('remind ignores empty text and never wakes a sleeping pet', () => {
  const { engine, now } = setup();
  engine.startSleep(now(), { silent: true });

  assert.equal(engine.remind('   ', now()), false);
  assert.equal(engine.remind('Take a break', now()), true);

  const snapshot = engine.getSnapshot(now());
  assert.equal(snapshot.state, STATES.SLEEP);
  assert.equal(snapshot.bubble.text, 'Take a break');
});

test('clicking a sleeping pet wakes it', () => {
  const { engine, now } = setup();
  engine.startSleep(now(), { silent: true });
  assert.equal(engine.sleeping, true);
  const result = engine.pet(now());
  assert.deepEqual(result, { hearts: true });
  assert.equal(engine.sleeping, false);
  assert.match(engine.getSnapshot(now()).bubble.text, /Huh/i);
});

test('sleep and wake toggle from the context menu', () => {
  const { engine, now } = setup();
  assert.deepEqual(engine.toggleSleep(now()), { sleeping: true, changed: true });
  assert.equal(engine.state, STATES.SLEEP);
  assert.deepEqual(engine.toggleSleep(now()), { sleeping: false, changed: true });
  assert.equal(engine.state, STATES.IDLE);
});

test('a sleeping pet wakes up on its own after the nap timer', () => {
  const { engine, now, advance } = setup();
  engine.startSleep(now(), { silent: true });
  advance(37_000, 1000);
  assert.equal(engine.sleeping, false);
});

test('sleeping during a jump lands the pet instead of leaving it floating', () => {
  const { engine, now, advance } = setup();
  assert.equal(engine.jump(now()), true);
  advance(120, 20);
  assert.ok(engine.y < engine.groundY, 'expected the pet to be airborne');

  assert.equal(engine.startSleep(now()), true);
  assert.equal(engine.sleeping, true);
  assert.equal(engine.jumping, false);
  assert.equal(engine.y, engine.groundY);

  advance(500);
  assert.equal(engine.y, engine.groundY);
  assert.equal(engine.sleeping, true);
});

test('waking up clears the sleep bubble', () => {
  const { engine, now } = setup();
  engine.startSleep(now());
  assert.match(engine.getSnapshot(now()).bubble.text, /Zzz/i);

  assert.equal(engine.wake(now()), true);
  assert.equal(engine.getSnapshot(now()).bubble, null);
});

test('the idle hunger reminder respects its cooldown', () => {
  const { engine, now, advance } = setup({ stats: { hunger: 10, happiness: 70 } });
  engine.startIdle(now(), 60_000);

  advance(100);
  assert.match(engine.getSnapshot(now()).bubble.text, /hungry/i);

  // The bubble itself lasts 4 seconds; the reminder must not reappear straight
  // after it disappears.
  advance(4_200);
  assert.equal(engine.getSnapshot(now()).bubble, null);
  advance(2_000);
  assert.equal(engine.getSnapshot(now()).bubble, null);
});

// ---------------------------------------------------------------------------
// Dragging and dropping
// ---------------------------------------------------------------------------

test('dragging picks the pet up, cancels interactions and cancels gravity until drop', () => {
  const { engine, now, advance } = setup();
  engine.feed(now());
  assert.equal(engine.pickUp(now()), true);
  assert.equal(engine.dragging, true);
  assert.equal(engine.food, null);
  assert.equal(engine.ball, null);

  engine.setPosition(120, 90);
  advance(2000);
  assert.equal(engine.x, 120);
  assert.equal(engine.y, 90);

  assert.equal(engine.drop(now()), true);
  assert.equal(engine.falling, true);
  assert.equal(engine.y, 90);

  advance(1000);
  assert.equal(engine.falling, false);
  assert.equal(engine.y, 800 - WINDOW.height);
  assert.equal(engine.state, STATES.HAPPY);
});

test('dragging clamps the pet inside the screen bounds', () => {
  const { engine, now } = setup();
  engine.pickUp(now());
  engine.setPosition(-500, -400);
  assert.equal(engine.x, 0);
  assert.equal(engine.y, 0);
  engine.setPosition(5000, 5000);
  assert.equal(engine.x, BOUNDS.width - WINDOW.width);
  assert.equal(engine.y, 800 - WINDOW.height);
});

test('setBounds keeps the pet on the new work area', () => {
  const { engine } = setup();
  engine.setBounds({ x: 0, y: 0, width: 500, height: 600 });
  assert.ok(engine.x <= 500 - WINDOW.width);
  assert.equal(engine.groundY, 600 - WINDOW.height);
  assert.ok(engine.y <= engine.groundY);
});

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

test('snapshots expose rendering data without leaking mutable state', () => {
  const { engine, now } = setup();
  const snapshot = engine.getSnapshot(now());
  assert.equal(snapshot.windowSize.width, WINDOW.width);
  assert.equal(snapshot.spriteWidth, 144);
  assert.equal(snapshot.spriteHeight, 144);
  assert.equal(snapshot.bottomPadding, 8);
  assert.equal(typeof snapshot.stateAgeMs, 'number');
  assert.equal(snapshot.sleeping, false);
  assert.equal(snapshot.dragging, false);
  assert.equal(snapshot.falling, false);

  snapshot.stats.hunger = 0;
  assert.equal(engine.stats.hunger, 80);
});

test('save data is rounded for stable JSON', () => {
  const { engine, now } = setup();
  engine.stats.hunger = 72.3456;
  engine.stats.happiness = 54.987;
  const saved = engine.getSaveData(now());
  assert.equal(saved.hunger, 72.3);
  assert.equal(saved.happiness, 55);
  assert.equal(saved.updatedAt, now());
});

// ---------------------------------------------------------------------------
// Screen bounds: the pet must never be stranded off-screen
// ---------------------------------------------------------------------------

test('a display left of the main one (negative coordinates) still contains the pet', () => {
  const { engine } = setup();
  engine.setBounds({ x: -1920, y: -200, width: 1920, height: 1080 });

  engine.setPosition(-99999, 99999);
  assert.equal(engine.x, -1920);
  assert.equal(engine.y, engine.groundY);
  assert.ok(engine.y >= -200);
});

test('a smaller work area pulls the pet back into view', () => {
  const { engine } = setup();
  engine.setPosition(900, 500);

  // The user unplugged a monitor or changed the resolution.
  engine.setBounds({ x: 0, y: 0, width: 600, height: 500 });
  assert.equal(engine.x, 600 - WINDOW.width);
  assert.equal(engine.y, 500 - WINDOW.height);
});

test('moving the pet to another display keeps it inside that display', () => {
  const { engine } = setup();
  engine.setPosition(-500, -500);

  engine.setBounds({ x: 1440, y: 0, width: 1280, height: 720 });
  assert.equal(engine.x, 1440);
  assert.equal(engine.y, 0);

  engine.setPosition(99999, 99999);
  assert.equal(engine.x, 1440 + 1280 - WINDOW.width);
  assert.equal(engine.y, 720 - WINDOW.height);
});

test('engine rejects NaN, Infinity and malformed coordinates/bounds', () => {
  const { engine, now } = setup();
  const startX = engine.x;
  const startY = engine.y;

  assert.equal(engine.setPosition(NaN, 100), false);
  assert.equal(engine.setPosition(100, Infinity), false);
  assert.equal(engine.setPosition('100', 100), false);
  assert.equal(engine.x, startX);
  assert.equal(engine.y, startY);

  assert.equal(engine.setBounds({ x: NaN, y: 0, width: 800, height: 600 }), false);
  assert.equal(engine.setBounds({ x: 0, y: 0, width: 0, height: 600 }), false);
  assert.equal(engine.bounds.width, BOUNDS.width);

  engine.play(now());
  const ballX = engine.ball.x;
  const ballY = engine.ball.y;
  assert.equal(engine.moveBall(NaN, 50), false);
  assert.equal(engine.moveBall(50, Infinity), false);
  assert.equal(engine.moveBall('50', 50), false);
  assert.equal(engine.ball.x, ballX);
  assert.equal(engine.ball.y, ballY);

  const snap = engine.tick(NaN);
  assert.equal(Number.isFinite(snap.x), true);
  assert.equal(Number.isFinite(snap.stats.hunger), true);

  assert.throws(() => new PetEngine({ pet: { frameWidth: NaN, frameHeight: 48 }, windowSize: WINDOW }), TypeError);
  assert.throws(() => new PetEngine({ pet: PET, windowSize: { width: 0, height: 100 } }), TypeError);
  assert.throws(() => new PetEngine({ pet: PET, windowSize: WINDOW, bounds: { x: 0, y: 0, width: -1, height: 100 } }), TypeError);
});

test('walking roams vertically across the desktop and bounces off top and bottom edges', () => {
  const { engine, now, tick } = setup();
  const startY = engine.y;
  engine.startWalk(now(), 1, -40);
  engine.stateUntil = now() + 10_000;
  engine.nextDecisionAt = engine.stateUntil;

  tick(1000);
  assert.ok(engine.y < startY, 'expected pet to roam upward onto the desktop');

  // Jumping while roaming mid-desktop should still work and land at that elevation.
  const midY = engine.y;
  assert.equal(engine.jump(now()), true);
  assert.equal(engine.jumping, true);
  tick(150);
  assert.ok(engine.y < midY);
  tick(2000);
  assert.equal(engine.jumping, false);
  assert.equal(engine.y, midY);

  // Hitting top edge bounces downward; hitting bottom edge bounces upward.
  engine.startWalk(now(), 1, -40);
  engine.stateUntil = now() + 10_000;
  engine.y = 2;
  tick(200);
  assert.equal(engine.y, 0);
  assert.ok(engine.walkVy > 0);

  engine.y = engine.groundY - 2;
  tick(200);
  assert.equal(engine.y, engine.groundY);
  assert.ok(engine.walkVy < 0);
});
