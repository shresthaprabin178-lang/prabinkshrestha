// ==========================================================================
// FITNESS TRACKER MODULE — Food, Nutrients, Body Weight & Daily Goals
// ==========================================================================

const FITNESS_STORE_NAME = 'fitness_records';
const FITNESS_LOCAL_KEY = 'portal_fitness_entries'; // per-user suffix appended
const FITNESS_GOALS_KEY = 'portal_fitness_goals';   // per-user suffix appended
const FITNESS_FOODS_KEY = 'portal_fitness_foods';   // saved food library (per-user)
const GEMINI_KEY_STORAGE = 'prabink_gemini_api_key';
const GEMINI_MODELS = ['gemini-2.0-flash', 'gemini-1.5-flash'];

const FITNESS_MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snack'];
const DEFAULT_FITNESS_GOALS = { calories: 2000, protein: 150, carbs: 250, fat: 70 };

// ── State ─────────────────────────────────────────────────────────────────
let fitnessSelectedDate = todayISO();
let fitnessAllEntries = [];       // combined food + weight entries
let fitnessGoals = { ...DEFAULT_FITNESS_GOALS };
let fitnessFoodLibrary = [];      // reusable saved foods [{name, quantity, calories, ...}]
let fitnessEditingId = null;
let fitnessSelectedPhotoData = null;   // downscaled JPEG data URL
let fitnessFoodSource = 'manual';      // 'manual' | 'ai'
let fitnessListenerUnsub = null;

