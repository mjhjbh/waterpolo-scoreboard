import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "http";
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";
import os from "os";

const PORT = process.env.PORT || 3000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = path.join(__dirname, "state.json");

// Allowed cap colours (white/blue are the usual water polo caps)
const PALETTE = ["#f4f7fb", "#2f7bff", "#ff4b4b", "#ffc933", "#b07cff", "#000000"]; // white, blue, red, yellow, purple, black
const MAX_PERIOD = 8; // Q1-Q4, then OT, OT2...
const MAX_CAP = 14;
const MAX_NAME = 32; // longest team name
const TEAMS = ["home", "away"];

// ---- Personal data lives in ./data (git-ignored): teams.json, rosters.json, specials.json, specials/, sounds/.
// If a file isn't there, the sample in ./examples is used instead, so a fresh download still runs. ----
const DATA_DIR = path.join(__dirname, "data");
const EXAMPLES_DIR = path.join(__dirname, "examples");
const dataFile = (name) => (existsSync(path.join(DATA_DIR, name)) ? path.join(DATA_DIR, name) : path.join(EXAMPLES_DIR, name));

// ---- Team list (data/teams.json) ----
function readTeams() {
  try {
    const list = JSON.parse(readFileSync(dataFile("teams.json"), "utf8"));
    return list.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim().slice(0, MAX_NAME));
  } catch {
    return [];
  }
}

// ---- Players: { "1": { name, active }, ... "14": {...} } ----
const blankPlayers = () =>
  Object.fromEntries(Array.from({ length: MAX_CAP }, (_, i) => [i + 1, { name: "", active: true }]));

function cleanPlayers(input) {
  const out = blankPlayers();
  for (let n = 1; n <= MAX_CAP; n++) {
    const p = input?.[n];
    if (p && typeof p === "object") {
      out[n] = { name: typeof p.name === "string" ? p.name.trim().slice(0, 24) : "", active: p.active !== false };
    }
  }
  // Reserves: named players beyond the 14 caps, swapped onto a cap number from the controller
  out.reserves = (Array.isArray(input?.reserves) ? input.reserves : [])
    .map((r) => ({ name: typeof r?.name === "string" ? r.name.trim().slice(0, 24) : "" }))
    .filter((r) => r.name)
    .slice(0, 12);
  return out;
}

// Pregame centre display: nothing, a poster image from public/specials, or a birthday message
const cleanSpecial = (x) => ({
  type: ["image", "birthday"].includes(x?.type) ? x.type : "none",
  image: typeof x?.image === "string" ? path.basename(x.image).slice(0, 80) : "",
  names: (Array.isArray(x?.names) ? x.names : []).filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim().slice(0, 40)).slice(0, 6),
});

// Running clock: ms is the time left when it was last started or stopped; while running, at is the server time it started
const blankClock = (minutes) => ({ ms: minutes * 60000, running: false, at: 0 });

const blankGame = (home, away) => ({
  mode: "live", // "live" scoreboard, "pre" (line-ups), "break" (end of period) or "post" (full time)
  endedPeriod: null, // which period the "break" screen is for
  home: { name: home, score: 0, color: PALETTE[0], players: blankPlayers() },
  away: { name: away, score: 0, color: PALETTE[1], players: blankPlayers() },
  period: 1,
  lastGoal: null, // { team, cap } of the most recent goal, used for the display banner
  goals: { home: {}, away: {} }, // goals per cap number, e.g. goals.home["7"] = 2
  fouls: { home: {}, away: {} }, // major fouls (exclusions + penalties together) per cap number
  lastFoul: null, // { team, cap, kind: "X" | "P" } of the most recent major foul, for the display banner
  cardMark: 0, // how many game-card events the scorer has already copied to paper
  events: [], // game card: every goal / exclusion / penalty in order, { p: period, t: clock ms left or null, team, cap, a: "G" | "E" | "P" }
  clock: blankClock(8), // running clock, counts down. Only shown when the running clock setting is on
});

