# Star Lanes

A web version of the 1977 interstellar trading game, played by passing a link.

**Play:** https://bhitney.github.io/starlanes/

## How it works

- Start a game with 2–4 players. Each turn, place a tile on one of 5 offered squares to found,
  grow or merge shipping companies, collect dividends, then buy shares.
- The whole game lives in the link. After your turn, text (or email) the link to the next player.
- The richest player after the last move wins.

New to the game? Read the **[quick rules](RULES.md)**: founding, growth, mergers, splits and basic strategy.

## Development

```sh
npm install
npm run dev      # local dev server
npm test         # rules, link format and balance tests
npm run build    # production build in dist/
```

Pushing to `main` builds and deploys to GitHub Pages via `.github/workflows/deploy.yml`.

## Architecture

Star Lanes is a static site with no server, database or framework. It's written in TypeScript,
and the build turns it into one HTML page, one JavaScript file and one CSS file.

```
src/
  engine/        game logic only; never touches the page, so tests can run it directly
    config.ts      galaxy sizes (Classic, Expanded, Huge), company names, game options
    game.ts        the rules: board, tiles, growth, mergers, splits, dividends, trades, black hole
    rng.ts         seeded random numbers
    codec.ts       turns a game into a link and back
    ai.ts          computer players
  ui/            everything that runs in the browser
    app.ts         screens, routing and click handling
    format.ts      money, company labels, turn descriptions
    share.ts       share sheet, SMS, email, clipboard
    storage.ts     the "Your games" list (localStorage)
  main.ts        entry point: loads the CSS and starts the app
tests/           Vitest tests for the rules, links, computer players and game balance
```

### A game is a list of moves

A link doesn't store the board. It stores the setup, a random seed and every move made so far:

```
#2.c48osh.fbx7ke06.Player%201~$Vega.1ka10-1al5a15-...
 │ │      │        │                 └ moves: square chosen, then shares bought/sold
 │ │      │        └ players ($ or ! = computer)
 │ │      └ seed
 │ └ galaxy, length and options (o = player 1 starts, s = selling, h = black hole, x = shorting,
 │   v = high volatility)
 └ link format version
```

Opening a link replays every move from the start, using the same rules and the same random numbers,
and so arrives at exactly the same game. Each random choice (the map, who goes first, each turn's five
offered squares) gets its own number stream from the seed plus its purpose. Reloading a link can
therefore never re-roll a turn's choices.

Each browser also keeps the last copy of every game it has seen. If a link rewrites moves you already
saw, or changes the setup or players, the game shows a warning first (`codec.findDivergence`). You
can then open your saved copy or carry on with the link.

```mermaid
flowchart LR
  L[Link] -->|codec.decodeState| R[replay all moves]
  R --> S[GameState]
  S -->|app.render| H[HTML on screen]
  H -->|player picks a square, trades| E[placeTile / finishTurn]
  E --> S2[new GameState]
  S2 -->|codec.encodeState| L2[New link to share]
```

- **Engine:** `placeTile` and `finishTurn` take a `GameState` and return a new one. Illegal moves
  throw a `RuleError`. Computer players just pick a move; it then goes through the same rule
  code as a person's move, so they can't cheat.
- **UI:** `render()` builds the whole screen as an HTML string from the current state, escaping any
  player-typed text. One click listener and one change listener on the page handle every button.
  The URL fragment is updated after each move, so the address bar always holds the current link.
- **Compatibility:** old links must keep replaying identically. Existing galaxy settings never change,
  and when a rule did change, the link format version went up and version 1 links replay with the old rule.

### How long can a link get?

Each move adds about 8 characters, and the longest game is 120 moves, so links have a fixed ceiling.
In simulated games a finished link (including `https://bhitney.github.io/starlanes/#`) came to
roughly 400–500 characters for a 48-move Classic game and at most about 1,200 for a 120-move Huge game.
Opening one replays every move in a few milliseconds.

That is well within practical limits. The game data sits after the `#`, which browsers never send to the
server, so server URL limits don't apply, and browsers accept far longer URLs. iMessage, WhatsApp and
Signal handle links this size easily. The only weak spots are some plain SMS/MMS apps and plain-text
email clients that can wrap a long link onto several lines and break it. Links under about 2,000
characters, which covers every game here, generally work everywhere.

### Why TypeScript

- **The types describe the game.** `GameState`, `Player`, `Company`, `TurnInput` and the `GameEvent`
  union (`form`, `merge`, `split`, `dividend`, `hole`, `bankrupt`…) spell out every shape the game
  can be in. The compiler checks that every screen and the link codec use them correctly.
- **Strict settings** (`strict`, `noUnusedLocals`, `noFallthroughCasesInSwitch`) catch typos,
  missing cases and possible nulls before the game is run.
- **It's easy to test.** The engine has no browser code, so Vitest imports it and runs it in Node.
  The tests check individual rules, that links survive a round trip, that old links still replay,
  and that about 700 random games, covering every galaxy size, length and option, play to the end
  without breaking the rules.

### From TypeScript to the browser

Browsers only ever get plain JavaScript; TypeScript exists only while developing.

1. **`npm run dev`:** Vite serves the source directly, converting each `.ts` file to JavaScript as
   the browser requests it, and reloads the page when a file changes.
2. **`npm run build`** runs two steps:
   - `tsc --noEmit` type-checks everything. It writes no files; any type error stops the build.
   - `vite build` starts at `index.html`, follows `<script src="/src/main.ts">` and everything it
     imports (including `style.css`), strips the types, and bundles and minifies the result into
     `dist/`. The output is one JavaScript file (about 43 KB, 16 KB compressed) and one CSS file.
     Their names include a hash of their contents (for example `assets/index-DeBH8QJR.js`), so browsers never
     use an out-of-date cached copy. Files in `public/` (the home-screen icon) are copied as-is.
     `base: './'` in `vite.config.ts` makes the links relative, so the site works under `/starlanes/`.
3. **Deploy:** on every push to `main`, GitHub Actions runs `npm ci`, `npm test` and `npm run build`,
   then publishes `dist/` to GitHub Pages. A failing test stops the deploy.
