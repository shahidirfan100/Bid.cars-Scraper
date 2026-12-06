import { Actor, Dataset, log } from 'apify';
import { Impit } from 'impit';

const BASE_URL = 'https://bid.cars';
const SEARCH_PATH = '/app/search/request';
const ARCHIVED_SEARCH_PATH = '/app/search/archived/request';
const RESULTS_PATH = '/en/search/results';
const ARCHIVED_RESULTS_PATH = '/en/search/archived/results';

const DEFAULT_RESULTS_WANTED = 20;
const DEFAULT_MAX_PAGES = 2;
const PAGE_SIZE = 50;
const BATCH_SIZE = 50;
const MAX_ATTEMPTS = 20;
const REQUEST_TIMEOUT_MS = 15000;
const RUN_BUDGET_MS = 200000;
const MAX_RESULTS_WANTED = 1000;
const MAX_PAGES_LIMIT = 100;
const RETRYABLE_STATUS = new Set([403, 408, 409, 425, 429]);

const DEFAULT_SEARCH_PARAMS = Object.freeze({
    'search-type': 'filters',
    status: 'All',
    type: 'Automobile',
    make: 'All',
    model: 'All',
    'year-from': '1900',
    'year-to': '2027',
    'auction-type': 'All',
});

// Chrome 100-116 fingerprints receive a Cloudflare challenge; these modern profiles pass.
const BROWSER_PROFILES = (() => {
    const fromEnv = String(process.env.BIDCARS_BROWSER_PROFILES || '')
        .split(',')
        .map((profile) => profile.trim())
        .filter(Boolean);
    return fromEnv.length ? fromEnv : ['chrome', 'firefox144', 'chrome142', 'ios18', 'firefox158'];
})();

const sleep = (ms) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

const toInteger = (value, fallback, min, max) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(numeric)));
};

const cleanSpace = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
const isObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));

const parseJson = (text) => {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
};

const cleanUrl = (value) =>
    String(value == null ? '' : value)
        .trim()
        .replace(/&amp;/gi, '&')
        .replace(/^["']|["']$/g, '')
        .trim();

const firstValue = (...values) => {
    for (const value of values) {
        if (value === null || value === undefined) continue;
        const text = String(value).trim();
        if (!text || text === '---' || text.toLowerCase() === 'null') continue;
        return value;
    }
    return undefined;
};

const numberOrUndefined = (value) => {
    if (value === null || value === undefined || value === '') return undefined;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : undefined;
};

const numberOrRaw = (value) => {
    if (value === null || value === undefined || value === '') return undefined;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : value;
};

const toBool = (value) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true' || normalized === '1') return true;
        if (normalized === 'false' || normalized === '0') return false;
    }
    return undefined;
};

const prune = (value) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed || trimmed === '---' || trimmed.toLowerCase() === 'null') return undefined;
        return trimmed;
    }
    if (Array.isArray(value)) {
        const items = value.map(prune).filter((item) => item !== undefined);
        return items.length ? items : undefined;
    }
    if (isObject(value)) {
        const entries = Object.entries(value)
            .map(([key, entryValue]) => [key, prune(entryValue)])
            .filter(([, entryValue]) => entryValue !== undefined);
        return entries.length ? Object.fromEntries(entries) : undefined;
    }
    return value;
};

const extractYear = (title) => {
    const match = String(title || '').match(/\b(19\d{2}|20\d{2})\b/);
    return match ? Number(match[1]) : undefined;
};

const buildLotUrl = (lot, tag) => {
    if (!lot) return undefined;
    return tag ? `${BASE_URL}/en/lot/${lot}/${tag}` : `${BASE_URL}/en/lot/${lot}`;
};

const imageOrder = (left, right) => {
    const a = Number(String(left).replace(/\D+/g, ''));
    const b = Number(String(right).replace(/\D+/g, ''));
    if (Number.isFinite(a) && Number.isFinite(b)) return a - b;
    return String(left).localeCompare(String(right), 'en');
};

const collectImages = (record) => {
    const seen = new Set();
    const images = [];
    for (const source of [record && record.img_large, record && record.img]) {
        if (!isObject(source)) continue;
        const entries = Object.entries(source).sort(([left], [right]) => imageOrder(left, right));
        for (const [, value] of entries) {
            const url = cleanSpace(value);
            if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
            seen.add(url);
            images.push(url);
        }
    }
    return images;
};

