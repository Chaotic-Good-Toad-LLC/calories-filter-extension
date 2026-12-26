# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Browser extension (Manifest V3, Chrome and Firefox) for silpo.ua and foodboom.ua that filters grocery products by nutritional values: protein (Білки), fat (Жири), carbs (Вуглеводи), and calories (Калорії). Ukrainian-language UI. Domain terms are defined in `GLOSSARY.md`.

## Architecture

This is a plain JS/CSS content script extension with no build step and no runtime dependencies. The content scripts are listed in `manifest.json` and load in order into one isolated world; each `src/` file attaches its exports to `globalThis.BZVK` (and to `module.exports` when loaded by Node for tests).

- `manifest.json` — Manifest V3 config, injects the content scripts on `https://silpo.ua/*` and `https://foodboom.ua/*`
- `src/match.js` — `BZVK.match.evaluate(nutrition, criteria)`: the Verdict for one product and whether its card is hidden
- `src/page-loader.js` — `BZVK.pageLoader.createPageLoader({ fetch, sleep, limits })`: loads product pages with pauses, retries and back-off, and stops on a bot check; loaders given the same `createStoreLimits()` take turns, slow down and stop together
- `src/frame-fetch.js` — `BZVK.frameFetch.createFrameFetch({ document, isReady })`: a `fetch()` for the page loader that loads a product page in a hidden, sandboxed frame and answers once the page script has added the nutrition
- `src/sites/adapter-kit.js` — `BZVK.adapterKit`: helpers the Site adapters share (decimal-comma numbers, `findProducts`' result list)
- `src/sites/silpo.js`, `src/sites/foodboom.js` — `BZVK.sites.<site>`: one Site adapter per store, `{ hostname, findProducts(doc) → [{ card, url }], parseNutrition(doc) → Nutrition | null }`, plus `nutritionRendered(doc)` for a store whose page script adds the nutrition and `findCartItems(doc, linkFor)` for the cart; a store whose cart lines have no product links also gives `findProductKeys(doc)` and `pageProductKey(doc)`, which say what identifies each product shown
- `content.js` — site detection, nutrition cache, product page fetching, the Scan, the cart, remembered product links, and the filter UI panel
- `styles.css` — Styling for the filter panel and product card badges (dark/light themes)
- `icons/` — Extension icons (16, 48, 128px)

## Key Concepts

- **Nutrition parsing**: Fetches individual product pages via `fetch()` and hands the parsed document to the current Site adapter. Silpo's parser reads the "Харчова цінність" section with regexes and handles kcal/kJ swap detection; calories are only read right after their label. A value the page doesn't give is `null` (unknown) and fails any limit set on it; `0` is a real value. foodboom pages that list only some values give those, with the rest `null`.
- **Pages whose script adds the nutrition**: foodboom's product HTML mostly has no characteristics; its page script adds them after the page opens. A Site adapter with `nutritionRendered(doc)` has its pages loaded in a frame (`src/frame-fetch.js`) instead of fetched, and the frame answers when `nutritionRendered` is true (foodboom: any characteristics row, or the page's own `__NUXT_DATA__` listing no characteristics for the product, which is then "no data"). A page not ready 8 s after it loaded fails like a network error, so it is retried and not cached as "no data". A page that loads with an error status is answered at once with it, and a Cloudflare challenge page as 403, so the Scan stops before the challenge's script can run its course.
- **Request pacing**: the rules here hold for all requests to a store: the Scan and the cart share one `storeLimits`, and any new source of requests must use it too. One request runs at a time, with a 100 ms pause after each (cache hits are not delayed). Timeouts, network errors, 429 and 5xx are retried twice with growing waits (honouring `Retry-After`), and each throttle doubles the pause until the page is reloaded, up to 2 s. A 403 or Cloudflare's `cf-mitigated` header stops the Scan and the cart until the next Apply: never work around a bot check. Five failed products in a row stop whichever of the two had them. A product that fails to load is left unmarked, not shown as "no data".
- **Caching**: `NutritionCache` class stores parsed nutrition data in `localStorage` with 7-day expiry. Pages without nutrition are cached as `{ noData: true }` for 1 day. Cache key: `calories_extention_nutrition_cache_v9` (bump it when the stored shape or meaning changes). On load, every other key starting with one of `CONFIG.cacheKeyPrefixes` is removed (including `silpo_nutrition_cache_*` from the earliest versions), so caches from any earlier version go away.
- **Filter panel**: Fixed-position UI injected into the page. Filter values, checkbox states, panel minimized state, and theme preference are all persisted in `localStorage`.
- **Cart**: for a Site adapter with `findCartItems` (both stores), `content.js` watches the page and marks each cart item as soon as the cart holds it, without a click, by the applied Criteria or else the saved filter values. Cart items are never hidden, a failed one is not retried until the next Apply, and "Очистити результати" leaves them unmarked until the next Apply. silpo's cart lines have no product links, only the photo and name that the product's card and page also show. So on silpo every page's products are remembered as `"<photo id> <name>"` → link in `calories_extention_product_links` (`ProductLinks`, the 2000 last seen, not removed by "Очистити кеш"), and a cart line gets its link from there. A line whose product the extension has not seen stays unmarked. Don't use silpo's private cart API or load its search page (its results need the page script) to resolve it.
- **Product detection**: Each Site adapter's `findProducts` returns only cards with a valid product link. Each `url` is a getter that re-reads the card's link, so the Scan gets the current product even if the site re-renders the card mid-Scan. Silpo tries several card selectors in order (`article[class*="product"]`, `div[class*="product-card"]`, etc.) since its layout may vary; the fallbacks match pieces of a card, which are merged into one card per product.

