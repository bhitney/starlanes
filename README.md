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
