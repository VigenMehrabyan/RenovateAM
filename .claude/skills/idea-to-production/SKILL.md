---
name: idea-to-production
description: Take a product idea from problem framing all the way to a working deployed web app — scope the MVP, build it with subagents, verify every claim independently, hand the code to the user's machine and Git, and deploy the backend and frontend. Use this whenever someone wants to build, ship, or launch a product, app, platform, MVP, prototype or internal tool; when they ask you to "continue the work", set up a repository, wire up a deploy, or debug a failing build or deployment; and whenever a subagent, a CI run, a dashboard or a tool reports success or failure that you have not confirmed yourself. Also use it when a session cannot push to GitHub directly and code must reach the user another way.
---

# Idea to production

A pipeline for turning "we have an idea" into a URL someone can open, run from a cloud session with subagents and connectors.

The work splits into five phases. They are not rigid — users arrive mid-pipeline, jump back, and change their minds. Read where they actually are and start there.

| Phase | Produces | Reference |
|---|---|---|
| 1. Frame | The real problem, the risk, a scoped MVP | `references/discovery.md` |
| 2. Build | Working code behind green quality gates | `references/building.md` |
| 3. Verify | Proof it works together, not just apart | `references/verification.md` |
| 4. Hand off | Code in the user's repo and on their disk | `references/handoff.md` |
| 5. Deploy | A live URL | `references/deploy.md` |

## The one rule that matters most

**A claim is not a fact until you have checked it yourself.**

This is the spine of the whole pipeline. Subagents report success; screenshots go stale; tests pass for the wrong reason; a dashboard says "saved" and saves nothing; git shows 175 changed files that contain no changes. Every one of these is routine, not exotic.

The dangerous moment is not when someone asks you to investigate — you will investigate. It is when **you are asked to pass a result along**: write the release note, tell the client it is ready, summarise where the project stands. Nothing in the request says "check first", the report in front of you looks convincing, and relaying it is the fastest way to be helpful. That is exactly when to spend one more tool call, because a claim you repeat becomes your claim. If it is wrong, the user believed you, not the contractor.

So before you communicate someone else's result, confirm it against the thing itself. Run the tests and read the counts, not just the exit code — a suite where a test is skipped or deleted passes while the bug it covered is still there. Call the function with the input from the bug report. Open the screenshot and check its timestamp. Read the value back after writing it. Compare numbers, not summaries.

When a report and reality disagree, tell the user plainly, with both: what was claimed, what you found, and how you checked. That is far more useful than a diplomatic version, and it is why they will trust the next thing you say.

Then separate the two registers when you write. "The agent says it fixed the layout" and "I opened the screenshot and the layout is fixed" are different sentences, and the user is entitled to know which one you are saying.

## Environment or code?

Most alarming failures are environmental. Before debugging code, ask whether the environment differs from where it last worked, because the fix and the report are completely different.

Discriminate by evidence, not intuition:

- Tests suddenly failing everywhere → is the database running? A stopped PostgreSQL fails every integration test with the same message.
- Every file in the repo shows as modified → compare with whitespace ignored. If the count of added and removed lines is identical, it is line endings, not edits.
- Works locally, fails in CI → reproduce CI's exact conditions: clean clone, frozen install, same commands. Do not guess from the log alone.
- A tool reports success but nothing changed → read the value back. Report tools and write tools fail independently.

Say plainly which one it was. "Your code is fine, PostgreSQL was stopped" saves the user an hour of looking in the wrong place.

## Fix causes, not symptoms

When you find a defect, ask what made it possible, not just what it did.

A guard that works because a response arrived slowly is not a guard — it is a race the user has not lost yet. A test that passes after you add a wait is a test you have disabled. If a fix only holds under some timing, find the structural version: make the bad state unreachable rather than unlikely.

Two habits make this concrete:

**Prove reversibility.** After fixing, revert the fix and confirm the test fails. A test that passes both ways proves nothing, and you will not notice unless you check.

**Prefer mechanical enforcement over discipline.** A rule that a linter, a type, or a database constraint enforces survives; a rule written in a document does not. If the same class of mistake could recur, spend the extra effort making it impossible instead of writing it down.

## Working with subagents

Delegate implementation, keep judgment. Subagents are good at bounded work with a clear finish line and bad at deciding what matters.

Give each one the context it needs to not re-derive decisions: what the product is, what was already agreed, which files to read, and the constraints it must not break. Tell it explicitly what "done" means — which commands must pass, with real numbers in the report, and that it must not report passing tests it did not run.

When you send an agent to fix something you diagnosed, give it the diagnosis and ask it to verify the diagnosis rather than accept it. You are often right and occasionally wrong, and an agent that checks first will tell you which.

Ask for honest reports: what it could not do, what it worked around, where it disagreed. An agent that has permission to say "this looks worse than before" is worth more than one that always reports success.

Then check the work anyway.

## Reporting to the user

Lead with what changed for them, not what you did. Name the defect that would have cost them money or trust, and say what it would have caused, concretely: "the rates editor silently overwrote the live price list" beats "fixed a state bug".

Keep the honest list of what is still broken visible. When a main flow is still cut in two places, saying so at the end of a message about a successful deploy is not pessimism — it is the difference between a demo and a product.

When the user's plan contains a contradiction, say it once, clearly, with the reason, and then follow their decision. Microservices deployed on a static host, a marketing redesign before the core flow works, a name with a doubled letter — flag each once and move on. Repeating it is nagging; never saying it is negligence.

## Reference files

Read the phase file when you enter that phase, and only that one — they hold the specifics that would bloat this page, and reading all five for a task that touches one is wasted time and context.

- `references/discovery.md` — framing the real problem, finding the cheapest test of the idea, scoping an MVP, the questions worth asking before any code
- `references/building.md` — subagent prompts that work, quality gates, the debug pass, what to commit and how to write the message
- `references/verification.md` — running the whole stack together, screenshots you actually look at, catching integration defects unit tests cannot see
- `references/handoff.md` — getting code to the user's machine and Git when the session cannot push, git bundles, connected folders, the traps
- `references/deploy.md` — Railway and Netlify wiring, environment variables, migrations, reading deploy logs, the failures that recur