const normalizeListing = (record) => {
    if (!isObject(record)) return undefined;
    const lot = firstValue(record.lot);
    const vin = firstValue(record.vin);
    const title = firstValue(record.name_long, record.name);
    if (!lot && !vin && !title) return undefined;

    const images = collectImages(record);
    const normalized = {
        title,
        title_short: firstValue(record.name),
        url: buildLotUrl(lot, firstValue(record.tag)),
        lot,
        tag: firstValue(record.tag),
        vin,
        year: extractYear(title),
        location: firstValue(record.location),
        seller: firstValue(record.seller_long, record.seller),
        seller_code: firstValue(record.seller),
        seller_trusted: toBool(record.seller_trusted),
        search_status: firstValue(record.search_status),
        status_code: numberOrRaw(record.status),
        sold_before: toBool(record.sold_before),
        loss_type: firstValue(record.loss_type),
        primary_damage: firstValue(record.primary_damage),
        start_code: firstValue(record.start_code),
        start_code_color: firstValue(record.start_code_color),
        odometer: numberOrUndefined(record.odometer),
        odometer_label: numberOrUndefined(record.odometer_substr),
        odometer_km_label: numberOrUndefined(record.odometer_km_substr),
        sale_document: firstValue(record.sale_document_external, record.sale_document),
        sale_document_raw: firstValue(record.sale_document),
        sale_document_state: firstValue(record.sale_document_state),
        sale_document_status: firstValue(record.sale_document_external_status),
        sale_document_split: firstValue(record.sale_document_split),
        title_has_lien: toBool(record.title_has_lien),
        title_has_lien_code: numberOrUndefined(record.title_has_lien),
        prebid_close_time: record.prebid_close_time_lang ? firstValue(record.prebid_close_time_lang.en) : undefined,
        buy_now_close_time: firstValue(record.buy_now_close_time),
        time_left_seconds: numberOrUndefined(record.time_left),
        time_left_formatted: firstValue(record.time_left_formatted),
        prebid_price: firstValue(record.prebid_price),
        final_bid: firstValue(record.final_bid_formatted, record.final_bid),
        final_bid_raw: firstValue(record.final_bid),
        buy_now_price: firstValue(record.buy_now_price),
        estimated_min: numberOrUndefined(record.estimated_min),
        estimated_max: numberOrUndefined(record.estimated_max),
        has_video: toBool(record.has_video),
        video_url: firstValue(record.video_url),
        has_360_view: toBool(record.has_360_view),
        view_360_url: firstValue(record.view_360_url),
        image_count: images.length || undefined,
        images,
        specs: record.specs
            ? {
                  key_info: firstValue(record.specs.key_info),
                  transmission_code: numberOrRaw(record.specs.transmission),
                  hybrid: toBool(record.specs.hybrid),
                  fuel_type_code: numberOrRaw(record.specs.fuel_type),
                  drive_type_code: numberOrRaw(record.specs.drive_type),
                  engine: firstValue(record.specs.engine_rendered),
              }
            : undefined,
    };

    return prune(normalized) || {};
};

const normalizeProxy = (value) => {
    if (!isObject(value)) return undefined;
    const useApifyProxy =
        value.useApifyProxy === true || value.useApifyProxy === 1 || value.useApifyProxy === 'true';
    const proxyUrls = Array.isArray(value.proxyUrls)
        ? value.proxyUrls.filter((url) => typeof url === 'string' && url.trim()).map((url) => url.trim())
        : [];
    const apifyProxyGroups = Array.isArray(value.apifyProxyGroups)
        ? value.apifyProxyGroups.filter((group) => typeof group === 'string' && group.trim())
        : [];
    if (!useApifyProxy && !proxyUrls.length) return undefined;
    const normalized = { useApifyProxy };
    if (proxyUrls.length) normalized.proxyUrls = proxyUrls;
    if (apifyProxyGroups.length) normalized.apifyProxyGroups = apifyProxyGroups;
    return normalized;
};

const normalizeInput = (raw) => ({
    url: cleanUrl(raw.url),
    resultsWanted: toInteger(raw.results_wanted, DEFAULT_RESULTS_WANTED, 1, MAX_RESULTS_WANTED),
    maxPages: toInteger(raw.max_pages, DEFAULT_MAX_PAGES, 1, MAX_PAGES_LIMIT),
    proxy: normalizeProxy(raw.proxyConfiguration),
});

const parseSearch = (inputUrl) => {
    let parsed;
    try {
        parsed = new URL(inputUrl || BASE_URL, BASE_URL);
    } catch {
        parsed = new URL(BASE_URL);
    }

    const archived = parsed.pathname.includes('/archived/');
    const params = new URLSearchParams(parsed.search);
    const initialPage = toInteger(params.get('page'), 1, 1, MAX_PAGES_LIMIT);
    params.delete('page');
    for (const [key, defaultValue] of Object.entries(DEFAULT_SEARCH_PARAMS)) {
        if (!cleanSpace(params.get(key))) params.set(key, defaultValue);
    }

    return {
        archived,
        pathname: archived ? ARCHIVED_SEARCH_PATH : SEARCH_PATH,
        params,
        initialPage,
    };
};

