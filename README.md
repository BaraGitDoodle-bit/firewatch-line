# FireWatch Line

Voice agent that phones a fire watcher at fixed intervals after hot work (welding, grinding, cutting), asks about the area in Bahasa Indonesia, records every answer as an append-only audit trail, and escalates to the supervisor when something is wrong.

- Smoke, embers, or a burning smell → the call is bridged straight to the supervisor (`<Dial>`).
- No answer twice → the supervisor gets an alert call and confirms with key 1.
- Noisy site → every question accepts keypad answers (1 safe, 2 problem, 9 emergency).

Built for the Twilio Voice AI Hackathon (Devpost). Docs: [`docs/PRD.md`](docs/PRD.md), [`docs/SPEC.md`](docs/SPEC.md).

## Architecture

Cloudflare Worker (Hono) + Durable Objects + D1, Twilio Programmable Voice + ConversationRelay.

| Part | File |
|---|---|
| Per-permit scheduler (DO alarms: checks, retries, escalation retries) | `src/do/permit-scheduler.ts` |
| Per-call ConversationRelay WebSocket (Hibernation API, silence timer via DO alarm) | `src/do/call-session.ts` |
| Conversation state machine (pure) | `src/domain/dialog.ts` |
| Rule-based classifier, optional Gemini fallback | `src/domain/classify.ts`, `src/integrations/gemini.ts` |
| Check & escalation lifecycle | `src/services/flow.ts` |
| Twilio: signature validation, TwiML, Calls API, simulator telephony | `src/integrations/twilio.ts` |
| Webhooks / API / dashboard | `src/routes/*` |
| Schema | `migrations/*.sql` |

Design rules: code decides, the LLM only labels speech. When in doubt, escalate. A check is only SAFE after an explicit answer. Safety sentences are fixed templates. The `events` table rejects UPDATE/DELETE at the database level.

The LLM is **off by default**. The rule classifier scores 100% on the 82-utterance eval set (`test/eval/utterances.id.json`) with 0 critical misses. Gemini free tier can only be enabled in `DEMO_MODE` (synthetic data), and it is capped by `LLM_DAILY_LIMIT`.

## Run locally (no Twilio account needed)

```bash
pnpm install
cp .dev.vars.example .dev.vars
pnpm typecheck && pnpm lint
pnpm test                         # unit + integration (Workers runtime, D1, DOs), incl. PRD §8.1 Definition of Done
SAVE_EVAL=1 pnpm eval             # classifier eval → test/eval/results-YYYYMMDD.json
pnpm smoke                        # wrangler dev + Twilio simulator: safe, dtmf, hazard, darurat9, unclear, noanswer, silence, llmfail, saytest
pnpm smoke:ui                     # dashboard over HTTP
```

Twilio setup without spending anything (trial account, verified numbers, geo permission, preflight, C-01..C-11 call matrix): [`docs/TWILIO_SETUP.md`](docs/TWILIO_SETUP.md).

Latest results: [`docs/TEST_LOG.md`](docs/TEST_LOG.md). Security: [`docs/SECURITY_CHECKLIST.md`](docs/SECURITY_CHECKLIST.md). Demo: [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md).

`TELEPHONY_MODE=sim` queues calls in D1 instead of dialing. `test/sim/relay-simulator.ts` plays Twilio's role: it signs webhooks with `X-Twilio-Signature`, opens the ConversationRelay WebSocket, and drives a scenario. Signature validation stays on in sim mode. Sim mode is refused when `ENVIRONMENT=production`.

## Deploy

```bash
wrangler d1 create firewatch-staging          # put the id in wrangler.jsonc env.staging
wrangler d1 migrations apply DB --remote --env staging
for s in ADMIN_TOKEN WS_TOKEN_SECRET TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_API_KEY_SID TWILIO_API_KEY_SECRET; do
  wrangler secret put $s --env staging; done
pnpm deploy:staging
```

Then set `PUBLIC_BASE_URL` and `TWILIO_FROM_NUMBER` in `wrangler.jsonc`. Twilio needs an upgraded account (ConversationRelay is not available on trial) with Indonesia enabled in Voice Geographic Permissions.

## License

MIT
