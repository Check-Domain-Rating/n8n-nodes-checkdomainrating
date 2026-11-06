# n8n-nodes-checkdomainrating

Need to know which sites in a list are worth your time? Checking each one by hand is slow.

This n8n node gets the rating of any domain from [CheckDomainRating.com](https://checkdomainrating.com) inside your workflows. Rate a lead's website, sort a list of link prospects, or check new domains as they arrive.

The rating is an independent 0 to 100 logarithmic rating based on the number and authority of unique linking domains, computed from our own web-scale link index, refreshed monthly.

[n8n](https://n8n.io/) is a workflow automation platform.

## Installation

Follow the [community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n docs. The package name is `n8n-nodes-checkdomainrating`.

## Operations

| Operation | What it does |
|---|---|
| **Get Rating** | Gets the rating of one domain for each input item. Items are sent 100 to a request, so 1,000 items use 10 requests. |
| **Rate Domains** | Rates a list of domains, separated by commas, spaces or new lines, or given as a list by an expression. Lists from many items are sent together, 100 to a request. Output one item per domain, or one item per input item with all its ratings. |
| **List Data Downloads** | Lists the monthly data files your plan includes, each with a signed download link. Needs a monthly plan or yearly licence. |

Each result has:

| Field | Meaning |
|---|---|
| `input` | What you sent |
| `domain` | The domain it was read as, or `null` if it was not a domain |
| `rating` | 0 to 100, or `null` if there is no rating for it |
| `month` | The month of data the rating comes from |

A full web address such as `https://www.example.com/page` works. It is rated as `example.com`.

## Credentials

1. Sign up at [checkdomainrating.com](https://checkdomainrating.com) and copy your API key from your account page. It starts with `cdr_`.
2. In n8n, add a **CheckDomainRating.com API** credential and paste the key.
3. Leave **Base URL** as it is.

Saving the credential runs one test request.

A free key makes 25 requests a UTC day. Each request rates up to 100 domains. The monthly plan lifts the daily limit and includes the newest data file.

## Limits

When calls come too fast, the node waits for the time the server asks and tries again, up to 2 times. When a free key has used its requests for the day, the node stops with a clear message. The limit resets at midnight UTC. Turn on **Continue On Fail** in the node settings to let the workflow go on with error items instead.

## Compatibility

Built and tested with n8n node API version 1 and `n8n-workflow` 2.x. Needs no extra packages.

## Usage

To rate the website of each new lead, put **Get Rating** after your lead trigger and set **Domain** to an expression such as `{{ $json.website }}`. Set **Put Result In Field** to `rating` to keep the lead's other fields.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [CheckDomainRating.com API docs](https://checkdomainrating.com/en/domain-rating-api)
- Support: hello@checkdomainrating.com

## Licence

MIT. Copyright (c) 2026 Two Phase, LLC.