// Two games can be scored at once ("dual screen"): games[0] is the left half, games[1] the right half.
// With dual off, only games[0] is used and fills the screen.
const defaultState = () => {
  const t = readTeams();
  return {
    dual: false,
    settings: { clockEnabled: false, clockMinutes: 8 },
    quiet: 0, // bumped by edits and undo, so displays know not to play a goal / foul animation for them
    rosters: {}, // remembered player lists by team name, so names are reused next game
    games: [blankGame(t[0] ?? "Home", t[1] ?? "Away"), blankGame(t[2] ?? "Home", t[3] ?? "Away")],
  };
};

const GAME_KEYS = ["mode", "endedPeriod", "home", "away", "period", "lastGoal", "goals", "fouls", "lastFoul"];

function normaliseGame(g) {
  g.mode = ["pre", "post", "break"].includes(g.mode) ? g.mode : "live";
  if (g.mode === "break" && !g.endedPeriod) g.endedPeriod = Math.max(1, g.period - 1);
  g.goals ??= { home: {}, away: {} };
  g.fouls ??= { home: {}, away: {} };
  g.lastFoul ??= null;
  g.special = cleanSpecial(g.special);
  g.cardMark = Number.isInteger(g.cardMark) ? g.cardMark : 0;
  g.events = Array.isArray(g.events) ? g.events.filter((e) => TEAMS.includes(e?.team) && ["G", "E", "P"].includes(e?.a)) : [];
  TEAMS.forEach((t, i) => {
    g[t].players = cleanPlayers(g[t].players);
    if (!PALETTE.includes(g[t].color)) g[t].color = PALETTE[i]; // a colour that has since been removed (green)
  });
  return g;
}