const pageUrl = (search, page) => {
    const url = new URL(search.pathname, BASE_URL);
    const params = new URLSearchParams(search.params);
    params.set('page', String(page));
    url.search = params.toString();
    return url.toString();
};

const refererFor = (search) => {
    const url = new URL(search.archived ? ARCHIVED_RESULTS_PATH : RESULTS_PATH, BASE_URL);
    const params = new URLSearchParams(search.params);
    params.delete('page');
    url.search = params.toString();
    return url.toString();
};

const stats = { requests: 0, retries: 0, recovered: 0, blocked: {} };
let profileIndex = 0;
let session = null;
let sessionCount = 0;

const activeProfile = () => BROWSER_PROFILES[profileIndex % BROWSER_PROFILES.length];

const rotateProfile = () => {
    profileIndex += 1;
    session = null;
};

const getSession = async (proxy) => {
    if (session) return session;
    sessionCount += 1;
    const profile = activeProfile();
    // Proxy session IDs allow word characters only; a hyphen is rejected by the Apify SDK.
    const proxyUrl = proxy ? await proxy.newUrl(`bidcars_${Date.now().toString(36)}_${sessionCount}`) : undefined;
    session = { client: new Impit({ browser: profile, proxyUrl, timeout: REQUEST_TIMEOUT_MS }), profile };
    return session;
};

const attemptFetch = async (url, proxy, referer) => {
    const active = await getSession(proxy);
    stats.requests += 1;
    const response = await active.client.fetch(url, {
        headers: {
            accept: '*/*',
            'x-requested-with': 'XMLHttpRequest',
            referer,
        },
    });
    const text = await response.text();
    const data = parseJson(text);

    if (!response.ok || data === undefined) {
        const error = new Error(response.ok ? 'Cloudflare challenge page instead of JSON' : `HTTP ${response.status}`);
        error.status = response.status;
        error.blocked = response.ok || response.status === 403;
        error.retryAfter = response.headers.get('retry-after');
        error.profile = active.profile;
        throw error;
    }

    return data;
};

const fetchJson = async (url, proxy, referer, label, deadline) => {
    let lastError;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        if (Date.now() > deadline) break;
        try {
            const data = await attemptFetch(url, proxy, referer);
            if (attempt > 1) stats.recovered += 1;
            return data;
        } catch (error) {
            lastError = error;
            const { status } = error;
            const retryable = error.blocked || !status || status >= 500 || RETRYABLE_STATUS.has(status);

            if (error.blocked) {
                const profile = error.profile || activeProfile();
                stats.blocked[profile] = (stats.blocked[profile] || 0) + 1;
            }

            if (!retryable || attempt >= MAX_ATTEMPTS) break;

            rotateProfile();
            stats.retries += 1;

            const retryAfterSeconds = Number(error.retryAfter);
            let waitMs;
            if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
                waitMs = Math.min(retryAfterSeconds * 1000, 10000);
            } else if (error.blocked) {
                // A challenged IP is replaced, not throttled; backoff would only waste the run budget.
                waitMs = 300 + Math.floor(Math.random() * 500);
            } else {
                waitMs = Math.min(1000 * 2 ** (attempt - 1), 8000);
            }

            if (Date.now() + waitMs > deadline) break;

            log.debug(`${label} retry`, {
                attempt,
                status: status || undefined,
                nextProfile: activeProfile(),
                waitMs,
            });
            await sleep(waitMs + Math.floor(Math.random() * 400));
        }
    }

    const error = new Error(lastError && lastError.message ? lastError.message : `${label} failed`);
    error.status = lastError && lastError.status;
    error.blocked = Boolean(lastError && lastError.blocked);
    throw error;
};

const logRequestHealth = () => {
    if (!stats.requests) return;
    const blocked = Object.entries(stats.blocked).filter(([, count]) => count > 0);
    const health = {
        requests: stats.requests,
        retries: stats.retries,
        recovered: stats.recovered,
        activeProfile: activeProfile(),
        blockedByProfile: blocked.length ? Object.fromEntries(blocked) : undefined,
    };
    if (stats.retries) {
        log.info('Request health', health);
    } else {
        log.debug('Request health', health);
    }
};

const ensureProxy = async (config) => {
    if (config && !Actor.isAtHome() && config.useApifyProxy && !process.env.APIFY_PROXY_PASSWORD && !process.env.APIFY_TOKEN) {
        return undefined;
    }

    if (config) {
        try {
            return await Actor.createProxyConfiguration(config);
        } catch (error) {
            log.warning('Proxy configuration failed; continuing without proxy', { cause: error.message });
            return undefined;
        }
    }

    if (!Actor.isAtHome()) return undefined;

    // Bid.cars answers 403 to datacenter IPs, so an unproxied cloud run cannot work.
    log.warning('No proxy configured; using Apify Residential proxy because Bid.cars blocks datacenter IPs.');
    try {
        return await Actor.createProxyConfiguration({ useApifyProxy: true, apifyProxyGroups: ['RESIDENTIAL'] });
    } catch (error) {
        log.warning('Residential proxy could not be created; continuing without proxy', { cause: error.message });
        return undefined;
    }
};

