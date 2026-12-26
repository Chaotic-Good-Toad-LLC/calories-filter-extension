const test = require('node:test');
const assert = require('node:assert/strict');
const silpo = require('../src/sites/silpo.js');
const foodboom = require('../src/sites/foodboom.js');
const { JSDOM } = require('jsdom');
const { parseFixture, loadFixture, loadExtension, waitFor } = require('./helpers.js');

// Expected values are what the parser returned when the pages were captured (2026-10-22).
const silpoProducts = [
    ['product-butter.html.gz', { protein: 0.6, fat: 82, carbs: 0.7, calories: 744 }],
    ['product-milk.html.gz', { protein: 2.8, fat: 2.5, carbs: 4.7, calories: 52 }],
    ['product-pudding.html.gz', { protein: 10.8, fat: 1.5, carbs: 4.9, calories: 78 }],
    ['product-sour-cream.html.gz', { protein: 2.9, fat: 15, carbs: 3, calories: 159 }],
    ['product-glazed-curd.html.gz', { protein: 10.4, fat: 23.8, carbs: 33.4, calories: 392 }],
    ['product-eggs.html.gz', { protein: 13, fat: 11.5, carbs: 0.9, calories: 160 }],
    // product-butter with "744/3125" rewritten as "3125/744"
    ['product-butter-kj-first.html.gz', { protein: 0.6, fat: 82, carbs: 0.7, calories: 744 }],
    ['product-laundry-capsules.html.gz', null],
];

for (const [fixture, expected] of silpoProducts) {
    test(`silpo parseNutrition: ${fixture}`, () => {
        assert.deepEqual(silpo.parseNutrition(parseFixture(`silpo/${fixture}`)), expected);
    });
}

const foodboomProducts = [
    ['product-nut-mix.html.gz', { protein: 2, fat: 11.2, carbs: 67.8, calories: 382 }],
    ['product-kombucha.html.gz', { protein: 0, fat: 0, carbs: 6, calories: 24 }],
    ['product-tea-gift-set.html.gz', null],
    // The same product page as fetch() gets it now, and after the page script added the table
    ['product-monster-fetched.html.gz', null],
    ['product-monster-rendered.html.gz', { protein: 0, fat: 0, carbs: 0.7, calories: 2 }],
];

for (const [fixture, expected] of foodboomProducts) {
    test(`foodboom parseNutrition: ${fixture}`, () => {
        assert.deepEqual(foodboom.parseNutrition(parseFixture(`foodboom/${fixture}`)), expected);
    });
}

test('foodboom nutritionRendered tells a page with the characteristics from one still waiting for them', () => {
    assert.equal(foodboom.nutritionRendered(parseFixture('foodboom/product-monster-fetched.html.gz')), false);
    assert.equal(foodboom.nutritionRendered(parseFixture('foodboom/product-monster-rendered.html.gz')), true);
});

test('foodboom nutritionRendered: a product whose page data lists no characteristics has nothing to wait for', () => {
    // The shape of the data on https://foodboom.ua/miks-kartoplyanich-chipsiv-2kg/ (2026-12-26)
    const page = data => new JSDOM(`<h1>Чипси</h1><script type="application/json" id="__NUXT_DATA__">${data}</script>`).window.document;
    const product = (...rest) => JSON.stringify([{ attrs: 1, attrs_primary: 4 }, ...rest]);

    const none = page(product([2], { group: 5, attrs: 3 }, [], [], null));
    assert.equal(foodboom.nutritionRendered(none), true);
    assert.equal(foodboom.parseNutrition(none), null);

    const waiting = {
        'has characteristics': product([2], { group: 5, attrs: 3 }, [5], [], null),
        'has key characteristics': product([2], { group: 5, attrs: 3 }, [], [5], null),
        'characteristics unknown': product(null, null, null, [], null),
        'no product in the data': '[{"data":1},{}]',
        'broken data': '[{"attrs":',
    };
    for (const [name, data] of Object.entries(waiting)) assert.equal(foodboom.nutritionRendered(page(data)), false, name);
});

test('foodboom parseNutrition still reads nutrition written in the description', () => {
    const doc = new JSDOM('<div class="product_description_text">Харчова цінність: білки – 7,5 г, жири – 3 г, вуглеводи – 60 г, 310 ккал</div>').window.document;
    assert.deepEqual(foodboom.parseNutrition(doc), { protein: 7.5, fat: 3, carbs: 60, calories: 310 });
});

