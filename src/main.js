import { Actor, Dataset, log } from 'apify';
import { Impit } from 'impit';

const BASE_URL = 'https://bid.cars';
const TOOLBAR_URL = `${BASE_URL}/app/search/toolbar/en`;
const DEFAULT_SEARCH_PATH = '/app/search/request';
const DEFAULT_RESULTS_WANTED = 20;
const DEFAULT_MAX_PAGES = 2;
const BATCH_SIZE = 50;
const MAX_REQUEST_ATTEMPTS = 4;
// Chrome 100-116 fingerprints are challenged by Cloudflare (403); the profiles below pass.
const DEFAULT_BROWSER_PROFILES = ['chrome', 'firefox144', 'chrome142', 'ios18', 'firefox158'];
const BROWSER_PROFILES = String(process.env.BIDCARS_BROWSER_PROFILES || '')
    .split(',')
    .map((profile) => profile.trim())
    .filter(Boolean);
const PROFILE_LADDER = BROWSER_PROFILES.length ? BROWSER_PROFILES : DEFAULT_BROWSER_PROFILES;
const RETRYABLE_STATUS = new Set([403, 408, 409, 425, 429]);
const SEARCH_TEXT_KEYS = ['keyword', 'query', 'q', 'search', 'text'];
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

let toolbarEntriesPromise;

const sleep = (ms) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

const hasObjectKeys = (value) => Boolean(value && typeof value === 'object' && Object.keys(value).length);

