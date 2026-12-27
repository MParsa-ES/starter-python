# Frontend security verification

- The nginx response includes Content-Security-Policy, X-Content-Type-Options
  and Referrer-Policy on the application and static assets. Verified with
  `curl -sI` against `/` and a built JavaScript asset in a local nginx container.
- CSP allows inline styles because the dashboard and other components use
  dynamic React style attributes; scripts remain restricted to the same origin.
- API calls, including health and readiness probes, use the same-origin
  reverse proxy. CORS allows only configured origins; an automated test checks
  that an unknown origin receives no allow-origin header.
- Access and refresh tokens are stored in React memory. Source inspection found
  no `dangerouslySetInnerHTML` use and no frontend secret configuration.
- HSTS is not enabled for the local HTTP Compose deployment. TLS termination
  and HSTS require deployment-level configuration.
- Runtime log inspection for credentials and tokens remains to be completed
  against the integrated Compose service and recorded in `docs/security.md`.