// ── Small helpers ─────────────────────────────────────────────────────────
function todayISO() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function shiftISO(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${dt.getFullYear()}-${mm}-${dd}`;
}

function formatFitDate(iso) {
  try {
    const dt = new Date(iso + 'T00:00:00');
    return dt.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
  } catch (e) {
    return iso;
  }
}

function toNum(v) {
  const n = parseFloat(v);
  return isNaN(n) ? 0 : n;
}

function roundNum(v) {
  return Math.round(toNum(v));
}

function mealEmoji(meal) {
  switch (meal) {
    case 'Breakfast': return '🌅';
    case 'Lunch': return '☀️';
    case 'Dinner': return '🌙';
    case 'Snack': return '🍿';
    default: return '🍽️';
  }
}

function getFitnessUserKey(base) {
  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  if (user && user.email) {
    return base + '_' + user.email.toLowerCase().replace(/[^a-z0-9]/g, '_');
  }
  return base;
}

// ── Local storage (IndexedDB + localStorage fallback) ─────────────────────
async function getLocalFitnessEntries() {
  const key = getFitnessUserKey(FITNESS_LOCAL_KEY);
  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  const userEmail = user ? (user.email || '').toLowerCase().trim() : null;

  try {
    const db = await openDB();
    if (db && db.objectStoreNames.contains(FITNESS_STORE_NAME)) {
      return new Promise((resolve) => {
        const tx = db.transaction(FITNESS_STORE_NAME, 'readonly');
        const req = tx.objectStore(FITNESS_STORE_NAME).getAll();
        req.onsuccess = () => {
          let results = req.result || [];
          if (userEmail) {
            results = results.filter(e =>
              !e.authorEmail || e.authorEmail.toLowerCase().trim() === userEmail
            );
          }
          resolve(results);
        };
        req.onerror = () => {
          const raw = localStorage.getItem(key);
          resolve(raw ? JSON.parse(raw) : []);
        };
      });
    }
  } catch (e) {
    console.warn('IndexedDB fitness read error, fallback to localStorage', e);
  }
  const raw = localStorage.getItem(key);
  return raw ? JSON.parse(raw) : [];
}

async function saveLocalFitnessEntry(entry) {
  const key = getFitnessUserKey(FITNESS_LOCAL_KEY);
  try {
    const db = await openDB();
    if (db && db.objectStoreNames.contains(FITNESS_STORE_NAME)) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(FITNESS_STORE_NAME, 'readwrite');
        const req = tx.objectStore(FITNESS_STORE_NAME).put(entry);
        req.onsuccess = () => resolve(true);
        req.onerror = (e) => reject(e.target.error);
      });
    }
  } catch (e) {
    console.warn('IndexedDB fitness write error:', e);
  }

  try {
    const local = await getLocalFitnessEntries();
    const idx = local.findIndex(n => String(n.id) === String(entry.id));
    if (idx >= 0) local[idx] = entry;
    else local.unshift(entry);
    localStorage.setItem(key, JSON.stringify(local));
  } catch (e) {
    console.warn('Fitness localStorage quota exceeded', e);
  }
}

async function deleteLocalFitnessEntry(id) {
  const key = getFitnessUserKey(FITNESS_LOCAL_KEY);
  try {
    const db = await openDB();
    if (db && db.objectStoreNames.contains(FITNESS_STORE_NAME)) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(FITNESS_STORE_NAME, 'readwrite');
        const req = tx.objectStore(FITNESS_STORE_NAME).delete(id);
        req.onsuccess = () => resolve(true);
        req.onerror = (e) => reject(e.target.error);
      });
    }
  } catch (e) {
    console.warn('IndexedDB fitness delete error:', e);
  }

  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const arr = JSON.parse(raw);
      localStorage.setItem(key, JSON.stringify(arr.filter(n => String(n.id) !== String(id))));
    }
  } catch (e) {}
}

function getLocalGoals() {
  try {
    const raw = localStorage.getItem(getFitnessUserKey(FITNESS_GOALS_KEY));
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function saveLocalGoals(goals) {
  try {
    localStorage.setItem(getFitnessUserKey(FITNESS_GOALS_KEY), JSON.stringify(goals));
  } catch (e) {}
}

// ── Reusable food library ─────────────────────────────────────────────────
// Key a saved food by its normalised name so the same food maps to one entry.
function foodLibKey(name) {
  return String(name || '').toLowerCase().trim().replace(/\s+/g, ' ');
}

function getLocalFoodLibrary() {
  try {
    const raw = localStorage.getItem(getFitnessUserKey(FITNESS_FOODS_KEY));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function saveLocalFoodLibrary(items) {
  try {
    localStorage.setItem(getFitnessUserKey(FITNESS_FOODS_KEY), JSON.stringify(items || []));
  } catch (e) {}
}

async function loadFoodLibrary() {
  let items = getLocalFoodLibrary();
  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  const email = user && user.email ? user.email.toLowerCase().trim() : null;

  if (email && typeof fbGetFitnessFoods === 'function') {
    try {
      const cloud = await fbGetFitnessFoods(email);
      if (Array.isArray(cloud) && cloud.length) {
        const map = new Map();
        items.forEach(f => map.set(foodLibKey(f.name), f));
        cloud.forEach(f => map.set(foodLibKey(f.name), f)); // cloud wins
        items = Array.from(map.values());
        saveLocalFoodLibrary(items);
      }
    } catch (e) {}
  }

  items.sort((a, b) => (Number(b.lastUsed) || 0) - (Number(a.lastUsed) || 0));
  fitnessFoodLibrary = items;
}

// Save (or update) a food in the library after it is logged.
async function saveFoodToLibrary(food) {
  const key = foodLibKey(food.name);
  if (!key) return;

  const record = {
    name: String(food.name).trim(),
    quantity: food.quantity || '',
    calories: toNum(food.calories),
    protein: toNum(food.protein),
    carbs: toNum(food.carbs),
    fat: toNum(food.fat),
    fiber: toNum(food.fiber),
    lastUsed: Date.now()
  };

  let items = Array.isArray(fitnessFoodLibrary) ? fitnessFoodLibrary.slice() : [];
  const idx = items.findIndex(f => foodLibKey(f.name) === key);
  if (idx >= 0) items[idx] = record;
  else items.unshift(record);

  items.sort((a, b) => (Number(b.lastUsed) || 0) - (Number(a.lastUsed) || 0));
  items = items.slice(0, 200); // keep the list tidy
  fitnessFoodLibrary = items;
  saveLocalFoodLibrary(items);

  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  const email = user && user.email ? user.email.toLowerCase().trim() : null;
  if (email && typeof fbSaveFitnessFoods === 'function') {
    try { await fbSaveFitnessFoods(email, items); } catch (e) {}
  }
}

// Fill the Log Food form from a saved food.
function applyLibraryFood(name) {
  const key = foodLibKey(name);
  const item = fitnessFoodLibrary.find(f => foodLibKey(f.name) === key);
  if (!item) return false;

  const nameEl = document.getElementById('fitFoodName');
  if (nameEl) nameEl.value = item.name;
  const qtyEl = document.getElementById('fitFoodQty');
  if (qtyEl && item.quantity) qtyEl.value = item.quantity;
  setNum('fitCal', item.calories);
  setNum('fitProtein', item.protein);
  setNum('fitCarbs', item.carbs);
  setNum('fitFat', item.fat);
  setNum('fitFiber', item.fiber);
  fitnessFoodSource = 'library';
  setAiStatus(`Filled <strong>${escHtml(item.name)}</strong> from your saved foods.`, 'success');
  return true;
}

// Auto-fill when the typed name exactly matches a saved food (e.g. from the
// datalist dropdown).
function onFoodNameInput(value) {
  const key = foodLibKey(value);
  if (!key) return;
  const match = fitnessFoodLibrary.find(f => foodLibKey(f.name) === key);
  if (match) applyLibraryFood(match.name);
}

// Render the "saved foods" chips + datalist inside the modal.
function renderFoodLibraryUI() {
  const list = document.getElementById('fitFoodList');
  if (list) {
    list.innerHTML = fitnessFoodLibrary
      .map(f => `<option value="${escHtml(f.name)}"></option>`)
      .join('');
  }

  const wrap = document.getElementById('fitSavedFoods');
  if (!wrap) return;
  if (!fitnessFoodLibrary.length) {
    wrap.innerHTML = '';
    return;
  }
  const chips = fitnessFoodLibrary.slice(0, 12).map(f => `
    <button type="button" class="ft-food-chip" data-name="${escHtml(f.name)}" onclick="applyLibraryFood(this.dataset.name)">
      <span>${escHtml(f.name)}</span>
      <span class="ft-chip-cal">${Math.round(toNum(f.calories))} kcal</span>
    </button>
  `).join('');
  wrap.innerHTML = `<span class="ft-saved-label">Saved foods — tap to fill</span>${chips}`;
}

// ── Combined (cloud + local) data ─────────────────────────────────────────
async function getAllFitnessEntriesCombined() {
  const local = await getLocalFitnessEntries();
  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  const userEmail = user ? (user.email || '').toLowerCase().trim() : null;

  if (typeof fbGetAllFitnessEntries === 'function') {
    try {
      const cloud = await fbGetAllFitnessEntries(userEmail);
      if (Array.isArray(cloud)) {
        const map = new Map();
        for (const c of cloud) {
          map.set(String(c.id), c);
          await saveLocalFitnessEntry(c);
        }
        for (const l of local) {
          if (!map.has(String(l.id))) {
            map.set(String(l.id), l);
            if (firestoreDb && !l._syncing) {
              l._syncing = true;
              fbSaveFitnessEntry(l).then(saved => {
                if (saved && saved.id) {
                  deleteLocalFitnessEntry(l.id);
                  l.id = saved.id;
                  l._syncing = false;
                  saveLocalFitnessEntry(l);
                }
              }).catch(() => {});
            }
          }
        }
        return Array.from(map.values());
      }
    } catch (e) {
      console.warn('Fitness cloud fetch error, falling back to local:', e);
    }
  }
  return local;
}

async function loadFitnessGoals() {
  const local = getLocalGoals();
  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  const email = user && user.email ? user.email.toLowerCase().trim() : null;

  if (email && typeof fbGetFitnessGoals === 'function') {
    try {
      const cloud = await fbGetFitnessGoals(email);
      if (cloud) {
        fitnessGoals = { ...DEFAULT_FITNESS_GOALS, ...cloud };
        saveLocalGoals(fitnessGoals);
        return;
      }
    } catch (e) {}
  }
  fitnessGoals = { ...DEFAULT_FITNESS_GOALS, ...local };
}

async function refreshFitnessData() {
  fitnessAllEntries = await getAllFitnessEntriesCombined();
  await loadFitnessGoals();
  await loadFoodLibrary();
  renderFitness();
}

// ── Init & realtime ───────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  initFitness();
});

function initFitness() {
  const dateInput = document.getElementById('fitDateInput');
  if (dateInput) dateInput.value = fitnessSelectedDate;
  refreshFitnessData();
  setupFitnessListener();
  updateAiBanner();
}

function setupFitnessListener() {
  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  const email = user && user.email ? user.email.toLowerCase().trim() : null;
  if (!email || typeof listenToFitnessEntries !== 'function') return;

  if (fitnessListenerUnsub) {
    try { fitnessListenerUnsub(); } catch (e) {}
    fitnessListenerUnsub = null;
  }

  fitnessListenerUnsub = listenToFitnessEntries(email, async (cloudEntries) => {
    const local = await getLocalFitnessEntries();
    const map = new Map();
    cloudEntries.forEach(c => map.set(String(c.id), c));
    local.forEach(l => { if (!map.has(String(l.id))) map.set(String(l.id), l); });
    fitnessAllEntries = Array.from(map.values());
    cloudEntries.forEach(c => saveLocalFitnessEntry(c));
    renderFitness();
  });
}

// Re-scope data when the signed-in user changes (called from updateAuthUI)
function fitnessOnAuthChange() {
  setupFitnessListener();
  refreshFitnessData();
}

// ── Rendering ─────────────────────────────────────────────────────────────
function renderFitness() {
  renderFitSummary();
  renderFitLog();
  renderFitWeight();
  updateAiBanner();
}

function renderFitSummary() {
  const container = document.getElementById('fitSummaryGrid');
  if (!container) return;

  const heading = document.getElementById('fitDateHeading');
  if (heading) heading.textContent = formatFitDate(fitnessSelectedDate);

  const foods = fitnessAllEntries.filter(e => e.type === 'food' && e.date === fitnessSelectedDate);
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  foods.forEach(f => {
    totals.calories += toNum(f.calories);
    totals.protein += toNum(f.protein);
    totals.carbs += toNum(f.carbs);
    totals.fat += toNum(f.fat);
  });

  const cards = [
    { key: 'calories', label: 'Calories', unit: 'kcal', cls: 'cal', val: totals.calories, goal: toNum(fitnessGoals.calories) },
    { key: 'protein', label: 'Protein', unit: 'g', cls: 'pro', val: totals.protein, goal: toNum(fitnessGoals.protein) },
    { key: 'carbs', label: 'Carbs', unit: 'g', cls: 'carb', val: totals.carbs, goal: toNum(fitnessGoals.carbs) },
    { key: 'fat', label: 'Fat', unit: 'g', cls: 'fat', val: totals.fat, goal: toNum(fitnessGoals.fat) },
  ];

  container.innerHTML = cards.map(c => {
    const goal = c.goal;
    const over = goal > 0 && c.val > goal;
    let pct = 0;
    if (goal > 0) pct = Math.min(100, (c.val / goal) * 100);
    else if (c.val > 0) pct = 100;
    const goalText = goal > 0 ? `/ ${Math.round(goal)} ${c.unit}` : `/ —`;
    return `
      <div class="ft-macro-card">
        <div class="ft-macro-head">
          <span class="ft-macro-name">${c.label}</span>
          <span class="ft-macro-val">${Math.round(c.val)} <small>${goalText}</small></span>
        </div>
        <div class="ft-track">
          <div class="ft-fill ${c.cls} ${over ? 'over' : ''}" style="width:${pct.toFixed(1)}%"></div>
        </div>
      </div>
    `;
  }).join('');
}

function renderFitLog() {
  const container = document.getElementById('fitLogContainer');
  if (!container) return;

  const foods = fitnessAllEntries.filter(e => e.type === 'food' && e.date === fitnessSelectedDate);
  const countEl = document.getElementById('fitLogCount');
  if (countEl) countEl.textContent = `${foods.length} item${foods.length !== 1 ? 's' : ''}`;

  if (!foods.length) {
    container.innerHTML = `
      <div class="ft-empty">
        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 11h18"></path><path d="M5 11a7 7 0 0 1 14 0"></path><path d="M12 4v2"></path><path d="M4 19h16"></path></svg>
        <h4>Nothing logged for this day</h4>
        <p>Snap a photo of your meal or add an item manually to start tracking your nutrients.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = FITNESS_MEALS.map(meal => {
    const items = foods.filter(f => f.meal === meal);
    const mealCal = items.reduce((s, f) => s + toNum(f.calories), 0);
    const rows = items.length
      ? items.map(logItemHtml).join('')
      : `<div class="ft-meal-empty">No items logged</div>`;
    return `
      <div class="ft-meal-group">
        <div class="ft-meal-head">
          <span>${mealEmoji(meal)} ${meal}</span>
          <span class="ft-meal-cal">${Math.round(mealCal)} kcal</span>
        </div>
        ${rows}
      </div>
    `;
  }).join('');
}

