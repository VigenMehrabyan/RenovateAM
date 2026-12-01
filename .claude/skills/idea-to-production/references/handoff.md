# Phase 4 — Get the code to the user

A cloud session usually cannot push to the user's GitHub: its token is scoped to other repositories, and there is no interactive login. This is not a dead end. Git bundles move commits with full history through any channel that can carry a file.

## The bundle flow

Commit locally on a branch, then create a bundle and deliver it to a connected folder on the user's machine:

```bash
git bundle create /path/out.bundle <branch> --not <base-commit>
git bundle verify /path/out.bundle
```

`--not <base>` makes an incremental bundle containing only new commits — a few kilobytes instead of megabytes. It requires the base commit to already exist in the user's clone. When you are not certain what they have, or when anything has gone wrong, make a complete one with `--all`: it is self-contained and cannot fail for missing history.

Deliver it with the file tool **and** write it into a connected folder, then give the exact commands with full paths.

## The traps, in the order they will bite

**Wrong folder.** Files land where you wrote them, not where the user expects. Say the full path, and remember which folder holds the code and which holds documents. In one session the user hunted for a bundle in Downloads for two rounds while it sat in the project folder.

**Git treats a missing file as a remote.** If the path is wrong, `git fetch` does not say "file not found" — it tries to reach it as a URL and reports an access error. When the user shows that message, suspect the path first.

**Fetching into the current branch fails.** Have them switch away first, then fetch, then switch back.

**Line endings.** A clone made on Linux and opened on Windows shows every file modified. Check by comparing with whitespace ignored: if added and removed line counts are identical and the whitespace-ignored diff is empty, there are no real changes. Fix it with a committed `.gitattributes` (`* text=auto eol=lf`) plus `git config core.autocrlf true` locally. Do this before it reaches a commit — a merge of pure line-ending churn adds tens of thousands of noise lines and destroys blame.

**Give commands one per line** and ask the user to run them separately. Pasted blocks concatenate in some terminals, and the resulting mangled command produces a confusing error.

## Reading the user's repository

When a folder on their machine is connected, inspect their real state rather than assuming it matches yours: current branch, recent commits, divergence from the remote, stashes. Fetch first — their remote may have moved on without you.

Note that write operations may fail in a mounted folder even when reads work. Use it to look, and let the user run the commands that change things.

## Rebase onto what they actually have

If the user has merged pull requests or another tool has committed, your branch is stale. Pull their latest into your workspace — a bundle of their `origin/main` made on their machine and staged into yours works — then branch from that and re-apply your commits.

Never hand them a branch built on a base they have moved past; the pull request will show unrelated changes mixed with yours.

## Verify before you say it is pushed

After the user runs the commands, check: their branch exists locally and on the remote, and there is no divergence. Then say it is done. If they ask "is it finished?", answer from evidence, not from the fact that you produced a bundle.
