'use strict';

/**
 * Renderer: draws sprite sheets on a canvas and turns engine snapshots into
 * DOM updates. It has no game logic and no Node access - every interaction is
 * forwarded to the main process through the preload bridge.
 */

const api = window.desktopPets;

const stage = document.getElementById('stage');
const petLayer = document.getElementById('pet-layer');
const sprite = document.getElementById('sprite');
const bubble = document.getElementById('bubble');
const hearts = document.getElementById('hearts');
const foodCanvas = document.getElementById('food');
const ball = document.getElementById('ball');

let pet = null;
let windowSize = null;
let spriteImages = {};
let latestSnapshot = null;
let currentState = null;
let animationStartedAt = 0;
let lastFrame = -1;
let lastDrawnAnimation = null;
let ballDragging = false;
let lastLeft = null;
let targetInnerX = null;
let displayInnerX = null;
let lastSleeping = null;
let lastDragging = null;
let lastBubbleText = null;
let lastFoodKey = '';
let lastBallKey = '';
let targetBall = null;
let displayBallX = null;
let displayBallY = null;
let frameTimer = null;
let frameRaf = null;

const spriteContext = sprite.getContext('2d');
const foodContext = foodCanvas.getContext('2d');

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

async function main() {
  if (!api) {
    showError(new Error('desktop-pets preload API is unavailable'));
    return;
  }

  try {
    const init = await api.init();
    pet = init.pet;
    windowSize = init.windowSize;
    spriteImages = {};

    const spriteWidth = Math.round(pet.frameWidth * pet.scale);
    const spriteHeight = Math.round(pet.frameHeight * pet.scale);

    stage.style.width = `${windowSize.width}px`;
    stage.style.height = `${windowSize.height}px`;
    document.documentElement.style.setProperty('--sprite-w', `${spriteWidth}px`);
    document.documentElement.style.setProperty('--sprite-h', `${spriteHeight}px`);
    document.documentElement.style.setProperty('--bottom-pad', `${pet.bottomPadding}px`);

    petLayer.style.width = `${spriteWidth}px`;
    petLayer.style.height = `${spriteHeight}px`;
    petLayer.style.bottom = `${pet.bottomPadding}px`;

    sprite.width = pet.frameWidth;
    sprite.height = pet.frameHeight;
    sprite.style.width = `${spriteWidth}px`;
    sprite.style.height = `${spriteHeight}px`;
    spriteContext.imageSmoothingEnabled = false;

    drawFoodIcon(pet.food);

    const assetsBase =
      typeof window !== 'undefined' && window.location && window.location.href
        ? new URL(init.assetsUrl, window.location.href)
        : new URL(init.assetsUrl);

    await Promise.all(
      Object.entries(pet.animations).map(async ([state, definition]) => {
        const image = new Image();
        image.src = new URL(definition.file, assetsBase).href;
        if (typeof image.decode === 'function') await image.decode();
        else {
          await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = reject;
          });
        }
        spriteImages[state] = image;
      })
    );

    applySnapshot(init.snapshot);
    api.onState(applySnapshot);
    kickRender();
    wireInteractions();

    // Timers keep running while the window is hidden, so stop drawing then.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) kickRender();
    });

    console.log(`[desktop-pets] ${pet.name} renderer ready`);
  } catch (error) {
    showError(error);
  }
}

