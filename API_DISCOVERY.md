# API Discovery

## Existing Actor Audit

- Current actor goal: collect Bid.cars vehicle search results into structured dataset items.
- Existing extracted fields before this pass: vehicle title, lot, VIN, location, seller, status, damage, odometer, sale document, pricing, media links, and selected specs.
- Missing high-value fields that were available from the source but not consistently mapped: `title_short`, `seller_code`, `sold_before`, `start_code_color`, `odometer_label`, `odometer_km_label`, `sale_document_raw`, `sale_document_state`, `sale_document_status`, `sale_document_split`, `title_has_lien`, `buy_now_close_time`, `final_bid_raw`, and `image_count`.

## URLScan Findings

- URLScan public domain search for `bid.cars` returned existing public scans for the homepage.
- Those scans confirmed the site is fronted by Cloudflare and were useful for verifying the target domain, but they did not expose the search-results request chain because they were homepage scans rather than filtered search-page scans.
- Unauthenticated submission of a new public scan for a search-results URL returned `401 No API key supplied`, so search-specific capture could not be reproduced through the public submission endpoint from this environment.

## Candidate Sources Reviewed

### Candidate 1
- Endpoint: `https://bid.cars/app/search/request?...`
- Method: `GET`
- Auth: None in actor runtime
- Pagination: `page` query parameter and `next_page_url` in response
- Direct HTTP support: Yes, works with `got-scraping` in the actor runtime
- Rich fields: vehicle identity, pricing, timing, damage, seller, sale document, specs, image groups, video, and 360-view links

### Candidate 2
- Endpoint: `https://bid.cars/app/search/toolbar/en`
- Method: `GET`
- Auth: None in actor runtime
- Pagination: None
- Direct HTTP support: Yes
- Rich fields: metadata for makes, models, years, categories, and filters
- Limitation: useful for catalog metadata, but not the actual auction result dataset needed by this actor

### Candidate 3
- Endpoint pattern: `https://bid.cars/app/search/fast/<term>`
- Method: `GET`
- Auth: None
- Result: returned error response for tested search terms
- Limitation: not suitable as the primary collection source

## Selected API

- Endpoint: `https://bid.cars/app/search/request`
- Method: `GET`
- Auth: None in actor runtime
- Pagination: `page` query parameter and `next_page_url`
- Fields available:
  - `buy_now_close_time`
  - `buy_now_price`
  - `estimated_max`
  - `estimated_min`
  - `final_bid`
  - `final_bid_formatted`
  - `has_360_view`
  - `has_video`
  - `img`
  - `img_large`
  - `location`
  - `loss_type`
  - `lot`
  - `name`
  - `name_long`
  - `odometer`
  - `odometer_km_substr`
  - `odometer_substr`
  - `prebid_close_time_lang`
  - `prebid_price`
  - `primary_damage`
  - `sale_document`
  - `sale_document_external`
  - `sale_document_external_status`
  - `sale_document_split`
  - `sale_document_state`
  - `search_status`
  - `seller`
  - `seller_long`
  - `seller_trusted`
  - `sold_before`
  - `specs.drive_type`
  - `specs.engine_rendered`
  - `specs.fuel_type`
  - `specs.hybrid`
  - `specs.key_info`
  - `specs.transmission`
  - `start_code`
  - `start_code_color`
  - `status`
  - `tag`
  - `time_left`
  - `time_left_formatted`
  - `title_has_lien`
  - `video_url`
  - `view_360_url`
- Field count: more than 40 top-level and nested fields, exceeding the earlier normalized mapping.

## Selection Score

| Score Factor | Points |
|---|---:|
| Returns JSON directly | 30 |
| Has more than 15 unique fields | 25 |
| No auth required | 20 |
| Has pagination support | 15 |
| Matches or extends current fields | 10 |
| **Total** | **100** |

## Why Other Candidates Were Rejected

- `app/search/toolbar/en` was rejected as the primary source because it provides filter metadata instead of listing-level auction results.
- `app/search/fast/<term>` was rejected because the tested response was an error and it does not provide the result payload needed for dataset output.
- Homepage URLScan captures were rejected as primary evidence for the request format because they did not include the filtered search-result flow.