// ---- Game card: rows for the scorers' sheet, and a CSV archive of each finished game ----
const fmtTime = (ms) => { const t = Math.ceil(ms / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
function cardRows(g) {
  let h = 0, a = 0;
  return g.events.map((e) => {
    if (e.a === "G") e.team === "home" ? h++ : a++;
    return { period: e.p, time: e.t == null ? "" : fmtTime(e.t), cap: e.team === "home" ? "W" : "B", num: e.cap ?? "", action: e.a, score: `${h}-${a}` };
  });
}
function archiveCard(g) {
  if (!g.events.length) return;
  try {
    const dir = path.join(__dirname, "gamecards");
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
    const safe = (n) => n.replace(/[^\w]+/g, "_").slice(0, 24);
    const lines = [`"${g.home.name} (W) v ${g.away.name} (B)"`, "Period,Time,Cap,Number,Action,Score",
      ...cardRows(g).map((r) => [`Q${r.period}`, r.time, r.cap, r.num, r.action, r.score].join(","))];
    writeFileSync(path.join(dir, `${stamp}_${safe(g.home.name)}_v_${safe(g.away.name)}.csv`), lines.join("\n") + "\n");
  } catch (e) { console.error("Could not save game card:", e.message); }
}

// Fill in anything an older state.json doesn't have yet (including the single-game layout)
function normalise(s) {
  if (!s.games) {
    const first = {};
    for (const k of GAME_KEYS) { first[k] = s[k]; delete s[k]; }
    const t = readTeams();
    s.games = [first, blankGame(t[2] ?? "Home", t[3] ?? "Away")];
  }
  while (s.games.length < 2) s.games.push(blankGame("Home", "Away"));
  s.games = s.games.slice(0, 2).map(normaliseGame);
  s.dual = s.dual === true;
  s.settings = {
    clockEnabled: s.settings?.clockEnabled === true,
    clockMinutes: Number.isInteger(s.settings?.clockMinutes) ? Math.min(60, Math.max(1, s.settings.clockMinutes)) : 8,
  };
  for (const g of s.games) g.clock = g.clock && typeof g.clock.ms === "number" ? g.clock : blankClock(s.settings.clockMinutes);
  s.quiet = Number.isInteger(s.quiet) ? s.quiet : 0;
  s.rosters ??= {};
  return s;
}

// ---- State: single source of truth, persisted so a restart keeps the game ----
let state;
try {
  state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
} catch {
  state = defaultState();
}
state = normalise(state);
// Seed remembered line-ups from rosters.json: only teams not already remembered, so edits are never overwritten
try {
  const seed = JSON.parse(readFileSync(dataFile("rosters.json"), "utf8"));
  // A new seed version replaces every remembered line-up; the same version never overwrites operator edits
  if (state.seedVersion !== seed.version) {
    state.rosters = {};
    state.seedVersion = seed.version;
  }
  for (const [name, players] of Object.entries(seed.teams)) state.rosters[name] ??= cleanPlayers(players);
} catch {}
const history = []; // { gi, game } snapshots of one game before each change, for undo
let undoNote = null; // what the last undo reverted, sent once to controllers

const persist = () => {
  try { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }
  catch (e) { console.error("Could not save state:", e.message); }
};

// ---- Intents: clients ask for a change, only the server applies it ----
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

const clockLeft = (c, now = Date.now()) => (c.running ? Math.max(0, c.ms - (now - c.at)) : c.ms);
function stopClock(c) { c.ms = clockLeft(c); c.running = false; }

// Game card log. Corrections made in edit mode carry no game time (t: null).
const logEvent = (g, s, team, cap, a, timed = true) =>
  g.events.push({ p: g.period, t: timed && s.settings.clockEnabled ? Math.round(clockLeft(g.clock)) : null, team, cap, a });
const unlogEvent = (g, team, cap, actions) => {
  const i = g.events.findLastIndex((e) => e.team === team && (e.cap ?? null) === (cap ?? null) && actions.includes(e.a));
  if (i >= 0) { g.events.splice(i, 1); if (i < g.cardMark) g.cardMark--; }
};

const gameIndex = (s, msg) => (s.dual && msg.game === 1 ? 1 : 0);
const validCap = (c) => (Number.isInteger(c) && c >= 1 && c <= MAX_CAP ? c : null);

function reduce(s, msg) {
  const next = structuredClone(s);
  if (msg.type === "dual") {
    if (typeof msg.on !== "boolean" || msg.on === s.dual) return s;
    next.dual = msg.on;
    return next;
  }
  if (msg.type === "settings") {
    const st = next.settings;
    if (typeof msg.clockEnabled === "boolean") {
      st.clockEnabled = msg.clockEnabled;
      if (!st.clockEnabled) for (const x of next.games) stopClock(x.clock); // a hidden clock shouldn't keep running
    }
    if (Number.isInteger(msg.clockMinutes) && msg.clockMinutes >= 1 && msg.clockMinutes <= 60 && msg.clockMinutes !== st.clockMinutes) {
      for (const x of next.games) if (!x.clock.running && x.clock.ms === st.clockMinutes * 60000) x.clock.ms = msg.clockMinutes * 60000; // untouched clocks follow the new start time
      st.clockMinutes = msg.clockMinutes;
    }
    return next;
  }
  const g = next.games[gameIndex(s, msg)]; // every other intent applies to one game only
  const team = g[msg.team];
  switch (msg.type) {
    case "goal": {
      if (!team || ![1, -1].includes(msg.delta)) return s;
      const cap = validCap(msg.cap);
      const tally = g.goals[msg.team];
      if (msg.delta === 1) {
        if (cap && team.players[cap]?.active === false) return s; // that number is switched off
        team.score = clamp(team.score + 1, 0, 99);
        if (cap) tally[cap] = (tally[cap] || 0) + 1;
        g.lastGoal = { team: msg.team, cap };
        logEvent(g, s, msg.team, cap, "G");
      } else {
        if (cap && !tally[cap]) return s; // that number has no goals to remove
        team.score = clamp(team.score - 1, 0, 99);
        unlogEvent(g, msg.team, cap, ["G"]);
        if (cap) {
          tally[cap] -= 1;
          if (tally[cap] <= 0) delete tally[cap];
        }
      }
      return next;
    }
    case "foul": { // exclusion (X) or penalty (P): both add to the player's major fouls
      if (!team) return s;
      const cap = validCap(msg.cap);
      if (!cap || !["X", "P"].includes(msg.kind)) return s;
      if (team.players[cap]?.active === false) return s; // that number is switched off
      const f = g.fouls[msg.team];
      f[cap] = (f[cap] || 0) + 1;
      g.lastFoul = { team: msg.team, cap, kind: msg.kind };
      logEvent(g, s, msg.team, cap, msg.kind === "X" ? "E" : "P");
      return next;
    }
    case "clock": { // start / stop / reset / adjust this game's running clock
      const c = g.clock, now = Date.now(), left = clockLeft(c, now);
      if (msg.action === "start") {
        if (c.running || left <= 0) return s;
        c.ms = left; c.at = now; c.running = true;
      } else if (msg.action === "stop") {
        if (!c.running) return s;
        c.ms = left; c.running = false;
      } else if (msg.action === "reset") {
        g.clock = blankClock(next.settings.clockMinutes);
      } else if (msg.action === "adjust") {
        const d = msg.seconds;
        if (!Number.isInteger(d) || Math.abs(d) > 600) return s;
        c.ms = clamp(left + d * 1000, 0, 99 * 60000);
        c.at = now;
      } else return s;
      return next;
    }
    case "edit": { // master edit: correct a score or foul after the fact, with no animation
      if (!team || ![1, -1].includes(msg.delta)) return s;
      if (msg.field === "score") {
        team.score = clamp(team.score + msg.delta, 0, 99);
        if (msg.delta === 1) logEvent(g, s, msg.team, null, "G", false); else unlogEvent(g, msg.team, null, ["G"]);
      } else if (msg.field === "goals") {
        const cap = validCap(msg.cap);
        if (!cap) return s;
        const tally = g.goals[msg.team];
        if (msg.delta === -1 && !tally[cap]) return s;
        team.score = clamp(team.score + msg.delta, 0, 99);
        tally[cap] = (tally[cap] || 0) + msg.delta;
        if (tally[cap] <= 0) delete tally[cap];
        if (msg.delta === 1) logEvent(g, s, msg.team, cap, "G", false); else unlogEvent(g, msg.team, cap, ["G"]);
      } else if (msg.field === "fouls") {
        const cap = validCap(msg.cap);
        if (!cap) return s;
        const f = g.fouls[msg.team];
        if (msg.delta === -1 && !f[cap]) return s;
        f[cap] = (f[cap] || 0) + msg.delta;
        if (f[cap] <= 0) delete f[cap];
        if (msg.delta === 1) logEvent(g, s, msg.team, cap, "E", false); else unlogEvent(g, msg.team, cap, ["E", "P"]);
      } else return s;
      next.quiet += 1;
      return next;
    }
    case "setup": // pregame (or edit mode): teams, colours and player lists in one go
      for (const t of TEAMS) {
        const d = msg[t];
        if (!d || typeof d !== "object") continue;
        if (typeof d.name === "string" && d.name.trim()) g[t].name = d.name.trim().slice(0, MAX_NAME);
        if (PALETTE.includes(d.color)) g[t].color = d.color;
        g[t].players = cleanPlayers(d.players);
        next.rosters[g[t].name] = structuredClone(g[t].players);
      }
      return next;
    case "cardmark":
      g.cardMark = g.events.length;
      return next;
    case "special":
      g.special = cleanSpecial(msg.special);
      return next;
    case "mode":
      if (!["live", "pre", "post"].includes(msg.mode)) return s;
      g.mode = msg.mode;
      return next;
    case "name":
      if (!team || typeof msg.name !== "string") return s;
      team.name = msg.name.trim().slice(0, MAX_NAME) || (msg.team === "home" ? "Home" : "Away");
      return next;
    case "color":
      if (!team || !PALETTE.includes(msg.color)) return s;
      team.color = msg.color;
      return next;
    case "period": {
      if (![1, -1].includes(msg.delta)) return s;
      const p = clamp(g.period + msg.delta, 1, MAX_PERIOD);
      if (p === g.period) return s;
      // Moving forward ends a period: show the end-of-period summary until the operator goes back
      if (msg.delta === 1 && g.mode === "live") {
        g.endedPeriod = g.period;
        g.mode = "break";
      }
      g.period = p;
      if (msg.delta === 1) g.clock = blankClock(next.settings.clockMinutes); // each period starts with a fresh clock
      return next;
    }
    case "reset": // new game: keep names, colours and players
      g.home.score = 0;
      g.away.score = 0;
      g.period = 1;
      g.lastGoal = null;
      g.goals = { home: {}, away: {} };
      g.fouls = { home: {}, away: {} };
      g.lastFoul = null;
      g.events = [];
      g.cardMark = 0;
      g.endedPeriod = null;
      g.mode = "live";
      g.clock = blankClock(next.settings.clockMinutes);
      return next;
    default:
      return s;
  }
}

// Plain-English description of what an undo reverted (undone = the state we were in, restored = the state we went back to)
const periodName = (p) => (p <= 4 ? `Q${p}` : p === 5 ? "OT" : `OT${p - 4}`);
function describeUndo(undone, restored) {
  const parts = [];
  for (const t of TEAMS) {
    const team = restored[t].name;
    const who = (cap) => `#${cap}${restored[t].players[cap]?.name ? " " + restored[t].players[cap].name : ""}`;
    const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .map(Number).sort((x, y) => x - y).filter((c) => (a[c] || 0) !== (b[c] || 0));
    const goalCaps = diff(undone.goals[t], restored.goals[t]);
    for (const c of goalCaps) {
      const n = (undone.goals[t][c] || 0) - (restored.goals[t][c] || 0);
      parts.push(n > 0 ? `Goal removed: ${who(c)} (${team})` : `Goal restored: ${who(c)} (${team})`);
    }
    const unattributed = (undone[t].score - restored[t].score) - goalCaps.reduce((a, c) => a + (undone.goals[t][c] || 0) - (restored.goals[t][c] || 0), 0);
    if (unattributed > 0) parts.push(`Goal removed (${team})`);
    else if (unattributed < 0) parts.push(`Goal restored (${team})`);
    for (const c of diff(undone.fouls[t], restored.fouls[t])) {
      const n = (undone.fouls[t][c] || 0) - (restored.fouls[t][c] || 0);
      parts.push(n > 0 ? `Major foul removed: ${who(c)} (${team})` : `Major foul restored: ${who(c)} (${team})`);
    }
  }
  if (undone.period !== restored.period) parts.push(`Period changed back to ${periodName(restored.period)}`);
  return parts.length ? parts.join(" • ") : "Last change";
}

// Setup-type changes aren't game events, so they don't take an Undo step
const SETTINGS = ["name", "color", "setup", "mode", "dual", "settings", "clock", "special", "cardmark"];

// ---- HTTP + WebSocket ----
const app = express();
app.use(express.static(path.join(__dirname, "public"), {
  etag: false,
  setHeaders: (res) => res.set("Cache-Control", "no-store"),
}));
// Posters and walk-up songs come from the private data folder, falling back to the (empty) samples
for (const dir of ["specials", "sounds"]) {
  for (const root of [DATA_DIR, EXAMPLES_DIR]) {
    app.use(`/${dir}`, express.static(path.join(root, dir), { etag: false, setHeaders: (res) => res.set("Cache-Control", "no-store") }));
  }
}
app.get("/", (_req, res) => res.redirect("/controller.html"));

// Team list for the controller's dropdown. Edit data/teams.json any time; no restart needed.
// Posters and birthday names for the pregame centre display (edit data/specials.json / drop images in data/specials)
app.get("/api/specials", (_req, res) => {
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(dataFile("specials.json"), "utf8")); } catch {}
  let files = [];
  try { files = readdirSync(path.join(DATA_DIR, "specials")).filter((f) => /\.(jpe?g|png|webp|gif)$/i.test(f)); } catch {}
  res.json({
    birthdays: Array.isArray(cfg.birthdays) ? cfg.birthdays : [],
    images: files.map((f) => ({ file: f, label: cfg.images?.[f] || f.replace(/\.[^.]+$/, "") })),
  });
});
app.get("/api/teams", (_req, res) => res.json(readTeams()));

