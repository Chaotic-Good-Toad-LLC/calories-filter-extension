(function () {
    'use strict';

    // === CONFIG ===
    const CONFIG = {
        minProtein: 10,  // min protein (g)
        maxFat: 10,      // max fat (g)
        maxCarbs: 20,    // max carbs (g)
        maxCalories: 200, // max calories (kcal)
        proteinOperator: '>=',
        fatOperator: '<=',
        carbsOperator: '<=',
        caloriesOperator: '<=',
        // v9: any value can be null (unknown), so partial tables are kept; pages without nutrition
        // are stored as { noData: true }. Caches under other keys with these prefixes are removed on load
        // (the earliest versions stored theirs under silpo_nutrition_cache_*).
        cacheKeyPrefixes: ['calories_extention_nutrition_cache', 'silpo_nutrition_cache'],
        cacheKey: 'calories_extention_nutrition_cache_v9',
        cacheExpiry: 604800000, // 7 days
        // Product links seen on a store whose cart doesn't link to its products (silpo)
        productLinksKey: 'calories_extention_product_links',
        maxProductLinks: 2000,
        noDataCacheExpiry: 86400000, // 1 day: the store may add the nutrition table later
        maxFailedInARow: 5, // stop the Scan after this many products in a row fail to load
        hideWithoutNutritionKey: 'calories_extention_hide_without_nutrition',
        hideNonMatchingKey: 'calories_extention_hide_non_matching',
        onlyProteinMoreThanFatKey: 'calories_extention_only_protein_more_than_fat',
        panelMinimizedKey: 'calories_extention_panel_minimized',
        filterValuesKey: 'calories_extention_filter_values',
        themeKey: 'calories_extention_theme'
    };

    const { evaluate } = BZVK.match;

    // === SITE DETECTION ===
    function detectSite() {
        const hostname = window.location.hostname;
        for (const site of Object.values(BZVK.sites)) {
            if (hostname.includes(site.hostname)) return site;
        }
        return null;
    }

    const currentSite = detectSite();

    // === CACHE ===
    class NutritionCache {
        constructor() {
            this.data = this.load();
        }

        load() {
            try {
                this.removeOldCaches();
                const cached = localStorage.getItem(CONFIG.cacheKey);
                if (!cached) return {};
                const parsed = JSON.parse(cached);

                // Remove expired entries
                const now = Date.now();
                Object.keys(parsed).forEach(url => {
                    const expiry = parsed[url].noData ? CONFIG.noDataCacheExpiry : CONFIG.cacheExpiry;
                    if (now - parsed[url].timestamp > expiry) {
                        delete parsed[url];
                    }
                });

                return parsed;
            } catch (e) {
                return {};
            }
        }

        // Caches from earlier versions, whose stored shape or meaning differs
        removeOldCaches() {
            const keys = [];
            for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
            keys.filter(key => CONFIG.cacheKeyPrefixes.some(prefix => key.startsWith(prefix)) && key !== CONFIG.cacheKey)
                .forEach(key => localStorage.removeItem(key));
        }

        save() {
            try {
                localStorage.setItem(CONFIG.cacheKey, JSON.stringify(this.data));
            } catch (e) {
                console.error('Failed to save cache:', e);
            }
        }

        has(url) {
            return url in this.data;
        }

        // Nutrition, or null for a page without it
        get(url) {
            const entry = this.data[url];
            if (!entry || entry.noData) return null;
            const { protein, fat, carbs, calories } = entry;
            return { protein, fat, carbs, calories };
        }

        set(url, nutrition) {
            this.data[url] = { ...(nutrition || { noData: true }), timestamp: Date.now() };
            this.save();
        }
    }

    const cache = new NutritionCache();

    // === PRODUCT LINKS ===
    // Links of products seen on this store, by the adapter's product key: { key: url }, last seen at the end
    class ProductLinks {
        constructor() {
            this.stored = null;
            this.data = {};
        }

        // Reads what is stored now, as another tab may have added links
        sync() {
            try {
                const stored = localStorage.getItem(CONFIG.productLinksKey);
                if (stored === this.stored) return;
                this.data = JSON.parse(stored) || {};
                this.stored = stored;
            } catch (e) {
                this.data = {};
            }
        }

        get(key) {
            return this.data[key] ?? null;
        }

        // products: [{ key, url }], moved to the end as the last seen; saves only if that changed anything
        add(products) {
            this.sync();
            // One place per key, so an unchanged page gives the same order every time
            for (const [key, url] of new Map(products.map(({ key, url }) => [key, url]))) {
                delete this.data[key];
                this.data[key] = url;
            }
            this.data = Object.fromEntries(Object.entries(this.data).slice(-CONFIG.maxProductLinks));
            try {
                const stored = JSON.stringify(this.data);
                if (stored === this.stored) return;
                localStorage.setItem(CONFIG.productLinksKey, stored);
                this.stored = stored;
            } catch (e) {
                console.error('Failed to save product links:', e);
            }
        }
    }

    const productLinks = new ProductLinks();

    let filterCancelled = false;
    let activeLoader = null; // the running Scan's page loader, so "Зупинити" can cut a request short

    // === NUTRITION FETCHING ===
    // A store whose page script adds the nutrition has its pages loaded in a frame instead
    const storeLimits = BZVK.pageLoader.createStoreLimits(); // shared by the Scan and the cart
    function createLoader() {
        return BZVK.pageLoader.createPageLoader({
            limits: storeLimits,
            fetch: currentSite.nutritionRendered
                ? BZVK.frameFetch.createFrameFetch({ document, isReady: currentSite.nutritionRendered })
                : (url, init) => fetch(url, init),
            sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
        });
    }

    // → { status: 'ok', nutrition } (nutrition null when the page has none),
    //   or { status: 'failed' | 'blocked' | 'cancelled' } from the page loader
    async function fetchNutritionInfo(url, loader) {
        if (cache.has(url)) return { status: 'ok', nutrition: cache.get(url) };

        const page = await loader.load(url);
        if (page.status !== 'ok') return page;

        const doc = new DOMParser().parseFromString(page.html, 'text/html');
        const nutrition = currentSite.parseNutrition(doc);
        cache.set(url, nutrition);
        return { status: 'ok', nutrition };
    }

    // === CRITERIA ===
    // Numbers and operators from the last "Застосувати фільтр"; checkbox flags are always read live
    let appliedCriteria = null;

    function readCheckboxFlags() {
        return {
            hideWithoutNutrition: !!document.getElementById('silpo-hide-without-nutrition')?.checked,
            hideNonMatching: !!document.getElementById('silpo-hide-non-matching')?.checked,
            onlyProteinMoreThanFat: !!document.getElementById('silpo-only-protein-more-than-fat')?.checked
        };
    }

    // The filter values from the last Apply on any page, or the defaults; null is a field left empty
    function savedFilterValues() {
        let saved = null;
        try {
            saved = JSON.parse(localStorage.getItem(CONFIG.filterValuesKey));
        } catch (e) {
            console.error('Failed to load saved filter values:', e);
        }
        const number = (key, fallback) => saved && key in saved ? saved[key] : fallback;
        return {
            proteinOp: saved?.proteinOp || CONFIG.proteinOperator,
            proteinVal: number('proteinVal', CONFIG.minProtein),
            fatOp: saved?.fatOp || CONFIG.fatOperator,
            fatVal: number('fatVal', CONFIG.maxFat),
            carbsOp: saved?.carbsOp || CONFIG.carbsOperator,
            carbsVal: number('carbsVal', CONFIG.maxCarbs),
            caloriesOp: saved?.caloriesOp || CONFIG.caloriesOperator,
            caloriesVal: number('caloriesVal', CONFIG.maxCalories)
        };
    }

    // Before any Apply on this page (cart items are checked without one), the saved values
    function currentCriteria() {
        return { ...(appliedCriteria ?? savedFilterValues()), ...readCheckboxFlags() };
    }

    function saveCheckboxFlags() {
        const { hideWithoutNutrition, hideNonMatching, onlyProteinMoreThanFat } = readCheckboxFlags();
        try {
            localStorage.setItem(CONFIG.hideWithoutNutritionKey, hideWithoutNutrition);
            localStorage.setItem(CONFIG.hideNonMatchingKey, hideNonMatching);
            localStorage.setItem(CONFIG.onlyProteinMoreThanFatKey, onlyProteinMoreThanFat);
        } catch (e) {
            console.error('Failed to save checkbox states:', e);
        }
    }

    // === CARD MARKING ===
    function createNutritionLabel(prefix, value, suffix) {
        const div = document.createElement('div');
        div.className = 'silpo-nutrition-label';
        const strong = document.createElement('strong');
        strong.textContent = prefix;
        div.appendChild(strong);
        div.appendChild(document.createTextNode(value === null ? ' —' : ` ${value}${suffix}`));
        return div;
    }

    // Every card a Scan has marked → its Nutrition (null for no data), so checkbox changes can re-evaluate it.
    // Cart items are in it too, and also in cartCards.
    const scannedCards = new Map();
    const cartCards = new WeakSet();

    // The card's grid cell: its outermost wrapper holding nothing else. silpo wraps each card in
    // several elements and lays out the outermost, so hiding the card itself would leave a gap.
    function gridCell(card) {
        let cell = card;
        while (cell.parentElement && cell.parentElement !== document.body && cell.parentElement.childElementCount === 1) {
            cell = cell.parentElement;
        }
        return cell;
    }

    const hiddenCells = new Map(); // hidden card → the cell hidden for it

    function hideCard(card) {
        const cell = gridCell(card);
        cell.dataset.silpoHidden = '';
        hiddenCells.set(card, cell);
    }

    function showCard(card) {
        const cell = hiddenCells.get(card);
        if (cell) delete cell.dataset.silpoHidden;
        hiddenCells.delete(card);
    }

    // The site can add products next to a hidden card, or put another card in its cell. Those were not
    // checked, so they must not stay hidden with it.
    function fixHiddenCells() {
        const moved = [...hiddenCells].filter(([card, cell]) => !card.isConnected || gridCell(card) !== cell);
        for (const [card] of moved) showCard(card);
        for (const [card] of moved) {
            if (card.isConnected) hideCard(card);
        }
        // Cells still hidden for a card, in case a card that left shared one of them
        for (const cell of hiddenCells.values()) cell.dataset.silpoHidden = '';
    }

    // Colour and hiding are data attributes, not classes: silpo's page script rewrites a card's
    // class attribute after the page opens, which would drop a class added to it
    function unmarkCard(card) {
        card.querySelector('.silpo-nutrition-info')?.remove();
        delete card.dataset.silpoVerdict;
        showCard(card);
    }

    // Draws a card's badge, colour and visibility from its Nutrition and the result of evaluate()
    // A cart item is never hidden: it is what the user is about to buy, hiding it would only lose it
    function markCard(card, nutrition, result) {
        unmarkCard(card);
        if (result.hidden && !cartCards.has(card)) hideCard(card);

        const infoDiv = document.createElement('div');

        if (result.verdict === 'noData') {
            card.dataset.silpoVerdict = 'yellow';
            infoDiv.className = 'silpo-nutrition-info silpo-badge-yellow';
            infoDiv.textContent = '⚠️ Немає даних про БЖВ';
            card.appendChild(infoDiv);
            return;
        }

        const { protein, fat, carbs, calories } = nutrition;
        const colour = result.verdict === 'match' ? 'green' : 'red';
        card.dataset.silpoVerdict = colour;
        infoDiv.className = `silpo-nutrition-info silpo-badge-${colour}`;

        infoDiv.appendChild(createNutritionLabel('Б:', protein, 'г'));
        infoDiv.appendChild(createNutritionLabel('Ж:', fat, 'г'));
        infoDiv.appendChild(createNutritionLabel('В:', carbs, 'г'));

        const calDiv = document.createElement('div');
        calDiv.className = 'silpo-nutrition-label';
        const strong = document.createElement('strong');
        strong.textContent = calories ?? '—';
        calDiv.appendChild(strong);
        calDiv.appendChild(document.createTextNode(' ккал'));
        infoDiv.appendChild(calDiv);

        // Add muscle emoji if protein > fat
        if (result.proteinMoreThanFat) {
            const muscleDiv = document.createElement('div');
            muscleDiv.className = 'silpo-nutrition-label';
            muscleDiv.textContent = '💪';
            muscleDiv.title = 'Білків більше ніж жирів';
            infoDiv.appendChild(muscleDiv);
        }

        card.appendChild(infoDiv);
    }

    // === PRODUCT FILTERING ===
    // Counts for the status line, from each card's current state
    function countCards(cards) {
        const criteria = currentCriteria();
        const counts = { match: 0, miss: 0, noData: 0, hidden: 0 };
        for (const card of cards) {
            // A card the site removed mid-Scan is no longer on the page to count
            if (!scannedCards.has(card)) continue;
            const result = evaluate(scannedCards.get(card), criteria);
            counts[result.verdict]++;
            if (result.hidden) counts.hidden++;
        }
        return counts;
    }

    async function filterProducts(statusEl) {
        const products = currentSite.findProducts(document);

        if (products.length === 0 && findCartItems().length > 0) {
            await reportCart(statusEl);
            return;
        }
        if (products.length === 0) {
            statusEl.textContent = '❌ Не знайдено товарів на цій сторінці';
            return;
        }

        statusEl.textContent = `🔍 Знайдено ${products.length} товарів. Починаю перевірку...`;

        const loader = createLoader();
        activeLoader = loader;
        const checked = [];
        let failed = 0;
        let failedInARow = 0;

        const summary = () => {
            const { match, hidden } = countCards(checked);
            return `Перевірено: ${checked.length}, підходить: ${match}, приховано: ${hidden}` +
                (failed > 0 ? `, не вдалося: ${failed}` : '');
        };

        try {
            // url is read here, just before the fetch, since the site may have re-rendered the card
            for (const { card, url } of products) {
                if (filterCancelled) {
                    statusEl.textContent = `⛔ Зупинено. ${summary()}`;
                    return;
                }

                statusEl.textContent = `⏳ Перевірка ${checked.length + failed + 1}/${products.length}... Знайдено: ${countCards(checked).match}`;
                // Skip cards without a product link, and cards the site has removed from the page
                if (!url || !card.isConnected) continue;

                // Highlight the product being checked
                card.classList.add('silpo-checking');
                const result = await fetchNutritionInfo(url, loader);
                card.classList.remove('silpo-checking');

                if (result.status === 'cancelled') continue; // reported at the top of the loop
                if (result.status === 'blocked') {
                    statusEl.textContent = `🛑 Сайт тимчасово обмежив запити, перевірку зупинено. Спробуйте пізніше. ${summary()}`;
                    return;
                }
                // A product that failed to load is left unmarked: failing to load is not "no data",
                // and a badge from an earlier Scan would be stale
                if (result.status === 'failed') {
                    unmarkCard(card);
                    scannedCards.delete(card);
                    failed++;
                    failedInARow++;
                    if (failedInARow >= CONFIG.maxFailedInARow) {
                        statusEl.textContent = `📡 Не вдається завантажити товари, перевірку зупинено. Перевірте з'єднання. ${summary()}`;
                        return;
                    }
                    continue;
                }
                failedInARow = 0;

                scannedCards.set(card, result.nutrition);
                checked.push(card);
                markCard(card, result.nutrition, evaluate(result.nutrition, currentCriteria()));
            }
        } finally {
            activeLoader = null;
        }

        if (filterCancelled) {
            statusEl.textContent = `⛔ Зупинено. ${summary()}`;
            return;
        }

        const { match, miss, noData, hidden } = countCards(checked);
        const failedNote = failed > 0 ? `, не вдалося: ${failed}` : '';
        if (readCheckboxFlags().hideNonMatching) {
            statusEl.textContent = `✅ Готово! Показано: ${checked.length - hidden}, приховано: ${hidden}` + failedNote;
        } else {
            statusEl.textContent = `✅ Готово! Підходить: ${match}, не підходить: ${miss}` +
                (noData > 0 ? `, без даних: ${noData}` : '') + failedNote;
        }
    }

    // === DYNAMIC VISIBILITY ===
    // Re-draws every scanned card by the applied Criteria and the current checkbox flags
    function refreshScannedCards() {
        const criteria = currentCriteria();
        for (const [card, nutrition] of scannedCards) {
            if (!card.isConnected) {
                scannedCards.delete(card);
                cartUrls.delete(card); // a cart item put back later is checked again
                continue;
            }
            markCard(card, nutrition, evaluate(nutrition, criteria));
        }
    }

    function applyVisibility() {
        refreshScannedCards();
        saveCheckboxFlags();
    }

    // === CART ===
    // Cart items are marked as soon as the cart holds them, without a click: by the applied Criteria,
    // or the saved ones before any Apply on this page.
    const cartUrls = new WeakMap(); // cart item → the product it was marked for
    const failedCartUrls = new Set(); // not tried again until the next Apply, so a failing product can't loop
    let cartLoader = null;
    let cartCheck = null; // the check running now, as a promise
    let cartFailedInARow = 0;
    let cartPaused = false; // after "Очистити результати" or too many failures, until the next Apply

    function findCartItems() {
        return currentSite.findCartItems(document, key => productLinks.get(key));
    }

    // The site can reuse a marked item for another product, whose link may not be known
    function unmarkStaleCartItems() {
        const urls = new Map(findCartItems().map(({ card, url }) => [card, url]));
        for (const card of [...scannedCards.keys()]) {
            if (!cartCards.has(card) || !card.isConnected || urls.get(card) === cartUrls.get(card)) continue;
            unmarkCard(card);
            scannedCards.delete(card);
            cartUrls.delete(card);
        }
    }

    function pendingCartItems() {
        return findCartItems()
            .map(({ card, url }) => ({ card, url }))
            // An item cleared since it was marked has no Verdict on it
            .filter(({ card, url }) => (cartUrls.get(card) !== url || !card.dataset.silpoVerdict) && !failedCartUrls.has(url));
    }

    function checkCart() {
        cartCheck ??= checkCartItems().finally(() => { cartCheck = null; });
        return cartCheck;
    }

    async function checkCartItems() {
        if (cartPaused) return;
        // Items added while checking are picked up by the next pass; a few passes at most,
        // in case the site keeps re-rendering the cart
        for (let pass = 0; pass < 3; pass++) {
            unmarkStaleCartItems();
            const pending = pendingCartItems();
            if (pending.length === 0) return;
            cartLoader ??= createLoader();
            for (const { card, url } of pending) {
                card.classList.add('silpo-checking');
                const result = await fetchNutritionInfo(url, cartLoader);
                card.classList.remove('silpo-checking');
                // Items already in the cache are still marked
                if (result.status === 'blocked') continue;
                if (result.status !== 'ok') {
                    failedCartUrls.add(url);
                    if (++cartFailedInARow >= CONFIG.maxFailedInARow) {
                        cartPaused = true;
                        return;
                    }
                    continue;
                }
                cartFailedInARow = 0;
                // Cleared while loading, or the site re-rendered the item for another product
                if (cartPaused) return;
                if (!card.isConnected || findCartItems().every(item => item.card !== card || item.url !== url)) continue;
                cartCards.add(card);
                cartUrls.set(card, url);
                scannedCards.set(card, result.nutrition);
                markCard(card, result.nutrition, evaluate(result.nutrition, currentCriteria()));
            }
        }
    }

    // Apply on a page with no product cards but with cart items, such as foodboom's checkout
    async function reportCart(statusEl) {
        statusEl.textContent = '⏳ Перевіряю товари в кошику...';
        await Promise.race([checkCart(), new Promise(resolve => { activeLoader = { cancel: resolve }; })]);
        activeLoader = null;
        if (filterCancelled) {
            statusEl.textContent = '⛔ Зупинено.';
            return;
        }
        const items = findCartItems().map(({ card }) => card);
        const marked = items.filter(card => scannedCards.has(card));
        const { match, miss, noData } = countCards(marked);
        const unmarked = items.length - marked.length;
        const summary = `У кошику підходить: ${match}, не підходить: ${miss}` +
            (noData > 0 ? `, без даних: ${noData}` : '') + (unmarked > 0 ? `, не вдалося: ${unmarked}` : '');
        statusEl.textContent = storeLimits.blocked && unmarked > 0
            ? `🛑 Сайт тимчасово обмежив запити, перевірку зупинено. Спробуйте пізніше. ${summary}`
            : `✅ Готово! ${summary}`;
    }

    // On a store whose cart doesn't link to its products, remembers the links of the products the page
    // shows, for when they are in the cart
    function rememberProductLinks() {
        if (!currentSite.findProductKeys) return;
        productLinks.sync();
        const products = [];
        // Those in the cart count as seen too, so that browsing doesn't push them out. They come first,
        // so that a card with a newer link for the same product wins.
        currentSite.findCartItems(document, key => {
            const url = productLinks.get(key);
            if (url) products.push({ key, url });
            return url;
        });
        products.push(...currentSite.findProductKeys(document));
        const current = currentSite.pageProductKey(document);
        // Going from one product page to another, the address changes before the photo does, so a photo
        // whose link is known is not given another one here; only a card, which holds both, can do that
        if (current && [null, current.url].includes(productLinks.get(current.key))) products.push(current);
        productLinks.add(products);
    }

    // The cart is filled and re-rendered by the page script, so check it after the page changes,
    // and the hidden cells too. At most every 300 ms, but not put off by further changes: a Scan
    // changes the page all the time.
    function watchPage() {
        const update = () => {
            fixHiddenCells();
            rememberProductLinks();
            unmarkStaleCartItems(); // also when checkCart is busy or paused
            checkCart();
        };
        let timer = null;
        new MutationObserver(() => {
            timer ??= setTimeout(() => {
                timer = null;
                update();
            }, 300);
        }).observe(document.body, { childList: true, subtree: true });
        update();
    }

    // === UI PANEL ===
    function createFilterPanel() {
        // Load saved checkbox and panel state
        const hideWithoutNutrition = localStorage.getItem(CONFIG.hideWithoutNutritionKey) === 'true';
        const hideNonMatching = localStorage.getItem(CONFIG.hideNonMatchingKey) === 'true';
        const onlyProteinMoreThanFat = localStorage.getItem(CONFIG.onlyProteinMoreThanFatKey) === 'true';
        const isMinimized = localStorage.getItem(CONFIG.panelMinimizedKey) !== 'false'; // default minimized

        // Saved filter values or defaults from CONFIG; a saved null is a field left empty
        const saved = savedFilterValues();
        const { proteinOp, fatOp, carbsOp, caloriesOp } = saved;
        const proteinVal = saved.proteinVal ?? '';
        const fatVal = saved.fatVal ?? '';
        const carbsVal = saved.carbsVal ?? '';
        const caloriesVal = saved.caloriesVal ?? '';

        // Theme: load saved state
        const savedTheme = localStorage.getItem(CONFIG.themeKey); // 'light' or null (dark)
        const isLight = savedTheme === 'light';
        if (isLight) document.body.classList.add('silpo-theme-light');

        const panel = document.createElement('div');
        panel.id = 'silpo-filter-panel';
        if (isMinimized) {
            panel.classList.add('minimized');
        }

        // Helper to create an operator select element
        function createOperatorSelect(id, currentOp) {
            const select = document.createElement('select');
            select.id = id;
            ['<', '<=', '=', '>=', '>'].forEach(op => {
                const option = document.createElement('option');
                option.value = op;
                option.textContent = op;
                if (op === currentOp) option.selected = true;
                select.appendChild(option);
            });
            return select;
        }

        // Helper to create a filter row (select + number input)
        function createFilterRow(labelText, selectId, selectVal, inputId, inputVal, step) {
            const label = document.createElement('label');
            label.textContent = labelText;

            const row = document.createElement('div');
            row.className = 'filter-row';
            row.appendChild(createOperatorSelect(selectId, selectVal));

            const input = document.createElement('input');
            input.type = 'number';
            input.id = inputId;
            input.value = inputVal;
            input.min = '0';
            input.step = step;
            row.appendChild(input);

            return { label, row };
        }

        // Helper to create a checkbox wrapper
        function createCheckbox(id, labelText, checked) {
            const wrapper = document.createElement('div');
            wrapper.className = 'checkbox-wrapper';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.id = id;
            cb.checked = checked;
            const lbl = document.createElement('label');
            lbl.htmlFor = id;
            lbl.textContent = labelText;
            wrapper.appendChild(cb);
            wrapper.appendChild(lbl);
            return wrapper;
        }

        // Helper to create a button
        function createButton(id, text, style) {
            const btn = document.createElement('button');
            btn.id = id;
            btn.textContent = text;
            if (style) Object.assign(btn.style, style);
            return btn;
        }

        // Build header
        const h3 = document.createElement('h3');
        const titleSpan = document.createElement('span');
        titleSpan.textContent = '🔍 Фільтр БЖВК';
        const themeBtnEl = document.createElement('button');
        themeBtnEl.id = 'silpo-theme-btn';
        themeBtnEl.type = 'button';
        themeBtnEl.textContent = isLight ? '🌙' : '☀️';
        const toggleBtnEl = document.createElement('button');
        toggleBtnEl.id = 'silpo-toggle-btn';
        toggleBtnEl.type = 'button';
        toggleBtnEl.textContent = isMinimized ? '▼' : '▲';
        h3.appendChild(titleSpan);
        h3.appendChild(themeBtnEl);
        h3.appendChild(toggleBtnEl);

        // Build filter content
        const filterContent = document.createElement('div');
        filterContent.className = 'filter-content';

        const proteinRow = createFilterRow('Білки (г):', 'silpo-protein-op', proteinOp, 'silpo-protein-val', proteinVal, '0.1');
        const fatRow = createFilterRow('Жири (г):', 'silpo-fat-op', fatOp, 'silpo-fat-val', fatVal, '0.1');
        const carbsRow = createFilterRow('Вуглеводи (г):', 'silpo-carbs-op', carbsOp, 'silpo-carbs-val', carbsVal, '0.1');
        const caloriesRow = createFilterRow('Калорії (ккал):', 'silpo-calories-op', caloriesOp, 'silpo-calories-val', caloriesVal, '1');

        [proteinRow, fatRow, carbsRow, caloriesRow].forEach(({ label, row }) => {
            filterContent.appendChild(label);
            filterContent.appendChild(row);
        });

        filterContent.appendChild(createCheckbox('silpo-hide-without-nutrition', 'Ховати товари без БЖВ', hideWithoutNutrition));
        filterContent.appendChild(createCheckbox('silpo-hide-non-matching', 'Ховати товари що не підходять', hideNonMatching));
        filterContent.appendChild(createCheckbox('silpo-only-protein-more-than-fat', 'Ховати не 💪 продукти (білків > жирів)', onlyProteinMoreThanFat));
        filterContent.appendChild(createButton('silpo-filter-btn', 'Застосувати фільтр'));
        filterContent.appendChild(createButton('silpo-stop-btn', 'Зупинити пошук', { background: '#e67e22', marginTop: '5px', display: 'none' }));
        filterContent.appendChild(createButton('silpo-reset-btn', 'Очистити результати', { background: '#666', marginTop: '5px' }));
        filterContent.appendChild(createButton('silpo-clear-cache-btn', 'Очистити кеш БЖВ', { background: '#dc3545', marginTop: '5px', fontSize: '12px', padding: '6px' }));

        const statusDiv = document.createElement('div');
        statusDiv.id = 'silpo-filter-status';
        filterContent.appendChild(statusDiv);

        panel.appendChild(h3);
        panel.appendChild(filterContent);

        document.body.appendChild(panel);

        const toggleBtn = document.getElementById('silpo-toggle-btn');
        const themeBtn = document.getElementById('silpo-theme-btn');
        const filterBtn = document.getElementById('silpo-filter-btn');
        const stopBtn = document.getElementById('silpo-stop-btn');
        const resetBtn = document.getElementById('silpo-reset-btn');
        const clearCacheBtn = document.getElementById('silpo-clear-cache-btn');
        const statusEl = document.getElementById('silpo-filter-status');
        const hideCheckbox = document.getElementById('silpo-hide-without-nutrition');
        const hideNonMatchingCheckbox = document.getElementById('silpo-hide-non-matching');
        const onlyProteinMoreThanFatCheckbox = document.getElementById('silpo-only-protein-more-than-fat');

        // Dynamic visibility on checkbox change
        hideCheckbox.addEventListener('change', applyVisibility);
        hideNonMatchingCheckbox.addEventListener('change', applyVisibility);
        onlyProteinMoreThanFatCheckbox.addEventListener('change', applyVisibility);

        // Toggle minimize/expand handler
        toggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            panel.classList.toggle('minimized');
            const isNowMinimized = panel.classList.contains('minimized');
            toggleBtn.textContent = isNowMinimized ? '▼' : '▲';
            localStorage.setItem(CONFIG.panelMinimizedKey, isNowMinimized);
        });

        // Clicking the header also toggles state
        panel.querySelector('h3').addEventListener('click', () => {
            toggleBtn.click();
        });

        // Theme toggle
        themeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const nowLight = !document.body.classList.contains('silpo-theme-light');
            document.body.classList.toggle('silpo-theme-light', nowLight);
            themeBtn.textContent = nowLight ? '🌙' : '☀️';
            localStorage.setItem(CONFIG.themeKey, nowLight ? 'light' : 'dark');
        });

        // An empty or invalid field is null: no limit
        function readNumber(id) {
            const value = parseFloat(document.getElementById(id).value);
            return Number.isFinite(value) ? value : null;
        }

        filterBtn.addEventListener('click', async () => {
            const proteinOp = document.getElementById('silpo-protein-op').value;
            const proteinVal = readNumber('silpo-protein-val');
            const fatOp = document.getElementById('silpo-fat-op').value;
            const fatVal = readNumber('silpo-fat-val');
            const carbsOp = document.getElementById('silpo-carbs-op').value;
            const carbsVal = readNumber('silpo-carbs-val');
            const caloriesOp = document.getElementById('silpo-calories-op').value;
            const caloriesVal = readNumber('silpo-calories-val');

            // Save all filter values
            const filterValues = {
                proteinOp,
                proteinVal,
                fatOp,
                fatVal,
                carbsOp,
                carbsVal,
                caloriesOp,
                caloriesVal
            };
            appliedCriteria = filterValues;
            // Cards from an earlier Scan follow the new Criteria straight away, not only once reached
            refreshScannedCards();
            // The user asks again, so the store may be tried again after a bot check or failures
            storeLimits.allow();
            filterCancelled = false;
            cartPaused = false;
            cartFailedInARow = 0;
            failedCartUrls.clear();
            checkCart();
            try {
                localStorage.setItem(CONFIG.filterValuesKey, JSON.stringify(filterValues));
            } catch (e) {
                console.error('Failed to save filter values:', e);
            }
            saveCheckboxFlags();

            filterBtn.disabled = true;
            resetBtn.style.display = 'none';
            stopBtn.style.display = '';

            try {
                await filterProducts(statusEl);
            } catch (e) {
                console.error('Scan failed:', e);
                statusEl.textContent = '⚠️ Перевірку перервано через помилку. Оновіть сторінку і спробуйте ще раз.';
            } finally {
                // Even if a store page change makes the Scan throw, the panel must not stay stuck
                document.querySelectorAll('.silpo-checking').forEach(card => card.classList.remove('silpo-checking'));
                filterBtn.disabled = false;
                resetBtn.style.display = '';
                stopBtn.style.display = 'none';
            }
        });

        stopBtn.addEventListener('click', () => {
            filterCancelled = true;
            activeLoader?.cancel();
        });

        resetBtn.addEventListener('click', () => {
            scannedCards.forEach((nutrition, card) => unmarkCard(card));
            scannedCards.clear();
            // Also cards dropped from the map, e.g. ones the site detached and attached again
            document.querySelectorAll('[data-silpo-verdict]').forEach(unmarkCard);
            document.querySelectorAll('[data-silpo-hidden]').forEach(cell => delete cell.dataset.silpoHidden);
            // Cart items too, and they stay unmarked until the next Apply
            cartPaused = true;
            statusEl.textContent = '♻️ Результати очищено';
        });

        clearCacheBtn.addEventListener('click', () => {
            if (confirm('Очистити весь кеш харчової цінності? Наступна перевірка товарів буде повільною.')) {
                localStorage.removeItem(CONFIG.cacheKey);
                cache.data = {};
                statusEl.textContent = '🗑️ Кеш очищено';
            }
        });
    }


    // === INITIALIZATION ===
    if (currentSite) {
        setTimeout(() => {
            createFilterPanel();
            watchPage();
        }, 1000);
    } else {
        console.log('БЖВК Filter: Unsupported site');
    }
})();