function logItemHtml(f) {
  const thumb = f.photo
    ? `<img class="ft-thumb" src="${f.photo}" alt="" onclick="openFitEntryPhoto('${f.id}')">`
    : `<div class="ft-thumb placeholder">${mealEmoji(f.meal)}</div>`;

  const sourceTag = f.source === 'ai' ? ' · 📷 AI' : '';

  return `
    <div class="ft-log-item">
      ${thumb}
      <div class="ft-log-main">
        <div class="ft-log-name">${escHtml(f.name || 'Food item')}</div>
        <div class="ft-log-sub">${escHtml(f.quantity || '—')}${sourceTag}</div>
      </div>
      <div class="ft-log-macros">
        <span data-k="cal">${Math.round(toNum(f.calories))} kcal</span>
        <span data-k="pro">${Math.round(toNum(f.protein))}g P</span>
        <span data-k="carb">${Math.round(toNum(f.carbs))}g C</span>
        <span data-k="fat">${Math.round(toNum(f.fat))}g F</span>
      </div>
      <div class="ft-log-actions">
        <button type="button" class="ft-icon-btn" onclick="openFoodModal('${f.id}')" title="Edit item">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
        </button>
        <button type="button" class="ft-icon-btn danger" onclick="deleteFitEntry('${f.id}')" title="Delete item">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4h6v2"></path></svg>
        </button>
      </div>
    </div>
  `;
}