## Development

No build tools. Load as unpacked extension in Chrome via `chrome://extensions` with Developer Mode enabled. Reload the extension after changes. A new content script file must be added to `manifest.json` `content_scripts.js` (in load order); files under `src/` are already in the `scripts/package.sh` allow-list, other new top-level files must be added there.

- `npm install` once, then `npm test` — runs `node --test` over `test/**/*.test.js`. `package.json` and jsdom are dev-only and never ship.
- Tests run against saved store pages in `test/fixtures/<site>/*.html.gz` (full pages, gzipped; product pages are the raw `fetch()` response, listing pages are the live DOM). Silpo is behind Cloudflare, so capture its pages from a real browser session, not curl. A foodboom page after its script ran (`*-rendered`) keeps only the product section, without scripts or the visitor's delivery city.
- CI (`.github/workflows/ci.yml`, GitHub Actions) runs `npm test` on Node 22 and 24 and checks that the store zips hold every file `manifest.json` loads and that Mozilla's linter finds nothing in the Firefox one (`scripts/lint-firefox.sh`), on every PR and push to main.
- `node scripts/live-check.mjs [--site silpo|foodboom]` — live check through Orca's browser (`orca` CLI): injects the checked-out extension into a food category page of each store (`--url` for another page), runs a fresh Scan, compares a sample of products with what their pages show, and writes a Markdown report to `live-check-results/` (gitignored). Exits 1 on a problem. An Orca automation runs it daily, one store per command, since an agent's foreground command is limited to 10 minutes.
- `scripts/package.sh` — builds `bjvk-filter-chrome.zip` and `calories-filter-firefox.zip` from an explicit file allow-list.

## Conventions

- All user-facing strings are in Ukrainian
- CSS classes prefixed with `silpo-` to avoid conflicts with the host page
- A card's Verdict and hiding are data attributes (`data-silpo-verdict`, `data-silpo-hidden`), not classes: silpo's page script rewrites a card's `class` after the page opens. Hiding goes on the card's grid cell (its outermost wrapper holding nothing else), so a hidden card leaves no gap. `fixHiddenCells` corrects it after page changes, since stores add and swap cards; a card nobody checked must never be hidden
- All `localStorage` keys prefixed with `calories_extention_`

## Agent skills

### Issue tracker

Issues live in GitHub Issues for Chaotic-Good-Toad-LLC/calories-filter-extension (via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
