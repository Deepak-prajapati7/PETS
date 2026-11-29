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

    drawFoodIcon();

    await Promise.all(
      Object.entries(pet.animations).map(async ([state, definition]) => {
        const image = new Image();
        image.src = new URL(definition.file, init.assetsUrl).href;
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
    requestAnimationFrame(renderFrame);
    wireInteractions();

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

function renderFrame(timestamp) {
  requestAnimationFrame(renderFrame);

  if (!latestSnapshot || !pet) return;

  if (latestSnapshot.state !== currentState) {
    currentState = latestSnapshot.state;
    animationStartedAt = performance.now() - latestSnapshot.stateAgeMs;
    lastFrame = -1;
  }

  const definition = pet.animations[currentState] || pet.animations.idle;
  const image = spriteImages[currentState] || spriteImages.idle;
  if (!definition || !image) return;

  const elapsed = Math.max(0, timestamp - animationStartedAt);
  const frame = Math.floor((elapsed / 1000) * definition.fps) % definition.frames;

  if (frame === lastFrame && lastDrawnAnimation === currentState) return;

  spriteContext.clearRect(0, 0, pet.frameWidth, pet.frameHeight);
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

  lastFrame = frame;
  lastDrawnAnimation = currentState;
}

function applySnapshot(snapshot) {
  if (!snapshot || !pet) return;

  const previous = latestSnapshot;
  latestSnapshot = snapshot;

  petLayer.style.left = `${snapshot.innerX}px`;
  petLayer.classList.toggle('sleeping', Boolean(snapshot.sleeping));
  petLayer.classList.toggle('dragging', Boolean(snapshot.dragging));

  if (snapshot.bubble && snapshot.bubble.text) {
    if (bubble.textContent !== snapshot.bubble.text) {
      bubble.textContent = snapshot.bubble.text;
    }
    bubble.classList.add('show');
    bubble.classList.remove('error');
  } else {
    bubble.classList.remove('show');
  }

  if (snapshot.food) {
    foodCanvas.classList.remove('hidden');
    foodCanvas.style.left = `${snapshot.food.x - 6}px`;
    foodCanvas.style.top = `${snapshot.food.y + snapshot.food.size - 28}px`;
  } else {
    foodCanvas.classList.add('hidden');
  }

  if (snapshot.ball) {
    ball.classList.remove('hidden');
    ball.style.left = `${snapshot.ball.x - 9}px`;
    ball.style.top = `${snapshot.ball.y - 9}px`;
    ball.classList.toggle('grabbed', ballDragging || Boolean(snapshot.ball.grabbed));
  } else {
    ball.classList.add('hidden');
    ball.classList.remove('grabbed');
    ballDragging = false;
  }

  // A state change may arrive between animation frames; reset immediately so
  // the renderer and the hit-test alpha mask stay on the same frame.
  if (previous && previous.state !== snapshot.state) {
    currentState = snapshot.state;
    animationStartedAt = performance.now() - snapshot.stateAgeMs;
    lastFrame = -1;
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
      api.action({ type: 'drag-start' });
    }
  });

  const finishPress = (cancelled) => {
    if (!press) return;
    const wasDragged = press.dragged;
    press = null;

    if (wasDragged) {
      api.action({ type: 'drag-end' });
      return;
    }
    if (cancelled) return;

    api.action({ type: 'pet' }).then((result) => {
      if (result && result.hearts) spawnHearts();
    });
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
      api.action({ type: 'drag-end' });
    }
  });

  // Right-click drops a snack for this particular pet. A modifier opens the
  // full menu (Play, Sleep/Wake, Stats, Quit) without feeding.
  petLayer.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      api.action({ type: 'context-menu' });
      return;
    }
    api.action({ type: 'feed' });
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
    api.action({ type: 'ball-grab' });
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
  for (let i = 0; i < 3; i += 1) {
    const heart = document.createElement('span');
    heart.className = 'heart';
    heart.textContent = '♥';
    heart.style.left = `${38 + Math.random() * 30}%`;
    heart.style.animationDelay = `${i * 80}ms`;
    heart.style.setProperty('--drift', `${Math.round(Math.random() * 26 - 13)}px`);
    hearts.appendChild(heart);
    heart.addEventListener('animationend', () => heart.remove());
  }
}

// ---------------------------------------------------------------------------
// Tiny pixel-art drumstick drawn once, so feeding needs no extra asset.
// ---------------------------------------------------------------------------

function drawFoodIcon() {
  foodContext.imageSmoothingEnabled = false;
  foodContext.clearRect(0, 0, 16, 16);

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
