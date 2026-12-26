const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension, loadFixture, waitFor } = require('./helpers.js');

// Default Criteria (no saved values): protein >= 10, fat <= 10, carbs <= 20, calories <= 200.
const PRODUCTS = {
    lean: { protein: 20, fat: 5, carbs: 5, calories: 150 },    // match, protein > fat
    fatty: { protein: 2, fat: 15, carbs: 3, calories: 159 },   // miss
    even: { protein: 10, fat: 10, carbs: 1, calories: 150 },   // match, protein = fat
    noKcal: { protein: 20, fat: 5, carbs: 5, calories: null }, // miss: unknown calories fail "<= 200"
    unknown: null,                                             // no Nutrition on the page
    unknown2: null,
    unknown3: null,
};

function silpoProductPage(nutrition) {
    if (!nutrition) return '<html><body><h1>Капсули для прання</h1></body></html>';
    const { protein, fat, carbs, calories } = nutrition;
    const caloriesRow = calories === null ? '' : `<div>Енергетична цінність (кКал/кДЖ)${calories}/${Math.round(calories * 4.184)}</div>`;
    return `<html><body><div><h3>Харчова цінність на 100 г</h3>
        ${caloriesRow}
        <div>Білки (г)${protein}</div><div>Жири (г)${fat}</div><div>Вуглеводи (г)${carbs}</div>
    </div></body></html>`;
}

// wrapped: each card sits in wrappers inside its grid cell, as on silpo.ua
function silpoListingPage(names, { wrapped = false } = {}) {
    const cards = names.map(name => {
        const card = `<article class="product-card" data-name="${name}"><a href="/product/${name}">${name}</a></article>`;
        return wrapped ? `<li class="cell" data-cell="${name}"><div><div>${card}</div></div></li>` : card;
    });
    return `<html><body>${wrapped ? `<ul class="grid">${cards.join('')}</ul>` : cards.join('')}</body></html>`;
}

// onFetch(name, init) runs as each product page is requested; if it returns a Response,
// the store answers with that instead of the product page
async function openListing(names, { onFetch = () => {}, storage, wrapped } = {}) {
    const window = loadExtension({
        url: 'https://silpo.ua/category/test-1',
        html: silpoListingPage(names, { wrapped }),
        storage,
        fetch: async (url, init) => {
            const name = url.split('/product/')[1];
            const answer = await onFetch(name, init);
            if (answer instanceof Response) return answer;
            return new Response(silpoProductPage(PRODUCTS[name]));
        },
    });
    await waitFor(() => window.document.getElementById('silpo-filter-btn'));
    const $ = (id) => window.document.getElementById(id);

    return {
        window,
        async scan() {
            $('silpo-filter-btn').click();
            await waitFor(() => $('silpo-filter-status').textContent.startsWith('✅'), { timeout: 5000 });
        },
        status() {
            return $('silpo-filter-status').textContent;
        },
        setInput(id, value) {
            $(id).value = String(value);
        },
        setCheckbox(id, checked) {
            $(id).checked = checked;
            $(id).dispatchEvent(new window.Event('change'));
        },
        card(name) {
            const card = window.document.querySelector(`[data-name="${name}"]`);
            const colour = card.dataset.silpoVerdict || null;
            const badge = card.querySelector('.silpo-nutrition-info');
            const badgeColour = badge && ['green', 'red', 'yellow'].find(c => badge.classList.contains(`silpo-badge-${c}`));
            return { hidden: !!card.closest('[data-silpo-hidden]'), colour, badgeColour };
        },
    };
}

test('toggling a checkbox uses the applied Criteria, not unapplied input values', async () => {
    const page = await openListing(['lean', 'fatty', 'even']);
    await page.scan();

    page.setInput('silpo-protein-val', 50); // edited, never applied
    page.setCheckbox('silpo-hide-non-matching', true);

    assert.deepEqual(page.card('lean'), { hidden: false, colour: 'green', badgeColour: 'green' });
    assert.deepEqual(page.card('even'), { hidden: false, colour: 'green', badgeColour: 'green' });
    assert.deepEqual(page.card('fatty'), { hidden: true, colour: 'red', badgeColour: 'red' });
    page.window.close();
});

