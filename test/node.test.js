// Runs the built node against a fake n8n context and a fake API.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CheckDomainRating } = require('../dist/nodes/CheckDomainRating/CheckDomainRating.node.js');
const { hostOf, splitDomains } = require('../dist/nodes/CheckDomainRating/GenericFunctions.js');

// Mimics the server: one row per main domain, first entry wins.
const apex = (s) => hostOf(s).split('.').slice(-2).join('.');
function fakeServer(overrides = {}) {
	const calls = [];
	const handler = async (_cred, opts) => {
		calls.push(opts);
		if (overrides.respond) {
			const r = overrides.respond(opts, calls.length);
			if (r) return r;
		}
		if (opts.url.endsWith('/api/v1/downloads')) {
			return {
				statusCode: 200,
				headers: {},
				body: {
					current_month: '2026-10',
					subscription_ends_at: null,
					downloads: [
						{ month: '2026-09', filename: '2026-09.parquet' },
						{ month: '2026-10', filename: '2026-10.parquet' },
					],
				},
			};
		}
		const seen = new Set();
		const ratings = [];
		for (const d of opts.body.domains) {
			const a = apex(d);
			if (seen.has(a)) continue;
			seen.add(a);
			ratings.push({ input: d, domain: a, rating: a.length });
		}
		return { statusCode: 200, headers: {}, body: { month: '2026-10', count: ratings.length, ratings } };
	};
	return { calls, handler };
}

function context(items, params, server, { continueOnFail = false } = {}) {
	return {
		getInputData: () => items,
		getNodeParameter: (name, i, fallback) => {
			const v = typeof params[name] === 'function' ? params[name](i) : params[name];
			return v === undefined ? fallback : v;
		},
		getNode: () => ({ name: 'CheckDomainRating.com', type: 'checkDomainRating', typeVersion: 1, parameters: {} }),
		getCredentials: async () => ({ apiKey: 'cdr_test', baseUrl: 'http://localhost:3007/' }),
		continueOnFail: () => continueOnFail,
		helpers: { httpRequestWithAuthentication: server.handler },
	};
}

const run = (ctx) => new CheckDomainRating().execute.call(ctx);

test('Get Rating sends 250 items in 3 requests and pairs each result', async () => {
	const server = fakeServer();
	const items = Array.from({ length: 250 }, (_, i) => ({ json: { site: `site${i}.com` } }));
	const [out] = await run(context(items, { operation: 'getRating', domain: (i) => items[i].json.site }, server));
	assert.equal(server.calls.length, 3);
	assert.deepEqual(server.calls.map((c) => c.body.domains.length), [100, 100, 50]);
	assert.equal(server.calls[0].url, 'http://localhost:3007/api/v1/ratings');
	assert.equal(server.calls[0].method, 'POST');
	assert.equal(out.length, 250);
	assert.deepEqual(out[7], {
		json: { input: 'site7.com', domain: 'site7.com', rating: 9, month: '2026-10' },
		pairedItem: { item: 7 },
	});
});

test('Get Rating matches entries the server folded into another', async () => {
	const server = fakeServer();
	const items = [{ json: {} }, { json: {} }, { json: {} }];
	const domains = ['github.com', 'https://www.github.com/about', 'github.com'];
	const [out] = await run(context(items, { operation: 'getRating', domain: (i) => domains[i] }, server));
	assert.equal(server.calls.length, 1);
	assert.deepEqual(server.calls[0].body.domains, ['github.com', 'https://www.github.com/about']);
	assert.deepEqual(out.map((o) => o.json.rating), [10, 10, 10]);
	assert.equal(out[1].json.input, 'https://www.github.com/about');
});

test('Get Rating can keep the input item', async () => {
	const server = fakeServer();
	const [out] = await run(
		context([{ json: { id: 1 } }], { operation: 'getRating', domain: 'example.com', outputField: 'cdr' }, server),
	);
	assert.deepEqual(out[0].json, { id: 1, cdr: { input: 'example.com', domain: 'example.com', rating: 11, month: '2026-10' } });
});

test('Rate Domains gathers lists from many items', async () => {
	const server = fakeServer();
	const items = [{ json: {} }, { json: {} }];
	const lists = ['a.com, b.com\nc.com', ['d.com', 'a.com']];
	const [out] = await run(context(items, { operation: 'rateDomains', domains: (i) => lists[i], output: 'perDomain' }, server));
	assert.equal(server.calls.length, 1);
	assert.deepEqual(server.calls[0].body.domains, ['a.com', 'b.com', 'c.com', 'd.com']);
	assert.equal(out.length, 5);
	assert.deepEqual(out.map((o) => o.pairedItem.item), [0, 0, 0, 1, 1]);
});

test('Rate Domains can give one item per input item', async () => {
	const server = fakeServer();
	const [out] = await run(context([{ json: {} }], { operation: 'rateDomains', domains: 'a.com b.com', output: 'perItem' }, server));
	assert.equal(out.length, 1);
	assert.equal(out[0].json.count, 2);
	assert.equal(out[0].json.ratings[1].domain, 'b.com');
});

test('a free key at its daily limit fails with a clear message and is not retried', async () => {
	const server = fakeServer({
		respond: () => ({
			statusCode: 429,
			headers: { 'retry-after': '3600' },
			body: { error: 'daily_limit_reached', message: 'A free key answers 25 requests a day.' },
		}),
	});
	await assert.rejects(run(context([{ json: {} }], { operation: 'getRating', domain: 'a.com' }, server)), /used its requests for today/);
	assert.equal(server.calls.length, 1);
});

test('a short rate limit is waited out and retried', async () => {
	const server = fakeServer({
		respond: (_o, n) => (n === 1 ? { statusCode: 429, headers: { 'retry-after': '0' }, body: { error: 'rate_limited', retry_after: 0 } } : null),
	});
	const [out] = await run(context([{ json: {} }], { operation: 'getRating', domain: 'a.com' }, server));
	assert.equal(server.calls.length, 2);
	assert.equal(out[0].json.rating, 5);
});

test('continue on fail turns an API error into error items', async () => {
	const server = fakeServer({ respond: () => ({ statusCode: 401, headers: {}, body: { error: 'unauthenticated' } }) });
	const [out] = await run(context([{ json: {} }, { json: {} }], { operation: 'getRating', domain: 'a.com' }, server, { continueOnFail: true }));
	assert.equal(out.length, 2);
	assert.match(out[0].json.error, /API key was not accepted/);
});

test('List Data Downloads sorts newest first and can keep only the latest', async () => {
	const server = fakeServer();
	const [out] = await run(context([{ json: {} }], { operation: 'listDownloads', expiresIn: 600, latestOnly: true }, server));
	assert.equal(server.calls[0].method, 'GET');
	assert.deepEqual(server.calls[0].qs, { expires_in: 600 });
	assert.equal(out.length, 1);
	assert.equal(out[0].json.month, '2026-10');
});

test('splitDomains and hostOf', () => {
	assert.deepEqual(splitDomains(' a.com,\nb.com ; c.com '), ['a.com', 'b.com', 'c.com']);
	assert.equal(hostOf('HTTPS://user@Www.Example.com:8080/path?q=1'), 'www.example.com');
});
