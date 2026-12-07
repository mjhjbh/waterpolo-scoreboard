// Shared by display and controller: auto-reconnecting WebSocket + helpers.

let clockOffset = 0;

export function connect({ role, onState, onStatus, onUndo }) {
  let ws;
  let delay = 500;

  const open = () => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}`);
    ws.onopen = () => {
      delay = 500;
      onStatus?.(true);
      ws.send(JSON.stringify({ type: "hello", role }));
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "state") {
        clockOffset = msg.now - Date.now(); // server clock minus ours, so every screen shows the same time
        onState(msg.state, msg.controllers);
        if (msg.undone) onUndo?.(msg.undone);
      }
    };
    ws.onclose = () => {
      onStatus?.(false);
      setTimeout(open, delay);
      delay = Math.min(delay * 2, 5000);
    };
    ws.onerror = () => ws.close();
  };
  open();

  // returns a send() function for intents
  return (msg) => ws?.readyState === 1 && ws.send(JSON.stringify(msg));
}

export const TEAMS = ["home", "away"];
export const PALETTE = ["#f4f7fb", "#2f7bff", "#ff4b4b", "#ffc933", "#b07cff", "#000000"];
// Colour names, so nobody has to tell the caps apart by sight alone
export const COLOR_NAMES = {
  "#f4f7fb": "White", "#2f7bff": "Blue", "#ff4b4b": "Red",
  "#ffc933": "Yellow", "#b07cff": "Purple", "#000000": "Black",
};
export const isBlack = (hex) => hex === "#000000";
// Colour for borders, glows and confetti: black caps use a light grey, which shows up on the dark panels
export const capEdge = (hex) => (isBlack(hex) ? "#d5dee9" : hex);
// Sets everything a cap colour needs on an element: --cap (text/fill), --edge (borders, glows),
// --stroke (thin white outline round black text so it stays readable) and --on-cap (text on a cap-coloured button)
export function setCap(el, hex) {
  el.style.setProperty("--cap", hex);
  el.style.setProperty("--edge", capEdge(hex));
  el.style.setProperty("--stroke", isBlack(hex) ? "#ffffff" : "transparent");
  el.style.setProperty("--on-cap", isBlack(hex) ? "#ffffff" : "#05182a");
  el.style.setProperty("--pill", isBlack(hex) ? "#e6edf5" : ""); // label background: light behind black text
}
export const colorName = (hex) => COLOR_NAMES[hex] || "";
export const periodLabel = (p) => (p <= 4 ? `Q${p}` : p === 5 ? "OT" : `OT${p - 4}`);
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const clone = (o) => JSON.parse(JSON.stringify(o));

export const blankPlayers = () =>
  Object.fromEntries(Array.from({ length: 14 }, (_, i) => [i + 1, { name: "", active: true }]));

// One game's fields at the top level (what the pages draw from), plus the shared settings
export const gameView = (state, g = 0) => ({
  ...(state.games[g] || state.games[0]),
  rosters: state.rosters, dual: state.dual, quiet: state.quiet, settings: state.settings,
});

export const playerName = (state, team, cap) => state[team]?.players?.[cap]?.name || "";

// Final scores plus each player's goals and major fouls (used by both summary screens).
// Most goals first, then most major fouls, then cap number. Players with only fouls come after the scorers.
export function summary(state) {
  const out = {};
  for (const t of TEAMS) {
    const team = state[t];
    const goals = state.goals?.[t] || {};
    const fouls = state.fouls?.[t] || {};
    const caps = [...new Set([...Object.keys(goals), ...Object.keys(fouls)])].map(Number);
    const players = caps
      .map((cap) => ({ cap, name: playerName(state, t, cap), goals: goals[cap] || 0, fouls: fouls[cap] || 0 }))
      .sort((a, b) => b.goals - a.goals || b.fouls - a.fouls || a.cap - b.cap);
    const attributed = players.reduce((sum, x) => sum + x.goals, 0);
    out[t] = {
      name: team.name,
      color: team.color,
      score: team.score,
      players,
      unassigned: Math.max(0, team.score - attributed), // goals with no number recorded
    };
  }
  return out;
}

// Running clock helpers (the clock counts down; ms is the time left when it was last started or stopped)
export const clockLeft = (c) => (c.running ? Math.max(0, c.ms - (Date.now() + clockOffset - c.at)) : c.ms);
export function fmtClock(ms) {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