function renderFitWeight() {
  const list = document.getElementById('fitWeightList');
  const bigEl = document.getElementById('fitWeightBig');
  const deltaEl = document.getElementById('fitWeightDelta');
  if (!list) return;

  const weights = fitnessAllEntries
    .filter(e => e.type === 'weight' && e.weightKg != null)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.id).localeCompare(String(a.id)));

  if (!weights.length) {
    if (bigEl) bigEl.innerHTML = '—';
    if (deltaEl) { deltaEl.textContent = 'No entries yet'; deltaEl.className = 'ft-weight-delta flat'; }
    list.innerHTML = `<div class="ft-meal-empty" style="padding:1rem 0.1rem;">No weight entries yet. Tap “Log Weight” to add one.</div>`;
    return;
  }

  const latest = weights[0];
  if (bigEl) bigEl.innerHTML = `${toNum(latest.weightKg).toFixed(1)} <small>kg</small>`;

  if (deltaEl) {
    if (weights.length > 1) {
      const prev = toNum(weights[1].weightKg);
      const diff = toNum(latest.weightKg) - prev;
      if (Math.abs(diff) < 0.05) {
        deltaEl.textContent = 'No change since last entry';
        deltaEl.className = 'ft-weight-delta flat';
      } else if (diff > 0) {
        deltaEl.textContent = `▲ ${diff.toFixed(1)} kg since ${formatFitDate(weights[1].date)}`;
        deltaEl.className = 'ft-weight-delta up';
      } else {
        deltaEl.textContent = `▼ ${Math.abs(diff).toFixed(1)} kg since ${formatFitDate(weights[1].date)}`;
        deltaEl.className = 'ft-weight-delta down';
      }
    } else {
      deltaEl.textContent = `First entry · ${formatFitDate(latest.date)}`;
      deltaEl.className = 'ft-weight-delta flat';
    }
  }

  list.innerHTML = weights.slice(0, 30).map(w => `
    <div class="ft-weight-row">
      <span class="ft-w-date">${formatFitDate(w.date)}</span>
      <span class="ft-w-val">${toNum(w.weightKg).toFixed(1)} kg</span>
      <button type="button" class="ft-icon-btn danger" onclick="deleteFitEntry('${w.id}')" title="Delete entry">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>
      </button>
    </div>
  `).join('');
}

