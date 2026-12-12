---
name: fix-tests
title_ar: إصلاح الاختبارات
description: Run the project's test suite, diagnose failing tests, and fix the root cause step by step until the suite passes. Use when the user says tests are failing or asks to make the tests pass.
description_ar: يشغّل اختبارات المشروع ويحدد سبب الفشل ويصلحه خطوة بخطوة لحد ما الاختبارات تعدّي.
mode: workspace
argument_hint: "[test file or test name — optional]"
---

# Fix failing tests

## 1. Find the test command
Read the project's own instructions first: `README*`, `CONTRIBUTING*`, `CLAUDE.md`, `AGENTS.md`, `package.json` scripts, `pyproject.toml`, `Makefile`. Prefer the command they document. Otherwise:
- Python: `python -m pytest -q` if pytest is configured (`pytest.ini`, `[tool.pytest]`, `conftest.py`), else `python -m unittest discover -s tests -v`
- Node: `npm test` (or `pnpm test` / `yarn test` matching the lockfile)
- Go: `go test ./...` · Rust: `cargo test` · .NET: `dotnet test`

If a virtualenv exists (`.venv`), run Python through it (`.venv\Scripts\python` on Windows, `.venv/bin/python` elsewhere).
If the user passed a test file or test name, run only that first.

## 2. Run the tests
Propose the command with `run_command`. Run one command at a time and wait for its result. Never chain unrelated commands.

## 3. Diagnose each failure
For every failing test:
1. Read the failing test and the code it exercises (`read_file`, `search_text`).
2. Identify the root cause from the actual traceback or assertion. Do not guess.
3. Decide whether the code or the test is wrong. The default assumption is that the code is wrong. Only change a test when it clearly contradicts the intended behaviour, and say why.

## 4. Fix
- Make the smallest correct change with `edit_file`, one logical fix per edit.
- Never delete, skip or `xfail` tests, never weaken assertions, never special-case test inputs, never catch-and-ignore errors just to turn the suite green.
- After each fix, re-run the specific failing test, then the full suite.

## 5. Stop conditions
- All tests pass: finish.
- After 5 fix attempts without progress, or if the failure needs information you do not have (credentials, network, external services): stop and explain.

## Final answer
Reply in the user's language with:
- the root cause of each failure, one line each
- the files you changed
- the final test result (passed/failed counts) from the last run
