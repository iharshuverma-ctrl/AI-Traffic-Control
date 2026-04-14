/* ════════════════════════════════════════════════════════════════
   AI TRAFFIC SIGNAL CONTROLLER  —  script.js
   
   Algorithms implemented:
     1. GREEDY / BEST-FIRST  →  chooseBestDirection()
     2. HILL CLIMBING        →  adjustSignalTime()
   
   Data structures:
     - queues{}  : one array per direction, holds car objects
     - Signal state, timers managed via requestAnimationFrame + timestamps
════════════════════════════════════════════════════════════════ */

"use strict";

/* ─────────────────────────────────────────────
   CONSTANTS
───────────────────────────────────────────── */
const DIRECTIONS = ["north", "south", "east", "west"];

// Base green time in milliseconds
const BASE_GREEN_MS    = 6000;

// How much extra time hill climbing can add per extension
const HILL_CLIMB_BONUS = 2000;

// Maximum total green time (base + all extensions)
const MAX_GREEN_MS     = 12000;

// Yellow phase duration
const YELLOW_MS        = 1800;

// Car spawn interval (ms) — one car per lane roughly every N ms
const SPAWN_INTERVAL_MS = 1400;

// Car movement speed (pixels per frame at 60 fps)
const CAR_SPEED = 1.8;

// How close to the stop line a car must be before halting (px)
const STOP_MARGIN = 6;

// Maximum cars allowed in a single lane (visual limit)
const MAX_QUEUE = 8;

// Hill Climbing: if cars remaining ≥ this threshold, extend green
const HILL_CLIMB_THRESHOLD = 3;


/* ─────────────────────────────────────────────
   STATE
───────────────────────────────────────────── */

// ── Car queues ──
// Each direction holds an array of car objects:
//   { el, pos, moving, cleared }
const queues = {
  north: [],
  south: [],
  east:  [],
  west:  []
};

// ── Signal state ──
let currentGreen     = null;   // which direction has green right now
let signalPhase      = "choosing"; // "green" | "yellow" | "choosing"
let greenStartTime   = 0;      // timestamp when green began
let currentGreenMs   = BASE_GREEN_MS; // may be extended by Hill Climbing
let yellowStartTime  = 0;

// ── Stats ──
let totalCleared   = 0;
let totalCycles    = 0;
let totalExtended  = 0;

// ── Spawn timer ──
let lastSpawnTime  = 0;

// ── Car colour cycling ──
const CAR_COLOURS = ["car-c1", "car-c2", "car-c3", "car-c4", "car-c5"];
let colourIndex = 0;

// ── Lane container references ──
const laneEls = {
  north: document.getElementById("lane-north"),
  south: document.getElementById("lane-south"),
  east:  document.getElementById("lane-east"),
  west:  document.getElementById("lane-west"),
};

// ── Geometry: stop position for each direction ──
// Represents how far (in px from the leading edge of the lane)
// cars must stop when the signal is red.
// This is computed after DOM settles.
let stopPositions = {};


/* ─────────────────────────────────────────────
   INITIALISATION
───────────────────────────────────────────── */

function init() {
  computeStopPositions();
  setAllLightsRed();
  updatePanel();
  requestAnimationFrame(gameLoop);
}


// Calculate the pixel position where a car must stop in each lane.
// "position" here is the CSS `top` (north/south lanes) or `left`
// (east/west lanes) value of the car element.
function computeStopPositions() {
  const laneN = laneEls.north;
  const laneS = laneEls.south;
  const laneE = laneEls.east;
  const laneW = laneEls.west;

  // North: car moves top→bottom; stop near the bottom of the lane
  stopPositions.north = laneN.offsetHeight - 38 - STOP_MARGIN;

  // South: car moves bottom→top; stop near the top of the lane
  stopPositions.south = STOP_MARGIN;

  // East: car moves right→left; stop near the left end of the lane
  stopPositions.east  = STOP_MARGIN;

  // West: car moves left→right; stop near the right end of the lane
  stopPositions.west  = laneW.offsetWidth - 38 - STOP_MARGIN;
}


