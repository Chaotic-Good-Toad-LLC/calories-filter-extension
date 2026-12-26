# Фільтр БЖВ і калорій для Сільпо та foodboom

Безкоштовне розширення для Chrome і Firefox, яке фільтрує продукти на [silpo.ua](https://silpo.ua) та [foodboom.ua](https://foodboom.ua) за білками, жирами, вуглеводами й калоріями.

**Як відфільтрувати продукти в Сільпо за білками чи калоріями?** Встановіть розширення, відкрийте будь-яку категорію товарів, задайте межі (наприклад, білки ≥ 15 г і калорії ≤ 200 ккал на 100 г) і натисніть **Застосувати фільтр**. Розширення перевірить товари на сторінці, покаже їхню харчову цінність і виділить ті, що підходять. Решту можна приховати.

![Сторінка молочних продуктів Сільпо з панеллю фільтра: товари, що підходять, виділені зеленим, решта — червоним](docs/images/silpo-results.png)

Розширення неофіційне й не пов'язане із Сільпо чи foodboom. Воно не збирає персональних даних: [політика конфіденційності](PRIVACY.md).

**In English:** a free, unofficial browser extension that filters grocery products on silpo.ua and foodboom.ua (Ukraine) by protein, fat, carbs and calories.

## Як це виглядає

🟢 підходить · 🔴 не підходить · 🟡 немає даних · 💪 білків більше, ніж жирів

**Лише те, що підходить.** Увімкніть «Ховати товари що не підходять» і «Ховати товари без БЖВ», і на сторінці залишаться тільки потрібні продукти:

![Та сама сторінка Сільпо, на якій залишилися лише товари, що підходять](docs/images/silpo-only-matching.png)

**Працює і на foodboom.** Панель має темну та світлу теми:

![Горіхи в шоколаді на foodboom зі світлою темою панелі: один товар підходить, один не підходить, для одного немає даних](docs/images/foodboom-light-theme.png)

## Install

[![Get it for Firefox](https://i.imgur.com/TMOLdK6.png)](https://addons.mozilla.org/en-US/firefox/addon/%D0%B1%D0%B6%D0%B2%D0%BA-filter/)
[![Get it for Chrome](https://i.imgur.com/B0i5sn3.png)](https://chromewebstore.google.com/detail/mngejlphoicjjfeccejiakjjdhimjbhl)

## Features

- Filter products by protein, fat, carbs, and calories with configurable operators (>, >=, =, <=, <)
- "Protein more than fat" filter 💪
- Color-coded product cards (green = match, red = no match, yellow = no data)
- Products in the cart are checked too, without a click (on Silpo, those the extension has seen on a Silpo page before)
- Nutrition data cached in localStorage for 7 days
- Dark and light theme support
- Collapsible filter panel with persistent settings

## Install from source

1. Clone the repository
2. In Chrome, open `chrome://extensions`, enable **Developer Mode**, click **Load unpacked** and select the project folder
3. In Firefox, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and select `manifest.json`

## Usage

Navigate to any product listing page on silpo.ua or foodboom.ua. The filter panel appears in the top-right corner. Set your desired nutritional thresholds and click **Застосувати фільтр**.

## Development

```sh
npm install   # once; jsdom for the tests
npm test      # runs the tests against saved store pages
scripts/package.sh   # builds the Chrome and Firefox zips
```

CI runs the tests and checks the store zips on every pull request.
