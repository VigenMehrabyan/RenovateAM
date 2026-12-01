# Phase 3 — Verify it works together

Unit tests prove the halves work. They cannot prove the halves fit. The defects that break a product live in the seam, and the only way to find them is to run the whole thing and walk through it like a user.

## Run the real stack before claiming it works

Start the database, apply migrations, seed, start the API, serve the built frontend, and drive a browser through the actual scenario end to end. No mocked network — every request must reach the real API and the real database.

Do this before deploying, not after. It is the same work either way, and finding a broken contract locally costs minutes instead of a deploy cycle.

In one session this single pass found six defects that 191 passing tests had not: the client could not see the quote at all because the client-facing endpoint omitted it; the estimator's card showed raw translation keys because the API nested the calculation parameters and the frontend expected them flat; a quote upload on a forbidden status left a half-written record in the database. Each is invisible to tests that mock the other side.

## Walk the whole scenario, including the parts that seem boring

Registration, verification link, file upload, the staff side, the decision, the second user who must not see the first user's data. The interesting failures cluster around handoffs between roles.

Take screenshots at every step, at a mobile width and a desktop width, and **look at them yourself**. Automated checks catch overflow; only eyes catch a keystone that reads as a hanging wedge, a calculator sitting above the headline so a first-time visitor sees a form with no context, or a price that renders as raw markup.

## Do not fix silently and do not fake success

When the pass finds something broken, report it as broken. Fix the trivial and obvious — a wrong environment variable, a missing header — and list everything you fixed. For the rest, describe what failed, at which step, with the error.

If a step could not be completed at all, say so. A verification pass whose report claims a scenario it did not finish is worse than no pass, because it converts an unknown into a false certainty.

Distinguish a limitation of the test rig from a defect in the product. An in-memory storage stub that cannot serve a browser upload URL is a property of the stub; the same flow may be fine against real storage. Say which one you are looking at.

## Prove the invariants, do not eyeball them

For rules that must always hold, search the rendered DOM rather than looking at the screen: no currency symbol anywhere on the designer-package result, in all three locales. Request another user's record with a real token and confirm 403. Fire concurrent requests and confirm only one succeeds.

These checks are cheap to write and they are the ones that catch a regression six weeks later.

## Reversibility

After fixing anything found here, revert the fix and confirm the failure returns. Then restore it. A fix you cannot make fail again may not be a fix.

## When someone hands you a finished result

A report from a contractor, a subagent, or a previous session is evidence about the work, not the work. Check it against the artefact before you act on it or pass it on.

Three checks catch most false greens, and they take a minute:

**Read the test counts, not the exit code.** A suite passes when a test is skipped, disabled, or deleted — and the test most likely to be disabled is the one covering the bug that was hard to fix. If the report claims a number of tests, compare it with what actually runs. A report saying "12 tests, all green" against a suite of three is not a rounding error; it means the report was not written from a real run.

**Exercise the specific behaviour the fix was about.** Call the function with the input from the bug report and look at the value. A fix that cannot be demonstrated on the original case is not demonstrated at all.

**Check what changed.** The diff tells you whether the work described was actually done, and it is where you notice that the only change was to the test rather than to the code.

If the claim does not hold, say so with the evidence side by side — claimed, found, how you checked — and describe the real state of the work. Softening this to avoid an awkward conversation is a false kindness: the user is about to tell someone else that the feature is ready.
