# Production website and signaling infrastructure

Stage 15 draft, 2026-12-12. **No host, domain or provider has been chosen, nothing has been bought or deployed, and no cost is quoted** (prices change and none have been checked). This describes what the host must provide, the shape of the setup, and how it was verified here.

## 1. What has to be hosted

One small always-on process: `deploy/server.mjs` (the website and the signaling service on one port). It needs very little: signaling passes small sealed messages and files never touch it. It holds rooms and per-address counters in memory only, so a restart drops waiting senders (their apps register again; browser senders must create a new link).

Because rooms live in memory, **run one instance**. Two instances behind a balancer would put a sender and a recipient in different rooms. Scaling beyond one instance needs a shared room table, which is not built.

## 2. Requirements for the host

| Need | Why |
|---|---|
| HTTPS with a valid certificate on the production domain | Browsers allow the crypto and folder-saving features only on secure pages (localhost aside). The proxy ends TLS. |
| WebSocket support through the proxy, on the same host | The page connects to `wss://<domain>/signal`. Idle timeouts of the proxy must exceed 30 seconds (the server pings every 30 seconds). |
| Pass `X-Forwarded-For` and `X-Forwarded-Proto` set by the proxy itself, and set `TRUST_PROXY=1` | Per-address limits and HSTS. |
| Restart on failure, run as an ordinary user, port reachable only by the proxy | Basic operation. |
| Do not log request lines, addresses or WebSocket messages, or keep logs short | The receive page's address holds an invitation after `#`. Browsers do not send the part after `#` to servers, so ordinary request logs do not hold it, but log nothing you do not need. |
| A rate limit in front of the server for plain requests | The server limits signaling connections per address, not page requests. |

The security headers are sent by `deploy/server.mjs` itself, so any proxy in front of it need not repeat them (and must not weaken them). A proxy that adds its own `Content-Security-Policy` would be intersected with ours; check it.

## 3. Shape of a deployment (any provider)

```
browser / app  --HTTPS, WSS-->  proxy (TLS, rate limit)  --HTTP-->  node deploy/server.mjs (127.0.0.1:8787)
```

- `deploy/Dockerfile` builds the website and runs the server as an unprivileged user. **Not built or run: the Docker engine was not running on the test computer.** Treat it as a draft.
- `deploy/.env.example` lists the variables.
- A process manager on a plain virtual machine (systemd, or the provider's equivalent) does the same job without a container.

## 4. What was verified, and what was not

Verified by `npm run test:release` (this computer, plain HTTP, Chrome): the headers on every response; page never cached and built assets cached forever; only files inside the site folder are served and paths that climb out return the page; other methods refused; the page works under these headers and refuses to be framed; signaling on the same port accepts a sender, refuses a foreign website's origin (403), answers noise with an error and drops an oversized message.

Not verified: TLS, a proxy, `Strict-Transport-Security` on a real host (only that the header is sent when the proxy says HTTPS), behaviour under load or many visitors, restarts, any real domain, DNS, a second computer on the internet.

## 5. Decisions you need to make

1. **Domain name** and the product name (the working name "Passage" is not cleared for use).
2. **Provider.** Any that gives a small VM or container with WebSocket support. Compare price, location and the provider's own logging.
3. **Which public address helper** (STUN). Cloudflare's is used now; it learns each device's address. Running your own is possible but needs a public server.
4. **Relay (TURN).** Not offered. Some networks (strict firewalls, some mobile networks) do not allow a direct connection; the share of real users affected has not been measured. Those users see a clear failure message. A relay costs bandwidth and money and would see encrypted traffic; add it only if you decide to.
5. **Monitoring.** Without logs, you learn about trouble from `/health` and the provider's metrics. Decide what you keep.

## 6. Spending

Nothing in this document spends money. Each of the decisions above leads to a purchase or subscription; each needs your permission first.