test('toggling "only protein > fat" re-colours cards it turns into misses', async () => {
    const page = await openListing(['lean', 'fatty', 'even']);
    await page.scan();

    page.setCheckbox('silpo-only-protein-more-than-fat', true);
    assert.deepEqual(page.card('even'), { hidden: true, colour: 'red', badgeColour: 'red' });
    assert.deepEqual(page.card('lean'), { hidden: false, colour: 'green', badgeColour: 'green' });

    page.setCheckbox('silpo-only-protein-more-than-fat', false);
    assert.deepEqual(page.card('even'), { hidden: false, colour: 'green', badgeColour: 'green' });
    page.window.close();
});

test('a card hidden for having no data comes back when that checkbox is cleared', async () => {
    const page = await openListing(['lean', 'unknown']);
    page.setCheckbox('silpo-hide-without-nutrition', true);
    await page.scan();
    assert.equal(page.card('unknown').hidden, true);

    page.setCheckbox('silpo-hide-without-nutrition', false);
    assert.deepEqual(page.card('unknown'), { hidden: false, colour: 'yellow', badgeColour: 'yellow' });
    page.window.close();
});

test('a Scan colours, hides and counts by the applied Criteria', async () => {
    const page = await openListing(['lean', 'fatty', 'even', 'unknown']);
    page.setCheckbox('silpo-hide-non-matching', true);
    await page.scan();

    assert.deepEqual(page.card('lean'), { hidden: false, colour: 'green', badgeColour: 'green' });
    assert.deepEqual(page.card('even'), { hidden: false, colour: 'green', badgeColour: 'green' });
    assert.deepEqual(page.card('fatty'), { hidden: true, colour: 'red', badgeColour: 'red' });
    assert.deepEqual(page.card('unknown'), { hidden: false, colour: 'yellow', badgeColour: 'yellow' });
    // the product without data is shown, so it counts as shown
    assert.equal(page.status(), '✅ Готово! Показано: 3, приховано: 1');
    page.window.close();
});

test('an empty number field sets no limit, in the Scan and when toggling checkboxes', async () => {
    const page = await openListing(['lean', 'fatty']);
    page.setInput('silpo-fat-val', '');
    await page.scan();
    assert.deepEqual(page.card('fatty'), { hidden: false, colour: 'red', badgeColour: 'red' }); // still fails protein
    assert.deepEqual(page.card('lean'), { hidden: false, colour: 'green', badgeColour: 'green' });

    page.setCheckbox('silpo-hide-non-matching', true);
    assert.deepEqual(page.card('lean'), { hidden: false, colour: 'green', badgeColour: 'green' });
    assert.equal(JSON.parse(page.window.localStorage.getItem('calories_extention_filter_values')).fatVal, null);
    page.window.close();
});

test('"Очистити результати" removes every badge, colour and hiding', async () => {
    const page = await openListing(['lean', 'fatty', 'unknown']);
    page.setCheckbox('silpo-hide-non-matching', true);
    await page.scan();
    page.window.document.getElementById('silpo-reset-btn').click();
    for (const name of ['lean', 'fatty', 'unknown']) {
        assert.deepEqual(page.card(name), { hidden: false, colour: null, badgeColour: null }, name);
    }
    page.window.close();
});

test('a card the site re-renders during the Scan gets the Nutrition of its new product', async () => {
    const window = loadExtension({
        url: 'https://silpo.ua/category/test-1',
        html: silpoListingPage(['lean', 'fatty']),
        fetch: async (url) => {
            const name = url.split('/product/')[1];
            // While the first product loads, the site reuses the second card for another product
            if (name === 'lean') window.document.querySelector('[data-name="fatty"] a').href = '/product/even';
            return new Response(silpoProductPage(PRODUCTS[name]));
        },
    });
    const $ = (id) => window.document.getElementById(id);
    await waitFor(() => $('silpo-filter-btn'));
    $('silpo-filter-btn').click();
    await waitFor(() => $('silpo-filter-status').textContent.startsWith('✅'), { timeout: 5000 });

    const badge = window.document.querySelector('[data-name="fatty"] .silpo-nutrition-info').textContent;
    assert.match(badge, /Б: 10г/); // "even", not "fatty" (Б: 2г)
    window.close();
});

test('without hiding, the status counts matches, misses and products without data', async () => {
    const page = await openListing(['lean', 'fatty', 'unknown']);
    await page.scan();
    assert.equal(page.status(), '✅ Готово! Підходить: 1, не підходить: 1, без даних: 1');
    page.window.close();
});