function updateAiBanner() {
  const banner = document.getElementById('fitAiBanner');
  if (!banner) return;
  banner.style.display = getGeminiKey() ? 'none' : 'flex';
}

// ── Date navigation ───────────────────────────────────────────────────────
function fitChangeDate(delta) {
  fitnessSelectedDate = shiftISO(fitnessSelectedDate, delta);
  const input = document.getElementById('fitDateInput');
  if (input) input.value = fitnessSelectedDate;
  renderFitness();
}

function fitSetToday() {
  fitnessSelectedDate = todayISO();
  const input = document.getElementById('fitDateInput');
  if (input) input.value = fitnessSelectedDate;
  renderFitness();
}

function onFitDateChange(input) {
  if (input && input.value) {
    fitnessSelectedDate = input.value;
    renderFitness();
  }
}

// ── Photo helpers ─────────────────────────────────────────────────────────
function downscaleImage(file, maxDim = 1024, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > maxDim) {
          height = Math.round(height * maxDim / width);
          width = maxDim;
        } else if (height >= width && height > maxDim) {
          width = Math.round(width * maxDim / height);
          height = maxDim;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function handleFitPhotoSelect(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    alert('Please choose an image file.');
    input.value = '';
    return;
  }
  downscaleImage(file).then(dataUrl => {
    fitnessSelectedPhotoData = dataUrl;
    showFitPhotoPreview(dataUrl);
  }).catch(() => alert('Could not read that image.'));
}

