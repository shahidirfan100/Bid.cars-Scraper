/* eslint-disable no-console */
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const actor = process.env.APIFY_ACTOR_ID || '6jhX0iBz5xbR15vvs';
const inputPath = 'storage/cloud-test-input.json';
const cases = [
    ['broad', 'https://bid.cars/en/search/results?search-type=filters&status=All&type=Automobile&make=All&model=All&year-from=1900&year-to=2027&auction-type=All'],
    ['filtered', 'https://bid.cars/en/search/results?search-type=filters&status=Active&type=Automobile&make=Toyota&model=Camry&year-from=2015&year-to=2020&auction-type=All'],
    ['archived', 'https://bid.cars/en/search/archived/results?search-type=filters&status=All&type=Automobile&make=All&model=All&year-from=1900&year-to=2027&auction-type=All'],
    ['direct-page2', 'https://bid.cars/app/search/request?search-type=filters&status=All&type=Automobile&make=All&model=All&year-from=1900&year-to=2027&auction-type=All&page=2'],
    ['live-iaai', 'https://bid.cars/en/search/results?search-type=filters&status=Live&type=Automobile&make=All&model=All&year-from=1900&year-to=2027&auction-type=IAAI'],
    ['lot-fallback', 'https://bid.cars/en/lot/0-46739761/2017-BMW-X6'],
];

for (const [name, url] of cases) {
    writeFileSync(inputPath, JSON.stringify({ url, results_wanted: 5, max_pages: 1 }));
    console.log(`\n=== ${name} ===`);
    try {
        const out = execSync(`apify call ${actor} -f ${inputPath}`, { encoding: 'utf8' });
        const lines = out.split('\n').filter((line) => /Starting Bid.cars|Finished Bid.cars|Request health|ERROR|No listings|Page returned|Call result/.test(line));
        console.log(lines.join('\n'));
    } catch (error) {
        const out = `${error.stdout || ''}\n${error.stderr || ''}`;
        const lines = out.split('\n').filter((line) => /Starting Bid.cars|Finished Bid.cars|Request health|ERROR|No listings|Page returned|Call result/.test(line));
        console.log(lines.join('\n') || String(error.message).slice(0, 200));
    }
}
