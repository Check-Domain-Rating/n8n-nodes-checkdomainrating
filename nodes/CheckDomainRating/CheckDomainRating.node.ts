import type {
	IDataObject,
	INode,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { apiRequest, rateAll, splitDomains } from './GenericFunctions';

// Programmatic rather than declarative: the API takes 100 domains a request,
// so domains from many input items are gathered and sent together, then the
// results are handed back to the items they came from.
export class CheckDomainRating implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'CheckDomainRating.com',
		name: 'checkDomainRating',
		icon: { light: 'file:checkDomainRating.svg', dark: 'file:checkDomainRating.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"]}}',
		description: 'Get the 0 to 100 rating of any domain',
		defaults: {
			name: 'CheckDomainRating.com',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'checkDomainRatingApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Get Rating',
						value: 'getRating',
						description: 'Get the rating of one domain for each input item',
						action: 'Get the rating of a domain',
					},
					{
						name: 'List Data Downloads',
						value: 'listDownloads',
						description: 'List the monthly data files your plan includes. Needs a paid plan.',
						action: 'List data downloads',
					},
					{
						name: 'Rate Domains',
						value: 'rateDomains',
						description: 'Rate a list of domains. Sent 100 at a time.',
						action: 'Rate a list of domains',
					},
				],
				default: 'getRating',
			},

			// Get Rating
			{
				displayName: 'Domain',
				name: 'domain',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'example.com',
				description: 'The domain to rate. A full web address works too.',
				displayOptions: { show: { operation: ['getRating'] } },
			},
			{
				displayName: 'Put Result In Field',
				name: 'outputField',
				type: 'string',
				default: '',
				placeholder: 'e.g. rating',
				description:
					'Leave empty to output only the result. Set a field name to keep the input item and add the result under that name.',
				displayOptions: { show: { operation: ['getRating'] } },
			},

			// Rate Domains
			{
				displayName: 'Domains',
				name: 'domains',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				placeholder: 'example.com, github.com',
				description:
					'Domains separated by commas, spaces or new lines. An expression that gives back a list works too.',
				displayOptions: { show: { operation: ['rateDomains'] } },
			},
			{
				displayName: 'Output',
				name: 'output',
				type: 'options',
				options: [
					{
						name: 'One Item per Domain',
						value: 'perDomain',
					},
					{
						name: 'One Item per Input Item',
						value: 'perItem',
						description: 'Each input item gets a list of its ratings',
					},
				],
				default: 'perDomain',
				displayOptions: { show: { operation: ['rateDomains'] } },
			},

			// List Data Downloads
			{
				displayName: 'Latest Only',
				name: 'latestOnly',
				type: 'boolean',
				default: false,
				description: 'Whether to output only the newest file',
				displayOptions: { show: { operation: ['listDownloads'] } },
			},
			{
				displayName: 'Link Lifetime (Seconds)',
				name: 'expiresIn',
				type: 'number',
				typeOptions: { minValue: 60, maxValue: 86400 },
				default: 3600,
				description: 'How long each signed download link works for',
				displayOptions: { show: { operation: ['listDownloads'] } },
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const operation = this.getNodeParameter('operation', 0) as string;

		if (operation === 'listDownloads') return [await listDownloads.call(this, items)];
		if (operation === 'getRating') return [await getRating.call(this, items)];
		if (operation === 'rateDomains') return [await rateDomains.call(this, items)];

		throw new NodeOperationError(this.getNode(), `The operation "${operation}" is not known`);
	}
}

