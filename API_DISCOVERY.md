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
- The actor runtime still succeeds with direct HTTP requests when using `impit` (Chrome profile) plus normal browser-like headers.
- `proxyConfiguration` remains optional and is supported for users who need more stable cloud or local runs.
- The actor can remain fully HTTP-based. A browser fallback was not required.