## Runtime Notes

- Plain PowerShell `Invoke-RestMethod` requests from this environment received a Cloudflare challenge page.
- The actor runtime succeeds with direct HTTP requests using `impit` browser profiles plus normal browser-like headers. The profile matrix below records which fingerprints are accepted.
- `proxyConfiguration` remains optional and is supported for users who need more stable cloud or local runs.
- The actor can remain fully HTTP-based. A browser fallback was not required.
## Request Flow

1. `GET https://bid.cars/app/search/request?...&page=N` through impit. The response is JSON with `data[]` and `next_page_url`.
2. Each record is normalized, deduplicated by lot/VIN/URL, and pushed in batches of 50.
3. Pagination follows `next_page_url`; when it is absent but a full page of 50 arrived, the actor requests `page=N+1`.

Single points of failure: the Cloudflare challenge on the search endpoint, and the pagination cursor. The cursor has a page-number fallback; the challenge has bounded re-requests with a new TLS profile and a new proxy session.

## Browser Profile Matrix

Measured 2026-12-01 from a local residential IP with no proxy, one request per profile against `/app/search/request?...&page=1`:

| Profiles | HTTP | Result |
|---|---|---|
| `chrome`, `chrome151`, `chrome142`, `chrome136`, `chrome131`, `chrome125`, `chrome124` | 200 | JSON, 50 records |
| `firefox`, `firefox158`, `firefox144`, `firefox135`, `firefox128` | 200 | JSON, 50 records |
| `ios18`, `okhttp5`, `okhttp4` | 200 | JSON, 50 records |
| `chrome116`, `chrome110`, `chrome104`, `chrome100` | 403 | Cloudflare challenge (~6.6 KB HTML) |

Default ladder: `chrome, firefox144, chrome142, ios18, firefox158`. Legacy Chrome profiles are excluded. Override the ladder with `BIDCARS_BROWSER_PROFILES=chrome,firefox144` when diagnosing a future block.

## Request Recovery

- 4 attempts per request. Each attempt rotates the browser profile and opens a fresh proxy session, which gives a new exit IP.
- Backoff is 1s, 2s, 4s (capped at 8s) plus jitter; `Retry-After` is honored up to 10s.
- A 200 response with a non-JSON body is treated as a Cloudflare challenge, not as data.
- Retry lines are `log.debug`, so a normal INFO run shows none. A run that needed retries ends with one `INFO Request health` line reporting `requests`, `retries`, `recovered`, `activeProfile`, and `blockedByProfile`.
- A page that still fails after 4 attempts keeps items already saved and ends with `partial: true`; the run fails only when nothing was saved.
- The toolbar metadata promise is cleared on failure, so one transient error does not poison later calls.

## Failure Log

| Date | Evidence | Cause | Action |
|---|---|---|---|
| 2026-12-01 | Cloud run build `Dbx8ccP3OHbEeSVq9`, Residential proxy: pages 1 and 4 each logged two failed attempts before succeeding | The exit IP was challenged; the retry used a fresh session | Retries moved to DEBUG, profile rotation added alongside IP rotation, `Request health` summarizes the run |
| 2026-12-01 | Profile matrix above | Cloudflare rejects Chrome 100-116 fingerprints | Ladder uses modern profiles only; env override added for diagnosis |
| 2026-12-01 | Induced block: `BIDCARS_BROWSER_PROFILES=chrome100,chrome110,firefox144` | First two profiles challenged | Recovered on attempt 3 with no WARN lines; 3 requests, 2 retries, 1 recovered |
| 2026-12-01 | Induced hard block: three challenged profiles | Every attempt challenged | Run exits 1 with a 403 message naming the profile lever; 4 requests, 3 retries |
| 2026-12-01 | Cloud verification run `UcBVIRUlF0gzttihd` (build `0FR3jKEEMCelHO1Ea`, Residential proxy, 200 results): 6 requests, 2 retries, 1 recovered, blocked `chrome` and `firefox144`, finished on `chrome142` | Same input earlier logged two WARN retries per affected page | Run SUCCEEDED with 200 items in 9.8s and no WARN lines |