async function getRating(this: IExecuteFunctions, items: INodeExecutionData[]): Promise<INodeExecutionData[]> {
	const wanted: Array<{ index: number; domain: string } | { index: number; error: Error }> = [];

	for (let i = 0; i < items.length; i++) {
		const domain = String(this.getNodeParameter('domain', i, '') ?? '').trim();
		if (!domain) {
			wanted.push({ index: i, error: new NodeOperationError(this.getNode(), 'Domain is empty', { itemIndex: i }) });
		} else {
			wanted.push({ index: i, domain });
		}
	}

	const errors = wanted.filter((w): w is { index: number; error: Error } => 'error' in w);
	if (errors.length > 0 && !this.continueOnFail()) throw errors[0].error;

	const domains = wanted.flatMap((w) => ('domain' in w ? [w.domain] : []));
	let lookup: Awaited<ReturnType<typeof rateAll>> = { month: null, results: new Map() };
	try {
		if (domains.length > 0) lookup = await rateAll.call(this, domains);
	} catch (error) {
		if (!this.continueOnFail()) throw asNodeError(this.getNode(), error);
		return items.map((_, i) => ({ json: { error: (error as Error).message }, pairedItem: { item: i } }));
	}

	return wanted.map((w) => {
		if ('error' in w) return { json: { error: w.error.message }, pairedItem: { item: w.index } };
		const r = lookup.results.get(w.domain) ?? { input: w.domain, domain: null, rating: null };
		const result: IDataObject = { input: r.input, domain: r.domain, rating: r.rating, month: lookup.month };
		const field = String(this.getNodeParameter('outputField', w.index, '') ?? '').trim();
		const json = field ? { ...items[w.index].json, [field]: result } : result;
		return { json, pairedItem: { item: w.index } };
	});
}

async function rateDomains(this: IExecuteFunctions, items: INodeExecutionData[]): Promise<INodeExecutionData[]> {
	const perItem = items.map((_, i) => splitDomains(this.getNodeParameter('domains', i, '')));

	if (perItem.every((list) => list.length === 0)) {
		throw new NodeOperationError(this.getNode(), 'Give at least one domain', { itemIndex: 0 });
	}

	let lookup: Awaited<ReturnType<typeof rateAll>>;
	try {
		lookup = await rateAll.call(this, perItem.flat());
	} catch (error) {
		if (!this.continueOnFail()) throw asNodeError(this.getNode(), error);
		return items.map((_, i) => ({ json: { error: (error as Error).message }, pairedItem: { item: i } }));
	}

	const out: INodeExecutionData[] = [];
	perItem.forEach((list, i) => {
		const ratings = list.map((input) => {
			const r = lookup.results.get(input) ?? { input, domain: null, rating: null };
			return { input: r.input, domain: r.domain, rating: r.rating } as IDataObject;
		});
		const mode = this.getNodeParameter('output', i, 'perDomain') as string;
		if (mode === 'perItem') {
			out.push({ json: { month: lookup.month, count: ratings.length, ratings }, pairedItem: { item: i } });
		} else {
			for (const r of ratings) out.push({ json: { ...r, month: lookup.month }, pairedItem: { item: i } });
		}
	});
	return out;
}

async function listDownloads(this: IExecuteFunctions, items: INodeExecutionData[]): Promise<INodeExecutionData[]> {
	const out: INodeExecutionData[] = [];

	for (let i = 0; i < items.length; i++) {
		try {
			const expiresIn = this.getNodeParameter('expiresIn', i, 3600) as number;
			const latestOnly = this.getNodeParameter('latestOnly', i, false) as boolean;
			const res = await apiRequest.call(this, 'GET', '/api/v1/downloads', undefined, { expires_in: expiresIn }, i);
			let files = ((res.downloads as IDataObject[]) ?? []).slice();
			files.sort((a, b) => String(b.month).localeCompare(String(a.month)));
			if (latestOnly) files = files.slice(0, 1);
			for (const file of files) {
				out.push({
					json: { ...file, current_month: res.current_month, subscription_ends_at: res.subscription_ends_at },
					pairedItem: { item: i },
				});
			}
		} catch (error) {
			if (this.continueOnFail()) {
				out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
				continue;
			}
			throw asNodeError(this.getNode(), error, i);
		}
	}
	return out;
}

/** Errors from the API are already NodeApiError. Anything else is wrapped. */
function asNodeError(node: INode, error: unknown, itemIndex?: number): NodeApiError | NodeOperationError {
	if (error instanceof NodeApiError || error instanceof NodeOperationError) return error;
	return new NodeOperationError(node, error as Error, { itemIndex });
}