function showError(error) {
  console.error('[desktop-pets] renderer error:', error && error.message ? error.message : error);
  sprite.style.display = 'none';
  bubble.textContent = error && error.message ? error.message : 'Could not load this pet';
  bubble.classList.add('show', 'error');
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

/**
 * Sprites animate at 3-8 fps, so there is no reason to ask for a compositor
 * frame 60 times a second. This wakes up just when the next sprite frame is
 * due; an idle pack costs a handful of timer ticks per minute instead of a
 * constant 60 fps on every pet.
 */
function cancelScheduledFrame() {
  if (frameTimer) {
    clearTimeout(frameTimer);
    frameTimer = null;
  }
  if (frameRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(frameRaf);
    frameRaf = null;
  }
}

function isMotionActive() {
  if (targetInnerX !== null && displayInnerX !== null && Math.abs(targetInnerX - displayInnerX) > 0.2) {
    return true;
  }
  if (targetBall && !ballDragging) return true;
  return (
    currentState === 'walk-left' ||
    currentState === 'walk-right' ||
    currentState === 'play' ||
    currentState === 'happy' ||
    currentState === 'eat'
  );
}

function scheduleFrame() {
  cancelScheduledFrame();
  if (!latestSnapshot || !pet || document.hidden) return;

  const definition = pet.animations[currentState] || pet.animations.idle;
  if (!definition || !Number.isFinite(definition.fps) || definition.fps <= 0 || !definition.frames) {
    return;
  }

  // Use display VSync (requestAnimationFrame) while animating or moving so
  // frames and stage motion stay tear-free and fluid.
  if (isMotionActive() && typeof requestAnimationFrame === 'function') {
    frameRaf = requestAnimationFrame((now) => {
      frameRaf = null;
      renderFrame(now);
    });
    return;
  }

  const frameMs = 1000 / definition.fps;
  const elapsed = Math.max(0, performance.now() - animationStartedAt);
  const delay = Math.max(8, frameMs - (elapsed % frameMs));
  frameTimer = setTimeout(() => {
    frameTimer = null;
    renderFrame(performance.now());
  }, delay);
}

function kickRender() {
  cancelScheduledFrame();
  renderFrame(performance.now());
}

function stepStageMotion() {
  if (targetInnerX !== null && displayInnerX !== null) {
    const diff = targetInnerX - displayInnerX;
    if (Math.abs(diff) > 0.2 && Math.abs(diff) < 80) {
      displayInnerX += diff * 0.45;
    } else {
      displayInnerX = targetInnerX;
    }
    const rounded = Math.round(displayInnerX * 10) / 10;
    if (rounded !== lastLeft) {
      petLayer.style.transform = `translate3d(${rounded}px, 0, 0)`;
      lastLeft = rounded;
    }
  }

  if (targetBall && !ballDragging && displayBallX !== null && displayBallY !== null) {
    const dx = targetBall.x - displayBallX;
    const dy = targetBall.y - displayBallY;
    if (Math.hypot(dx, dy) < 80) {
      displayBallX += dx * 0.5;
      displayBallY += dy * 0.5;
    } else {
      displayBallX = targetBall.x;
      displayBallY = targetBall.y;
    }
    ball.style.transform = `translate3d(${Math.round((displayBallX - 9) * 10) / 10}px, ${
      Math.round((displayBallY - 9) * 10) / 10
    }px, 0)`;
  }
}

function renderFrame(timestamp) {
  if (!latestSnapshot || !pet) {
    scheduleFrame();
    return;
  }

  stepStageMotion();

  if (latestSnapshot.state !== currentState) {
    currentState = latestSnapshot.state;
    animationStartedAt = performance.now() - Math.min(latestSnapshot.stateAgeMs || 0, 80);
    lastFrame = -1;
  }

  const definition = pet.animations[currentState] || pet.animations.idle;
  const image = spriteImages[currentState] || spriteImages.idle;
  if (!definition || !image) {
    scheduleFrame();
    return;
  }

  const elapsed = Math.max(0, timestamp - animationStartedAt);
  const frame = Math.floor((elapsed / 1000) * definition.fps) % definition.frames;

  // The eat sheet only has right-facing frames, so a pet eating from its left
  // is drawn mirrored. The main process mirrors its alpha mask to match.
  const flip = currentState === 'eat' && latestSnapshot.facing === -1;
  const drawKey = `${currentState}:${flip ? 'left' : 'right'}`;

  if (frame === lastFrame && lastDrawnAnimation === drawKey) {
    scheduleFrame();
    return;
  }

  spriteContext.clearRect(0, 0, pet.frameWidth, pet.frameHeight);
  spriteContext.save();
  if (flip) {
    spriteContext.translate(pet.frameWidth, 0);
    spriteContext.scale(-1, 1);
  }
  spriteContext.drawImage(
    image,
    frame * pet.frameWidth,
    0,
    pet.frameWidth,
    pet.frameHeight,
    0,
    0,
    pet.frameWidth,
    pet.frameHeight
  );
  spriteContext.restore();

  lastFrame = frame;
  lastDrawnAnimation = drawKey;
  scheduleFrame();
}

function applySnapshot(snapshot) {
  if (!snapshot || !pet) return;

  const previous = latestSnapshot;
  latestSnapshot = snapshot;

  targetInnerX = snapshot.innerX;
  if (displayInnerX === null) {
    displayInnerX = snapshot.innerX;
    petLayer.style.transform = `translate3d(${displayInnerX}px, 0, 0)`;
    lastLeft = displayInnerX;
  }
  const isSleeping = Boolean(snapshot.sleeping);
  if (isSleeping !== lastSleeping) {
    petLayer.classList.toggle('sleeping', isSleeping);
    lastSleeping = isSleeping;
  }
  const isDragging = Boolean(snapshot.dragging);
  if (isDragging !== lastDragging) {
    petLayer.classList.toggle('dragging', isDragging);
    lastDragging = isDragging;
  }

  const nextBubble = snapshot.bubble && snapshot.bubble.text ? snapshot.bubble.text : '';
  if (nextBubble !== lastBubbleText) {
    lastBubbleText = nextBubble;
    if (nextBubble) {
      bubble.textContent = nextBubble;
      bubble.classList.add('show');
      bubble.classList.remove('error');
    } else {
      bubble.classList.remove('show');
    }
  }

  if (snapshot.food) {
    // The icon is drawn at 28px and shrinks as the pet chews it away. Only
    // touch the DOM when its box actually changed.
    const scale = Math.max(0, snapshot.food.scale === undefined ? 1 : snapshot.food.scale);
    const key = `${snapshot.food.x}:${snapshot.food.y}:${scale}`;
    if (key !== lastFoodKey) {
      lastFoodKey = key;
      const iconSize = 28 * scale;
      foodCanvas.classList.remove('hidden');
      foodCanvas.style.width = `${iconSize}px`;
      foodCanvas.style.height = `${iconSize}px`;
      foodCanvas.style.left = `${snapshot.food.x + snapshot.food.size / 2 - iconSize / 2}px`;
      foodCanvas.style.top = `${snapshot.food.y + snapshot.food.size - iconSize}px`;
      foodCanvas.style.opacity = String(Math.min(1, scale * 2));
    }
  } else if (lastFoodKey !== '') {
    lastFoodKey = '';
    foodCanvas.classList.add('hidden');
  }

  if (snapshot.ball) {
    targetBall = { x: snapshot.ball.x, y: snapshot.ball.y };
    if (displayBallX === null || displayBallY === null) {
      displayBallX = snapshot.ball.x;
      displayBallY = snapshot.ball.y;
    }
    const key = `${snapshot.ball.x}:${snapshot.ball.y}:${Boolean(snapshot.ball.grabbed)}`;
    if (key !== lastBallKey) {
      lastBallKey = key;
      ball.classList.remove('hidden');
      if (ballDragging || snapshot.ball.grabbed) {
        displayBallX = snapshot.ball.x;
        displayBallY = snapshot.ball.y;
        ball.style.transform = `translate3d(${snapshot.ball.x - 9}px, ${snapshot.ball.y - 9}px, 0)`;
      }
      ball.classList.toggle('grabbed', ballDragging || Boolean(snapshot.ball.grabbed));
    }
  } else if (lastBallKey !== '') {
    lastBallKey = '';
    targetBall = null;
    displayBallX = null;
    displayBallY = null;
    ball.classList.add('hidden');
    ball.classList.remove('grabbed');
    ballDragging = false;
  }

  // A state change may arrive between animation frames; reset and draw
  // immediately so the renderer and the hit-test alpha mask stay on the same
  // frame instead of waiting for the old animation's next tick.
  if (previous && previous.state !== snapshot.state) {
    currentState = snapshot.state;
    animationStartedAt = performance.now() - Math.min(snapshot.stateAgeMs || 0, 80);
    lastFrame = -1;
    kickRender();
  } else if (!frameRaf && isMotionActive()) {
    scheduleFrame();
  }
}

// ---------------------------------------------------------------------------
// Interactions
// ---------------------------------------------------------------------------

function wireInteractions() {
  let press = null;

  sprite.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    press = {
      screenX: event.screenX,
      screenY: event.screenY,
      pointerId: event.pointerId,
      dragged: false,
    };
    try {
      sprite.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture is a nice-to-have */
    }
  });

  sprite.addEventListener('pointermove', (event) => {
    if (!press || press.dragged) return;
    const distance = Math.hypot(event.screenX - press.screenX, event.screenY - press.screenY);
    if (distance > 4) {
      press.dragged = true;
      api.action({ type: 'drag-start' }).catch(() => {});
    }
  });

  const finishPress = (cancelled) => {
    if (!press) return;
    const wasDragged = press.dragged;
    press = null;

    if (wasDragged) {
      api.action({ type: 'drag-end' }).catch(() => {});
      return;
    }
    if (cancelled) return;

    api
      .action({ type: 'pet' })
      .then((result) => {
        if (result && result.hearts) spawnHearts();
      })
      .catch(() => {});
  };

  sprite.addEventListener('pointerup', () => finishPress(false));
  sprite.addEventListener('pointercancel', () => finishPress(true));
  // Window-level fallback: even if pointer capture is lost while the main
  // process moves the window, releasing anywhere in the window ends the drag.
  window.addEventListener('pointerup', () => finishPress(false));
  window.addEventListener('pointercancel', () => finishPress(true));
  window.addEventListener('blur', () => {
    if (press && press.dragged) {
      press = null;
      api.action({ type: 'drag-end' }).catch(() => {});
    }
  });

  // Right-click opens this pet's action menu: Feed, Run, Sleep/Wake, Play,
  // Jump, Stats (a live card window), Remove pet and Quit. The snack itself
  // is one of the menu actions.
  petLayer.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    api.action({ type: 'context-menu' }).catch(() => {});
  });
  // Fallback for platforms where the pet layer is not the event target.
  window.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    api.action({ type: 'context-menu' }).catch(() => {});
  });

  // The ball is a separate draggable object during play.
  ball.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    ballDragging = true;
    ball.classList.add('grabbed');
    try {
      ball.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    api.action({ type: 'ball-grab' }).catch(() => {});
  });

  ball.addEventListener('pointermove', (event) => {
    if (!ballDragging) return;
    api.moveBall(event.clientX, event.clientY);
  });

  const releaseBall = () => {
    if (!ballDragging) return;
    ballDragging = false;
    ball.classList.remove('grabbed');
    api.releaseBall();
  };

  ball.addEventListener('pointerup', releaseBall);
  ball.addEventListener('pointercancel', releaseBall);
  ball.addEventListener('lostpointercapture', releaseBall);
  window.addEventListener('pointerup', releaseBall);
  window.addEventListener('pointercancel', releaseBall);
}