function showFitPhotoPreview(dataUrl) {
  const zone = document.getElementById('fitPhotoZone');
  if (!zone) return;
  let img = zone.querySelector('.ft-photo-preview');
  if (!img) {
    img = document.createElement('img');
    img.className = 'ft-photo-preview';
    img.alt = 'Food preview';
    zone.appendChild(img);
  }
  img.src = dataUrl;
  zone.querySelectorAll('.ft-photo-placeholder').forEach(el => { el.style.display = 'none'; });
  let removeBtn = zone.querySelector('.ft-photo-remove');
  if (!removeBtn) {
    removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'ft-photo-remove';
    removeBtn.innerHTML = '✕';
    removeBtn.onclick = (e) => { e.stopPropagation(); clearFitPhoto(); };
    zone.appendChild(removeBtn);
  }
}

function clearFitPhoto() {
  fitnessSelectedPhotoData = null;
  const zone = document.getElementById('fitPhotoZone');
  if (!zone) return;
  const img = zone.querySelector('.ft-photo-preview');
  if (img) img.remove();
  const removeBtn = zone.querySelector('.ft-photo-remove');
  if (removeBtn) removeBtn.remove();
  zone.querySelectorAll('.ft-photo-placeholder').forEach(el => { el.style.display = ''; });
  const input = document.getElementById('fitPhotoInput');
  if (input) input.value = '';
}

function openFitEntryPhoto(id) {
  const entry = fitnessAllEntries.find(e => String(e.id) === String(id));
  if (entry && entry.photo) {
    openLightboxDirect(entry.photo, entry.name || 'Food photo', entry.name || 'Food', entry.date || '');
  }
}

// ── Food modal ────────────────────────────────────────────────────────────
function openFoodModal(entryId) {
  fitnessEditingId = entryId || null;
  fitnessFoodSource = 'manual';

  const title = document.getElementById('fitFoodModalTitle');
  const mealSelect = document.getElementById('fitFoodMeal');
  const nameEl = document.getElementById('fitFoodName');
  const qtyEl = document.getElementById('fitFoodQty');
  const fields = ['fitCal', 'fitProtein', 'fitCarbs', 'fitFat', 'fitFiber'];

  if (entryId) {
    const entry = fitnessAllEntries.find(e => String(e.id) === String(entryId));
    if (!entry) return;
    if (title) title.textContent = '✏️ Edit Food Item';
    if (nameEl) nameEl.value = entry.name || '';
    if (qtyEl) qtyEl.value = entry.quantity || '';
    if (mealSelect) mealSelect.value = entry.meal || 'Breakfast';
    setNum('fitCal', entry.calories);
    setNum('fitProtein', entry.protein);
    setNum('fitCarbs', entry.carbs);
    setNum('fitFat', entry.fat);
    setNum('fitFiber', entry.fiber);
    fitnessFoodSource = entry.source || 'manual';
    if (entry.photo) {
      fitnessSelectedPhotoData = entry.photo;
      showFitPhotoPreview(entry.photo);
    } else {
      clearFitPhoto();
    }
  } else {
    if (title) title.textContent = '🍽️ Log Food Item';
    if (nameEl) nameEl.value = '';
    if (qtyEl) qtyEl.value = '';
    if (mealSelect) mealSelect.value = defaultMealForNow();
    fields.forEach(id => setNum(id, ''));
    clearFitPhoto();
  }

  setAiStatus('');
  renderFoodLibraryUI();
  const analyzeBtn = document.getElementById('fitAnalyzeBtn');
  if (analyzeBtn) analyzeBtn.disabled = false;

  const modal = document.getElementById('fitFoodModal');
  if (modal) modal.classList.add('active');
}

function closeFoodModal() {
  const modal = document.getElementById('fitFoodModal');
  if (modal) modal.classList.remove('active');
  fitnessEditingId = null;
  clearFitPhoto();
}

function defaultMealForNow() {
  const h = new Date().getHours();
  if (h < 11) return 'Breakfast';
  if (h < 15) return 'Lunch';
  if (h < 21) return 'Dinner';
  return 'Snack';
}

function setNum(id, val) {
  const el = document.getElementById(id);
  if (el) el.value = (val === '' || val == null) ? '' : val;
}

function val(id) {
  const el = document.getElementById(id);
  return el ? el.value : '';
}

