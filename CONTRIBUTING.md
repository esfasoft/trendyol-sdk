# Contributing

Thanks for helping! Turkish or English, both are fine in issues and pull requests.

## Setup

```bash
npm install
npm run typecheck
npm test
npm run build
```

## Rules

- One endpoint group or fix per pull request, with tests.
- Tests use mocked `fetch` and recorded/handwritten fixtures. **Never commit real credentials, seller ids or customer data.**
- Keep the package dependency-free at runtime (native `fetch` only).
- Types follow Trendyol's field names exactly; link the Trendyol docs page in the PR when you add an endpoint.
- Look for issues labelled `good first issue` if you want somewhere to start.