const cleanUrlCandidate = (value) => {
    if (typeof value !== 'string') {
        return '';
    }

    let cleaned = value
        .replace(/&amp;/gi, '&')
        .replace(/[\u200B-\u200D\uFEFF]/g, ' ')
        .trim();
    if (!cleaned) {
        return '';
    }

    const absoluteMatch = cleaned.match(/((?:https?:\/\/)?(?:www\.)?bid\.cars[^\s"'<>]*)/i);
    const relativeMatch = cleaned.match(
        /(\/(?:[a-z]{2}\/)?search\/results[^\s"'<>]*|\/app\/search\/(?:archived\/)?request[^\s"'<>]*)/i,
    );

    if (absoluteMatch) {
        cleaned = absoluteMatch[1];
    } else if (relativeMatch) {
        cleaned = relativeMatch[1];
    }

    cleaned = cleaned.replace(/^["']|["']$/g, '').replace(/[)\],.;!?]+$/g, '');

    if (cleaned.startsWith('//')) {
        cleaned = `https:${cleaned}`;
    }

    if (!/^https?:\/\//i.test(cleaned) && /bid\.cars/i.test(cleaned)) {
        cleaned = `https://${cleaned.replace(/^(?:https?:\/\/)?/i, '')}`;
    }

    if (cleaned.startsWith('/')) {
        cleaned = `${BASE_URL}${cleaned}`;
    }

    return cleaned;
};

const firstNonEmptyUrl = (input) => {
    const candidates = [
        input.url,
        input.startUrl,
        Array.isArray(input.startUrls)
            ? input.startUrls.find((value) => {
                  if (typeof value === 'string') {
                      return value.trim();
                  }

                  return typeof value?.url === 'string' && value.url.trim();
              })
            : undefined,
    ].map((value) => {
        if (typeof value === 'string') {
            return cleanUrlCandidate(value);
        }

        if (typeof value?.url === 'string') {
            return cleanUrlCandidate(value.url);
        }

        return '';
    });

    return candidates.find(Boolean) || '';
};

const normalizeText = (value) =>
    String(value || '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
const normalizeKeywordToken = (value) =>
    normalizeText(value)
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

const normalizePositiveInteger = (value, fallback) => {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue) || numericValue < 1) {
        return fallback;
    }

    return Math.floor(numericValue);
};

const sortObjectEntries = (object) =>
    Object.entries(object || {}).sort(([left], [right]) => left.localeCompare(right, 'en'));

const coerceBoolean = (value) => {
    if (typeof value === 'boolean') {
        return value;
    }

    if (typeof value === 'number') {
        return Boolean(value);
    }

    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true' || normalized === '1') {
            return true;
        }

        if (normalized === 'false' || normalized === '0') {
            return false;
        }
    }

    return undefined;
};

const pruneEmpty = (value) => {
    if (value === null || value === undefined) {
        return undefined;
    }

    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed || trimmed === '---' || trimmed.toLowerCase() === 'null') {
            return undefined;
        }

        return trimmed;
    }

    if (Array.isArray(value)) {
        const cleanedArray = value.map(pruneEmpty).filter((item) => item !== undefined);
        return cleanedArray.length ? cleanedArray : undefined;
    }

    if (typeof value === 'object') {
        const cleanedEntries = Object.entries(value)
            .map(([key, entryValue]) => [key, pruneEmpty(entryValue)])
            .filter(([, entryValue]) => entryValue !== undefined);

        return cleanedEntries.length ? Object.fromEntries(cleanedEntries) : undefined;
    }

    return value;
};

const extractYear = (title) => {
    const yearMatch = String(title || '').match(/\b(19\d{2}|20\d{2})\b/);
    return yearMatch ? Number(yearMatch[1]) : undefined;
};

const buildLotUrl = ({ lot, tag }) => {
    if (!lot) {
        return undefined;
    }

    return tag ? `${BASE_URL}/en/lot/${lot}/${tag}` : `${BASE_URL}/en/lot/${lot}`;
};

const collectImageUrls = (listing) => {
    const imageUrls = [];
    const imageSources = [listing?.img_large, listing?.img];

    for (const source of imageSources) {
        for (const [, value] of sortObjectEntries(source || {})) {
            if (typeof value === 'string' && value.trim()) {
                const normalized = value.trim();
                if (!imageUrls.includes(normalized)) {
                    imageUrls.push(normalized);
                }
            }
        }
    }

    return imageUrls;
};

const resolveRawInput = async () => (await Actor.getInput()) || {};

const normalizeProxyConfiguration = (value) => {
    if (!hasObjectKeys(value)) {
        return undefined;
    }

    const useApifyProxy = coerceBoolean(value.useApifyProxy);
    const proxyUrls = Array.isArray(value.proxyUrls)
        ? value.proxyUrls.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
        : [];
    const apifyProxyGroups = Array.isArray(value.apifyProxyGroups)
        ? value.apifyProxyGroups.filter((item) => typeof item === 'string' && item.trim())
        : [];

    if (!useApifyProxy && !proxyUrls.length) {
        return undefined;
    }

    return pruneEmpty({
        ...value,
        useApifyProxy,
        proxyUrls,
        apifyProxyGroups,
    });
};

const normalizeInput = (input) => ({
    url: firstNonEmptyUrl(input),
    keyword: String(input.keyword || '').trim(),
    location: String(input.location || '').trim(),
    resultsWanted: normalizePositiveInteger(input.results_wanted, DEFAULT_RESULTS_WANTED),
    maxPages: normalizePositiveInteger(input.max_pages, DEFAULT_MAX_PAGES),
    proxyConfiguration: normalizeProxyConfiguration(input.proxyConfiguration),
});

const extractSearchTextFromParams = (searchParams) => {
    for (const key of SEARCH_TEXT_KEYS) {
        const value = searchParams.get(key);
        if (typeof value === 'string' && value.trim()) {
            return value.trim();
        }
    }

    return '';
};

const parseBidCarsUrl = (inputUrl) => {
    const parsedUrl = inputUrl ? new URL(cleanUrlCandidate(inputUrl), BASE_URL) : new URL(BASE_URL);
    const searchParams = new URLSearchParams(parsedUrl.search);
    const initialPage = normalizePositiveInteger(searchParams.get('page'), 1);
    const derivedKeyword = extractSearchTextFromParams(searchParams);

    searchParams.delete('page');
    for (const key of SEARCH_TEXT_KEYS) {
        searchParams.delete(key);
    }

    const normalizedParams = new URLSearchParams();
    for (const [key, defaultValue] of Object.entries(DEFAULT_SEARCH_PARAMS)) {
        normalizedParams.set(key, searchParams.get(key) || defaultValue);
    }

    for (const [key, value] of searchParams.entries()) {
        if (!normalizedParams.has(key) && value.trim()) {
            normalizedParams.set(key, value);
        }
    }

    const pathname = parsedUrl.pathname.includes('/archived/request')
        ? '/app/search/archived/request'
        : DEFAULT_SEARCH_PATH;

    return {
        baseUrl: BASE_URL,
        pathname,
        params: normalizedParams,
        initialPage,
        derivedKeyword,
    };
};

const buildSearchApiUrl = (parsedUrl, page) => {
    const url = new URL(parsedUrl.pathname, parsedUrl.baseUrl);
    const searchParams = new URLSearchParams(parsedUrl.params);

    searchParams.set('page', String(page));
    url.search = searchParams.toString();

    return url.href;
};

const normalizeListing = (listing) => {
    const imageUrls = collectImageUrls(listing);
    const normalized = pruneEmpty({
        title: listing?.name_long || listing?.name,
        title_short: listing?.name,
        url: buildLotUrl(listing),
        lot: listing?.lot,
        tag: listing?.tag,
        vin: listing?.vin,
        year: extractYear(listing?.name_long || listing?.name),
        location: listing?.location,
        seller: listing?.seller_long || listing?.seller,
        seller_code: listing?.seller,
        seller_trusted: coerceBoolean(listing?.seller_trusted),
        search_status: listing?.search_status,
        status_code: Number.isFinite(Number(listing?.status)) ? Number(listing.status) : listing?.status,
        sold_before: coerceBoolean(listing?.sold_before),
        loss_type: listing?.loss_type,
        primary_damage: listing?.primary_damage,
        start_code: listing?.start_code,
        start_code_color: listing?.start_code_color,
        odometer: Number.isFinite(Number(listing?.odometer)) ? Number(listing.odometer) : undefined,
        odometer_label: listing?.odometer_substr,
        odometer_km_label: listing?.odometer_km_substr,
        sale_document: listing?.sale_document_external || listing?.sale_document,
        sale_document_raw: listing?.sale_document,
        sale_document_state: listing?.sale_document_state,
        sale_document_status: listing?.sale_document_external_status,
        sale_document_split: listing?.sale_document_split,
        title_has_lien: coerceBoolean(listing?.title_has_lien),
        title_has_lien_code: Number.isFinite(Number(listing?.title_has_lien))
            ? Number(listing.title_has_lien)
            : undefined,
        prebid_close_time: listing?.prebid_close_time_lang?.en,
        buy_now_close_time: listing?.buy_now_close_time,
        time_left_seconds: Number.isFinite(Number(listing?.time_left)) ? Number(listing.time_left) : undefined,
        time_left_formatted: listing?.time_left_formatted,
        prebid_price: listing?.prebid_price,
        final_bid: listing?.final_bid_formatted || listing?.final_bid,
        final_bid_raw: listing?.final_bid,
        buy_now_price: listing?.buy_now_price,
        estimated_min: Number.isFinite(Number(listing?.estimated_min)) ? Number(listing.estimated_min) : undefined,
        estimated_max: Number.isFinite(Number(listing?.estimated_max)) ? Number(listing.estimated_max) : undefined,
        has_video: coerceBoolean(listing?.has_video),
        video_url: listing?.video_url,
        has_360_view: coerceBoolean(listing?.has_360_view),
        view_360_url: listing?.view_360_url,
        image_count: imageUrls.length || undefined,
        images: imageUrls,
        specs: {
            key_info: listing?.specs?.key_info,
            transmission_code: listing?.specs?.transmission,
            hybrid: coerceBoolean(listing?.specs?.hybrid),
            fuel_type_code: listing?.specs?.fuel_type,
            drive_type_code: listing?.specs?.drive_type,
            engine: listing?.specs?.engine_rendered,
        },
    });

    return normalized || {};
};

const matchesListingFilters = (listing, input) => {
    const keyword = normalizeKeywordToken(input.keyword);
    const location = normalizeText(input.location);

    if (keyword) {
        const haystack = normalizeKeywordToken(
            [
                listing.title,
                listing.title_short,
                listing.tag,
                listing.vin,
                listing.lot,
                listing.location,
                listing.seller,
                listing.primary_damage,
                listing.loss_type,
                listing.sale_document,
            ].join(' '),
        );

        if (!haystack.includes(keyword) && !keyword.split(' ').every((token) => haystack.includes(token))) {
            return false;
        }
    }

    if (location) {
        const listingLocation = normalizeText(listing.location);
        if (!listingLocation.includes(location)) {
            return false;
        }
    }

    return true;
};

const getUniqueListingKey = (listing) => listing.lot || listing.vin || listing.url || listing.tag || '';

const requestStats = { requests: 0, retries: 0, recovered: 0, blocked: {} };
let profileIndex = 0;
let sessionClient;
let sessionProfile;
let proxySessionCount = 0;

const currentProfile = () => PROFILE_LADDER[profileIndex % PROFILE_LADDER.length];

const resetSession = () => {
    sessionClient = undefined;
    sessionProfile = undefined;
};

const getSessionClient = async (proxyConfiguration, profile) => {
    if (sessionClient && sessionProfile === profile) {
        return sessionClient;
    }

    proxySessionCount += 1;
    // One client per proxy session keeps cookies and the exit IP; a new session id rotates the IP after a block.
    const proxyUrl = proxyConfiguration ? await proxyConfiguration.newUrl(`bidcars${proxySessionCount}`) : undefined;
    sessionClient = new Impit({ browser: profile, proxyUrl, timeout: 30000 });
    sessionProfile = profile;
    return sessionClient;
};

const parseJsonBody = (body) => {
    try {
        return JSON.parse(body);
    } catch {
        return undefined;
    }
};

const fetchJson = async (url, proxyConfiguration, label = 'Request') => {
    let lastError;

    for (let attempt = 1; attempt <= MAX_REQUEST_ATTEMPTS; attempt += 1) {
        const profile = currentProfile();
        try {
            const client = await getSessionClient(proxyConfiguration, profile);
            requestStats.requests += 1;
            const response = await client.fetch(url, {
                headers: { referer: 'https://bid.cars/en/search/results' },
            });
            const payload = parseJsonBody(await response.text());

            // Cloudflare also answers 200 with an HTML challenge, so a non-JSON body counts as a block.
            if (!response.ok || payload === undefined) {
                const error = new Error(
                    response.ok
                        ? `${label} returned a non-JSON body (Cloudflare challenge)`
                        : `${label} returned status ${response.status}`,
                );
                error.statusCode = response.status;
                error.challenged = response.status === 403 || payload === undefined;
                error.retryAfter = response.headers.get('retry-after');
                throw error;
            }

            if (attempt > 1) {
                requestStats.recovered += 1;
            }

            return payload;
        } catch (error) {
            lastError = error;
            const statusCode = error.statusCode ?? error.response?.statusCode;
            const retryable = error.challenged || !statusCode || statusCode >= 500 || RETRYABLE_STATUS.has(statusCode);

            if (error.challenged) {
                requestStats.blocked[profile] = (requestStats.blocked[profile] || 0) + 1;
            }

            if (!retryable || attempt >= MAX_REQUEST_ATTEMPTS) {
                break;
            }

            // Rotate the TLS profile and the proxy IP together; either one alone can keep hitting the same block.
            profileIndex += 1;
            resetSession();
            requestStats.retries += 1;

            const retryAfterSeconds = Number(error.retryAfter);
            const waitMs =
                Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
                    ? Math.min(retryAfterSeconds * 1000, 10000)
                    : Math.min(1000 * 2 ** (attempt - 1), 8000);

            log.debug(`${label} retrying`, {
                attempt,
                statusCode: statusCode || undefined,
                nextProfile: currentProfile(),
                waitMs,
            });
            await sleep(waitMs + Math.floor(Math.random() * 400));
        }
    }

    const exhausted = new Error(lastError?.message || `${label} failed after ${MAX_REQUEST_ATTEMPTS} attempts`);
    exhausted.statusCode = lastError?.statusCode;
    exhausted.challenged = Boolean(lastError?.challenged);
    throw exhausted;
};

const logRequestHealth = () => {
    if (!requestStats.requests) {
        return;
    }

    const blocked = Object.entries(requestStats.blocked).filter(([, count]) => count > 0);
    const health = {
        requests: requestStats.requests,
        retries: requestStats.retries,
        recovered: requestStats.recovered,
        activeProfile: currentProfile(),
        blockedByProfile: blocked.length ? Object.fromEntries(blocked) : undefined,
    };

    if (requestStats.retries) {
        log.info('Request health', health);
    } else {
        log.debug('Request health', health);
    }
};

const getToolbarEntries = async (proxyConfiguration) => {
    if (!toolbarEntriesPromise) {
        toolbarEntriesPromise = fetchJson(TOOLBAR_URL, proxyConfiguration, 'Toolbar metadata')
            .catch((error) => {
                toolbarEntriesPromise = undefined;
                throw error;
            })
            .then((response) => {
                const entries = Array.isArray(response) ? response : [];
                return entries
                    .filter((entry) => entry?.type === 'Automobile' && entry?.make && entry?.model)
                    .map((entry) => ({
                        make: String(entry.make).trim(),
                        model: String(entry.model).trim(),
                        normalizedMake: normalizeKeywordToken(entry.make),
                        normalizedModel: normalizeKeywordToken(entry.model),
                    }));
            });
    }

    return toolbarEntriesPromise;
};

const chooseBestMatch = (candidates, keyword) => {
    if (!candidates.length) {
        return undefined;
    }

    const exact = candidates.find((candidate) => candidate.normalized === keyword);
    if (exact) {
        return exact;
    }

    const startsWith = candidates.filter(
        (candidate) => keyword.startsWith(`${candidate.normalized} `) || keyword === candidate.normalized,
    );
    if (startsWith.length) {
        return startsWith.sort((left, right) => right.normalized.length - left.normalized.length)[0];
    }

    const contains = candidates.filter((candidate) => keyword.includes(candidate.normalized));
    if (contains.length) {
        return contains.sort((left, right) => right.normalized.length - left.normalized.length)[0];
    }

    const modelContainsKeyword = candidates.filter((candidate) => candidate.normalized.includes(keyword));
    return modelContainsKeyword.sort((left, right) => left.normalized.length - right.normalized.length)[0];
};

const inferFiltersFromKeyword = async (keyword, proxyConfiguration) => {
    const normalizedKeyword = normalizeKeywordToken(keyword);
    if (!normalizedKeyword) {
        return undefined;
    }

    const toolbarEntries = await getToolbarEntries(proxyConfiguration);
    const makeMap = new Map();

    for (const entry of toolbarEntries) {
        if (!makeMap.has(entry.make)) {
            makeMap.set(entry.make, []);
        }

        makeMap.get(entry.make).push(entry);
    }

    const makeCandidates = [...makeMap.keys()].map((make) => ({ make, normalized: normalizeKeywordToken(make) }));
    const matchedMake = chooseBestMatch(makeCandidates, normalizedKeyword);

    if (matchedMake) {
        const remainder = normalizeKeywordToken(normalizedKeyword.replace(matchedMake.normalized, ' '));
        const modelsForMake = makeMap.get(matchedMake.make) || [];
        if (!remainder) {
            return { make: matchedMake.make, model: 'All' };
        }

        const modelCandidates = modelsForMake.map((entry) => ({ ...entry, normalized: entry.normalizedModel }));
        const matchedModel = chooseBestMatch(modelCandidates, remainder);

        return {
            make: matchedMake.make,
            model: matchedModel?.model || 'All',
        };
    }

    const directModelCandidates = toolbarEntries.map((entry) => ({ ...entry, normalized: entry.normalizedModel }));
    const directModel = chooseBestMatch(directModelCandidates, normalizedKeyword);
    if (directModel) {
        return {
            make: directModel.make,
            model: directModel.model,
        };
    }

    return undefined;
};

const applyKeywordFiltersToParsedUrl = (parsedUrl, inferredFilters) => {
    if (!inferredFilters?.make) {
        return parsedUrl;
    }

    const params = new URLSearchParams(parsedUrl.params);
    const existingMake = params.get('make') || 'All';
    const existingModel = params.get('model') || 'All';

    if (existingMake === 'All') {
        params.set('make', inferredFilters.make);
    }

    if (inferredFilters.model && inferredFilters.model !== 'All') {
        const finalMake = params.get('make') || inferredFilters.make;
        if (existingModel === 'All' && finalMake === inferredFilters.make) {
            params.set('model', inferredFilters.model);
        }
    }

    return { ...parsedUrl, params };
};

const ensureProxyConfiguration = async (proxyConfiguration) => {
    if (proxyConfiguration || !Actor.isAtHome()) {
        return proxyConfiguration;
    }

    // Cloudflare answers 403 to Apify datacenter IPs, so unproxied cloud runs cannot work.
    log.warning('No proxy configured. Using Apify Residential proxy, which Bid.cars requires from cloud IPs.');
    return Actor.createProxyConfiguration({ useApifyProxy: true, apifyProxyGroups: ['RESIDENTIAL'] });
};

const flushPendingItems = async (pendingItems) => {
    if (!pendingItems.length) {
        return 0;
    }

    const itemsToPush = pendingItems.splice(0, pendingItems.length);
    await Dataset.pushData(itemsToPush);
    return itemsToPush.length;
};

await Actor.init();

try {
    const rawInput = await resolveRawInput();
    const input = normalizeInput(rawInput);
    const proxyConfiguration = await ensureProxyConfiguration(
        input.proxyConfiguration ? await Actor.createProxyConfiguration(input.proxyConfiguration) : undefined,
    );

    let parsedUrl = parseBidCarsUrl(input.url);
    const effectiveKeyword = input.keyword || parsedUrl.derivedKeyword;
    const needsKeywordInference =
        Boolean(effectiveKeyword) &&
        (parsedUrl.params.get('make') || 'All') === 'All' &&
        (parsedUrl.params.get('model') || 'All') === 'All';

    if (needsKeywordInference) {
        const inferredFilters = await inferFiltersFromKeyword(effectiveKeyword, proxyConfiguration);
        if (inferredFilters?.make) {
            parsedUrl = applyKeywordFiltersToParsedUrl(parsedUrl, inferredFilters);
            log.info('Applied keyword search filters', {
                make: inferredFilters.make,
                model: inferredFilters.model !== 'All' ? inferredFilters.model : undefined,
            });
        }
    }

    const runtimeInput = {
        ...input,
        keyword: effectiveKeyword,
    };

    log.info('Starting Bid.cars scrape', {
        hasUrl: Boolean(runtimeInput.url),
        hasKeyword: Boolean(runtimeInput.keyword),
        hasLocation: Boolean(runtimeInput.location),
        resultsWanted: runtimeInput.resultsWanted,
        maxPages: runtimeInput.maxPages,
        usedProxy: Boolean(proxyConfiguration),
    });

    const seenKeys = new Set();
    const pendingItems = [];
    let savedCount = 0;
    let visitedPages = 0;
    let partial = false;
    let currentPage = parsedUrl.initialPage;
    let nextPageUrl = buildSearchApiUrl(parsedUrl, currentPage);

    while (nextPageUrl && savedCount < runtimeInput.resultsWanted && visitedPages < runtimeInput.maxPages) {
        visitedPages += 1;

        let response;
        try {
            response = await fetchJson(nextPageUrl, proxyConfiguration, `Search page ${currentPage}`);
        } catch (error) {
            if (savedCount > 0) {
                partial = true;
                log.warning('Page fetch failed; returning partial results', {
                    page: currentPage,
                    savedCount,
                    cause: error.message,
                });
                break;
            }
            throw error;
        }
        const records = Array.isArray(response?.data) ? response.data : [];

        if (!records.length) {
            log.warning('Search page returned no records', { page: currentPage });
            break;
        }

        let pageMatches = 0;
        for (const record of records) {
            let listing;
            try {
                listing = normalizeListing(record);
            } catch (error) {
                log.debug('Skipped unparsable record', { page: currentPage, message: error.message });
                continue;
            }
            const uniqueKey = getUniqueListingKey(listing);

            if (!uniqueKey || seenKeys.has(uniqueKey) || !matchesListingFilters(listing, runtimeInput)) {
                continue;
            }

            seenKeys.add(uniqueKey);
            pendingItems.push(listing);
            pageMatches += 1;

            if (pendingItems.length >= BATCH_SIZE || savedCount + pendingItems.length >= runtimeInput.resultsWanted) {
                savedCount += await flushPendingItems(pendingItems);
            }

            if (savedCount >= runtimeInput.resultsWanted) {
                break;
            }
        }

        if (visitedPages === 1 || visitedPages % 5 === 0 || savedCount >= runtimeInput.resultsWanted) {
            log.info('Progress update', {
                visitedPages,
                pageMatches,
                savedCount,
            });
        }

        if (savedCount >= runtimeInput.resultsWanted || visitedPages >= runtimeInput.maxPages) {
            break;
        }

        const fallbackNextPageUrl =
            records.length >= BATCH_SIZE ? buildSearchApiUrl(parsedUrl, currentPage + 1) : undefined;

        if (!response?.next_page_url && !fallbackNextPageUrl) {
            break;
        }

        currentPage += 1;
        nextPageUrl = response?.next_page_url || fallbackNextPageUrl;
    }

    if (pendingItems.length) {
        savedCount += await flushPendingItems(pendingItems);
    }

    if (!savedCount) {
        log.warning('No listings matched the provided filters', {
            visitedPages,
            hasKeyword: Boolean(runtimeInput.keyword),
            hasLocation: Boolean(runtimeInput.location),
        });
    }

    log.info('Finished Bid.cars scrape', {
        savedCount,
        visitedPages,
        resultsWanted: runtimeInput.resultsWanted,
        hasKeyword: Boolean(runtimeInput.keyword),
        hasLocation: Boolean(runtimeInput.location),
        usedProxy: Boolean(proxyConfiguration),
        partial,
    });
} catch (error) {
    if ((error.statusCode ?? error.response?.statusCode) === 403) {
        log.warning(
            'Bid.cars challenged every attempt with Cloudflare (403). Retry the run, change the proxy group, or pin another impit profile with BIDCARS_BROWSER_PROFILES.',
        );
    }

    log.exception(error, 'Bid.cars actor failed');
    process.exitCode = 1;
} finally {
    logRequestHealth();
    await Actor.exit({ exitCode: process.exitCode ?? 0 });
}