function spawnHearts() {
  while (hearts.childElementCount >= 12 && hearts.firstElementChild) {
    hearts.firstElementChild.remove();
  }
  for (let i = 0; i < 3; i += 1) {
    const heart = document.createElement('span');
    heart.className = 'heart';
    heart.textContent = '♥';
    heart.style.left = `${38 + Math.random() * 30}%`;
    heart.style.animationDelay = `${i * 80}ms`;
    heart.style.setProperty('--drift', `${Math.round(Math.random() * 26 - 13)}px`);
    hearts.appendChild(heart);
    const cleanup = () => heart.remove();
    heart.addEventListener('animationend', cleanup, { once: true });
    setTimeout(cleanup, 1200 + i * 80);
  }
}

// ---------------------------------------------------------------------------
// Tiny pixel-art food drawn once per kind, so feeding needs no extra asset.
// The pack's pet.json picks which one drops: meat, fish, grass or seeds.
// ---------------------------------------------------------------------------

function drawFoodIcon(type) {
  foodContext.imageSmoothingEnabled = false;
  foodContext.clearRect(0, 0, 16, 16);

  if (type === 'fish') drawFishIcon();
  else if (type === 'grass') drawGrassIcon();
  else if (type === 'seeds') drawSeedsIcon();
  else drawMeatIcon();
}

