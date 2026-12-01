# Phase 5 — Deploy

Two components, two hosts: the API and its database on an application host (Railway in this pipeline), the frontend on a static host (Netlify). They are joined by one thing — the frontend must know the API's address — and most deployment failures are about that one thing.

## Order matters

Backend first. A frontend deployed against a backend that does not exist builds fine and then hangs on the first request, which looks like a frontend bug and is not. Get the API answering, then point the frontend at it.

## Backend checklist

**Variables.** Reference the database rather than copying its URL (`${{Postgres.DATABASE_URL}}`), so it survives the database being recreated. Set the storage and mail drivers explicitly — most applications require real credentials for the production drivers and will refuse to start without them. In-memory stubs let you launch and demo, but say clearly what stops working: verification emails go nowhere, uploads fail.

**Migrations.** Put them in a pre-deploy step so every deploy applies them without anyone remembering. Check they are idempotent.

**Seed data.** An application with an empty rates table starts successfully and is useless. Seeding often needs an administrator password — that is the user's credential. Ask them to set it themselves in the host's dashboard; you neither need nor should see it.

**Restart policy and a domain.** Then read the logs and confirm the process actually started and is listening, rather than trusting a green status.

## Reading a failed deploy

The log names the cause more often than not. Look for the first error, not the last — the tail is usually the process manager reacting to a failure that happened earlier.

A crash immediately after start, before any request, is almost always missing configuration. `Обязательная переменная окружения ... не задана` is a complete diagnosis: the build was fine, the runtime configuration is not.

If you cannot reach the deployed URL from your sandbox, that is your network, not their outage. Say so and confirm through the host's own logs and status instead of reporting the service as down.

## Frontend checklist

The API address must exist at build time. If the build script deliberately fails when it is missing — a good design, since the alternative is shipping a site with a dead proxy — then a missing variable produces a build failure that looks mysterious until you connect the two.

**Reproduce the host's build locally before guessing**: clean clone, frozen install, the exact build command. If it passes locally with the variable and fails without it, you have the answer without reading a single remote log.

**Verify that a variable you set actually saved.** Write it, then read the list back. A dashboard API can report success and store nothing — this happened in the session that produced this skill, and cost three failed builds before anyone read the list back.

When a configuration value is not secret — a public API origin is visible in the redirect rules and in every browser's network tab — prefer committing it to the repository over a dashboard variable. The build becomes reproducible and stops depending on whether someone remembered to set it, while an environment variable can still override it.

**Proxy rather than call cross-origin** where refresh cookies are involved, so they stay same-site and CORS stays simple.

## Tell the user what does not work yet

A deploy that succeeds is not a product that works. List plainly what is still stubbed and what it takes to finish: email needs a provider key, uploads need a bucket, the core calculator works without either. That last clause matters — it tells them what they can show someone today.
