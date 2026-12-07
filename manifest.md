# dailystock — manifest

Working record of what exists, what's been decided, and what's next. Update it as things change.
Last updated: 2026-12-07

## Single-stock search view (built)
For grandpa on iPad 8th gen (1080x810 / 810x1080): big text, one search bar, one table.
- `index.html`: search form (input + 搜尋 button), best-match line, stock title/price, one table, chart dialog. Removed 新增/管理/列印/設定, ✕ remove, toast, all other dialogs.
- `app.js`: rewritten (~1070 -> ~330 lines). Searches all HKEX names from `data/names.json`: digits (`5` -> `0005`) or Chinese name (prefix match first, then substring; 滙/匯 treated the same). Live match line under bar; 搜尋 or Enter loads it. Last stock saved in localStorage (`dailystock.last`). Live quote (騰訊) every 60s in market hours; history fetched on demand. Tap stock name -> chart.
- `style.css`: fonts 28px base, table 26-34px, 64-72px touch targets, darker red/blue, no horizontal scroll at both sizes.
- Untouched: `stocks.json`, `scripts/`, workflow (still produce `data/prices.json`/`names.json`).
- Verified: Playwright (chromium) at 1080x810 and 810x1080: `5` -> `0005 匯豐控股`, `騰訊` -> `0700`, `99999` -> 找不到, reload restores last stock, 14 rows, no JS errors.
- Not tested: real iPad Safari, `fetchHistory` for a stock not in prices.json (code path unchanged from before), tiny-screen phones.
