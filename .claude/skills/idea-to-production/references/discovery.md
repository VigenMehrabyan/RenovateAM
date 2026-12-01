# Phase 1 — Frame the problem

The goal of this phase is not a plan. It is finding out whether the thing the user wants to build solves the problem they actually have, and what the cheapest way to find out is.

## Reformulate before agreeing

Users describe solutions. Underneath is a problem, and it is usually stated slightly wrong. Restate it in your own words and check the restatement with them — it is the highest-leverage minute in the whole project.

A worked example: a renovation company wanted a platform that gives clients a price online, because "we waste time estimating for clients who then refuse". The real problem was not estimating — it was that the most expensive resource (a site visit plus an estimator) was spent on clients whose budget nobody had checked. That reframing changed the product: the value is in a cheap automatic filter before any human touches the request, not in moving the same manual work online.

Ask yourself: does the proposed solution remove the expensive step, or just relocate it?

## Challenge once, then commit

When the plan has a contradiction, name it plainly with the reason, offer the alternative, and let the user decide. Microservices on a host that only serves static files and functions. A marketing redesign while the core flow is broken in two places. Fifty features in an MVP.

Say it once. Repeating it is nagging; staying silent is negligence.

## Find the blocker before the backlog

Every project has one dependency that makes the rest pointless if missing. Find it in the first conversation.

Ask what the automatic part needs in order to work at all. In the renovation case the answer was a price list — and there wasn't one; every estimate was made from scratch in the estimator's head. Without a structured rate base the automatic calculation was impossible in principle, which made it the critical path, running in parallel with development rather than after it.

Blockers are usually data, access, or a decision nobody has made — rarely code.

## The cheapest test of the hypothesis

Before building, ask what would prove the idea wrong for the least money. Usually it is talking to people, not writing software.

If the whole product rests on "clients refuse because of price", then calling fifteen clients who refused costs two days and can invalidate months of work. Propose that test explicitly, and say what result would mean "do not build this".

## Distinguish claim types

Label statements so the user can tell them apart: **fact** (they told you, or you measured it), **assumption** (you are inferring), **recommendation** (your judgment), **decision** (agreed), **TBD** (unknown, needs an answer). This costs nothing and prevents your guesses from hardening into their requirements.

Keep the TBDs in a visible list. They are the questions that block real work.

## Scope the MVP to one flow

An MVP is one end-to-end scenario that works, not a thin version of everything. Write down what is in, what is out, and why — the "out" list prevents more argument than the "in" list.

Write acceptance criteria as observable behaviour, in the user's language, including the unhappy paths: what happens with no files, a wrong format, an expired link, a duplicate submission. These become the test suite later, so the effort is not wasted.

Include the cheap field that pays for itself: a mandatory reason on every rejection tells you in two months where you are actually losing deals.

## Metrics that can embarrass you

Pick the metric that would show failure, not the one that always goes up. Registrations and requests will rise; that proves nothing. In the renovation case the honest metric was hours of site visits and estimator time per closed deal.

Then check the metric is measurable by the system you are building. If it is not — the platform has no way to record estimator hours — say so now and add the field, rather than discovering it after launch.

## Deliverable

Produce a document the user can act on: the reframed problem, the funnel with costs per step, the blocker, the MVP scope in and out, acceptance criteria, edge cases, metrics, risks, and open questions. Publish it where they can come back to it, and save it to the project so the next session starts with context instead of from scratch.