test('the status counts each card as it ends up after a checkbox toggled mid-Scan', async () => {
    const page = await openListing(['even', 'lean'], {
        onFetch(name) {
            if (name === 'lean') page.setCheckbox('silpo-only-protein-more-than-fat', false);
        },
    });
    page.setCheckbox('silpo-only-protein-more-than-fat', true);
    await page.scan();
    assert.deepEqual(page.card('even'), { hidden: false, colour: 'green', badgeColour: 'green' });
    assert.equal(page.status(), '✅ Готово! Підходить: 2, не підходить: 0');
    page.window.close();
});

test('a new Apply re-colours cards from the earlier Scan before reaching them', async () => {
    let hang = false;
    const page = await openListing(['unknown', 'fatty'], {
        onFetch: () => hang && new Promise(() => {}),
    });
    await page.scan();
    assert.equal(page.card('fatty').colour, 'red');

    // Empty the cache so the second Scan fetches "unknown" first and hangs there
    page.window.confirm = () => true;
    page.window.document.getElementById('silpo-clear-cache-btn').click();
    hang = true;
    page.setInput('silpo-protein-val', 1);
    page.setInput('silpo-fat-val', 20);
    page.window.document.getElementById('silpo-filter-btn').click();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.match(page.status(), /Перевірка 1\/2/);
    assert.equal(page.card('fatty').colour, 'green');
    page.window.close();
});

const CACHE_KEY = 'calories_extention_nutrition_cache_v9';

test('products read from the cache are not delayed', async () => {
    const names = ['lean', 'fatty', 'even', 'lean', 'fatty', 'even'];
    const cache = { timestamp: Date.now() };
    const storage = {
        [CACHE_KEY]: JSON.stringify(Object.fromEntries(['lean', 'fatty', 'even'].map(name =>
            [`https://silpo.ua/product/${name}`, { ...PRODUCTS[name], ...cache }]))),
    };
    let fetches = 0;
    const page = await openListing(names, { onFetch: () => { fetches++; }, storage });
    const start = Date.now();
    await page.scan();
    assert.equal(fetches, 0);
    assert.ok(Date.now() - start < 300, `took ${Date.now() - start}ms`);
    page.window.close();
});

test('requests are spaced out, even for products without data', async () => {
    const times = [];
    const page = await openListing(['unknown', 'unknown2', 'unknown3'], { onFetch: () => { times.push(Date.now()); } });
    await page.scan();
    assert.equal(times.length, 3);
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 90, `gap ${times[i] - times[i - 1]}ms`);
    page.window.close();
});

test('caches from every earlier version are dropped; other settings are kept', async () => {
    const old = ['calories_extention_nutrition_cache', 'calories_extention_nutrition_cache_v1',
        'calories_extention_nutrition_cache_v7', 'calories_extention_nutrition_cache_v8',
        'silpo_nutrition_cache_v2', 'silpo_nutrition_cache_v3'];
    const page = await openListing(['lean'], {
        storage: { ...Object.fromEntries(old.map(key => [key, '{}'])), calories_extention_theme: 'light' },
    });
    for (const key of old) assert.equal(page.window.localStorage.getItem(key), null, key);
    assert.equal(page.window.localStorage.getItem('calories_extention_theme'), 'light');
    page.window.close();
});

test('a page without nutrition is cached, so the next Scan does not fetch it again', async () => {
    let fetches = 0;
    const page = await openListing(['unknown', 'lean'], { onFetch: () => { fetches++; } });
    await page.scan();
    assert.equal(fetches, 2);
    await page.scan();
    assert.equal(fetches, 2);
    assert.equal(page.card('unknown').colour, 'yellow');
    page.window.close();
});

test('a product that fails to load is left unmarked and counted, not shown as "no data"', async () => {
    const page = await openListing(['lean', 'fatty'], {
        onFetch: (name) => name === 'fatty' ? new Response('', { status: 404 }) : undefined,
    });
    await page.scan();
    assert.deepEqual(page.card('fatty'), { hidden: false, colour: null, badgeColour: null });
    assert.equal(page.status(), '✅ Готово! Підходить: 1, не підходить: 0, не вдалося: 1');
    page.window.close();
});

test('a bot check from the store stops the Scan', async () => {
    const requested = [];
    const page = await openListing(['lean', 'fatty', 'even'], {
        onFetch: (name) => {
            requested.push(name);
            if (name === 'fatty') return new Response('', { status: 403 });
        },
    });
    page.window.document.getElementById('silpo-filter-btn').click();
    await waitFor(() => page.status().startsWith('🛑'), { timeout: 5000 });
    assert.deepEqual(requested, ['lean', 'fatty']);
    assert.equal(page.card('even').colour, null);
    page.window.close();
});

