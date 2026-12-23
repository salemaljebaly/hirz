# The API

The dashboard, the command line and the libraries use nothing but this API, so everything they do you can do too. The addresses start with `/v1`. `/openapi.json` on your server describes all of it for programs that make clients.

## Call it

Make a token under **Your account**, or let a [machine](access.md#machines) sign in. Send it as a bearer token:

```sh
curl -fsS "$HIRZ_URL/v1/projects" -H "Authorization: Bearer $HIRZ_TOKEN"
curl -fsS "$HIRZ_URL/v1/projects/shop/secrets?environment=dev&reveal=true" -H "Authorization: Bearer $HIRZ_TOKEN"
```

Without `reveal=true` the values are covered.

The command line reaches every route by its name. Every field is given as `name=value`, wherever the route wants it. A body with more in it can be given as JSON:

```sh
hirz call projects.list
hirz call secrets.get project=shop name=API_KEY environment=dev
hirz call projects.create name=Billing
hirz call projects.create --body '{ "name": "Orders", "description": "What was bought" }'
```

## Errors

An error has a code that never changes its meaning, and a sentence for people:

```json
{
  "error": {
    "code": "not_found",
    "message": "There is no secret NOTHING in dev /.",
    "requestId": "0198c6a2-0000-7000-8000-000000000000"
  }
}
```

| Code                | Status | What to do                                                                                 |
| ------------------- | ------ | ------------------------------------------------------------------------------------------ |
| `invalid_request`   | 400    | Look at `details`: it names the fields                                                     |
| `not_signed_in`     | 401    | The token has ended or is wrong                                                            |
| `not_allowed`       | 403    | Ask somebody for the right. The message names it                                           |
| `approval_needed`   | 403    | The place is protected. `details` says how to ask                                          |
| `not_found`         | 404    | It does not exist, or you may not know that it does                                        |
| `conflict`          | 409    | Somebody changed it meanwhile. Read it again                                               |
| `too_many_requests` | 429    | Wait as long as `Retry-After` says                                                         |
| `provider_unknown`  | 502    | The other service did not answer. It may have done it or not, so look before you try again |

## Try again without doing it twice

Send `Idempotency-Key` with a text of your own when you create or change something. The same key with the same request gives the same answer for a day, and nothing is done twice.

```sh
curl -fsS "$HIRZ_URL/v1/projects" -H "Authorization: Bearer $HIRZ_TOKEN" \
  -H "Idempotency-Key: make-warehouse" -H "Content-Type: application/json" -d '{ "name": "Warehouse" }'
```

## Lists

A long list answers with `items` and `next`. Pass `next` as `after` to get the page that follows. `next` is `null` on the last one.

## For agents

`/mcp` offers the same routes as tools. An agent signs in through the browser and gets the rights you give it, never more than your own. Values are covered, and what cannot be undone asks you first.

## Everything there is