/* ─────────────────────────────────────────────
   SPAWN CARS  (called on interval inside game loop)
   
   Randomly picks 1–2 directions and adds a car
   to each selected direction's queue, up to MAX_QUEUE.
───────────────────────────────────────────── */

function spawnCars() {
  // Randomly choose 1 or 2 directions to spawn into
  const shuffled = [...DIRECTIONS].sort(() => Math.random() - 0.5);
  const count    = Math.random() < 0.5 ? 1 : 2;

  for (let i = 0; i < count; i++) {
    const dir = shuffled[i];

    // Don't overfill a lane
    if (queues[dir].length >= MAX_QUEUE) continue;

    // Create the DOM car element
    const el = document.createElement("div");
    el.classList.add("car", CAR_COLOURS[colourIndex % CAR_COLOURS.length]);
    colourIndex++;

    // Starting position (off-screen edge of lane)
    let startPos;
    if (dir === "north") startPos = -40;        // above lane top
    if (dir === "south") startPos = laneEls.south.offsetHeight + 2; // below lane bottom
    if (dir === "east")  startPos = laneEls.east.offsetWidth + 2;   // right of lane
    if (dir === "west")  startPos = -40;        // left of lane

    // Apply starting position
    setCarPos(el, dir, startPos);
    laneEls[dir].appendChild(el);

    // Push to queue
    queues[dir].push({ el, pos: startPos, moving: true, cleared: false });
  }
}


/* ─────────────────────────────────────────────
   SET CAR POSITION  (CSS property update)
───────────────────────────────────────────── */

function setCarPos(el, dir, pos) {
  if (dir === "north" || dir === "south") {
    el.style.top = pos + "px";
  } else {
    el.style.left = pos + "px";
  }
}


/* ─────────────────────────────────────────────
   MOVE CARS  (called every frame)
   
   Each car in a lane advances toward the intersection
   if the signal is green OR if there's space ahead (queue gap).
   Cars stop at stopPositions[dir] when signal is red/yellow.
───────────────────────────────────────────── */

function moveCars() {
  for (const dir of DIRECTIONS) {
    const isGreen = (currentGreen === dir && signalPhase === "green");
    const lane    = queues[dir];

    for (let i = 0; i < lane.length; i++) {
      const car = lane[i];
      if (car.cleared) continue;

      // Determine the limit this car can move to:
      // Either the stop line (if red/yellow) or the car in front.
      let limit;

      if (isGreen) {
        // Green: no stop-line restriction; limit is car ahead or exit
        limit = getExitPosition(dir);
      } else {
        // Red/yellow: stop at line (or car ahead, whichever is closer)
        limit = stopPositions[dir];
      }

      // If there's a car directly ahead in the queue, don't run into it
    if (i > 0) {
  const carAhead = lane[i - 1];

  if (!carAhead.cleared) {
    const gap = getCarGap();

    if (dir === "north" || dir === "west") {
      limit = Math.min(limit, carAhead.pos - gap);
    } else {
      limit = Math.max(limit, carAhead.pos + gap);
    }
  }
}

      // Move car toward limit
      car.pos = moveToward(dir, car.pos, limit);
      setCarPos(car.el, dir, car.pos);

      // Check if car has exited the lane (cleared the intersection)
      if (hasExited(dir, car.pos)) {
        car.cleared = true;
        car.el.remove();
        totalCleared++;
        document.getElementById("stat-cleared").textContent = totalCleared;
      }
    }

    // Remove cleared cars from queue
    queues[dir] = lane.filter(c => !c.cleared);
  }
}


// How far does a car travel once the light is green before it exits?
function getExitPosition(dir) {
  if (dir === "north") return laneEls.north.offsetHeight + 50; // exit bottom
  if (dir === "south") return -50;                              // exit top
  if (dir === "east")  return -50;                             // exit left
  if (dir === "west")  return laneEls.west.offsetWidth + 50;  // exit right
}