function drawMeatIcon() {
  const outline = '#3a2a24';
  const meat = '#b5573b';
  const meatLight = '#e08a63';
  const bone = '#f3ddb0';
  const boneShadow = '#c4a678';

  foodContext.fillStyle = outline;
  pixelEllipse(foodContext, 10, 5.5, 5, 4.5, outline);
  pixelEllipse(foodContext, 3, 12, 2.5, 2, outline);
  pixelEllipse(foodContext, 5.5, 13.5, 2.5, 1.8, outline);
  foodContext.fillRect(5, 7, 5, 5);
  foodContext.fillRect(3, 9, 4, 4);

  pixelEllipse(foodContext, 10, 5.5, 4, 3.5, meat);
  pixelEllipse(foodContext, 9, 4, 2, 1.5, meatLight);
  foodContext.fillRect(5, 8, 3, 2, bone);
  foodContext.fillRect(4, 10, 2, 2, bone);
  pixelEllipse(foodContext, 3, 12, 1.2, 1.2, bone);
  pixelEllipse(foodContext, 5.5, 13.2, 1.2, 1, bone);
  foodContext.fillStyle = boneShadow;
  foodContext.fillRect(4, 8, 1, 1);
  foodContext.fillRect(3, 11, 1, 1);
}

function drawFishIcon() {
  const outline = '#22313d';
  const body = '#6fb6d8';
  const belly = '#cfeaf5';
  const fin = '#3f87ab';

  foodContext.fillStyle = outline;
  pixelEllipse(foodContext, 8, 8, 5.4, 3.4, outline);
  foodContext.fillRect(11, 4, 3, 8);
  foodContext.fillRect(12, 5, 2, 6);
  foodContext.fillRect(13, 6, 1, 4);

  pixelEllipse(foodContext, 8, 8, 4.4, 2.6, body);
  pixelEllipse(foodContext, 7, 9.2, 3.4, 1.4, belly);
  foodContext.fillStyle = fin;
  foodContext.fillRect(8, 5, 2, 1);
  foodContext.fillRect(7, 11, 2, 1);

  foodContext.fillStyle = outline;
  foodContext.fillRect(5, 7, 1, 1);
  foodContext.fillRect(4, 6, 1, 1);
}

