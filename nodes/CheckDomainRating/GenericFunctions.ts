import type { IDataObject, IExecuteFunctions, IHttpRequestMethods, JsonObject } from 'n8n-workflow';
import { NodeApiError, sleep } from 'n8n-workflow';

/** The most domains the API takes in one request. */
export const MAX_DOMAINS_PER_REQUEST = 100;

/** Retries for HTTP 429 "rate_limited". A free key's daily limit is never retried. */
const MAX_RETRIES = 2;
const MAX_RETRY_WAIT_SECONDS = 60;

export interface Rating {
	input: string;
	domain: string | null;
	rating: number | null;
}

export interface RatingsResponse {
	generated_at: string;
	month: string | null;
	count: number;
	ratings: Rating[];
}

interface FullResponse {
	statusCode: number;
	headers: Record<string, string | string[] | undefined>;
	body: unknown;
}

const header = (headers: FullResponse['headers'], name: string): string | undefined => {
	const value = headers[name] ?? headers[name.toLowerCase()];
	return Array.isArray(value) ? value[0] : value;
};

const toNumber = (value: unknown): number | undefined => {
	if (value === undefined || value === null || value === '') return undefined;
	const n = Number(value);
	return Number.isFinite(n) ? n : undefined;
};

/** Splits text into domains: one per line, or separated by commas, spaces or semicolons. */
export function splitDomains(value: unknown): string[] {
	if (Array.isArray(value)) return value.flatMap((v) => splitDomains(v));
	if (value === undefined || value === null) return [];
	return String(value)
		.split(/[\s,;]+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

export function chunk<T>(items: T[], size = MAX_DOMAINS_PER_REQUEST): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

export async function apiRequest(
	this: IExecuteFunctions,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
	itemIndex = 0,
): Promise<IDataObject> {
	const credentials = await this.getCredentials('checkDomainRatingApi', itemIndex);
	const baseUrl = String(credentials.baseUrl || 'https://checkdomainrating.com').replace(/\/+$/, '');

	for (let attempt = 0; ; attempt++) {
		const response = (await this.helpers.httpRequestWithAuthentication.call(this, 'checkDomainRatingApi', {
			method,
			url: `${baseUrl}${path}`,
			body,
			qs,
			json: true,
			headers: { Accept: 'application/json' },
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
		})) as FullResponse;

		const status = response.statusCode;
		const data = (response.body && typeof response.body === 'object' ? response.body : {}) as IDataObject;

		if (status >= 200 && status < 300) return data;

		const code = typeof data.error === 'string' ? data.error : `http_${status}`;
		const retryAfter = toNumber(header(response.headers, 'retry-after')) ?? toNumber(data.retry_after);

		if (
			status === 429 &&
			code !== 'daily_limit_reached' &&
			attempt < MAX_RETRIES &&
			(retryAfter ?? 1) <= MAX_RETRY_WAIT_SECONDS
		) {
			await sleep(Math.max(retryAfter ?? 1, 0) * 1000);
			continue;
		}

		throw new NodeApiError(this.getNode(), data as JsonObject, {
			itemIndex,
			httpCode: String(status),
			message: describeError(status, code, data),
			description: typeof data.message === 'string' ? data.message : undefined,
		});
	}
}

function describeError(status: number, code: string, data: IDataObject): string {
	switch (code) {
		case 'unauthenticated':
			return 'The API key was not accepted. Check it in the credential.';
		case 'subscription_inactive':
			return 'This needs a monthly plan or yearly licence.';
		case 'daily_limit_reached':
			return 'This free key has used its requests for today. It resets at midnight UTC.';
		case 'rate_limited':
			return 'Too many requests. Wait a minute and try again.';
		case 'too_many_domains':
			return 'One request takes at most 100 domains.';
		default:
			return typeof data.message === 'string' ? data.message : `The request failed with HTTP ${status}.`;
	}
}

/** The host part of an entry, lower case, without scheme, path, port or trailing dot. */
export function hostOf(entry: string): string {
	return entry
		.trim()
		.toLowerCase()
		.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
		.split(/[/?#]/)[0]
		.replace(/^[^@]*@/, '')
		.replace(/:\d+$/, '')
		.replace(/\.+$/, '');
}

/**
 * The server answers each domain once, by its main domain, so "www.example.com"
 * after "example.com" in the same request comes back under the first. This
 * finds the returned row an entry belongs to.
 */
function matchRow(entry: string, rows: Rating[]): Rating | undefined {
	const host = hostOf(entry);
	let best: Rating | undefined;
	for (const row of rows) {
		if (!row.domain) continue;
		if (host === row.domain || host.endsWith(`.${row.domain}`)) {
			if (!best || row.domain.length > (best.domain ?? '').length) best = row;
		}
	}
	return best;
}

/**
 * Rates the domains, 100 to a request. Repeats are sent once. Gives back a map
 * from each input to its result.
 */
export async function rateAll(
	this: IExecuteFunctions,
	domains: string[],
	itemIndex = 0,
): Promise<{ month: string | null; results: Map<string, Rating> }> {
	const results = new Map<string, Rating>();
	let month: string | null = null;
	let pending = [...new Set(domains)];

	// A few rounds at most: anything left after a round was folded into another
	// entry and is either matched to it or sent again on its own.
	for (let round = 0; pending.length > 0 && round < 3; round++) {
		const left: string[] = [];
		for (const batch of chunk(pending)) {
			const res = (await apiRequest.call(
				this,
				'POST',
				'/api/v1/ratings',
				{ domains: batch },
				undefined,
				itemIndex,
			)) as unknown as RatingsResponse;
			month ??= res.month ?? null;
			const rows = res.ratings ?? [];
			for (const r of rows) results.set(r.input, r);
			for (const input of batch) {
				if (results.has(input)) continue;
				const row = matchRow(input, rows);
				if (row) results.set(input, { ...row, input });
				else left.push(input);
			}
		}
		pending = left;
	}

	for (const input of pending) results.set(input, { input, domain: null, rating: null });
	return { month, results };
}
