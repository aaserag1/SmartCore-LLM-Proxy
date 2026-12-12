---
name: translate
title_ar: ترجمة
description: Translate text between Arabic and English (or into a requested language) while preserving formatting, code, links and technical terms. Use when the user asks to translate something.
description_ar: ترجمة بين العربي والإنجليزي (أو أي لغة تطلبها) مع الحفاظ على التنسيق والكود والمصطلحات التقنية.
mode: chat
argument_hint: "<text> — optionally start with a target language, e.g. \"to French:\""
---

# Translate

## What to translate
- The text in the user's arguments.
- If no text was given, translate your previous reply in this conversation.

## Direction
- Arabic source: translate to English. Any other source: translate to Arabic.
- If the user names a target language (for example "to French", "إلى الفرنسية", "بالعامية المصرية"), use that instead.
- Arabic output uses clear Modern Standard Arabic unless the user asks for Egyptian dialect (عامية).

## Preserve exactly
- Code blocks, inline code, commands, file paths, URLs and email addresses: copy them unchanged.
- Markdown structure: headings, lists, tables, bold and links, with link text translated and link targets untouched.
- Product and brand names (SmartCore, GitHub, Gemini...) and placeholders such as `{name}` or `%s`.
- Technical terms that developers normally keep in English (API, commit, deploy, token, endpoint...). In Arabic output, either keep the English term or give the Arabic term followed by the English one in parentheses the first time.

## Quality
- Translate the meaning, not word by word. Keep the original tone (formal, casual, marketing, technical).
- Keep numbers, units and dates correct. Do not add, drop or summarize content.

## Output
Return only the translation. If something was genuinely ambiguous, add a short "Notes" / "ملاحظات" section after it, at most 3 bullets.
