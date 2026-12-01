'use strict';

/**
 * Stats card renderer. It asks the main process for the current snapshot a
 * few times a second and animates the two bars, so the card stays live while
 * the pet keeps wandering behind it.
 */

const api = window.desktopPetsStats;

const els = {
  name: document.getElementById('pet-name'),
  food: document.getElementById('pet-food'),
  state: document.getElementById('pet-state'),
  stateText: document.getElementById('state-text'),
  hungerRow: document.getElementById('hunger-row'),
  hungerTrack: document.getElementById('hunger-track'),
  hungerFill: document.getElementById('hunger-fill'),
  hungerValue: document.getElementById('hunger-value'),
  happinessRow: document.getElementById('happiness-row'),
  happinessTrack: document.getElementById('happiness-track'),
  happinessFill: document.getElementById('happiness-fill'),
  happinessValue: document.getElementById('happiness-value'),
  mood: document.getElementById('mood'),
  close: document.getElementById('close'),
};

const STATE_LABELS = Object.freeze({
  idle: 'Hanging out',
  'walk-left': 'Wandering',
  'walk-right': 'Wandering',
  sleep: 'Napping',
  eat: 'Eating',
  play: 'Playing',
  hungry: 'Hungry',
  happy: 'Feeling loved',
});

function statusFor(snapshot) {
  if (snapshot.dragging) return { text: 'Getting a lift', tone: 'active' };
  if (snapshot.jumping) return { text: 'Hopping', tone: 'active' };
  if (snapshot.running) return { text: 'Sprinting', tone: 'active' };
  if (snapshot.sleeping) return { text: STATE_LABELS.sleep, tone: 'asleep' };
  if (snapshot.hungry) return { text: STATE_LABELS.hungry, tone: 'upset' };
  const text = STATE_LABELS[snapshot.state] || 'Hanging out';
  const tone = snapshot.state === 'eat' || snapshot.state === 'play' ? 'active' : '';
  return { text, tone };
}

function moodFor(snapshot) {
  const { hunger, happiness } = snapshot.stats;
  if (hunger <= 20) return 'Starving - please feed me!';
  if (happiness <= 20) return 'Feeling lonely - come play.';
  if (hunger <= 45) return 'Could really use a snack.';
  if (happiness <= 45) return 'A little bored, honestly.';
  if (snapshot.sleeping) return 'Dreaming of snacks (slow decay).';
  if (hunger >= 85 && happiness >= 85) return 'Living the good life.';
  return 'Doing just fine.';
}

let lastRenderKey = '';
let refreshing = false;
let refreshTimer = null;

function setBar(row, track, fill, valueEl, value) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  row.classList.toggle('low', clamped <= 25);
  if (track) track.setAttribute('aria-valuenow', String(clamped));
  fill.style.width = `${clamped}%`;
  valueEl.textContent = String(clamped);
}

function render(data) {
  if (!data || !data.snapshot) return;
  const snapshot = data.snapshot;
  const status = statusFor(snapshot);
  const hunger = Math.max(0, Math.min(100, Math.round(snapshot.stats.hunger)));
  const happiness = Math.max(0, Math.min(100, Math.round(snapshot.stats.happiness)));
  const mood = moodFor(snapshot);
  const food = typeof data.food === 'string' && data.food.trim() ? data.food.trim() : '';
  const key = `${data.name}|${food}|${status.text}|${status.tone}|${hunger}|${happiness}|${mood}`;
  if (key === lastRenderKey) return;
  lastRenderKey = key;

  els.name.textContent = data.name;
  if (els.food) {
    if (food) {
      els.food.textContent = food;
      els.food.hidden = false;
    } else {
      els.food.hidden = true;
    }
  }
  els.stateText.textContent = status.text;
  els.state.className = `state${status.tone ? ` ${status.tone}` : ''}`;

  setBar(els.hungerRow, els.hungerTrack, els.hungerFill, els.hungerValue, hunger);
  setBar(els.happinessRow, els.happinessTrack, els.happinessFill, els.happinessValue, happiness);

  els.mood.textContent = mood;
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    render(await api.get());
  } catch (error) {
    lastRenderKey = '';
    els.name.textContent = 'Stats unavailable';
    els.stateText.textContent = 'Try the menu again';
    els.mood.textContent = error && error.message ? error.message : 'Could not read stats.';
  } finally {
    refreshing = false;
  }
}

function close() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  api.close();
}

els.close.addEventListener('click', close);
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') close();
});

if (!api) {
  els.mood.textContent = 'Stats bridge unavailable.';
} else {
  refresh();
  refreshTimer = setInterval(refresh, 600);
}
