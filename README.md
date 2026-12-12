# SLA Performance Calculator & Recovery Dashboard

A static, no-backend web app that tracks your monthly Service Level Agreement (SLA), tells you exactly what you must achieve to reach the target (default **90%**), forecasts the month-end result and estimates the probability of getting there. Pure HTML/CSS/JavaScript; Excel parsing uses the bundled [SheetJS](https://sheetjs.com) build (`vendor/`, Apache-2.0). Works offline.

## Launch

Open `index.html` in a modern browser (Chrome, Edge, Firefox, Safari). No server or install needed. Optional: `python3 -m http.server` in this folder and visit `http://localhost:8000`.

Data is stored in your browser's **IndexedDB** (imported/entered records and import history) and `localStorage` (settings). Nothing leaves your computer. Use **Weekly Import → Full backup** to keep a copy; clearing site data deletes the stored data.

## Tests

```bash
npm test        # Node 18+; runs tests/*.test.js (calculation engine + Excel importer)
```

## How SLA calculations work

All formulas use call-weighted totals and exact integer arithmetic (target is held to 0.01%).

| Item | Formula |
|---|---|
| Current SLA | successful ÷ total × 100 (never an average of daily %) |
| Required successful calls | ⌈target × (current + remaining) − current successful⌉ |
| Required remaining SLA | (target × (current + remaining) − current successful) ÷ remaining |
| Min. consecutive successes | ⌈(target × current − successful) ÷ (1 − target)⌉ (December sample: **116**) |
| Projected final SLA | (successful + projected successful) ÷ (current + remaining) |

If required successes exceed the projected remaining calls the app shows *"Target mathematically impossible under the current call-volume projection."* Feasibility is reported on three separate levels: mathematically achievable, achievable under the projected volume, and likely (probability-based).

**Forecast.** Average daily calls = total calls ÷ recorded days; projected remaining calls = average × remaining days. *Calendar mode* counts every remaining day of the **reporting month**; *working-day mode* counts only the weekdays you select in Settings (minus holidays) and averages over recorded working days. Remaining days start after the *as-of date* (default: latest recorded date), never the computer's clock. You can override the projected volume on the Dashboard. The assumed future SLA (default 95%) is **your assumption**, shown wherever it is used.

> Note: for the sample data the required remaining SLA is **91.25%** (844.1 ÷ 925 = 91.254%). The brief's "≈ 91.26%" is an approximation of that value.

## How probability estimates work

X = number of future calls meeting SLA ~ Binomial(N, P). Probability = P(X ≥ K), K = required successful calls. It is computed with log-space terms and the smaller tail (no factorials), so it is stable for thousands of calls. Assumes independent calls and a constant per-call success probability — an estimate, not a guarantee, and distinct from the *required* SLA percentage. Values are shown as `>99.9%` / `<0.1%` instead of a false 100% / 0%.

## Entering daily records

**Daily Tracker → Add daily record.** Enter date (inside the reporting month), skill, total and successful calls (or SLA % — the other field is computed, rounded to a whole call), plus optional ASA, max queue wait and AHT in seconds. Use Edit/Delete in the table; filter by date range or skill. One record per Date + Skill is allowed.

## Weekly Excel / CSV import

**Weekly Import** accepts `.xlsx`, `.xls` and `.csv` (drag-and-drop or file picker, multiple files).

* Recognises reports grouped by `SKILL: name` headings or with a Skill column; repeated headers, blank rows and multiple sheets are fine. Columns: Date, Calls, Average Speed of Answer, Service Level (%rec), Maximum Queue Wait Time, Average Handle Time (optional *Successful Calls*).
* Subtotal / average / grand-total rows are ignored. Excel dates, percentage-formatted cells and time-formatted cells (`hh:mm:ss`, `mm:ss`) are converted (times to seconds).
* **Successful calls** are taken from a Successful-calls column if present. Otherwise they are inferred from Calls + the *rounded* percentage **only when exactly one whole number of calls rounds to that percentage** at the precision shown (e.g. 9 calls "11.11%" → 1). Ambiguous or impossible cases (e.g. 500 calls at "100%") are listed under **Needs review**: enter the count yourself or the record is left out. Nothing is invented.
* A **preview** shows filename, reporting period, record count, total calls, skills, duplicates and validation errors before anything is saved. **Confirm Import** saves; **Cancel Import** discards.
* **Date + Skill is the unique key.** If an upload contains a stored Date + Skill you choose *Replace* or *Skip* (default Skip; bulk buttons available). Records are never added together; duplicates inside one file are rejected.
* Each month is separate: records dated outside the selected reporting month are ignored (the preview offers to switch month). Import history lets you **Replace…** (re-upload with Replace as default) or **Delete** an import's records. All metrics, charts, projections, probabilities and recommendations refresh after every change.

## Export / backup

*Export month (CSV)* and *(Excel)* give the consolidated month (the CSV re-imports through the same importer). *Full backup (JSON)* contains all months, import history and settings; *Restore backup…* replaces current data with it.

## Changing the monthly target

**Settings → Monthly SLA target** (0–100, two decimals). Month, as-of date, working days and holidays are also in Settings; the month selector is in the top bar.
