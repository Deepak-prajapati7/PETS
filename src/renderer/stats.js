'use strict';

/**
 * Stats card renderer. It asks the main process for the current snapshot a
 * few times a second and animates the two bars, so the card stays live while
 * the pet keeps wandering behind it.
 */

const api = window.desktopPetsStats;

const els = {
  name: document.getElementById('pet-name'),
  state: document.getElementById('pet-state'),
  stateText: document.getElementById('state-text'),
  hungerRow: document.getElementById('hunger-row'),
  hungerFill: document.getElementById('hunger-fill'),
  hungerValue: document.getElementById('hunger-value'),
  happinessRow: document.getElementById('happiness-row'),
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
  if (snapshot.dragging) return { text: 'Getting a lift', tone: '' };
  if (snapshot.jumping) return { text: 'Hopping', tone: '' };
  if (snapshot.sleeping) return { text: STATE_LABELS.sleep, tone: 'asleep' };
  if (snapshot.hungry) return { text: STATE_LABELS.hungry, tone: 'upset' };
  return { text: STATE_LABELS[snapshot.state] || 'Hanging out', tone: '' };
}

function moodFor(snapshot) {
  const { hunger, happiness } = snapshot.stats;
  if (hunger <= 20) return 'Starving - please feed me!';
  if (happiness <= 20) return 'Feeling lonely - come play.';
  if (hunger <= 45) return 'Could really use a snack.';
  if (happiness <= 45) return 'A little bored, honestly.';
  if (snapshot.sleeping) return 'Dreaming of snacks.';
  if (hunger >= 85 && happiness >= 85) return 'Living the good life.';
  return 'Doing just fine.';
}

function setBar(row, fill, valueEl, value) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  row.classList.toggle('low', clamped <= 25);
  fill.style.width = `${clamped}%`;
  valueEl.textContent = String(clamped);
}

function render(data) {
  if (!data || !data.snapshot) return;
  const snapshot = data.snapshot;

  els.name.textContent = data.name;
  const status = statusFor(snapshot);
  els.stateText.textContent = status.text;
  els.state.className = `state${status.tone ? ` ${status.tone}` : ''}`;

  setBar(els.hungerRow, els.hungerFill, els.hungerValue, snapshot.stats.hunger);
  setBar(els.happinessRow, els.happinessFill, els.happinessValue, snapshot.stats.happiness);

  els.mood.textContent = moodFor(snapshot);
}

async function refresh() {
  try {
    render(await api.get());
  } catch (error) {
    els.name.textContent = 'Stats unavailable';
    els.stateText.textContent = 'Try the menu again';
    els.mood.textContent = error && error.message ? error.message : 'Could not read stats.';
  }
}

function close() {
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
  setInterval(refresh, 600);
}
