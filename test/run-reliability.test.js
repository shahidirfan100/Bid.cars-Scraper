const APIFY = "const f = globalThis.fixture;\nconst state = globalThis.state;\nexport const log = new Proxy({}, { get: () => () => {} });\nexport const Actor = {\n    init: async () => {},\n    isAtHome: () => false,\n    getInput: async () => f.input ?? {},\n    openKeyValueStore: async () => {\n        if (f.brokenCache) throw new Error('fixture cache unavailable');\n        return { getValue: async () => f.cacheValue ?? null, setValue: async () => {} };\n    },\n    pushData: async (items) => state.rows.push(...items),\n    exit: async ({ exitCode } = {}) => { if (exitCode) process.exitCode = exitCode; },\n    fail: async (message) => { state.failure = message; process.exitCode = 1; },\n};\nexport const Dataset = { pushData: Actor.pushData };";
const IMPIT = "const f = globalThis.fixture, state = globalThis.state;\nconst makeResponse = (body, status = 200) => ({\n    status, ok: status === 200, headers: new Headers({'content-type':'application/json'}),\n    text: async () => typeof body === 'string' ? body : JSON.stringify(body),\n});\nexport class Impit {\n    async fetch(url) {\n        state.requests.push(url);\n        if (f.generate) {\n            const pageNumber = Number(new URL(url).searchParams.get('page') || 1);\n            const offset = (pageNumber - 1) * 50;\n            return makeResponse({ data: Array.from({ length: 50 }, (_, index) => ({\n                lot: 'fixture-' + (offset > 0 && index === 0 ? offset - 1 : offset + index),\n                name: 'Fixture vehicle',\n            })) });\n        }\n        const page = f.pages[state.requests.length - 1];\n        if (!page) throw new Error('Unexpected fixture page');\n        return makeResponse(page.body, page.status);\n    }\n}";
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const actorFile = fileURLToPath(new URL('../src/main.js', import.meta.url));

function runFixture(fixture) {
    const preload = `
        import { registerHooks } from 'node:module';
        globalThis.fixture = ${JSON.stringify(fixture)};
        globalThis.state = { requests: [], rows: [] };
        const modules = new Map();
        const define = (name, source) => modules.set(name, 'data:text/javascript,' + encodeURIComponent(source));
        define('apify', ${JSON.stringify(APIFY)});
        define('impit', ${JSON.stringify(IMPIT)});
        define('tough-cookie', 'export class CookieJar { async getCookieString() { return ""; } }');
        registerHooks({ resolve(name, context, next) {
            return modules.has(name) ? { shortCircuit:true, url:modules.get(name) } : next(name, context);
        }});
        globalThis.fetch = async () => { throw new Error('Unexpected network request in fixture'); };
        process.on('exit', () => console.log('FIXTURE=' + JSON.stringify(globalThis.state)));
    `;
    const env = { PATH: process.env.PATH };
    const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), actorFile], {
        encoding: 'utf8', env, timeout: 10000,
    });
    assert.ifError(result.error);
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('FIXTURE='));
    assert.ok(line, result.stderr || result.stdout);
    return { ...JSON.parse(line.slice(8)), status: result.status, stderr: result.stderr };
}

const firstPage = { body: { data: [{ lot: 'fixture-1', name: 'Fixture vehicle' }],
    next_page_url: 'https://bid.cars/app/search/request?page=2' } };
const input = { results_wanted: 100, max_pages: 2 };

test('keeps a buffered listing when a later page fails', () => {
    for (const lastPage of [{ body: {}, status: 404 }, { body: { data: {} } }]) {
        const result = runFixture({ input, pages: [firstPage, lastPage] });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.requests.length, 2);
        assert.equal(result.rows.length, 1);
        assert.equal(result.rows[0].lot, 'fixture-1');
    }
});

test('malformed first page fails; an empty data array does not', () => {
    assert.equal(runFixture({ input, pages: [{ body: { data: {} } }] }).status, 1);
    assert.equal(runFixture({ input, pages: [{ body: { data: [] } }] }).status, 0);
});

const variants = [
    [{}, 20],
    [{ results_wanted: 3, url: 'https://bid.cars/en/search/results?make=Toyota&model=Camry' }, 3],
    [{ results_wanted: 75, url: 'https://bid.cars/en/search/archived/results?make=Honda' }, 75],
];

for (const [input, count] of variants) test(`fixture returns exactly ${count} unique records`, () => {
    const result = runFixture({ input, generate: true });
    assert.equal(result.status, 0, result.failure ?? result.stderr);
    assert.equal(result.rows.length, count);
    const ids = result.rows.map((row) => row.lot);
    assert.ok(ids.every(Boolean));
    assert.equal(new Set(ids).size, count);
    if (count === 3) {
        const query = new URL(result.requests[0]).searchParams;
        assert.equal(query.get('make'), 'Toyota');
        assert.equal(query.get('model'), 'Camry');
    }
    if (count === 75) {
        assert.equal(result.requests.length, 2);
        assert.equal(new URL(result.requests[0]).pathname, '/app/search/archived/request');
        assert.equal(new URL(result.requests[1]).searchParams.get('make'), 'Honda');
    }
});