function drawGrassIcon() {
  const outline = '#274d2b';
  const blade = '#63b04f';
  const bladeLight = '#8fd06a';

  // A small tuft of blades, each drawn as a stacked line from the ground up.
  const blades = [
    [4, 12, 2, 4, blade],
    [6, 12, 6, 2, bladeLight],
    [8, 12, 9, 3, blade],
    [10, 12, 12, 5, bladeLight],
    [12, 12, 14, 8, blade],
  ];

  for (const [x1, y1, x2, y2, color] of blades) {
    const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
    for (let i = 0; i <= steps; i += 1) {
      const x = Math.round(x1 + ((x2 - x1) * i) / steps);
      const y = Math.round(y1 + ((y2 - y1) * i) / steps);
      foodContext.fillStyle = outline;
      foodContext.fillRect(x - 1, y, 2, 2);
      foodContext.fillStyle = color;
      foodContext.fillRect(x, y, 1, 1);
    }
  }

  foodContext.fillStyle = '#8a6a45';
  foodContext.fillRect(3, 12, 10, 2);
}

function drawSeedsIcon() {
  const outline = '#4a3a26';
  const seed = '#d9b877';
  const seedLight = '#f0dba6';

  for (const [x, y] of [[5, 9], [9, 6], [11, 10], [7, 12]]) {
    pixelEllipse(foodContext, x, y, 1.9, 1.5, outline);
    pixelEllipse(foodContext, x, y, 1.2, 0.9, seed);
    foodContext.fillStyle = seedLight;
    foodContext.fillRect(x, y - 1, 1, 1);
    foodContext.fillStyle = '#6b4f2a';
    foodContext.fillRect(x - 1, y + 1, 1, 1);
  }
}

function pixelEllipse(context, cx, cy, rx, ry, color) {
  context.fillStyle = color;
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y += 1) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x += 1) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      if (dx * dx + dy * dy <= 1) context.fillRect(x, y, 1, 1);
    }
  }
}

main();
