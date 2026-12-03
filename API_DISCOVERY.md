# API Discovery

## Target

Bid.cars vehicle auction search: https://bid.cars

## Selected API (primary)

- Search: `GET https://bid.cars/app/search/request`
- Archived search: `GET https://bid.cars/app/search/archived/request`

## Request contract (live-verified 2026-12-03)

- Method: GET.
- Search page URL: `https://bid.cars/en/search/results?...`; archived: `https://bid.cars/en/search/archived/results?...`.
- API path: `/app/search/request`; archived: `/app/search/archived/request`.
- Query params: `search-type`, `status`, `type`, `make`, `model`, `year-from`, `year-to`, `auction-type`, `page`.
- Verified status values: `All`, `Active`, `Live`, `Ended`, `Fast-buy`.
- Verified auction types: `All`, `Copart`, `IAAI`.
- Auth: none.
- Headers: `accept: */*`, `x-requested-with: XMLHttpRequest`, `referer` set to the search results URL. TLS and HTTP/2 fingerprint come from the impit browser profile.
- Response content type is `text/html`, but the body is JSON. Parse the body, not the content type.
- Cloudflare: challenged IPs receive `403` with a "Just a moment" HTML page. A real browser clears the JS challenge; impit cannot run JavaScript, so recovery rotates to a new proxy session (new exit IP) and a new browser profile.

## Response shape

Top level: `current_page`, `data[50]`, `first_page_url`, `from`, `next_page_url`, `path`, `per_page`, `prev_page_url`, `to`.

Record fields observed:

`loss_type`, `primary_damage`, `start_code`, `seller`, `seller_long`, `seller_trusted`, `has_video`, `has_360_view`, `name`, `name_long`, `tag`, `lot`, `vin`, `type`, `sold_before`, `odometer`, `odometer_substr`, `odometer_km_substr`, `location`, `sale_document`, `sale_document_external`, `sale_document_external_status`, `sale_document_state`, `sale_document_split`, `title_has_lien`, `start_code_color`, `prebid_close_time_lang.{en,pl,ua,ru}`, `time_left`, `time_left_formatted`, `prebid_price`, `final_bid`, `final_bid_formatted`, `buy_now_close_time`, `buy_now_price`, `status`, `search_status`, `video_url`, `view_360_url`, `estimated_min`, `estimated_max`, `specs.{key_info,transmission,hybrid,fuel_type,drive_type,engine_rendered}`, `img.{img_1..img_5}`, `img_large.{img_1..img_21}`.

First record (values shortened):

```json
{
  "lot": "0-46739761",
  "vin": "5YMKW8C56H0U71716",
  "name_long": "2017 BMW X6, X6 M",
  "tag": "2017-BMW-X6-5YMKW8C56H0U71716",
  "location": "Port Murray (NJ)",
  "sale_document_external": "CLEAR (New Jersey)",
  "prebid_price": "$2,250",
  "time_left": 19962,
  "estimated_min": 5210,
  "estimated_max": 9480,
  "specs": { "engine_rendered": "4.4L, 8 cyl., 567HP", "drive_type": 2 }
}
```

## Pagination (live-verified 2026-12-03)

- `page=1`, `page=2`, `page=3`: 200, 50 records each, distinct first lot, `next_page_url` increments.
- Stop when `data[]` is empty, `next_page_url` is missing, `max_pages` is reached, `results_wanted` is reached, or the 180 s run budget expires.

## URL shapes

| Input | Verified result |
|---|---|
| Broad `/en/search/results?...` | 200, 50 records |
| Filtered `make=Toyota&model=Camry&year-from=2015&year-to=2020` | 200, 50 records |
| Archived `/en/search/archived/results?...` | 200, 50 records |
| Direct API `/app/search/request?...&page=2` | 200, 50 records |
| `status=Live&auction-type=IAAI` | 200, 0 records (valid empty result) |
| Non-search URL | Falls back to the default broad search |

### Cloud URL matrix (build 1.0.9, 2026-12-03)

| Case | Records | Requests | Retries | Result |
|---|---:|---:|---:|---|
| Broad search | 5 | 2 | 1 | Pass |
| Filtered make/model/status/year | 5 | 12 | 11 | Pass |
| Archived search | 5 | 4 | 3 | Pass |
| Direct API URL with `page=2` | 5 | 1 | 0 | Pass |
| `status=Live&auction-type=IAAI` | 0 | 3 | 2 | Pass (valid empty result) |
| Lot URL fallback | 5 | 1 | 0 | Pass |

## Field mapping

