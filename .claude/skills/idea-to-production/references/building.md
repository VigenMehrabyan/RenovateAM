# Phase 2 — Build with subagents

You orchestrate; agents implement. Your value is in the framing, the constraints, and the checking — not in typing the code yourself.

## Set the quality gates before the first line

Agree with the user what "clean" means, as a list of commands that must exit zero: lint, typecheck, tests, build. Without this definition nobody can ever say "done", and the debug loop never terminates.

Put the gates in CI early. A machine that checks on every push beats a promise, and the first CI run on a new project reliably finds one or two differences between the developer's machine and a clean one.

## Give an agent enough to not re-derive decisions

A good agent prompt contains:

- **What the product is**, in three sentences — enough that the agent's judgment calls point the same direction as yours.
- **Which files to read first** — the spec, the architecture, the acceptance criteria.
- **What is already decided** — stack, structure, naming, constraints. Otherwise it will redesign what you settled yesterday.
- **What it must not break** — the invariants that matter more than the feature. Name them: "the designer package must never display a price", "the calculation formula exists once and is imported, never duplicated".
- **What done means** — the exact commands, with real numbers in the report.
- **Permission to fail honestly** — say explicitly: do not report tests you did not run; if something cannot work here, say so and explain why.

That last one matters more than it looks. An agent that may say "PostgreSQL is unavailable, so integration tests are marked skipped" gives you the truth; one that feels obliged to succeed gives you a green report over an untested system.

## Split roles across agents

Separating implementation from debugging works because the second agent has no attachment to the first one's choices. Sequence: implement → you verify → debug pass → you verify → commit.

The debug agent needs a different instruction from the implementer. Tell it: the gates are already green, so do not re-run them and report success — find what the tests cannot see. Point it at the classes of defect that matter: races, state surviving logout, empty and error states, behaviour when a dependency is down, the narrowest viewport, the longest translation, keyboard-only navigation.

If you have diagnosed the cause yourself, hand over the diagnosis and ask the agent to verify it rather than assume it. You are often right and occasionally wrong.

## Check the work regardless

Run the gates yourself after every agent finishes. It costs one call and it is the difference between reporting and vouching.

Look at the artefacts, not just the summary. If an agent says it fixed a layout, open the screenshot — and if the file's timestamp predates the fix, take a fresh one yourself. Stale evidence is the most common way a false success reaches the user.

## Bundle repeated work

If several agents independently write the same helper — a screenshot harness, a build script, a fixture generator — that is a signal to write it once and put it in the project rather than paying for it every time.

## Commit messages that survive

Write the message for the person who finds this commit in six months while hunting a bug. Say what was broken, what it would have caused, and why the fix takes this shape. "Fixed a race" is worthless; "the cache was cleared synchronously but a still-mounted component refetched immediately, so the next user saw the previous user's request" is a message that answers questions.

Split unrelated work into separate commits — a brand package and a redesign are two commits, not one — so the history reads as a sequence of decisions.
