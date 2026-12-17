# Power Down

A mobile-first, static Octopus Power Down tracker for GitHub Pages. No app login, backend, analytics, monetisation or notifications. Requires an Octopus account, API key and Home Mini for live data. MIT licensed; no third-party runtime packages.

## Run

Serve this directory over HTTP; opening index.html directly will not load browser modules.

```sh
python3 -m http.server 8080 --bind 127.0.0.1
```

Open http://127.0.0.1:8080 and select **Try demo**, or enter your Octopus API key. The app selects a single account automatically. If several are linked, choose one from the list. Never put credentials in the repository, chat, screenshots, URLs or issue reports.

The Pages workflow runs tests with Node 24.

```sh
npm test
```

## GitHub Pages

1. Put the contents of this directory at the root of the chosen repository.
2. Use a `main` branch, or update `.github/workflows/pages.yml` for your branch.
3. In **Settings → Pages → Build and deployment**, select **GitHub Actions**.
4. Push to `main` or run **Test and deploy Pages** manually.

The workflow runs calculation/API tests and publishes only the five app files. All asset paths are relative, so project subpaths work. HTTPS is provided by Pages. No API key or deployment secrets need adding. Repository: [epicalex/octopus-power-down-progress](https://github.com/epicalex/octopus-power-down-progress). The workflow publishes to [GitHub Pages](https://epicalex.github.io/octopus-power-down-progress/).

## What it does

- Exchanges a key for a short-lived Kraken token; discovers active import meters.
- Reads joined sessions, including Power Ups for baseline exclusions. Only Power Downs appear on the dashboard. Joining happens at Octopus; this app does not change enrolments.
- Uses one minute-level Home Mini query per poll. A gap in a completed period triggers one additional half-hourly query for unresolved periods. Live polls reuse recovered totals until all minutes arrive. During events, sums completed one-minute consumption deltas into half-hours and compares usage with the baseline at the same timestamp.
- Converts `consumptionDelta` from Wh to kWh; keeps `demand` in W. Duplicate, null or missing buckets are unknown rather than zero.
- Uses REST half-hour history, with pagination and origin/path checks, to calculate comparable-day baselines.
- Shows remaining average watts, current watts, minute-by-minute usage against each half-hour’s estimated baseline, and a half-hour table.
- Polls live telemetry once a minute during a joined event while the page is visible. An event start or meter change can trigger an earlier reading. Refresh respects telemetry timing and checks bookings at most once a minute. Automatic booking checks run every 15 minutes. Octopus returns all joined dates, but result fields are fetched only on connection and manual Refresh. Past results stay in memory between checks. Historical baseline data is reused for 30 minutes per selected event and meter.

On 14 December 2026 the Octopus GraphQL rate-limit metadata (X-Kraken-Rate-Limits) reported 125/h per user for smartMeterTelemetry. One field per poll gives 60 calls/hour per visible active tab, excluding startup and changes. Idle tabs have no regular telemetry polling. Other clients can share this allowance. On HTTP 429 or GraphQL KT-CT-1199 the app pauses telemetry for 5, 10, 20, 40 then 60 minutes, respecting longer Retry-After values when exposed. A retry timestamp is shared across tabs via localStorage, even if the key is not saved. Separate visible windows otherwise poll independently. See [Kraken rate limits](https://developer.oegb-kraken.energy/guides/graphql/api-basics/).

## Sessions and results

Upcoming sessions show half-hour power limits aligned below the cumulative baseline chart. Live readings and forecasts appear during the event. Each completed tile compares that half-hour’s usage with its own estimated baseline once all minutes or a half-hourly total are available. The highlighted starting limit is the original average for that period. The live power budget is the remaining average the household can use. While Octopus confirmation is pending, the recap can show a tracker estimate. Only Octopus results contribute to confirmed savings and success rates.

Between sessions, **Last Power Down** shows the most recent joined session. A confirmed result from Octopus takes precedence. For pending sessions that ended within 24 hours, the app requests the final readings for that exact window and compares complete half-hours with the estimated baseline. When rebuilding the baseline, the app uses any published consumption for the session itself. Otherwise it uses all 30 Home Mini minutes, falling back to a single matching non-negative half-hourly Mini total if minutes are missing. The total replaces the entire period and may itself reflect gaps. Refresh rechecks these estimates for published readings. It checks missing session readings up to three times per page load while visible. Each retry requests published half-hours again, then checks the Home Mini for any remaining gaps, subject to rate limits. For incomplete periods the count includes valid, unique minute readings after gaps. A failed request alone cannot establish a zero count. The recap shows the next check time. The recap uses the same comparable days as the live budget. Opening the page again rebuilds the recap without storing meter readings. Confirmed outcomes update on connection or Refresh. A pending or missing response retains the last known confirmation with a notice in the recap. A revised confirmation replaces it. The tracker prefers more eligible comparable days before the start. A shorter history response cannot displace a more complete estimate. Changes with the same number of days require two consecutive matching checks. Once live, the tracker keeps its budget through the recap while those dates remain eligible. These are display safeguards, independent of settlement rules.

**Compare with Octopus** shows estimated and reported session totals in kWh for confirmed sessions. Each half-hour contributes only positive savings. The comparison uses the first complete recap estimate retained in this tab for that session, meter and region when available. Otherwise it rebuilds the estimate on demand from the selected meter’s published import history. Later readings can change that estimate. Missing totals appear as dashes. Matching session totals cannot verify individual half-hours.

The demo includes 59 fictional past sessions across a year, including one pending result. It uses the same grouping and sorting as the live dashboard.

A single meter is selected silently. With no live or booked session, the dashboard shows a link to Octopus and any past results. Ended Power Downs move into history, newest first. The list uses only joined TURN_DOWN events returned by Octopus. Results show the reported status, rewarded energy and Octopoints or cash when supplied. Pending, unavailable and zero are distinct. The API may return a limited history.

## Baseline decisions

[Octopus Saving Sessions terms, clauses 17–21](https://octopus.energy/Octoplus-terms-and-conditions/) specify P376 without an in-day adjustment. The app follows the BL01 comparison rules in the [NESO DFS procurement rules, pp. 34–36](https://www.neso.energy/document/376631/download#page=34) using the data available to a customer.

- Search the 60 UK calendar days before the event. Exclude clock changes and days with a joined Power Down or Power Up. Account participation approximates the meter-specific event flag. The public event catalogue cannot establish participation.
- Match half-hours in Europe/London. For working days require a single valid import reading for every period in the event window. Take the latest ten qualifying days or all available if there are five to nine. Average each half-hour across those same days.
- For weekends and bank holidays use the latest four non-working days with complete readings. Rank by total daily import and average the two middle days for each half-hour. The holiday calendar uses the region chosen at setup.
- Below the minimum, BL01 defaults to actual usage, which is unknown before the event. The app withholds the target and waits for Octopus to confirm the result. Octopus can use participant averages when session readings are unavailable. The app cannot access those averages.

The chart shows cumulative kWh across the session. The red line starts at zero and adds the estimated baseline for each half-hour at its end. The dashed projection extends measured usage to the current half-hour’s end at the latest power reading. Each line stops at the first gap. The power budget and suggested reduction apply only to the current half-hour. While savings remain possible, the app suggests a reduction in watts if the forecast reaches or exceeds the target. The average power budget is `max(0, (slot baseline kWh − slot usage kWh) × 1000 / remaining slot hours)`. Before the event it shows the estimated average watt budget for each half-hour. The event baseline sums all slots for reference. [Octopus explains half-hour scoring](https://octopus.energy/blog/saving-sessions-faqs/).

Success by day and hour uses all confirmed results loaded for the account. Each session counts once, grouped by its UK start day or start hour. The summary compares full success rates across groups with at least five confirmed sessions each. It combines ties, skips rankings for gaps under ten percentage points and leaves smaller groups in the table. These are display heuristics, not significance tests. Suggestions are general and do not infer which appliances ran. Results describe past sessions and cannot identify which half-hour earned points.

Baselines are estimates, **not official Octopus settlement**. The API may not return a complete historical event list, so some event days may remain in comparisons. The app does not apply undocumented settlement adjustments, estimate Octopoints, aggregate multiple import meters, or account for export rewards. Select the import meter enrolled in Saving Sessions; the app does not verify its campaign MPAN. Non-half-hour events are rejected explicitly. The history request includes an extra day to cover UK time changes. Only the 60 preceding local dates qualify.

## Home Mini detection and freshness

A smart import `deviceId` is necessary but does not prove a Home Mini is installed. Missing device IDs produce an unsupported-device message. Empty, denied or absent telemetry produces an explicit unavailable/offline message. `BC_DEVICE_NOT_YET_LIVE`, when exposed as an API error code, has a specific message. Without authenticated account data, absent hardware cannot reliably be distinguished from an offline unit, permissions or API changes.

Current power is hidden if the last one-minute reading is over three minutes old. Usage and budget are hidden if the last successful telemetry fetch is over 150 seconds old. Historical chart points remain visible with a stale label. A successful request does not guarantee every half-hour bucket is final: current consumption is provisional and may lag. Missing minutes affect only their own half-hour. Later polls can fill gaps.

## Security

“Remember on this device” defaults to on. After account discovery the app stores the Octopus key and holiday region in browser localStorage and reconnects on reload. The key is unencrypted. All scripts running on the same origin, including other GitHub Pages projects under the same hostname, can read it. Use a dedicated origin for stronger isolation. Uncheck the option on shared devices. Disconnect & forget removes the saved entry. Close any other open tabs to end their in-memory sessions too. With Remember enabled, sessionStorage holds up to 12 recent session budgets and their comparable dates, first complete recap totals for the latest estimate, and latest confirmed result, with account and meter identifiers. These survive reloads in the same tab and are cleared there on disconnect. The same origin access warning applies. Tokens and raw meter history stay in memory.

Credentials go directly to fixed Octopus HTTPS endpoints; no proxy or GitHub server receives them. Requests omit cookies, do not cache responses and suppress referrers. GraphQL string values are JSON-escaped. Response errors are sanitised so server-echoed keys cannot reach the UI. Remote data is rendered with textContent, not innerHTML. A Content Security Policy disallows third-party scripts and restricts connections to Octopus and GOV.UK. External dependencies, fonts and analytics are absent.

The Octopus key has broad account access: only enter it in a trusted deployment. Anyone able to alter deployed JavaScript can read entered keys. Protect repository write access and review workflow changes.

## Notifications

Removed at the user's request. A static GitHub Pages app cannot reliably schedule a notification while the page/browser is closed. No permission prompt, service worker, push subscription or notification code is included.

## Verification and sources (11 December 2026)

Verified without customer credentials:

- Live public main API introspection exposes `smartMeterTelemetry(deviceId: String!, start: DateTime, end: DateTime, grouping: TelemetryGrouping)` and `account(accountNumber: String!)`.
- Live backend introspection exposes `savingSessions`.
- Both Octopus GraphQL endpoints responded to browser preflights with `Access-Control-Allow-Origin: *`, including authorization/content-type permission. GOV.UK bank holiday JSON also permits cross-origin access. This is an observed compatibility check, not a permanent API guarantee.
- Query shapes cross-checked with Home Assistant Octopus Energy commit `2846b2847b043f65192ce4786ca94fdc65eea8cf`. This app is independently implemented; integration source is not bundled.
- Browser-checked the demo, half-hour breakdown and disconnect at a 390px phone width, with no horizontal page overflow.
- Automated fixtures cover comparable-day selection, holidays, unit conversion, missing data, budget calculation, event filtering, endpoint auth, pagination security and clearing credentials.

**Not verified:** real customer authentication, account-specific Home Mini access, live session data and official settlement accuracy. A customer-key test in the local UI is still needed before calling the app production-validated.

References:

- [Octopus GraphQL documentation](https://developer.oegb-kraken.energy/graphql/)
- [Smart meter telemetry fields and units](https://developer.oegb-kraken.energy/graphql/reference/objects/smartmetertelemetrytype/)
- [Telemetry grouping](https://developer.oegb-kraken.energy/graphql/reference/enums/telemetrygrouping/)
- [REST consumption API](https://developer.oegb-kraken.energy/guides/rest/api-endpoints/)
- [Octopus comparable-day explanation](https://octopus.energy/help-and-faqs/articles/successful-power-down-session-weekend-happy-hours/)
- [Home Assistant API implementation](https://github.com/BottlecapDave/HomeAssistant-OctopusEnergy/blob/2846b2847b043f65192ce4786ca94fdc65eea8cf/custom_components/octopus_energy/api_client/__init__.py)
- [GOV.UK bank holidays](https://www.gov.uk/bank-holidays.json)

## Reading diagnostics

Under Past Power Downs, choose Reading diagnostics, select a completed session and press Check readings. This compares meter consumption, half-hour Home Mini readings and one-minute Home Mini readings for two windows starting at the session start. The second window extends 30 minutes past the end. Mini readings are grouped by their timestamps in UK time. The check runs on demand and never changes savings or official results.
