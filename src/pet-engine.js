'use strict';

/**
 * The behavior and stats engine for a single pet.
 *
 * This module is deliberately free of Electron and DOM APIs. It owns the
 * state machine, hunger/happiness decay, movement along the bottom of the
 * screen, feeding, the bouncing ball, dragging and falling. The Electron main
 * process calls tick() and applies the resulting snapshot to a window; the
 * renderer only draws snapshots. That split keeps all rules unit-testable.
 */

const STATES = Object.freeze({
  IDLE: 'idle',
  WALK_LEFT: 'walk-left',
  WALK_RIGHT: 'walk-right',
  SLEEP: 'sleep',
  EAT: 'eat',
  PLAY: 'play',
  HUNGRY: 'hungry',
  HAPPY: 'happy',
});

const REQUIRED_ANIMATIONS = Object.freeze(Object.values(STATES));

const TUNING = Object.freeze({
  decisionMinMs: 3200,
  decisionMaxMs: 8200,
  walkMinMs: 2600,
  walkMaxMs: 7200,
  idleMinMs: 2600,
  idleMaxMs: 6000,
  walkSpeed: 46, // screen pixels per second
  walkVerticalSpeed: 28, // vertical desktop roam pixels per second
  runSpeed: 210, // screen pixels per second while sprinting
  runVerticalSpeed: 95, // vertical sprint pixels per second
  runMinMs: 1800,
  runMaxMs: 4200,
  jumpVelocity: 620, // upward pixels per second for a hop
  // Match the 8 fps walk cycle closely so the sprite steps instead of skating.
  feedWalkSpeed: 48, // stage pixels per second while walking to food
  playChaseSpeed: 165,
  sleepMinMs: 18000,
  sleepMaxMs: 36000,
  hungerThreshold: 30,
  hungerWarningCooldownMs: 16000,
  hungerDecayPerMs: 1 / 40000, // one point every 40 seconds
  happinessDecayPerMs: 1 / 70000, // one point every 70 seconds
  sleepingDecayMultiplier: 0.2,
  happyReactionMs: 1500,
  hungryReactionMs: 4000,
  eatMs: 2200,
  playMs: 9000,
  fallGravity: 2600,
  maxTickMs: 5000,
  pettingCooldownMs: 700,
  feedHungerGain: 35,
  feedHappinessGain: 4,
  playHappinessGain: 7,
  petHappinessGain: 1.5,
});

const OFFLINE_DECAY = Object.freeze({
  maxElapsedMs: 7 * 24 * 60 * 60 * 1000,
  hungerPerMinute: 0.25,
  happinessPerMinute: 0.2,
  maxHungerLoss: 55,
  maxHappinessLoss: 45,
});

