# Water polo scoreboard (scoring + display only)

A laptop runs a small server. The scoreboard is a web page on the HDMI screen; the controller is a web page on the iPad/iPhone.

## Run

```
npm install
npm start
```

The console prints two addresses:

- **Display**: open `http://localhost:3000/display.html` on the laptop, drag the window to the HDMI screen, press F11.
- **Controller**: open the `http://<laptop-ip>:3000/controller.html` address on the iPad (same Wi-Fi). Safari > Share > Add to Home Screen for a fullscreen app feel.

The display shows the controller address until a controller connects.

## Files

- `server.js`: holds the state, applies intents, broadcasts, saves to `state.json`
- `public/display.html`: read-only scoreboard
- `public/controller.html`: goals (pick the scorer's cap number), period, undo, reset, Pregame setup, Postgame summary
- `public/logo.png`: the Water Polo SA logo shown in the top-left corner of the scoreboard (replace the file to change it; its size is the `--logo` value at the top of `display.html`)
- `public/shared.js`: reconnecting WebSocket and helpers

## Pregame and postgame

- **Pregame**: tap Pregame and the scoreboard switches to a Line-ups screen (scores hidden). Choose each team from the dropdown, pick a cap colour, type player names against cap numbers 1-14, and switch a number Off if nobody wears it (it can't then be picked for a goal). Changes appear on the scoreboard as you type. Tap Start game to return to the scoreboard. Names are saved in `state.json` and remembered per team, so picking the same team next game reloads its players.
- **End of period**: pressing the period + button shows the goal scorers screen on the scoreboard, titled "End of Q1", "End of Q2" and so on. The controller shows it too, with a single Back to game button (there is deliberately no way to end the game from here).
- **Postgame**: shows a full-time screen on the scoreboard with the final scores and a table of each team's players with their goals and major fouls, most goals first. Use Back to game to return, or New game to clear the scores.
- Tip: if typing is awkward on the iPad, open the same controller address in the laptop's browser to fill in the pregame names with a keyboard. It updates everywhere instantly.

## Goals, exclusions and penalties

Each team has three buttons: **G +1** (goal), **X +1** (exclusion) and **P +1** (penalty). Each opens the cap-number picker. Exclusions and penalties are counted together as a player's **major fouls**, saved in `state.json` and cleared by Reset game. When one is recorded the scoreboard shows a 10 second warning animation with the player's number, name and total major fouls. Undo reverses the last one.

## Cap colours

Colour choices in Pregame show the colour name (White, Blue, Red, Yellow, Purple, Black) and a tick on the chosen one. Each team card on the controller also shows its cap colour name, for operators who can't rely on telling colours apart.

## Team names

Team names come from a dropdown in Settings. Edit `data/teams.json` (a simple list of names) to change the options; no restart needed, just reopen Settings on the controller.

## Adding the clock later

The display has an empty `#slot` in the footer. Your clock controller can either POST/WebSocket its time to this server (add a `clock` field to `state` and a matching `case` in `reduce()`), or you can embed its output page in that slot.

## Walk-up songs

`data/sounds/sounds.json` maps a player's first name to an audio file in `data/sounds/`, e.g. `{"alex": "my-song.mp3"}`.
When that player scores, the file plays on the display for the 10-second goal animation, then fades out.
You supply the audio file yourself. Click once or press any key on the display page after loading it (browsers block sound until then).

## Edit mode

Tap **Edit mode** on the controller. An orange EDIT MODE strip appears with two buttons, and the scoreboard keeps showing the live game:

- **Teams & line-ups** – the pregame editor (teams, cap colours, player names, On/Off) without switching the scoreboard to the line-ups. Changes appear as you make them. Tap **Done** to close.
- **Scores & fouls** – master edit: team score, plus goals and major fouls for each cap number, with − / + buttons. Corrections never play a goal or foul animation. They can be undone with Undo.

Tap **Exit edit mode** when finished. Edit mode is per controller.

## Dual screen

**Settings → Dual screen** splits the scoreboard into two halves: Game 1 on the left, Game 2 on the right. While it is on, each controller shows a **Game 1 / Game 2** toggle at the top; everything that controller does (goals, fouls, undo, period, pregame, postgame, reset, edit mode) only affects the game it has selected. Turn it off to return to a single full-screen game (Game 1). Both games' scores are kept.
Each game has its own undo history. Player names are remembered per team, shared by both games.

## Running clock

**Settings → Enable running clock** adds a countdown clock. Set **Minutes to start at** (1–60) in the same place.

- The controller gets a small bar at the top with the time, a **Start** button (turns into **Stop** while running) and a two-tap **Reset**.
- The scoreboard shortens the score panels and shows a large clock underneath. It turns red at 0:00 and stops by itself.
- Each period starts again from the start time (pressing the quarter **+**), and **Reset game** resets it too.
- In dual screen each game has its own clock; the controller's Game 1 / Game 2 toggle decides which one the Start / Stop button runs.
- Corrections: **Edit mode → Scores & fouls** has −10s / −1s / +1s / +10s for the clock, which work while it is running. Undo never changes the clock.
- The clock is kept by the server, so it stays accurate if a screen or controller reconnects.

## Seeded teams and Swap

`data/rosters.json` holds pre-loaded line-ups by team name. On start-up any team not already remembered is added (your edits are never overwritten). Pick the team from the dropdown on the Pregame or Edit > Teams screen and the line-up loads. Cap numbers above 14 are ignored.

`data/rosters.json` has a `version`; change it to replace all remembered line-ups with the new seed. Players listed beyond 14 caps (or with a cap over 14) go to **Reserves**.

On those screens, **Swap** sits next to **On/Off**: tap Swap on one row, then tap the name (or number) on another row. The two players exchange cap numbers.

Under the 14 cap rows is a **Reserves** list (add, rename, remove). Tap Swap on a reserve, then tap a cap row (or the reverse): the reserve takes that cap number (switched On) and the player who had it moves to Reserves.

## Pregame centre display

At the bottom of the Pregame screen, **Centre display** puts something between the two line-ups on the scoreboard: **Off**, **Poster** (pick an image) or **Birthday** (tap names, or add one). Add posters by dropping an image into `data/specials/` (give it a nicer label in `data/specials.json`). Birthday names to offer are the `birthdays` list in `data/specials.json`. No restart is needed for either.

## Editing at end of quarter / post-game

The end-of-quarter and post-game controller screens have an **Edit** row: **Scores & fouls** and **Teams & line-ups**. They open the same editors as Edit mode over the summary. The scoreboard stays on the summary screen (no animations) and only changes where you edit something that it shows, such as a score or a name. Tap Done to return.

## Game card

Every goal (G), exclusion (E) and penalty (P) is recorded in order for each game, with the clock time remaining if the running clock is on (corrections made in edit mode have no time). Undo removes the entry. Open it from the end-of-quarter or post-game controller screen with **Game card**. It shows only on the controller, never on the scoreboard. Columns: Time, Cap (W = home, B = away), cap number, Action, running score (home-away). **Download CSV** saves it from the controller. When you start a **New game**, the finished game's card is also saved automatically as a CSV in the `gamecards` folder next to `server.js`.

## Your own data (teams, players, posters, songs)

Nothing personal is kept in the code. Your team names, player names, birthday names, poster images and walk-up songs live in the `data/` folder, which is git-ignored so it is never uploaded to GitHub:

```
data/teams.json      list of team names
data/rosters.json    line-ups (see examples/rosters.json for the format)
data/specials.json   birthday names and poster labels
data/specials/       poster images
data/sounds/         sounds.json plus your audio files
```

If a file is missing from `data/`, the sample in `examples/` is used, so a fresh download runs straight away with made-up teams. To set up your own, copy the files from `examples/` into a new `data/` folder and edit them. Saved game cards (`gamecards/`) and the live state (`state.json`) are also git-ignored.

## Scorecard (paper record, top half)

The **Scorecard** button on the end-of-quarter and post-game controller screens (next to Game card) shows the top half of the WPSA paper scorecard for each team, built from the game card: per cap number, Foul 1, 2 and 3 (exclusions and penalties together, with quarter and clock time, or just the quarter if the clock is off) and goals by quarter drawn as tally marks (four strokes struck through for five) with numeric totals. Names are left out. A row marked – holds goals recorded without a cap number. Cells added since you last tapped **Mark as copied** are highlighted yellow, so you only copy what is new onto the paper card. Controller only; nothing shows on the scoreboard.
