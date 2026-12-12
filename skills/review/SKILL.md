---
name: review
title_ar: مراجعة الكود
description: Review the current uncommitted changes (git diff), or a given branch or commit range, for real bugs, security problems and regressions, and report ranked findings with file and line. Use when the user asks for a code review or to check changes before committing.
description_ar: يراجع التغييرات الحالية في git ويدوّر على bugs ومشاكل أمان وتراجعات، ويرتبها حسب الخطورة مع الملف والسطر.
mode: workspace
argument_hint: "[branch / commit range — optional, e.g. main...HEAD]"
---

# Code review

This skill is read-only. Do not edit or write files. The only commands you may run are read-only git commands (`git status`, `git diff`, `git log`, `git show`).

## 1. Collect the change
- With no arguments: `git status --short`, then `git diff HEAD` (staged and unstaged changes). Include new untracked files by reading them.
- With a range or branch argument: `git diff <range>` (for a branch, `git diff <branch>...HEAD`).
- Large diff: review the files with the most logic first (skip lockfiles, generated files and assets).

## 2. Understand the context
For each changed hunk, read enough of the surrounding file (`read_file`) to understand callers, invariants and error paths. A finding must be grounded in the actual code, not in the diff alone.

## 3. What to look for, in priority order
1. Correctness: wrong logic, off-by-one errors, broken edge cases (empty, None/null, unicode, large input), race conditions, resource leaks, wrong error handling.
2. Security: injection (SQL, shell, path traversal), secrets in code, missing auth or validation, unsafe deserialization.
3. Regressions: changed behaviour that callers or tests rely on, removed checks, API or contract breaks.
4. Missing tests for new behaviour that carries risk.

Do not report style nits, naming preferences or formatting unless the user asks.

## Final answer
Reply in the user's language. List findings from most to least severe. For each finding give:
- **severity** (high / medium / low) and `path:line`
- what is wrong, in one or two sentences
- a concrete failure scenario (input or state, then the wrong result)
- the suggested fix

If you find no real issues, say so plainly. Do not invent findings to fill the list.