const listings = [
    [silpo, 'https://silpo.ua/category/molochni-produkty-ta-iaitsia-234', 'silpo/listing-dairy.html.gz', 47],
    [foodboom, 'https://foodboom.ua/gorichi-v-shokoladi/', 'foodboom/listing-nuts-in-chocolate.html.gz', 36],
];

for (const [site, url, fixture, count] of listings) {
    test(`${site.hostname} findProducts: every card on ${fixture} with its product url`, () => {
        const doc = new JSDOM(loadFixture(fixture), { url }).window.document;
        const products = site.findProducts(doc);
        assert.equal(products.length, count);
        for (const { card, url: productUrl } of products) {
            assert.ok(card.nodeType === 1, 'card is an element');
            assert.match(productUrl, new RegExp(`^https://${site.hostname.replace('.', '\\.')}/`));
        }
        assert.equal(new Set(products.map(p => p.url)).size, count, 'one card per product');
    });
}

// The saved dairy listing with its <article> cards turned into <section>s, so the fallback selectors are used
function silpoListingWithout(...rewrites) {
    let html = loadFixture('silpo/listing-dairy.html.gz');
    for (const [from, to] of rewrites) html = html.replaceAll(from, to);
    return new JSDOM(html, { url: 'https://silpo.ua/category/molochni-produkty-ta-iaitsia-234' }).window.document;
}

for (const [fallback, rewrites] of [
    ['div[class*="product-card"]', [['<article', '<section'], ['</article>', '</section>']]],
    ['a[href*="/product/"]', [['<article', '<section'], ['</article>', '</section>'], ['product-card', 'pc']]],
]) {
    test(`silpo findProducts: one card per product when falling back to ${fallback}`, () => {
        const products = silpo.findProducts(silpoListingWithout(...rewrites));
        assert.equal(products.length, 47);
        assert.equal(new Set(products.map(p => p.url)).size, 47);
        for (const { card } of products) assert.equal(card.tagName, 'SECTION', 'the whole card, not a piece of it');
    });
}

test('silpo findProducts keeps two cards for a product shown twice', () => {
    const doc = new JSDOM(`<div class="promo"><article class="product-card"><a href="/product/kefir-1">Кефір</a></article></div>
        <div class="grid"><article class="product-card"><a href="/product/kefir-1">Кефір</a></article>
        <article class="product-card"><a href="/product/milk-2">Молоко</a></article></div>`, { url: 'https://silpo.ua/category/x' }).window.document;
    assert.deepEqual(silpo.findProducts(doc).map(p => p.card.tagName), ['ARTICLE', 'ARTICLE', 'ARTICLE']);
});

test('silpo parseNutrition only reads calories after their label', () => {
    // The butter page with its calories removed; a script on the page has "24 * 1000 // in seconds"
    const html = loadFixture('silpo/product-butter.html.gz').replaceAll('744/3125', '');
    const doc = new JSDOM(html).window.document;
    assert.deepEqual(silpo.parseNutrition(doc), { protein: 0.6, fat: 82, carbs: 0.7, calories: null });
});

test('foodboom parseNutrition keeps a real 0 kcal and gives null when calories are missing', () => {
    const row = (label, value) => `<div class="row"><span class="description">${label}</span><span class="value">${value}</span></div>`;
    const table = (rows) => new JSDOM(`<div class="product-characteristics__item">${rows.join('')}</div>`).window.document;
    const macros = [row('Білки, г', '0'), row('Жири, г', '0'), row('Вуглеводи, г', '0')];
    assert.deepEqual(foodboom.parseNutrition(table([...macros, row('Енергетична цінність, ккал', '0')])),
        { protein: 0, fat: 0, carbs: 0, calories: 0 });
    assert.deepEqual(foodboom.parseNutrition(table(macros)), { protein: 0, fat: 0, carbs: 0, calories: null });
});

test('silpo findProducts skips cards whose link is not a product', () => {
    const doc = new JSDOM(`<article class="product-card"><a href="/product/kefir-1">Кефір</a></article>
        <article class="product-card"><a href="/category/promo">Акція</a></article>`, { url: 'https://silpo.ua/category/x' }).window.document;
    assert.deepEqual(silpo.findProducts(doc).map(p => p.url), ['https://silpo.ua/product/kefir-1']);
});

