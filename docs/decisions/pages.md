# Every page of the dashboard is rendered on request

The dashboard shows secrets, so its content security policy allows only scripts
that carry the nonce of this one response. A page that was rendered ahead of time
cannot carry a fresh nonce, so no page is.

It costs a few milliseconds per page. The pages are frames without data: the
browser asks the API for everything, so there is little to render.

**Turned down.** Cached frames with `unsafe-inline`, because then one hole that
lets text in is enough to run a script.

**We would change it** when browsers and the framework can check inline scripts of
a cached page by hash.
