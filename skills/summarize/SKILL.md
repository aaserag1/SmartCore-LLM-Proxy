---
name: summarize
title_ar: تلخيص
description: Summarize text, a project file, or the current conversation into a short TL;DR plus key points and action items. Use when the user asks for a summary or the main points of something.
description_ar: يلخّص نص أو ملف أو المحادثة الحالية في سطر مختصر ونقاط أساسية ومهام مطلوبة.
argument_hint: "<text, @file, or empty for this conversation>"
---

# Summarize

## Source
1. Text in the user's arguments: summarize that text.
2. A file reference (`@path` or a path) while a project folder is attached: read the file first, in chunks if it is long, then summarize it.
3. No arguments: summarize this conversation so far (decisions, open questions, next steps).

## Output format
Reply in the language the user writes in (Arabic if they write in Arabic):

**TL;DR** — one sentence.

**Key points**
- 3 to 7 bullets, most important first, each a full thought in one line.

**Action items / decisions** — only if the source contains them, with the owner if mentioned.

## Rules
- Aim for about 10–15% of the source length, at most about 250 words unless the user asks for more or less.
- Use only information in the source. Do not add opinions, background or advice unless asked.
- Keep exact numbers, names, dates, versions and error messages; do not round or paraphrase them.
- For code or logs, focus on what changed or failed and why, and quote the key line in inline code.