async function saveFoodEntry() {
  const name = val('fitFoodName').trim();
  if (!name) {
    alert('Please enter a food name.');
    return;
  }

  const source = fitnessFoodSource || 'manual';
  const food = {
    id: fitnessEditingId || Date.now(),
    type: 'food',
    date: fitnessSelectedDate,
    meal: val('fitFoodMeal') || 'Breakfast',
    name,
    quantity: val('fitFoodQty').trim(),
    calories: toNum(val('fitCal')),
    protein: toNum(val('fitProtein')),
    carbs: toNum(val('fitCarbs')),
    fat: toNum(val('fitFat')),
    fiber: toNum(val('fitFiber')),
    photo: fitnessSelectedPhotoData || null,
    source
  };

  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  food.authorEmail = user ? (user.email || 'local') : 'local';
  food.authorName = user ? (user.displayName || user.email) : 'User';
  food.savedAt = new Date().toLocaleString();

  if (fitnessEditingId) {
    if (typeof fbUpdateFitnessEntry === 'function') {
      await fbUpdateFitnessEntry(fitnessEditingId, food);
    }
  } else {
    if (typeof fbSaveFitnessEntry === 'function') {
      const res = await fbSaveFitnessEntry(food);
      if (res && res.id) food.id = res.id;
    }
  }

  await saveLocalFitnessEntry(food);
  await saveFoodToLibrary(food);
  closeFoodModal();
  await refreshFitnessData();
}

// ── Gemini photo analysis ─────────────────────────────────────────────────
function getGeminiKey() {
  try { return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim(); } catch (e) { return ''; }
}

function setGeminiKey(key) {
  try { localStorage.setItem(GEMINI_KEY_STORAGE, key.trim()); } catch (e) {}
}

function setAiStatus(html, cls) {
  const el = document.getElementById('fitAiStatus');
  if (!el) return;
  el.className = 'ft-ai-status' + (cls ? ' ' + cls : '');
  el.innerHTML = html || '';
}

function splitDataUrl(dataUrl) {
  const match = /^data:([^;]+);base64,(.*)$/.exec(dataUrl || '');
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

function extractJson(text) {
  if (!text) return null;
  let t = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/,'').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch (e) {
    return null;
  }
}

async function analyzeFoodPhoto() {
  const key = getGeminiKey();
  if (!key) {
    openKeyModal();
    return;
  }
  if (!fitnessSelectedPhotoData) {
    setAiStatus('Please add a food photo first.', 'error');
    return;
  }

  const split = splitDataUrl(fitnessSelectedPhotoData);
  if (!split) {
    setAiStatus('That photo could not be processed.', 'error');
    return;
  }

  const btn = document.getElementById('fitAnalyzeBtn');
  const originalBtn = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="ft-spinner"></span> Analyzing…'; }
  setAiStatus('<span class="ft-spinner"></span> Reading the photo…');

  const prompt = 'You are a nutrition assistant. Identify the food in this image and estimate its nutritional content for the visible portion. '
    + 'Respond with ONLY a JSON object (no markdown, no explanation) using exactly this shape: '
    + '{"name":"food name","quantity":"short portion like 1 plate or 250 g","calories":0,"protein":0,"carbs":0,"fat":0,"fiber":0,"confidence":"low|medium|high"}. '
    + 'calories in kcal; protein, carbs, fat and fiber in grams. Use whole numbers.';

  let lastError = null;
  try {
    for (const model of GEMINI_MODELS) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
        const body = {
          contents: [{
            parts: [
              { text: prompt },
              { inline_data: { mime_type: split.mimeType, data: split.base64 } }
            ]
          }],
          generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
        };

        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`API ${res.status}${errText ? ': ' + errText.slice(0, 160) : ''}`);
        }

        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts.map(p => p.text).filter(Boolean).join('');
        const parsed = extractJson(text);
        if (!parsed) throw new Error('The AI did not return readable data.');

        // Populate the form
        if (parsed.name) setNum('fitFoodName', parsed.name);
        const qtyEl = document.getElementById('fitFoodQty');
        if (qtyEl && parsed.quantity) qtyEl.value = parsed.quantity;
        if (parsed.calories != null) setNum('fitCal', roundNum(parsed.calories));
        if (parsed.protein != null) setNum('fitProtein', roundNum(parsed.protein));
        if (parsed.carbs != null) setNum('fitCarbs', roundNum(parsed.carbs));
        if (parsed.fat != null) setNum('fitFat', roundNum(parsed.fat));
        if (parsed.fiber != null) setNum('fitFiber', roundNum(parsed.fiber));

        fitnessFoodSource = 'ai';
        const conf = parsed.confidence ? ` (${parsed.confidence} confidence)` : '';
        setAiStatus(`Estimated <strong>${escHtml(parsed.name || 'item')}</strong>${conf}. Review the values and tap Save.`, 'success');
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        // try the next model on model-specific errors
        if (!/404|not found|not supported/i.test(err.message)) break;
      }
    }

    if (lastError) throw lastError;
  } catch (err) {
    console.error('Food photo analysis error:', err);
    if (/401|403|API key/i.test(err.message)) {
      setAiStatus('The AI key was rejected. Tap “Connect AI” to update it.', 'error');
    } else {
      setAiStatus('Analysis failed: ' + escHtml(err.message || 'unknown error'), 'error');
    }
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = originalBtn; }
  }
}