| Dataset field | Source |
|---|---|
| `title` | `name_long` or `name` |
| `title_short` | `name` |
| `url` | `https://bid.cars/en/lot/<lot>/<tag>` |
| `lot`, `tag`, `vin` | same names |
| `year` | first 4-digit year in the title |
| `location`, `seller`, `seller_code`, `seller_trusted` | `location`, `seller_long`/`seller`, `seller`, `seller_trusted` |
| `search_status`, `status_code` | `search_status`, `status` |
| `loss_type`, `primary_damage`, `start_code`, `start_code_color` | same names |
| `odometer`, `odometer_label`, `odometer_km_label` | `odometer`, `odometer_substr`, `odometer_km_substr` |
| `sale_document`, `sale_document_raw`, `sale_document_state`, `sale_document_status`, `sale_document_split` | `sale_document_external`/`sale_document`, `sale_document`, `sale_document_state`, `sale_document_external_status`, `sale_document_split` |
| `title_has_lien`, `title_has_lien_code` | `title_has_lien` |
| `prebid_close_time`, `buy_now_close_time`, `time_left_seconds`, `time_left_formatted` | `prebid_close_time_lang.en`, `buy_now_close_time`, `time_left`, `time_left_formatted` |
| `prebid_price`, `final_bid`, `final_bid_raw`, `buy_now_price` | same names (formatted value preferred where present) |
| `estimated_min`, `estimated_max` | `estimated_min`, `estimated_max` |
| `has_video`, `video_url`, `has_360_view`, `view_360_url` | same names |
| `images`, `image_count` | `img_large` then `img`, deduplicated, numeric image order |
| `specs` | `specs.key_info`, `specs.transmission`, `specs.hybrid`, `specs.fuel_type`, `specs.drive_type`, `specs.engine_rendered` |

## Browser profile matrix (2026-12-01, local residential IP)

| Profiles | Result |
|---|---|
| `chrome`, `chrome124`-`chrome151`, `firefox`, `firefox128`-`firefox158`, `ios18`, `okhttp4/5` | 200, 50 records |
| `chrome100`, `chrome104`, `chrome110`, `chrome116` | 403 Cloudflare challenge |

Default ladder: `chrome, firefox144, chrome142, ios18, firefox158`. Override with `BIDCARS_BROWSER_PROFILES`.

On 2026-12-03 the same local IP was served a JS challenge for every impit profile while a real Chrome session cleared it. Impit cannot execute the challenge, so a run depends on finding a clean residential exit IP.

## Recovery policy

- 20 attempts per request. Each attempt rotates the browser profile and the proxy session (the session ID uses word characters only; Apify rejects hyphens).
- A challenged IP is replaced immediately (300-800 ms jitter); exponential backoff is reserved for 429 and 5xx. `Retry-After` is honored up to 10 s.
- A 200 response with a non-JSON body counts as a challenge.
- Retry lines are `log.debug`; a run that retried ends with one `Request health` line.
- 200 s run budget; saved listings are kept when a later page fails (`partial: true`).
- Invalid proxy options are skipped instead of ending the run.

## Rejected candidates

- `/app/search/fast/<term>`: returns an error for tested terms.
- `/app/search/toolbar/en` as a primary source: filter metadata, not listings.
- HTML scraping of the results page: the page is server-rendered but the JSON endpoint is richer and paginates cleanly.
- Keyword and location post-filters: removed. The URL already carries Bid.cars filters, and the toolbar lookup added a 900 KB request and a failure point.

## Failure log

| Date | Evidence | Cause | Fix |
|---|---|---|---|
| 2026-12-01 | Cloud run build `Dbx8ccP3OHbEeSVq9`: two failed attempts before success on pages 1 and 4 | Challenged exit IP | Retry with a new session; retries moved to DEBUG |
| 2026-12-01 | Profile matrix | Chrome 100-116 challenged | Modern profile ladder |
| 2026-12-01 | Cloud run `UcBVIRUlF0gzttihd`, build `0FR3jKEEMCelHO1Ea`: 6 requests, 2 retries, 1 recovered, 200 items in 9.8 s | Challenged profiles `chrome` and `firefox144` | Recovered on `chrome142` |
| 2026-12-03 | Public build `0.0.4` (the previous patch) still failed for users | Keyword lookup could end a run; 4 attempts; no run budget; no XHR headers | URL-only input, 5 attempts, 180 s budget, browser-coherent headers |
| 2026-12-03 | Build `1.0.6`, run `wh9dUtubBNgAEFtb7`: `Expected string sessionId to match /^[\w._~]+$/, got bidcars-mx7bng3x-5` | Apify proxy session IDs reject hyphens | Session ID uses underscores |
| 2026-12-03 | Build `1.0.7`: broad, archived, page-2 and fallback URLs passed; the filtered run lost five challenged IPs in a row and failed | Five fresh IPs were not enough for a long bad-IP streak | Raised to 10 attempts and added a deadline |
| 2026-12-03 | Build `1.0.8`: page-2 still failed after 10 challenged IPs | Backoff wasted the budget between challenge retries | Raised to 20 attempts and made challenge retries immediate |
| 2026-12-03 | Build `1.0.9`, six URL shapes: broad 5 items, filtered 5, archived 5, direct page-2 5, live+IAAI 0 (valid empty), lot-URL fallback 5. Filtered recovered after 11 challenged IPs | Confirms challenge rotation works within the 200 s budget | Current build |
| 2026-12-03 | Public actor build attempt from the verification account | `Insufficient permissions for the Actor` | The public actor needs one build under its owner account; the Git source is up to date |
