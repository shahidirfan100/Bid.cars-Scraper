import { Impit } from 'impit';

const url = 'https://bid.cars/app/search/request?search-type=filters&status=All&type=Automobile&make=All&model=All&year-from=1900&year-to=2027&auction-type=All&page=1';
const referer = 'https://bid.cars/en/search/results?search-type=filters&status=All&type=Automobile&make=All&model=All&year-from=1900&year-to=2027&auction-type=All';
const cases = {
    old: { referer: 'https://bid.cars/en/search/results' },
    full: { referer, accept: '*/*', 'x-requested-with': 'XMLHttpRequest' },
    bare: {},
};
for (const [name, headers] of Object.entries(cases)) {
    for (const browser of ['chrome', 'firefox144']) {
        try {
            const client = new Impit({ browser, timeout: 15000 });
            const response = await client.fetch(url, { headers });
            const text = await response.text();
            let records = '-';
            try { records = JSON.parse(text).data.length; } catch {}
            console.log(name, browser, response.status, text.length, records);
        } catch (error) {
            console.log(name, browser, 'ERR', String(error.message).slice(0, 80));
        }
    }
}