// Exit check — has the car gone past the lane boundary?
function hasExited(dir, pos) {
  if (dir === "north") return pos > laneEls.north.offsetHeight + 40;
  if (dir === "south") return pos < -40;
  if (dir === "east")  return pos < -40;
  if (dir === "west")  return pos > laneEls.west.offsetWidth + 40;
  return false;
}


// Advance pos one step toward target (direction-aware)
function moveToward(dir, pos, target) {
  if (dir === "north" || dir === "west") {
    // Moving in positive direction (increasing pos)
    if (pos < target) return Math.min(pos + CAR_SPEED, target);
    return pos;
  } else {
    // South/East: moving in negative direction (decreasing pos)
    if (pos > target) return Math.max(pos - CAR_SPEED, target);
    return pos;
  }
}


// Gap between consecutive cars (car sizes: 38px tall or wide + 10px spacing)
function getCarGap() {
  return 48;
}

/* ─────────────────────────────────────────────
   ★ GREEDY ALGORITHM — chooseBestDirection()
   
   Counts cars waiting in each direction (queue length).
   Selects the direction with the MOST cars waiting.
   This is a classic Greedy / Best-First selection:
     at each decision point, pick the locally optimal choice.
───────────────────────────────────────────── */

function chooseBestDirection() {
  let bestDir   = null;
  let bestCount = -1;

  for (const dir of DIRECTIONS) {
    const count = queues[dir].length;
    if (count > bestCount) {
      bestCount = count;
      bestDir   = dir;
    }
  }

  // Log the greedy decision to the UI
  const reason = bestCount > 0
    ? `<strong>Greedy:</strong> Selected <strong>${capitalize(bestDir)}</strong> — highest queue (${bestCount} cars).`
    : `<strong>Greedy:</strong> All lanes empty — defaulting to <strong>${capitalize(bestDir || "North")}</strong>.`;

  logDecision(reason);
  return bestDir || "north";
}


/* ─────────────────────────────────────────────
   ★ HILL CLIMBING — adjustSignalTime()
   
   Called while a green signal is active.
   Checks if the current direction still has high traffic.
   If so, extends the green time (local improvement).
   This mirrors Hill Climbing: keep improving the current
   state as long as the local gradient is positive.
   
   Returns true if an extension was granted, false otherwise.
───────────────────────────────────────────── */

function adjustSignalTime() {
  const remaining = queues[currentGreen].length;

  // Condition: traffic is still above threshold AND
  //            we haven't hit the maximum green time
  if (remaining >= HILL_CLIMB_THRESHOLD && currentGreenMs < MAX_GREEN_MS) {
    const extension = HILL_CLIMB_BONUS;
    currentGreenMs  = Math.min(currentGreenMs + extension, MAX_GREEN_MS);
    totalExtended++;

    document.getElementById("stat-extended").textContent = totalExtended;

    logDecision(
      `<strong>Hill Climbing:</strong> ` +
      `${remaining} cars still waiting in <strong>${capitalize(currentGreen)}</strong>. ` +
      `Extended green by ${extension / 1000}s → total ${currentGreenMs / 1000}s.`
    );

    return true; // extension granted
  }

  return false; // no improvement possible, switch signal
}


/* ─────────────────────────────────────────────
   SIGNAL PHASE STATE MACHINE
   
   Phases: "choosing" → "green" → "yellow" → "choosing" → ...
───────────────────────────────────────────── */