function isValidBounds(bounds) {
  return Boolean(
    bounds &&
      typeof bounds === 'object' &&
      typeof bounds.x === 'number' &&
      Number.isFinite(bounds.x) &&
      typeof bounds.y === 'number' &&
      Number.isFinite(bounds.y) &&
      typeof bounds.width === 'number' &&
      Number.isFinite(bounds.width) &&
      bounds.width > 0 &&
      typeof bounds.height === 'number' &&
      Number.isFinite(bounds.height) &&
      bounds.height > 0
  );
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function randomBetween(random, min, max) {
  return min + random() * (max - min);
}

/**
 * Coerce arbitrary saved values into valid stats. Missing or invalid values
 * become 100, which is what a brand-new pet starts with.
 */
function createStats(stats = {}) {
  const hunger = Number(stats && stats.hunger);
  const happiness = Number(stats && stats.happiness);
  return {
    hunger: clamp(Number.isFinite(hunger) ? round1(hunger) : 100, 0, 100),
    happiness: clamp(Number.isFinite(happiness) ? round1(happiness) : 100, 0, 100),
  };
}

/**
 * Decay stats for a running pet. Sleeping pets get hungry and bored much more
 * slowly. Values are intentionally not rounded here: ticking every ~32ms must
 * accumulate into visible decay instead of being rounded away each tick.
 */
function decayStats(stats, elapsedMs, options = {}) {
  const elapsed = Math.max(0, Number(elapsedMs) || 0);
  const multiplier = options.sleeping ? TUNING.sleepingDecayMultiplier : 1;
  return {
    hunger: clamp(stats.hunger - elapsed * TUNING.hungerDecayPerMs * multiplier, 0, 100),
    happiness: clamp(stats.happiness - elapsed * TUNING.happinessDecayPerMs * multiplier, 0, 100),
  };
}

/**
 * Decay applied once when a pet is loaded after the app was closed. Offline
 * decay is deliberately gentle, capped by elapsed time and by the total loss,
 * so a pet that has been ignored for a month is hungry and sad - never dead.
 * A pet's stats can never go below zero.
 */
function applyOfflineDecay(stats, elapsedMs) {
  const current = createStats(stats);
  const elapsed = clamp(Number(elapsedMs) || 0, 0, OFFLINE_DECAY.maxElapsedMs);
  const minutes = elapsed / 60000;
  return {
    hunger: clamp(
      current.hunger - Math.min(OFFLINE_DECAY.maxHungerLoss, minutes * OFFLINE_DECAY.hungerPerMinute),
      0,
      100
    ),
    happiness: clamp(
      current.happiness -
        Math.min(OFFLINE_DECAY.maxHappinessLoss, minutes * OFFLINE_DECAY.happinessPerMinute),
      0,
      100
    ),
  };
}

class PetEngine {
  /**
   * @param {object} options
   * @param {object} options.pet Pet config (frame size, scale, animations).
   * @param {{hunger:number,happiness:number}} [options.stats] Starting stats.
   * @param {{width:number,height:number}} options.windowSize Window size in CSS pixels.
   * @param {{x:number,y:number,width:number,height:number}} [options.bounds] Screen work area.
   * @param {() => number} [options.now] Clock, injectable for tests.
   * @param {() => number} [options.random] RNG, injectable for tests.
   */
  constructor(options = {}) {
    const {
      pet,
      stats,
      windowSize,
      bounds,
      now = Date.now,
      random = Math.random,
    } = options;

    if (
      !pet ||
      typeof pet.frameWidth !== 'number' ||
      !Number.isFinite(pet.frameWidth) ||
      pet.frameWidth <= 0 ||
      typeof pet.frameHeight !== 'number' ||
      !Number.isFinite(pet.frameHeight) ||
      pet.frameHeight <= 0
    ) {
      throw new TypeError('PetEngine requires a pet config with frameWidth and frameHeight');
    }
    if (
      !windowSize ||
      typeof windowSize.width !== 'number' ||
      !Number.isFinite(windowSize.width) ||
      windowSize.width <= 0 ||
      typeof windowSize.height !== 'number' ||
      !Number.isFinite(windowSize.height) ||
      windowSize.height <= 0
    ) {
      throw new TypeError('PetEngine requires a windowSize');
    }
    if (bounds !== undefined && !isValidBounds(bounds)) {
      throw new TypeError('PetEngine bounds must have finite coordinates and positive dimensions');
    }

    // Stored as petConfig so it cannot shadow the pet() interaction method.
    this.petConfig = pet;
    this.now = now;
    this.random = random;

    const rawScale = pet.scale === undefined ? 1 : Number(pet.scale);
    this.scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
    this.spriteWidth = Math.round(pet.frameWidth * this.scale);
    this.spriteHeight = Math.round(pet.frameHeight * this.scale);
    this.bottomPadding = Number.isFinite(pet.bottomPadding) ? pet.bottomPadding : 8;
    this.windowSize = {
      width: Math.round(windowSize.width),
      height: Math.round(windowSize.height),
    };

    this.bounds = bounds
      ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
      : { x: 0, y: 0, width: this.windowSize.width, height: this.windowSize.height };

    this.groundY = this.bounds.y + this.bounds.height - this.windowSize.height;
    this.x = this.bounds.x + Math.round((this.bounds.width - this.windowSize.width) / 2);
    this.y = this.groundY;
    this.innerX = Math.round((this.windowSize.width - this.spriteWidth) / 2);
    this.targetInnerX = this.innerX;

    this.stats = createStats(stats);

    const start = now();
    this.state = STATES.IDLE;
    this.stateStartedAt = start;
    this.stateUntil = start + randomBetween(random, TUNING.idleMinMs, TUNING.idleMaxMs);
    this.nextDecisionAt = this.stateUntil;
    this.lastTickAt = start;
    this.lastPetAt = -Infinity;
    this.lastHungryAt = -Infinity;
    this.lastBallBounceAt = -Infinity;

    this.food = null;
    this.ball = null;
    this.bubble = null;
    // 1 faces right, -1 faces left. Only matters while eating, where the pet
    // turns toward the snack instead of swapping to a fixed pose.
    this.facing = 1;
    this.dragging = false;
    this.falling = false;
    this.running = false;
    this.jumping = false;
    this.velocityY = 0;
    this.walkVy = 0;
    this.jumpFloorY = this.groundY;
    // Sprite spans of the other pets, supplied by the main process.
    this.obstacles = [];
  }

  get sleeping() {
    return this.state === STATES.SLEEP;
  }

  // -------------------------------------------------------------------------
  // Window / screen integration
  // -------------------------------------------------------------------------

  /** Update the work area, e.g. when the window moves between displays. */
  setBounds(bounds) {
    if (!isValidBounds(bounds)) return false;
    this.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    this.groundY = this.bounds.y + this.bounds.height - this.windowSize.height;
    this.x = this.clampX(this.x);
    this.y = this.clampY(this.y);
    return true;
  }

  clampX(x) {
    const maxX = Math.max(this.bounds.x, this.bounds.x + this.bounds.width - this.windowSize.width);
    return clamp(x, this.bounds.x, maxX);
  }

  clampY(y) {
    const maxY = Math.max(this.bounds.y, this.groundY);
    return clamp(y, this.bounds.y, maxY);
  }

  /** Move the whole pet window (used by dragging and by the main process). */
  setPosition(x, y) {
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      return false;
    }
    this.x = this.clampX(x);
    this.y = this.clampY(y);
    return true;
  }

  /** Screen rectangle the sprite currently occupies. */
  getSpriteRect() {
    const top = this.y + this.windowSize.height - this.bottomPadding - this.spriteHeight;
    return {
      left: this.x + this.innerX,
      right: this.x + this.innerX + this.spriteWidth,
      top,
      bottom: top + this.spriteHeight,
    };
  }

  /**
   * Other pets' sprite rectangles. Walking pets turn around instead of walking
   * through them, so two pets never stand inside the same pixels.
   */
  setObstacles(rects) {
    this.obstacles = Array.isArray(rects) ? rects : [];
  }

  // -------------------------------------------------------------------------
  // Primary loop
  // -------------------------------------------------------------------------

  /**
   * Advance the simulation. Returns a fresh UI snapshot. dt is capped so that
   * suspending the laptop or a delayed timer cannot teleport the pet or wipe
   * out its stats in one step.
   */
  tick(now = this.now()) {
    if (typeof now !== 'number' || !Number.isFinite(now)) now = this.now();
    const dt = clamp(now - this.lastTickAt, 0, TUNING.maxTickMs);
    this.lastTickAt = now;

    if (!this.dragging) {
      this.stats = decayStats(this.stats, dt, { sleeping: this.sleeping });
    }

    this.update(now, dt);

    if (this.bubble && now >= this.bubble.until) {
      this.bubble = null;
    }

    return this.getSnapshot(now);
  }

  update(now, dt) {
    if (this.dragging) return;

    if (this.falling) {
      this.updateFalling(now, dt);
      return;
    }

    if (this.jumping) {
      this.updateJumping(now, dt);
      return;
    }

    switch (this.state) {
      case STATES.SLEEP:
        if (now >= this.stateUntil) this.wake(now);
        return;

      case STATES.EAT:
        this.updateEating(now);
        if (now >= this.stateUntil) this.finishEat(now);
        return;

      case STATES.PLAY:
        this.updatePlay(now, dt);
        return;

      case STATES.HAPPY:
      case STATES.HUNGRY:
        if (now >= this.stateUntil) {
          this.startIdle(now, randomBetween(this.random, 1400, 3200));
        }
        return;

      case STATES.WALK_LEFT:
      case STATES.WALK_RIGHT:
        if (this.food) {
          this.updateFood(now, dt);
          return;
        }
        if (!this.running && Math.abs(this.innerX - this.centeredInnerX()) > 0.5) {
          const center = this.centeredInnerX();
          const diff = center - this.innerX;
          this.facing = diff > 0 ? 1 : -1;
          this.moveInner(center, TUNING.feedWalkSpeed * (dt / 1000));
          const walkState = this.facing > 0 ? STATES.WALK_RIGHT : STATES.WALK_LEFT;
          if (this.state !== walkState) this.flip(this.facing, now);
          if (Math.abs(center - this.innerX) <= 0.5) {
            this.innerX = center;
            this.startIdle(now);
          }
          return;
        }
        this.updateWalk(now, dt);
        return;

      default:
        break;
    }

    if (this.food) {
      this.updateFood(now, dt);
      return;
    }

    if (now >= this.nextDecisionAt) {
      this.decide(now);
      return;
    }

    // While idle, occasionally remind the player that the pet is hungry.
    if (
      this.stats.hunger <= TUNING.hungerThreshold &&
      now - this.lastHungryAt > TUNING.hungerWarningCooldownMs &&
      !this.bubble
    ) {
      // Stamp the cooldown here too, otherwise the reminder reappears as soon
      // as the 4 second bubble expires.
      this.lastHungryAt = now;
      this.setBubble("I'm hungry...", now, 4000);
    }

    // Walk back to the centered stage position with a real walk animation
    // instead of sliding across the window in the sitting idle pose.
    const center = this.centeredInnerX();
    const diff = center - this.innerX;
    if (Math.abs(diff) > 0.5) {
      this.facing = diff > 0 ? 1 : -1;
      this.moveInner(center, TUNING.feedWalkSpeed * (dt / 1000));
      const walkState = this.facing > 0 ? STATES.WALK_RIGHT : STATES.WALK_LEFT;
      if (this.state !== walkState) {
        this.setState(walkState, now, Math.max(400, (Math.abs(diff) / TUNING.feedWalkSpeed) * 1000));
      }
      return;
    }
    this.innerX = center;
  }

  updateWalk(now, dt) {
    const direction = this.state === STATES.WALK_RIGHT ? 1 : -1;
    const speed = this.running ? TUNING.runSpeed : TUNING.walkSpeed;
    const seconds = dt / 1000;
    const nextX = this.clampX(this.x + direction * speed * seconds);
    const nextY = this.clampY(this.y + this.walkVy * seconds);

    if (this.bumpsIntoPet(nextX, nextY)) {
      // Turn around at the other pet instead of walking through it.
      this.walkVy = -this.walkVy;
      this.flip(-direction, now);
      return;
    }

    this.x = nextX;
    this.y = nextY;

    const minX = this.bounds.x;
    const maxX = this.bounds.x + this.bounds.width - this.windowSize.width;
    const minY = this.bounds.y;
    const maxY = Math.max(minY, this.groundY);

    if (this.x <= minX && direction < 0) {
      this.flip(1, now);
    } else if (this.x >= maxX && direction > 0) {
      this.flip(-1, now);
    }

    if (this.y <= minY && this.walkVy < 0) {
      this.walkVy = Math.abs(this.walkVy);
    } else if (this.y >= maxY && this.walkVy > 0) {
      this.walkVy = -Math.abs(this.walkVy);
    }

    if (now >= this.stateUntil) {
      this.running = false;
      this.walkVy = 0;
      this.startIdle(now, randomBetween(this.random, 1800, 4200));
    }
  }

  /** True when moving to `(nextX, nextY)` would overlap another pet's sprite more. */
  bumpsIntoPet(nextX, nextY = this.y) {
    if (this.obstacles.length === 0) return false;
    const margin = 4;
    const spriteTop = nextY + this.windowSize.height - this.bottomPadding - this.spriteHeight;
    const currentLeft = this.x + this.innerX;
    const currentRight = currentLeft + this.spriteWidth;
    const nextLeft = nextX + this.innerX;
    const nextRight = nextLeft + this.spriteWidth;

    for (const rect of this.obstacles) {
      if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.right)) continue;
      // Ignore pets that are clearly above or below this one (e.g. mid-jump).
      if (Number.isFinite(rect.top) && Number.isFinite(rect.bottom)) {
        if (rect.bottom <= spriteTop + margin || rect.top >= spriteTop + this.spriteHeight) continue;
      }

      const currentOverlap = Math.min(currentRight, rect.right) - Math.max(currentLeft, rect.left);
      const nextOverlap = Math.min(nextRight, rect.right) - Math.max(nextLeft, rect.left);
      if (nextOverlap > 0 && nextOverlap > currentOverlap) return true;
    }

    return false;
  }

  // -------------------------------------------------------------------------
  // Behavior state machine
  // -------------------------------------------------------------------------

  setState(state, now, durationMs = 0) {
    this.state = state;
    this.stateStartedAt = now;
    this.stateUntil = durationMs > 0 ? now + durationMs : 0;
    this.nextDecisionAt = this.stateUntil || now;
  }

  setBubble(text, now, durationMs = 2500) {
    this.bubble = { text, until: now + durationMs };
  }

  /**
   * Show a message the player did not ask for, such as a break reminder. It
   * never touches stats and leaves sleep, eating and play alone so a reminder
   * cannot interrupt an animation that is already running.
   */
  remind(text, now = this.now(), durationMs = 9000) {
    const message = typeof text === 'string' ? text.trim() : '';
    if (!message || this.dragging || this.falling) return false;

    this.setBubble(message, now, durationMs);
    if (
      this.state !== STATES.SLEEP &&
      this.state !== STATES.EAT &&
      this.state !== STATES.PLAY
    ) {
      this.setState(STATES.HAPPY, now, TUNING.happyReactionMs);
    }
    return true;
  }

  startIdle(now, durationMs = randomBetween(this.random, TUNING.idleMinMs, TUNING.idleMaxMs)) {
    this.setState(STATES.IDLE, now, durationMs);
    this.nextDecisionAt = now + durationMs;
  }

  startWalk(now, direction = this.random() < 0.5 ? -1 : 1, verticalVelocity) {
    const state = direction >= 0 ? STATES.WALK_RIGHT : STATES.WALK_LEFT;
    const maxVertical = this.running ? TUNING.runVerticalSpeed : TUNING.walkVerticalSpeed;
    if (typeof verticalVelocity === 'number' && Number.isFinite(verticalVelocity)) {
      this.walkVy = verticalVelocity;
    } else if (this.groundY <= this.bounds.y) {
      this.walkVy = 0;
    } else if (this.y >= this.groundY - 4) {
      // Bias upward when resting along the bottom so pets explore the full desktop.
      this.walkVy = (this.random() * 1.4 - 1.1) * maxVertical;
    } else {
      this.walkVy = (this.random() * 2 - 1) * maxVertical;
    }
    this.state = state;
    this.stateStartedAt = now;
    this.stateUntil = now + randomBetween(this.random, TUNING.walkMinMs, TUNING.walkMaxMs);
    this.nextDecisionAt = this.stateUntil;
  }

  /**
   * Sprint across the screen until the run timer expires, then settle back into
   * idle. Reuses the walk animations, only faster.
   */
  run(now = this.now()) {
    if (this.dragging || this.falling || this.jumping) return false;
    if (this.state === STATES.EAT) return false;

    this.food = null;
    this.ball = null;
    this.running = true;
    const direction = this.random() < 0.5 ? -1 : 1;
    this.startWalk(now, direction);
    this.stateUntil = now + randomBetween(this.random, TUNING.runMinMs, TUNING.runMaxMs);
    this.nextDecisionAt = this.stateUntil;
    this.setBubble('Zoom!', now, 1200);
    return true;
  }

  /**
   * Hop straight up and fall back to the pet's current elevation.
   */
  jump(now = this.now()) {
    if (this.dragging || this.falling || this.jumping) return false;

    this.food = null;
    this.ball = null;
    this.running = false;
    this.walkVy = 0;
    this.jumping = true;
    this.jumpFloorY = clamp(this.y, this.bounds.y, this.groundY);
    this.velocityY = -TUNING.jumpVelocity;
    this.setState(STATES.HAPPY, now, TUNING.happyReactionMs * 2);
    this.setBubble('Boing!', now, 900);
    return true;
  }

  updateJumping(now, dt) {
    const seconds = dt / 1000;
    this.velocityY += TUNING.fallGravity * seconds;
    this.y += this.velocityY * seconds;

    if (this.y >= this.jumpFloorY) {
      this.y = this.jumpFloorY;
      this.velocityY = 0;
      this.jumping = false;
      this.setState(STATES.HAPPY, now, TUNING.happyReactionMs);
      this.stats.happiness = clamp(this.stats.happiness + 2, 0, 100);
      this.setBubble('Wheee!', now, 1000);
    }
  }

  flip(direction, now) {
    const nextState = direction >= 0 ? STATES.WALK_RIGHT : STATES.WALK_LEFT;
    if (this.state === nextState) return;
    this.state = nextState;
    this.stateStartedAt = now;
  }

  decide(now) {
    if (
      this.stats.hunger <= TUNING.hungerThreshold &&
      now - this.lastHungryAt > TUNING.hungerWarningCooldownMs &&
      this.random() < 0.6
    ) {
      this.enterHungry(now);
      return;
    }

    const roll = this.random();
    if (roll < 0.36) {
      this.startWalk(now);
    } else if (roll < 0.56) {
      this.startIdle(now);
    } else if (roll < 0.78) {
      const currentDirection = this.state === STATES.WALK_LEFT ? 1 : -1;
      this.startWalk(now, currentDirection);
    } else if (roll < 0.9) {
      this.startIdle(now, randomBetween(this.random, 5500, 9500));
    } else {
      this.startSleep(now);
    }
  }

  enterHungry(now) {
    this.lastHungryAt = now;
    this.setState(STATES.HUNGRY, now, TUNING.hungryReactionMs);
    this.setBubble("I'm hungry...", now, TUNING.hungryReactionMs);
  }

  startSleep(now, options = {}) {
    if (this.dragging || this.falling) return false;
    this.food = null;
    this.ball = null;
    this.running = false;
    // A hop cannot survive a nap: land the pet before it lies down, or it
    // would sleep floating above the desktop.
    this.jumping = false;
    this.velocityY = 0;
    this.y = this.groundY;
    this.innerX = this.centeredInnerX();
    this.setState(STATES.SLEEP, now, randomBetween(this.random, TUNING.sleepMinMs, TUNING.sleepMaxMs));
    if (!options.silent) this.setBubble('Zzz...', now, 3200);
    return true;
  }

  wake(now = this.now()) {
    if (this.state !== STATES.SLEEP) return false;
    this.running = false;
    // Do not leave a freshly woken pet saying "Zzz...".
    this.bubble = null;
    this.startIdle(now, randomBetween(this.random, 1200, 2600));
    return true;
  }

  toggleSleep(now) {
    if (this.state === STATES.SLEEP) return { sleeping: false, changed: this.wake(now) };
    return { sleeping: true, changed: this.startSleep(now) };
  }

  // -------------------------------------------------------------------------
  // Feeding
  // -------------------------------------------------------------------------

  /** Drop a snack into the stage. The pet walks over, then eats it. */
  feed(now = this.now()) {
    if (this.dragging || this.falling || this.jumping) return false;
    if (this.state === STATES.EAT || this.food) return false;
    this.running = false;
    if (this.state === STATES.PLAY) {
      this.ball = null;
    }

    const size = 16;
    // Keep the snack inside the pet's reach: spawned too close to the window
    // edge the pet would stop with its mouth beside the food, not over it.
    const margin = Math.round(this.spriteWidth * 0.3);
    const leftSide = this.random() < 0.5;
    const x = leftSide ? margin : this.windowSize.width - margin - size;

    this.food = {
      x,
      y: -size,
      size,
      vy: 0,
      landed: false,
    };
    this.targetInnerX = clamp(
      x + size / 2 - this.spriteWidth / 2,
      0,
      this.windowSize.width - this.spriteWidth
    );
    this.setState(STATES.IDLE, now);
    this.setBubble('Snack time!', now, 1500);
    return true;
  }

  updateFood(now, dt) {
    const food = this.food;
    if (!food) return;

    const seconds = dt / 1000;
    if (!food.landed) {
      food.vy += 900 * seconds;
      food.y += food.vy * seconds;
      const ground = this.windowSize.height - this.bottomPadding - food.size;
      if (food.y >= ground) {
        food.y = ground;
        food.vy = 0;
        food.landed = true;
      }
    }

    // Turn toward the snack and walk over to it with the real walk cycle.
    // Sliding in the idle pose looked like the pet was on ice skates.
    const foodCenter = food.x + food.size / 2;
    const petCenter = this.innerX + this.spriteWidth / 2;
    this.facing = foodCenter < petCenter ? -1 : 1;
    this.targetInnerX = this.foodInnerX(foodCenter);

    const delta = this.targetInnerX - this.innerX;
    if (Math.abs(delta) > 0.5) {
      const moveDir = delta > 0 ? 1 : -1;
      const walkState = moveDir > 0 ? STATES.WALK_RIGHT : STATES.WALK_LEFT;
      if (this.state !== walkState) {
        this.setState(walkState, now, TUNING.walkMaxMs);
      }
      this.moveInner(this.targetInnerX, TUNING.feedWalkSpeed * seconds);
    } else if (this.state !== STATES.IDLE) {
      this.innerX = this.targetInnerX;
      this.setState(STATES.IDLE, now);
    }

    if (food.landed && Math.abs(this.innerX - this.targetInnerX) <= 0.5) {
      this.beginEat(now);
    }
  }

  /**
   * Where the sprite has to stand so the snack sits under its mouth. The head
   * is drawn on the right of the frame, so a right-facing pet reaches the
   * food with the right quarter of its sprite and a left-facing one with the
   * left quarter.
   */
  foodInnerX(foodCenter) {
    const mouthRatio = this.facing > 0 ? 0.75 : 0.25;
    return clamp(
      foodCenter - this.spriteWidth * mouthRatio,
      0,
      this.windowSize.width - this.spriteWidth
    );
  }

  beginEat(now) {
    // Keep the food on screen: the pet chews it down while the eat animation
    // plays, instead of the snack vanishing the moment it arrives.
    if (this.food) {
      this.food.beingEaten = true;
      this.food.scale = 1;
    }
    this.running = false;
    this.stats = createStats({
      hunger: this.stats.hunger + TUNING.feedHungerGain,
      happiness: this.stats.happiness + TUNING.feedHappinessGain,
    });
    this.setState(STATES.EAT, now, TUNING.eatMs);
    this.setBubble('Nom nom nom', now, 1700);
  }

  /** Shrink the snack bite by bite after the first few chews. */
  updateEating(now) {
    if (!this.food) return;
    const progress = clamp((now - this.stateStartedAt) / TUNING.eatMs, 0, 1);
    const eaten = clamp((progress - 0.35) / 0.65, 0, 1);
    this.food.scale = Math.max(0, 1 - eaten);
  }

  finishEat(now) {
    this.food = null;
    this.stats.happiness = clamp(this.stats.happiness + 3, 0, 100);
    this.setState(STATES.HAPPY, now, TUNING.happyReactionMs);
    this.setBubble('Yum!', now, TUNING.happyReactionMs);
  }

  // -------------------------------------------------------------------------
  // Play / ball
  // -------------------------------------------------------------------------

  /** Spawn a bouncing ball and chase it for a while. */
  play(now = this.now()) {
    if (this.dragging || this.falling || this.jumping) return false;
    if (this.state === STATES.PLAY) return false;
    this.running = false;

    this.food = null;
    this.ball = {
      x: this.windowSize.width / 2,
      y: 44,
      vx: (this.random() < 0.5 ? -1 : 1) * randomBetween(this.random, 70, 120),
      vy: -20,
      radius: 8,
      grabbed: false,
    };
    this.lastBallBounceAt = -Infinity;
    this.setState(STATES.PLAY, now, TUNING.playMs);
    this.setBubble('Playtime!', now, 1400);
    return true;
  }

  updatePlay(now, dt) {
    const ball = this.ball;
    if (!ball) return;

    const seconds = dt / 1000;
    const floor = this.windowSize.height - this.bottomPadding - ball.radius;
    const stageWidth = this.windowSize.width;

    if (!ball.grabbed) {
      ball.vy += 700 * seconds;
      ball.x += ball.vx * seconds;
      ball.y += ball.vy * seconds;

      if (ball.x < ball.radius) {
        ball.x = ball.radius;
        ball.vx = Math.abs(ball.vx) * 0.86;
      } else if (ball.x > stageWidth - ball.radius) {
        ball.x = stageWidth - ball.radius;
        ball.vx = -Math.abs(ball.vx) * 0.86;
      }

      if (ball.y > floor) {
        ball.y = floor;
        ball.vy = -Math.abs(ball.vy) * 0.82;
        if (Math.abs(ball.vy) < 90) ball.vy = -260;
      } else if (ball.y < ball.radius) {
        ball.y = ball.radius;
        ball.vy = Math.abs(ball.vy);
      }
    }

    const target = clamp(ball.x - this.spriteWidth / 2, 0, stageWidth - this.spriteWidth);
    this.moveInner(target, TUNING.playChaseSpeed * seconds);

    const petCenter = this.innerX + this.spriteWidth / 2;
    const ballIsReachable =
      ball.y > this.windowSize.height - this.bottomPadding - this.spriteHeight - 24;
    if (
      !ball.grabbed &&
      ballIsReachable &&
      Math.abs(petCenter - ball.x) < this.spriteWidth / 2 + ball.radius &&
      now - this.lastBallBounceAt > 650
    ) {
      ball.vy = -Math.min(440, 280 + Math.abs(ball.vy) * 0.2);
      ball.vx = (ball.x < stageWidth / 2 ? 1 : -1) * (70 + this.random() * 100);
      this.lastBallBounceAt = now;
      this.stats.happiness = clamp(this.stats.happiness + 2, 0, 100);
      this.setBubble('Boing!', now, 700);
    }

    if (now >= this.stateUntil) {
      this.finishPlay(now);
    }
  }

  finishPlay(now) {
    this.ball = null;
    this.innerX = this.centeredInnerX();
    this.stats.happiness = clamp(this.stats.happiness + TUNING.playHappinessGain, 0, 100);
    this.setState(STATES.HAPPY, now, 1800);
    this.setBubble('That was fun!', now, 1800);
  }

  grabBall(now = this.now()) {
    if (this.state !== STATES.PLAY || !this.ball) return false;
    this.ball.grabbed = true;
    this.ball.vx = 0;
    this.ball.vy = 0;
    return true;
  }

  moveBall(x, y) {
    if (!this.ball) return false;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      return false;
    }
    const radius = this.ball.radius;
    this.ball.x = clamp(x, radius, this.windowSize.width - radius);
    this.ball.y = clamp(y, radius, this.windowSize.height - this.bottomPadding - radius);
    if (this.ball.grabbed) {
      this.ball.vx = 0;
      this.ball.vy = 0;
    }
    return true;
  }

  releaseBall() {
    if (!this.ball) return false;
    this.ball.grabbed = false;
    this.ball.vy = -120;
    this.ball.vx = this.random() < 0.5 ? -60 : 60;
    return true;
  }

  // -------------------------------------------------------------------------
  // Petting, dragging and dropping
  // -------------------------------------------------------------------------

  /** A click on the sprite. Returns whether the UI should show hearts. */
  pet(now = this.now()) {
    if (this.dragging || this.falling) return { hearts: false };
    if (now - this.lastPetAt < TUNING.pettingCooldownMs) return { hearts: false };

    this.lastPetAt = now;
    this.stats.happiness = clamp(this.stats.happiness + TUNING.petHappinessGain, 0, 100);

    if (this.state === STATES.SLEEP) {
      this.wake(now);
      this.setBubble('Huh?', now, 1100);
      return { hearts: true };
    }

    if (this.state !== STATES.EAT && this.state !== STATES.PLAY) {
      // A happy reaction replaces whatever the pet was saying (for example the
      // hungry reminder), otherwise the bubble and face contradict each other.
      this.bubble = null;
      this.setState(STATES.HAPPY, now, 1300);
    }
    return { hearts: true };
  }

  pickUp(now = this.now()) {
    if (this.dragging) return false;
    this.dragging = true;
    this.falling = false;
    this.jumping = false;
    this.running = false;
    this.velocityY = 0;
    this.food = null;
    this.ball = null;
    this.setState(STATES.IDLE, now);
    this.setBubble('Whoa!', now, 1100);
    return true;
  }

  drop(now = this.now()) {
    if (!this.dragging) return false;
    this.dragging = false;
    this.falling = true;
    this.velocityY = 0;
    this.state = STATES.IDLE;
    this.stateStartedAt = now;
    this.stateUntil = 0;
    this.bubble = null;
    return true;
  }

  updateFalling(now, dt) {
    const seconds = dt / 1000;
    this.velocityY += TUNING.fallGravity * seconds;
    this.y += this.velocityY * seconds;

    if (this.y >= this.groundY) {
      this.y = this.groundY;
      this.velocityY = 0;
      this.falling = false;
      this.setState(STATES.HAPPY, now, 1000);
      this.setBubble(this.random() < 0.5 ? 'Oof!' : 'Wheee!', now, 1000);
    }
  }

  // -------------------------------------------------------------------------
  // Movement helpers
  // -------------------------------------------------------------------------

  centeredInnerX() {
    return Math.round((this.windowSize.width - this.spriteWidth) / 2);
  }

  moveInner(target, maxDelta) {
    const limit = this.windowSize.width - this.spriteWidth;
    const clampedTarget = clamp(target, 0, limit);
    const delta = clampedTarget - this.innerX;
    const step = Math.sign(delta) * Math.min(Math.abs(delta), Math.max(0, maxDelta));
    this.innerX = clamp(this.innerX + step, 0, limit);
  }

  // -------------------------------------------------------------------------
  // Snapshots and persistence
  // -------------------------------------------------------------------------

  getSnapshot(now = this.now()) {
    const hunger = clamp(round1(this.stats.hunger), 0, 100);
    const happiness = clamp(round1(this.stats.happiness), 0, 100);
    return {
      state: this.state,
      stateAgeMs: Math.max(0, now - this.stateStartedAt),
      x: this.x,
      y: this.y,
      innerX: round1(this.innerX),
      stats: { hunger, happiness },
      sleeping: this.state === STATES.SLEEP,
      dragging: this.dragging,
      falling: this.falling,
      running: this.running,
      jumping: this.jumping,
      facing: this.facing,
      hungry: hunger <= TUNING.hungerThreshold,
      bubble: this.bubble && now < this.bubble.until ? { text: this.bubble.text } : null,
      food: this.food
        ? {
            x: round1(this.food.x),
            y: round1(this.food.y),
            size: this.food.size,
            landed: this.food.landed,
            scale: this.food.scale === undefined ? 1 : round1(this.food.scale),
            beingEaten: Boolean(this.food.beingEaten),
          }
        : null,
      ball: this.ball
        ? {
            x: round1(this.ball.x),
            y: round1(this.ball.y),
            radius: this.ball.radius,
            grabbed: this.ball.grabbed,
          }
        : null,
      windowSize: this.windowSize,
      spriteWidth: this.spriteWidth,
      spriteHeight: this.spriteHeight,
      bottomPadding: this.bottomPadding,
    };
  }

  /** Compact data written to the state file. */
  getSaveData(now = this.now()) {
    return {
      hunger: round1(this.stats.hunger),
      happiness: round1(this.stats.happiness),
      updatedAt: now,
    };
  }
}

module.exports = {
  PetEngine,
  STATES,
  REQUIRED_ANIMATIONS,
  TUNING,
  OFFLINE_DECAY,
  createStats,
  decayStats,
  applyOfflineDecay,
  clamp,
  round1,
};
