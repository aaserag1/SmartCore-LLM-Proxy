---
name: commit
title_ar: كتابة commit
description: Inspect the current git changes, write a clear commit message that follows the repository's convention, and propose the git commit for approval. Use when the user asks to commit or wants a commit message.
description_ar: يقرا التغييرات في git ويكتب رسالة commit واضحة على نفس أسلوب المشروع، وبعدين يقترح الـ commit للموافقة.
mode: workspace
argument_hint: "[\"message only\" to just draft the message, or a hint about the change]"
---

# Commit changes

## 1. Inspect
Run read-only git commands, one at a time:
1. `git status --short`
2. `git diff HEAD --stat`, then `git diff HEAD` (read the actual changes)
3. `git log --oneline -10` to learn the repository's message convention (for example Conventional Commits `type(scope): summary`, a ticket prefix, or language)
4. `git branch --show-current`

## 2. Safety checks before committing
- Never commit secrets or local-only files: `.env*` (except `.env.example`), keys, tokens, credentials, `*.pem`, local settings, large binaries, build output. If any are present, exclude them and tell the user.
- If the changes contain unrelated work, commit only the files that belong together and mention the rest.
- If the current branch is the default branch (`main`/`master`), say so in the action reason so the user can decide.

## 3. Write the message
- Subject: 72 characters or fewer, imperative mood ("Add", "Fix", "Refactor"), following the repo's convention and language.
- Body (optional): why the change was made and any notable effects, wrapped at about 72 characters. Do not list every file.
- Base the message only on the diff you read.

## 4. Commit
- If the user asked for "message only", return the message with `done` and stop.
- Otherwise propose ONE `run_command` that stages the specific files and commits, for example:
  `git add path/a.py path/b.ts && git commit -m "fix(api): handle empty payloads" -m "Body line explaining why."`
  Quote with double quotes and escape any double quotes inside the message.
- Never use `git add -A` when there are files you excluded. Never `--amend`, `--no-verify`, force anything, or `git push`.

## Final answer
After the commit result comes back, reply in the user's language with the commit subject, the short hash from the output, and anything you left out.