function updateTraffic(timestamp) {
  // ── CHOOSING phase: select next direction ──
  if (signalPhase === "choosing") {
    currentGreen    = chooseBestDirection();
    currentGreenMs  = BASE_GREEN_MS;
    greenStartTime  = timestamp;
    signalPhase     = "green";
    totalCycles++;
    document.getElementById("stat-cycles").textContent = totalCycles;

    setAllLightsRed();
    setLight(currentGreen, "green");
    activateDirCard(currentGreen);
    updatePanel();
  }

  // ── GREEN phase ──
  if (signalPhase === "green") {
    const elapsed = timestamp - greenStartTime;

    // Check if we're near the end of the green window
    // → give Hill Climbing a chance to extend it once
    if (elapsed >= currentGreenMs - HILL_CLIMB_BONUS && elapsed < currentGreenMs) {
      // Hill Climbing evaluation (runs once per cycle near the end)
      if (!window._hillCheckedThisCycle) {
        window._hillCheckedThisCycle = true;
        adjustSignalTime(); // may extend currentGreenMs
      }
    }

    // Time's up → go yellow
    if (elapsed >= currentGreenMs) {
      signalPhase      = "yellow";
      yellowStartTime  = timestamp;
      window._hillCheckedThisCycle = false;

      setLight(currentGreen, "yellow");
    }

    // Update countdown UI
    const remaining = Math.max(0, currentGreenMs - elapsed);
    updateTimer(remaining, currentGreenMs);
  }

  // ── YELLOW phase ──
  if (signalPhase === "yellow") {
    const elapsed = timestamp - yellowStartTime;

    // Flash timer to amber during yellow
    updateTimer(Math.max(0, YELLOW_MS - elapsed), YELLOW_MS);

    if (elapsed >= YELLOW_MS) {
      setLight(currentGreen, "red");
      deactivateAllDirCards();
      signalPhase = "choosing";
      currentGreen = null;
      updatePanel();
    }
  }
}


/* ─────────────────────────────────────────────
   TRAFFIC LIGHT HELPERS
───────────────────────────────────────────── */

function setAllLightsRed() {
  for (const dir of DIRECTIONS) setLight(dir, "red");
}

function setLight(dir, state) {
  // Remove all active classes for this light
  ["red","yellow","green"].forEach(colour => {
    document.getElementById(`tl-${dir}-${colour}`).classList.remove("active");
  });
  // Activate the correct bulb
  document.getElementById(`tl-${dir}-${state}`).classList.add("active");
}


/* ─────────────────────────────────────────────
   PANEL UI UPDATES
───────────────────────────────────────────── */

function updatePanel() {
  // Update car counts and bar widths for each direction
  const maxQ = MAX_QUEUE;
  for (const dir of DIRECTIONS) {
    const count = queues[dir].length;
    document.getElementById(`count-${dir}`).textContent = count;
    const pct = Math.round((count / maxQ) * 100);
    document.getElementById(`bar-${dir}`).style.width = pct + "%";
  }

  // Active direction label
  const activeDirEl = document.getElementById("active-dir");
  activeDirEl.textContent = currentGreen ? capitalize(currentGreen) : "—";
  activeDirEl.style.color = currentGreen ? "var(--accent-green)" : "var(--text-muted)";
}


function updateTimer(remainingMs, totalMs) {
  const secs  = (remainingMs / 1000).toFixed(1);
  const pct   = Math.round((remainingMs / totalMs) * 100);

  document.getElementById("timer-val").textContent  = secs + "s";
  document.getElementById("timer-fill").style.width = pct + "%";
}


function logDecision(html) {
  document.getElementById("decision-log").innerHTML = html;
}


function activateDirCard(dir) {
  deactivateAllDirCards();
  document.getElementById(`dcard-${dir}`).classList.add("active");
}


function deactivateAllDirCards() {
  for (const dir of DIRECTIONS) {
    document.getElementById(`dcard-${dir}`).classList.remove("active");
  }
}


function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}


/* ─────────────────────────────────────────────
   MAIN GAME LOOP  (requestAnimationFrame)
───────────────────────────────────────────── */

function gameLoop(timestamp) {
  // 1. Spawn cars on interval
  if (timestamp - lastSpawnTime > SPAWN_INTERVAL_MS) {
    spawnCars();
    lastSpawnTime = timestamp;
  }

  // 2. Run AI signal logic
  updateTraffic(timestamp);

  // 3. Animate cars
  moveCars();

  // 4. Refresh panel car counts every frame
  updatePanel();

  // 5. Schedule next frame
  requestAnimationFrame(gameLoop);
}


/* ─────────────────────────────────────────────
   START
───────────────────────────────────────────── */
window.addEventListener("load", init);