const lanUrls = () =>
  Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => `http://${i.address}:${PORT}`);

app.get("/api/info", (_req, res) => res.json({ urls: lanUrls() }));

const server = createServer(app);
const wss = new WebSocketServer({ server });

const controllerCount = () =>
  [...wss.clients].filter((c) => c.role === "controller" && c.readyState === 1).length;

// When a running clock reaches zero, stop it on the server so every screen agrees
const clockTimers = [null, null];
function scheduleClocks() {
  state.games.forEach((g, i) => {
    clearTimeout(clockTimers[i]);
    if (!g.clock.running) return;
    clockTimers[i] = setTimeout(() => {
      const c = state.games[i].clock;
      if (c.running && clockLeft(c) <= 0) { c.ms = 0; c.running = false; persist(); broadcast(); }
      else scheduleClocks();
    }, clockLeft(g.clock) + 30);
  });
}

function broadcast() {
  const payload = JSON.stringify({ type: "state", state, controllers: controllerCount(), undone: undoNote, now: Date.now() });
  undoNote = null;
  wss.clients.forEach((c) => c.readyState === 1 && c.send(payload));
}

wss.on("connection", (ws) => {
  ws.role = "unknown";
  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === "hello") {
      ws.role = msg.role === "controller" ? "controller" : "display";
      return broadcast(); // full snapshot to everyone, covers reconnects too
    }
    if (ws.role !== "controller") return; // displays are read-only

    if (msg.type === "undo") {
      const gi = gameIndex(state, msg);
      const at = history.findLastIndex((h) => h.gi === gi);
      if (at < 0) return;
      const [{ game: prev }] = history.splice(at, 1);
      const cur = state.games[gi];
      // Undo rolls back scoring only, never setup (names, colours, players, mode)
      for (const t of TEAMS) {
        prev[t].name = cur[t].name;
        prev[t].color = cur[t].color;
        prev[t].players = cur[t].players;
      }
      prev.mode = cur.mode;
      prev.clock = cur.clock; // undo never touches the clock
      undoNote = (state.dual ? `Game ${gi + 1}: ` : "") + describeUndo(cur, prev);
      state = { ...state, quiet: state.quiet + 1, games: state.games.map((x, i) => (i === gi ? prev : x)) };
    } else {
      if (msg.type === "reset") archiveCard(state.games[gameIndex(state, msg)]); // keep the finished game's card before clearing
      const next = reduce(state, msg);
      if (JSON.stringify(next) === JSON.stringify(state)) return; // nothing changed
      if (!SETTINGS.includes(msg.type)) {
        history.push({ gi: gameIndex(state, msg), game: state.games[gameIndex(state, msg)] });
        if (history.length > 100) history.shift();
      }
      state = next;
    }
    persist();
    scheduleClocks();
    broadcast();
  });
  ws.on("close", broadcast);
});

scheduleClocks();
server.listen(PORT, () => {
  console.log(`\nScoreboard running`);
  console.log(`  Display:    http://localhost:${PORT}/display.html   (open on the HDMI screen, press F11)`);
  lanUrls().forEach((u) => console.log(`  Controller: ${u}/controller.html   (open on the iPad)`));
  console.log("");
});
