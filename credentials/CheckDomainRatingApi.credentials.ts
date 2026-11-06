import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class CheckDomainRatingApi implements ICredentialType {
	name = 'checkDomainRatingApi';

	displayName = 'CheckDomainRating.com API';

	icon: Icon = { light: 'file:checkDomainRating.svg', dark: 'file:checkDomainRating.dark.svg' };

	documentationUrl = 'https://checkdomainrating.com/en/domain-rating-api';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'cdr_...',
			description:
				'Your key from your CheckDomainRating.com account page. A free key makes 25 requests a UTC day.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://checkdomainrating.com',
			description: 'Leave this as it is unless you were told to change it',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// Uses one of a free key's daily requests.
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl.replace(/\\/+$/, "")}}',
			url: '/api/v1/ratings',
			method: 'POST',
			body: { domains: ['example.com'] },
			json: true,
		},
	};
}