const flush = async (pending) => {
    if (!pending.length) return 0;
    const items = pending.splice(0, pending.length);
    await Dataset.pushData(items);
    return items.length;
};

await Actor.init();

try {
    const input = normalizeInput((await Actor.getInput()) || {});
    const proxy = await ensureProxy(input.proxy);

    const search = parseSearch(input.url);
    const referer = refererFor(search);

    log.info('Starting Bid.cars scrape', {
        hasUrl: Boolean(input.url),
        archived: search.archived,
        resultsWanted: input.resultsWanted,
        maxPages: input.maxPages,
        usedProxy: Boolean(proxy),
    });

    const seen = new Set();
    const pending = [];
    const startedAt = Date.now();
    let savedCount = 0;
    let visitedPages = 0;
    let partial = false;
    let page = search.initialPage;
    let url = pageUrl(search, page);

    while (url && savedCount < input.resultsWanted && visitedPages < input.maxPages) {
        if (Date.now() - startedAt > RUN_BUDGET_MS) {
            partial = true;
            log.warning('Run time budget reached; returning partial results', { savedCount, visitedPages });
            break;
        }

        visitedPages += 1;
        let response;
        try {
            response = await fetchJson(url, proxy, referer, `Page ${page}`, startedAt + RUN_BUDGET_MS);
        } catch (error) {
            if (savedCount + pending.length > 0) {
                partial = true;
                log.warning('Page failed; keeping collected results', {
                    page, savedCount, pendingCount: pending.length, cause: error.message,
                });
                break;
            }
            throw error;
        }

        if (!Array.isArray(response?.data)) {
            const message = `Page ${page}: Bid.cars response is missing a valid data array`;
            if (savedCount + pending.length === 0) throw new Error(message);
            partial = true;
            log.warning(message, { savedCount, pendingCount: pending.length });
            break;
        }
        const records = response.data;
        if (!records.length) {
            log.info('Page returned no records', { page });
            break;
        }

        let pageMatches = 0;
        for (const record of records) {
            let listing;
            try {
                listing = normalizeListing(record);
            } catch (error) {
                log.debug('Skipped unparsable record', { page, message: error.message });
                continue;
            }

            const key = listing && (listing.lot || listing.vin || listing.url);
            if (!key || seen.has(key)) continue;

            seen.add(key);
            pending.push(listing);
            pageMatches += 1;

            if (pending.length >= BATCH_SIZE || savedCount + pending.length >= input.resultsWanted) {
                savedCount += await flush(pending);
            }
            if (savedCount >= input.resultsWanted) break;
        }

        if (visitedPages === 1 || visitedPages % 5 === 0 || savedCount >= input.resultsWanted) {
            log.info('Progress update', { visitedPages, pageMatches, savedCount });
        }

        if (savedCount >= input.resultsWanted || visitedPages >= input.maxPages) break;

        const nextUrl =
            response && typeof response.next_page_url === 'string' && response.next_page_url.startsWith(`${BASE_URL}/app/search/`)
                ? response.next_page_url
                : undefined;
        if (!nextUrl && records.length < PAGE_SIZE) break;

        let nextPage = page + 1;
        if (nextUrl) {
            try {
                nextPage = toInteger(new URL(nextUrl).searchParams.get('page'), page + 1, 1, MAX_PAGES_LIMIT);
            } catch {
                nextPage = page + 1;
            }
        }
        page = nextPage;
        url = nextUrl || pageUrl(search, page);
    }

    if (pending.length) savedCount += await flush(pending);

    if (!savedCount) {
        log.warning('No listings matched the URL filters', { visitedPages, archived: search.archived });
    }

    log.info('Finished Bid.cars scrape', {
        savedCount,
        visitedPages,
        resultsWanted: input.resultsWanted,
        usedProxy: Boolean(proxy),
        archived: search.archived,
        partial,
    });
} catch (error) {
    if (error.blocked || error.status === 403) {
        log.warning('Bid.cars blocked every attempt. Retry the run, change the proxy group, or set BIDCARS_BROWSER_PROFILES.');
    }
    if (/CONNECT tunnel|proxy/i.test(error.message || '')) {
        log.warning('The proxy connection failed repeatedly. Retry the run or change the proxy group.');
    }
    log.exception(error, 'Bid.cars actor failed');
    process.exitCode = 1;
} finally {
    logRequestHealth();
    await Actor.exit({ exitCode: process.exitCode ?? 0 });
}