// Starts a Scan on a saved listing page and reads how many products it found.
// fetch never resolves, so the Scan stays on its first product.
async function scanProductCount(url, fixture) {
    const window = loadExtension({ url, html: loadFixture(fixture), fetch: () => new Promise(() => {}) });
    const filterBtn = await waitFor(() => window.document.getElementById('silpo-filter-btn'));
    filterBtn.click();
    const status = window.document.getElementById('silpo-filter-status');
    await waitFor(() => /Перевірка|Не знайдено/.test(status.textContent));
    const found = status.textContent.match(/Перевірка 1\/(\d+)/);
    window.close();
    return found ? Number(found[1]) : 0;
}

test('silpo Scan finds the products on a category page', async () => {
    assert.equal(await scanProductCount('https://silpo.ua/category/molochni-produkty-ta-iaitsia-234', 'silpo/listing-dairy.html.gz'), 47);
});

test('foodboom Scan finds the products on a category page', async () => {
    assert.equal(await scanProductCount('https://foodboom.ua/gorichi-v-shokoladi/', 'foodboom/listing-nuts-in-chocolate.html.gz'), 36);
});

test('foodboom parseNutrition gives a partial table as it is, without filling it from the description', () => {
    const doc = new JSDOM(`<div class="product-characteristics__item">
        <div class="row"><span class="description">Білки, г</span><span class="value">2</span></div>
        <div class="row"><span class="description">Жири, г</span><span class="value">11,2</span></div>
    </div>
    <div class="related">Інший товар: білки – 7 г, жири – 3 г, вуглеводи – 60 г</div>`).window.document;
    assert.deepEqual(foodboom.parseNutrition(doc), { protein: 2, fat: 11.2, carbs: null, calories: null });
});

test('silpo parseNutrition keeps 0 kcal written as "0/0"', () => {
    const html = loadFixture('silpo/product-butter.html.gz').replaceAll('744/3125', '0/0');
    assert.equal(silpo.parseNutrition(new JSDOM(html).window.document).calories, 0);
});

test('foodboom parseNutrition keeps the table calories when the macros come from the description', () => {
    const doc = new JSDOM(`<div class="product-characteristics__item">
        <div class="row"><span class="description">Енергетична цінність, ккал</span><span class="value">382</span></div>
    </div>
    <div class="product_description_text">білки – 2 г, жири – 11 г, вуглеводи – 67 г</div>`).window.document;
    assert.deepEqual(foodboom.parseNutrition(doc), { protein: 2, fat: 11, carbs: 67, calories: 382 });
});

test('silpo: every listing card is identified by its photo and name, and a product page by the same key', () => {
    const listing = parseFixture('silpo/listing-dairy.html.gz');
    const products = silpo.findProductKeys(listing);
    assert.equal(products.length, silpo.findProducts(listing).length);
    assert.equal(new Set(products.map(({ key }) => key)).size, products.length);

    const url = 'https://silpo.ua/product/maslo-solodkovershkove-bilo-ekstra-82-871874';
    const page = new JSDOM(loadFixture('silpo/product-butter.html.gz'), { url }).window.document;
    const own = silpo.pageProductKey(page);
    assert.equal(own.url, url);
    assert.ok(url.endsWith(products.find(({ key }) => key === own.key).url));
});

test('foodboom: cart items are found in the side panel, on the cart page and in the checkout summary', () => {
    const panelItem = '<div class="cart-product"><a class="cart-product__title" href="/pekan/">Пекан</a></div>';
    // As on /checkout/: two lines in one box, neither with a class
    const line = (slug) => `<div><div class="checkout-product"></div><div class="checkout-product__title"><a href="/${slug}/">${slug}</a><div class="cart-product__attrs"></div></div></div>`;
    const urls = (html) => foodboom.findCartItems(new JSDOM(html, { url: 'https://foodboom.ua/checkout/' }).window.document).map(({ url }) => url);
    assert.deepEqual(urls(`<div class="cart-modal__list">${panelItem}</div>`), ['https://foodboom.ua/pekan/']);
    assert.deepEqual(urls(`<main>${panelItem}</main>`), ['https://foodboom.ua/pekan/']);
    assert.deepEqual(urls(`<div class="data-cart-items-box">${line('pekan')}${line('migdal')}</div>`),
        ['https://foodboom.ua/pekan/', 'https://foodboom.ua/migdal/']);
});
