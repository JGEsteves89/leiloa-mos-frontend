# Leiloa-mos

Phone list of open public auctions from e-leiloes.pt, with photos, price, end date and distance from home.

Live: https://jgesteves89.github.io/leiloa-mos-frontend/

- `data/leiloamos.json` — the auctions. Updated every day by the GitHub Action `.github/workflows/update-data.yml`
  (runs `scripts/update-data.mjs`). The page reads it straight from this repo.
- `src/App.tsx` — the whole page (React + Bootstrap).
- Deploy the page: `npm ci && npm run deploy` (builds and pushes to the `gh-pages` branch).