test('the Scan stops after five products in a row fail to load', async () => {
    const names = ['unknown', 'unknown2', 'unknown3', 'lean', 'fatty', 'even'];
    let fetches = 0;
    const page = await openListing(names, { onFetch: () => { fetches++; return new Response('', { status: 404 }); } });
    page.window.document.getElementById('silpo-filter-btn').click();
    await waitFor(() => page.status().startsWith('📡'), { timeout: 5000 });
    assert.equal(fetches, 5);
    page.window.close();
});

test('"Зупинити пошук" stops a request that is still loading', async () => {
    const page = await openListing(['lean', 'fatty'], {
        onFetch: (name, init) => new Promise((resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    page.window.document.getElementById('silpo-filter-btn').click();
    await waitFor(() => page.status().startsWith('⏳'));
    page.window.document.getElementById('silpo-stop-btn').click();
    await waitFor(() => page.status().startsWith('⛔'), { timeout: 1000 });
    assert.equal(page.status(), '⛔ Зупинено. Перевірено: 0, підходить: 0, приховано: 0');
    page.window.close();
});

test('foodboom product pages are loaded in a frame, not with fetch()', async () => {
    const window = loadExtension({
        url: 'https://foodboom.ua/napoi/',
        html: `<div class="card card--float"><a class="card-title" href="/monster/">Monster</a></div>
            <div class="card card--float"><a class="card-title" href="/sik/">Сік</a></div>`,
        fetch: () => { throw new Error('fetch() was used'); },
    });
    const framed = [];
    window.BZVK.frameFetch.createFrameFetch = ({ isReady }) => {
        assert.equal(isReady, window.BZVK.sites.foodboom.nutritionRendered);
        return async (url) => {
            framed.push(url);
            const html = url.endsWith('/monster/') ? loadFixture('foodboom/product-monster-rendered.html.gz') : '<html><body></body></html>';
            return { status: 200, ok: true, headers: { get: () => null }, text: async () => html };
        };
    };
    const $ = (id) => window.document.getElementById(id);
    await waitFor(() => $('silpo-filter-btn'));
    $('silpo-filter-btn').click();
    await waitFor(() => $('silpo-filter-status').textContent.startsWith('✅'), { timeout: 5000 });
    assert.deepEqual(framed, ['https://foodboom.ua/monster/', 'https://foodboom.ua/sik/']);
    assert.equal($('silpo-filter-status').textContent, '✅ Готово! Підходить: 0, не підходить: 1, без даних: 1');
    window.close();
});

test('"Очистити результати" is hidden while a Scan runs and comes back after it', async () => {
    let release;
    const page = await openListing(['lean'], { onFetch: () => new Promise(resolve => { release = resolve; }) });
    const resetBtn = page.window.document.getElementById('silpo-reset-btn');
    page.window.document.getElementById('silpo-filter-btn').click();
    await waitFor(() => release);
    assert.equal(resetBtn.style.display, 'none');
    release();
    await waitFor(() => page.status().startsWith('✅'));
    assert.equal(resetBtn.style.display, '');
    page.window.close();
});

test('unknown calories show as "— ккал" and fail a calories limit', async () => {
    const page = await openListing(['noKcal']);
    await page.scan();
    assert.equal(page.card('noKcal').colour, 'red');
    const badge = page.window.document.querySelector('[data-name="noKcal"] .silpo-nutrition-info');
    assert.match(badge.textContent, /— ккал/);
    page.window.close();
});

test('a card from an earlier Scan that fails to load this time is unmarked', async () => {
    let fail = false;
    const page = await openListing(['lean'], { onFetch: () => fail ? new Response('', { status: 404 }) : undefined });
    await page.scan();
    assert.equal(page.card('lean').colour, 'green');

    page.window.confirm = () => true;
    page.window.document.getElementById('silpo-clear-cache-btn').click();
    fail = true;
    await page.scan();
    assert.deepEqual(page.card('lean'), { hidden: false, colour: null, badgeColour: null });
    page.window.close();
});

test('if the Scan throws, the panel buttons come back', async () => {
    const page = await openListing(['lean']);
    page.window.BZVK.sites.silpo.parseNutrition = () => { throw new Error('the store changed its page'); };
    const $ = (id) => page.window.document.getElementById(id);
    page.window.console.error = () => {};
    $('silpo-filter-btn').click();
    await waitFor(() => !$('silpo-filter-btn').disabled);
    assert.match(page.status(), /^⚠️ Перевірку перервано/);
    assert.equal($('silpo-stop-btn').style.display, 'none');
    assert.equal($('silpo-reset-btn').style.display, '');
    assert.equal(page.window.document.querySelector('.silpo-checking'), null);
    page.window.close();
});

test('"Очистити результати" also clears marks on cards the Scan no longer tracks', async () => {
    const page = await openListing(['lean']);
    const card = page.window.document.querySelector('[data-name="lean"]');
    card.dataset.silpoVerdict = 'red';
    card.dataset.silpoHidden = '';
    card.appendChild(Object.assign(page.window.document.createElement('div'), { className: 'silpo-nutrition-info' }));
    page.window.document.getElementById('silpo-reset-btn').click();
    assert.deepEqual(page.card('lean'), { hidden: false, colour: null, badgeColour: null });
    page.window.close();
});

test('a hidden card hides its whole grid cell, so it leaves no gap', async () => {
    const page = await openListing(['lean', 'fatty'], { wrapped: true });
    page.setCheckbox('silpo-hide-non-matching', true);
    await page.scan();
    const cell = name => page.window.document.querySelector(`[data-cell="${name}"]`);
    assert.equal(cell('fatty').hasAttribute('data-silpo-hidden'), true);
    assert.equal(cell('lean').hasAttribute('data-silpo-hidden'), false);
    assert.equal(page.window.document.querySelector('.grid').hasAttribute('data-silpo-hidden'), false);

    page.setCheckbox('silpo-hide-non-matching', false);
    assert.equal(cell('fatty').hasAttribute('data-silpo-hidden'), false);
    page.window.close();
});

test('a card keeps its colour when the site rewrites its class attribute', async () => {
    const page = await openListing(['fatty']);
    await page.scan();
    // silpo's page script resets a card's classes after the page opens
    page.window.document.querySelector('[data-name="fatty"]').className = 'product-card';
    assert.deepEqual(page.card('fatty'), { hidden: false, colour: 'red', badgeColour: 'red' });
    page.window.close();
});

// foodboom product pages, as the frame sees them once the page script has added the characteristics
function foodboomProductPage(nutrition) {
    if (!nutrition) return '<html><body><div class="product-characteristics__item"></div></body></html>';
    const row = (label, value) => `<div class="row"><span class="description">${label}</span><span class="value">${value}</span></div>`;
    return `<html><body><div class="product-characteristics__item">
        ${row('Білки, г', nutrition.protein)}${row('Жири, г', nutrition.fat)}${row('Вуглеводи, г', nutrition.carbs)}
        ${row('Енергетична цінність, ккал', nutrition.calories)}
    </div></body></html>`;
}

function foodboomCartItem(name) {
    return `<li><div class="cart-product" data-name="${name}"><a class="cart-product__title" href="/${name}/">${name}</a></div></li>`;
}

// A foodboom page whose cart side panel holds `names`; product pages load through a stub frame
async function openFoodboomCart(names, { storage } = {}) {
    const window = loadExtension({
        url: 'https://foodboom.ua/',
        html: `<html><body><div class="side-panel cart-modal"><ul class="cart-modal__list">${names.map(foodboomCartItem).join('')}</ul></div></body></html>`,
        storage,
        fetch: () => { throw new Error('fetch() was used'); },
    });
    const loaded = [];
    window.BZVK.frameFetch.createFrameFetch = () => async (url) => {
        const name = url.split('/').at(-2);
        loaded.push(name);
        return { status: 200, ok: true, headers: { get: () => null }, text: async () => foodboomProductPage(PRODUCTS[name]) };
    };
    await waitFor(() => window.document.getElementById('silpo-filter-btn'));
    const item = (name) => {
        const card = window.document.querySelector(`[data-name="${name}"]`);
        return { hidden: !!card.closest('[data-silpo-hidden]'), colour: card.dataset.silpoVerdict || null };
    };
    return { window, loaded, item };
}

test('cart items are marked without a click, by the saved Criteria, and never hidden', async () => {
    const page = await openFoodboomCart(['lean', 'even', 'unknown'], {
        storage: {
            calories_extention_filter_values: JSON.stringify({ proteinOp: '>=', proteinVal: 15 }),
            calories_extention_hide_non_matching: 'true',
            calories_extention_hide_without_nutrition: 'true',
        },
    });
    await waitFor(() => page.window.document.querySelectorAll('[data-silpo-verdict]').length === 3);
    assert.deepEqual(page.item('lean'), { hidden: false, colour: 'green' });
    assert.deepEqual(page.item('even'), { hidden: false, colour: 'red' }); // protein 10 < the saved 15
    assert.deepEqual(page.item('unknown'), { hidden: false, colour: 'yellow' });
    page.window.close();
});

test('a product added to the cart later is marked too, and marked items are not loaded again', async () => {
    const page = await openFoodboomCart(['lean']);
    await waitFor(() => page.item('lean').colour);
    page.window.document.querySelector('.cart-modal__list').insertAdjacentHTML('beforeend', foodboomCartItem('fatty'));
    await waitFor(() => page.item('fatty').colour);
    assert.deepEqual(page.item('fatty'), { hidden: false, colour: 'red' });
    assert.deepEqual(page.loaded, ['lean', 'fatty']);
    page.window.close();
});

test('"Очистити результати" clears cart items until the next Apply', async () => {
    const page = await openFoodboomCart(['lean']);
    const $ = (id) => page.window.document.getElementById(id);
    await waitFor(() => page.item('lean').colour);

    $('silpo-reset-btn').click();
    await new Promise(resolve => setTimeout(resolve, 500)); // past the cart watcher's delay
    assert.deepEqual(page.item('lean'), { hidden: false, colour: null });

    $('silpo-filter-btn').click();
    await waitFor(() => page.item('lean').colour);
    assert.deepEqual(page.item('lean'), { hidden: false, colour: 'green' });
    page.window.close();
});

// === silpo's cart: its lines have a photo and a name, but no product link ===

const PHOTO_IDS = { lean: '11111111-1111-4111-8111-111111111111', fatty: '22222222-2222-4222-8222-222222222222' };
const silpoPhoto = (photo, name) => `<img src="https://images.silpo.ua/v2/products/56x56/origin/${PHOTO_IDS[photo]}.png" alt="${name}">`;
const silpoCard = (name) => `<article class="product-card"><img src="https://content.silpo.ua/label.svg" alt="promo"><a href="/product/${name}">${silpoPhoto(name, name)}</a></article>`;
const silpoCartLine = (name, photo = name) => `<sf-shop-silpo-cart-product-card data-line="${name}"><div class="product-card"><picture role="link">${silpoPhoto(photo, name)}</picture></div></sf-shop-silpo-cart-product-card>`;
const storedLinks = (...names) => ({
    calories_extention_product_links: JSON.stringify(Object.fromEntries(
        names.map(name => [`${PHOTO_IDS[name]} ${name}`, `https://silpo.ua/product/${name}`]))),
});
const pastWatcherDelay = () => new Promise(resolve => setTimeout(resolve, 500));

async function openSilpo(html, { storage, url = 'https://silpo.ua/', onFetch = () => {} } = {}) {
    const loaded = [];
    const window = loadExtension({
        url, storage,
        html: `<html><body><main>${html}</main><div class="basket-modal"></div></body></html>`,
        fetch: async (productUrl) => {
            const name = productUrl.split('/product/')[1];
            loaded.push(name);
            const answer = await onFetch(name);
            if (answer instanceof Response) return answer;
            return new Response(silpoProductPage(PRODUCTS[name]));
        },
    });
    await waitFor(() => window.document.getElementById('silpo-filter-btn'));
    return {
        window, loaded,
        main: window.document.querySelector('main'),
        cart: window.document.querySelector('.basket-modal'),
        line: (name) => window.document.querySelector(`[data-line="${name}"]`),
        links: () => Object.values(JSON.parse(window.localStorage.getItem('calories_extention_product_links') || '{}')),
    };
}

test('a silpo cart line is marked by the link of its card on the page', async () => {
    const page = await openSilpo(silpoCard('lean') + silpoCard('fatty'));
    page.cart.innerHTML = silpoCartLine('lean') + silpoCartLine('fatty');
    await waitFor(() => page.line('lean').dataset.silpoVerdict && page.line('fatty').dataset.silpoVerdict);
    assert.equal(page.line('lean').dataset.silpoVerdict, 'green');
    assert.equal(page.line('fatty').dataset.silpoVerdict, 'red');
    page.window.close();
});

test('a silpo cart line is marked by a link remembered from an earlier page; unknown ones are left alone', async () => {
    const page = await openSilpo('', { storage: storedLinks('lean') });
    // The last line has a known photo, but another name: a shared photo must not pick the wrong product
    page.cart.innerHTML = silpoCartLine('lean') + silpoCartLine('fatty') + silpoCartLine('other', 'lean');
    await waitFor(() => page.line('lean').dataset.silpoVerdict);
    await pastWatcherDelay();
    assert.equal(page.line('fatty').dataset.silpoVerdict, undefined);
    assert.equal(page.line('other').dataset.silpoVerdict, undefined);
    assert.deepEqual(page.loaded, ['lean']);
    page.window.close();
});

test('a marked silpo cart line reused for an unknown product loses its badge', async () => {
    const page = await openSilpo('', { storage: storedLinks('lean') });
    page.cart.innerHTML = silpoCartLine('lean');
    await waitFor(() => page.line('lean').dataset.silpoVerdict);
    page.line('lean').querySelector('picture').innerHTML = silpoPhoto('fatty', 'fatty');
    await waitFor(() => !page.line('lean').dataset.silpoVerdict);
    assert.equal(page.line('lean').querySelector('.silpo-nutrition-info'), null);
    page.window.close();
});

test('silpo product links are still remembered after "Очистити результати"', async () => {
    const page = await openSilpo('');
    page.window.document.getElementById('silpo-reset-btn').click();
    page.main.innerHTML = silpoCard('lean');
    await waitFor(() => page.links().length === 1);
    assert.deepEqual(page.links(), ['https://silpo.ua/product/lean']);
    page.window.close();
});

test('a silpo product page gives its link, but not while it still shows the previous product', async () => {
    const page = await openSilpo(silpoPhoto('lean', 'lean - 1'), { url: 'https://silpo.ua/product/lean' });
    assert.deepEqual(page.links(), ['https://silpo.ua/product/lean']);

    page.window.history.pushState(null, '', '/product/fatty');
    page.main.append('…'); // the page changes, but the photo is still lean's
    await pastWatcherDelay();
    assert.deepEqual(page.links(), ['https://silpo.ua/product/lean']);

    page.main.innerHTML = silpoPhoto('fatty', 'fatty - 1');
    await waitFor(() => page.links().length === 2);
    assert.deepEqual(page.links(), ['https://silpo.ua/product/lean', 'https://silpo.ua/product/fatty']);
    page.window.close();
});

test('the product links dropped at the limit are the ones not seen for longest', async () => {
    const old = Object.fromEntries(Array.from({ length: 1998 }, (_, i) => [`photo-${i} old`, `https://silpo.ua/product/old-${i}`]));
    const known = (name) => [`${PHOTO_IDS[name]} ${name}`, `https://silpo.ua/product/${name}`];
    const newId = '33333333-3333-4333-8333-333333333333';
    const page = await openSilpo(
        silpoCard('lean') + silpoCard('fatty').replaceAll(PHOTO_IDS.fatty, newId).replaceAll('fatty', 'even'),
        { storage: { calories_extention_product_links: JSON.stringify({ ...Object.fromEntries([known('lean'), known('fatty')]), ...old }) } });
    assert.equal(page.links().length, 2000);
    assert.ok(page.links().includes('https://silpo.ua/product/lean')); // on the page now
    assert.ok(page.links().includes('https://silpo.ua/product/even')); // new
    assert.ok(!page.links().includes('https://silpo.ua/product/fatty')); // not seen for longest
    page.window.close();
});

test('products in the silpo cart count as seen', async () => {
    const page = await openSilpo('', { storage: storedLinks('lean', 'fatty') });
    page.cart.innerHTML = silpoCartLine('lean');
    await waitFor(() => page.links()[1] === 'https://silpo.ua/product/lean');
    page.window.close();
});

// === The stores change the page while the extension works on it ===

const status = (page) => page.window.document.getElementById('silpo-filter-status').textContent;
const apply = (page) => page.window.document.getElementById('silpo-filter-btn').click();

test('products added next to a hidden only card are not hidden with it', async () => {
    const page = await openSilpo(silpoListingPage(['fatty'], { wrapped: true }), { storage: { calories_extention_hide_non_matching: 'true' } });
    apply(page);
    await waitFor(() => status(page).startsWith('✅'));
    const hidden = (name) => !!page.window.document.querySelector(`[data-name="${name}"]`).closest('[data-silpo-hidden]');
    assert.equal(hidden('fatty'), true);

    page.window.document.querySelector('.grid').insertAdjacentHTML('beforeend',
        '<li class="cell"><article class="product-card" data-name="lean"><a href="/product/lean">lean</a></article></li>');
    await waitFor(() => !hidden('lean'));
    assert.equal(hidden('fatty'), true);
    page.window.close();
});

test('a card the site puts in a hidden cell is shown', async () => {
    const page = await openListing(['lean', 'fatty'], { wrapped: true });
    page.setCheckbox('silpo-hide-non-matching', true);
    await page.scan();
    assert.equal(page.card('fatty').hidden, true);
    page.window.document.querySelector('[data-name="fatty"]').outerHTML =
        '<article class="product-card" data-name="even"><a href="/product/even">even</a></article>';
    await waitFor(() => !page.card('even').hidden);
    page.window.close();
});

test('a card with a newer link corrects the remembered one while the product is in the cart', async () => {
    const page = await openSilpo('', {
        storage: { calories_extention_product_links: JSON.stringify({ [`${PHOTO_IDS.lean} lean`]: 'https://silpo.ua/product/old-lean' }) },
        onFetch: (name) => name === 'old-lean' ? new Response('', { status: 404 }) : undefined,
    });
    page.cart.innerHTML = silpoCartLine('lean');
    await waitFor(() => page.loaded.includes('old-lean'));
    page.main.innerHTML = silpoCard('lean');
    await waitFor(() => page.line('lean').dataset.silpoVerdict === 'green');
    page.window.close();
});

test('a product added to the cart during a Scan is marked before the Scan ends', async () => {
    const page = await openSilpo(Array.from({ length: 15 }, (_, i) => `<article class="product-card"><a href="/product/p${i}">p</a></article>`).join(''),
        { storage: storedLinks('lean') });
    apply(page);
    await waitFor(() => page.loaded.length > 0);
    page.cart.innerHTML = silpoCartLine('lean');
    await waitFor(() => page.line('lean').dataset.silpoVerdict);
    assert.match(status(page), /^⏳/);
    page.window.close();
});

test('a bot check in the Scan stops cart requests too, until the next Apply', async () => {
    let blocked = true;
    const page = await openSilpo(silpoCard('fatty'), {
        storage: storedLinks('lean'),
        onFetch: () => blocked ? new Response('', { status: 403 }) : undefined,
    });
    apply(page);
    await waitFor(() => status(page).startsWith('🛑'));
    page.cart.innerHTML = silpoCartLine('lean');
    await pastWatcherDelay();
    assert.deepEqual(page.loaded, ['fatty']);

    blocked = false;
    apply(page);
    await waitFor(() => page.line('lean').dataset.silpoVerdict);
    page.window.close();
});

test('a cart item taken out during an Apply and put back gets the new Criteria', async () => {
    const page = await openSilpo('', { storage: storedLinks('lean') });
    page.cart.innerHTML = silpoCartLine('lean');
    await waitFor(() => page.line('lean').dataset.silpoVerdict === 'green');
    const line = page.line('lean');
    line.remove();
    page.window.document.getElementById('silpo-protein-val').value = '50';
    apply(page);
    page.cart.append(line);
    await waitFor(() => line.dataset.silpoVerdict === 'red');
    page.window.close();
});

test('Apply on a page with only cart items reports on them', async () => {
    const page = await openFoodboomCart(['lean', 'fatty', 'unknown']);
    page.window.document.getElementById('silpo-filter-btn').click();
    await waitFor(() => status(page).startsWith('✅'));
    assert.equal(status(page), '✅ Готово! У кошику підходить: 1, не підходить: 1, без даних: 1');
    page.window.close();
});

test('the cart check stops after five products in a row fail to load', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'];
    const page = await openSilpo('', {
        storage: { calories_extention_product_links: JSON.stringify(Object.fromEntries(names.map(n => [`${PHOTO_IDS.lean} ${n}`, `https://silpo.ua/product/${n}`]))) },
        onFetch: () => new Response('', { status: 404 }),
    });
    page.cart.innerHTML = names.map(n => silpoCartLine(n, 'lean')).join('');
    await waitFor(() => page.loaded.length === 5);
    await pastWatcherDelay();
    assert.equal(page.loaded.length, 5);
    page.window.close();
});