// ── Weight modal ──────────────────────────────────────────────────────────
function openWeightModal() {
  const dateLabel = document.getElementById('fitWeightDateLabel');
  if (dateLabel) dateLabel.textContent = formatFitDate(fitnessSelectedDate);
  const input = document.getElementById('fitWeightValue');
  if (input) input.value = '';
  const modal = document.getElementById('fitWeightModal');
  if (modal) modal.classList.add('active');
}

function closeWeightModal() {
  const modal = document.getElementById('fitWeightModal');
  if (modal) modal.classList.remove('active');
}

async function saveWeightEntry() {
  const weight = toNum(val('fitWeightValue'));
  if (!weight || weight <= 0) {
    alert('Please enter a valid weight in kg.');
    return;
  }

  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  const entry = {
    id: Date.now(),
    type: 'weight',
    date: fitnessSelectedDate,
    weightKg: weight,
    name: 'Body weight',
    authorEmail: user ? (user.email || 'local') : 'local',
    authorName: user ? (user.displayName || user.email) : 'User',
    savedAt: new Date().toLocaleString()
  };

  if (typeof fbSaveFitnessEntry === 'function') {
    const res = await fbSaveFitnessEntry(entry);
    if (res && res.id) entry.id = res.id;
  }

  await saveLocalFitnessEntry(entry);
  closeWeightModal();
  await refreshFitnessData();
}

// ── Delete ────────────────────────────────────────────────────────────────
async function deleteFitEntry(id) {
  if (!confirm('Delete this entry?')) return;
  if (typeof fbDeleteFitnessEntry === 'function') {
    await fbDeleteFitnessEntry(id);
  }
  await deleteLocalFitnessEntry(id);
  await refreshFitnessData();
}

// ── Goals modal ───────────────────────────────────────────────────────────
function openGoalsModal() {
  setNum('fitGoalCal', fitnessGoals.calories);
  setNum('fitGoalProtein', fitnessGoals.protein);
  setNum('fitGoalCarbs', fitnessGoals.carbs);
  setNum('fitGoalFat', fitnessGoals.fat);
  const modal = document.getElementById('fitGoalsModal');
  if (modal) modal.classList.add('active');
}

function closeGoalsModal() {
  const modal = document.getElementById('fitGoalsModal');
  if (modal) modal.classList.remove('active');
}

async function saveGoals() {
  fitnessGoals = {
    calories: toNum(val('fitGoalCal')),
    protein: toNum(val('fitGoalProtein')),
    carbs: toNum(val('fitGoalCarbs')),
    fat: toNum(val('fitGoalFat'))
  };

  saveLocalGoals(fitnessGoals);

  const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  const email = user && user.email ? user.email.toLowerCase().trim() : null;
  if (email && typeof fbSaveFitnessGoals === 'function') {
    await fbSaveFitnessGoals(email, fitnessGoals);
  }

  closeGoalsModal();
  renderFitness();
}

// ── AI key modal ──────────────────────────────────────────────────────────
function openKeyModal() {
  const input = document.getElementById('fitKeyInput');
  if (input) input.value = getGeminiKey();
  const modal = document.getElementById('fitKeyModal');
  if (modal) modal.classList.add('active');
}

function closeKeyModal() {
  const modal = document.getElementById('fitKeyModal');
  if (modal) modal.classList.remove('active');
}

function saveGeminiKeyFromModal() {
  const key = val('fitKeyInput').trim();
  setGeminiKey(key);
  closeKeyModal();
  updateAiBanner();
  if (key) {
    setAiStatus('AI connected. You can now analyze food photos.', 'success');
  }
}
