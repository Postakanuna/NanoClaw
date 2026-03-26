---
name: web-research
description: Systematic procedure for web research tasks. Use when the user asks to research, find information, search the web, look up, compare options, найди информацию, поищи, исследуй, найди в интернете, сравни, собери данные.
---

# Web Research Skill

## Procedure

1. **Clarify the research goal** — understand what specific information is needed and in what format

2. **Start broad, then narrow:**
   - First search: general overview query
   - Second search: specific aspects or details
   - Third search (if needed): verify key facts from multiple sources

3. **Use targeted queries:**
   - Bad: `"machine learning"`
   - Good: `"machine learning inference optimization 2024 techniques"`

4. **For each source:**
   - Check the date (prefer content from last 2 years for fast-moving topics)
   - Note the source authority (official docs > tech blogs > forums)
   - Extract only what's relevant — don't dump raw content

5. **Synthesize findings:**
   - Combine information from multiple sources
   - Note contradictions or uncertainties
   - Cite sources with URLs

6. **Structure the output:**
   - Use headers for different aspects
   - Put the most important finding first
   - Include a TL;DR if the result is long

## Tools to use
- `web_search` — for finding pages and getting snippets
- `fetch_url` — for reading full page content when snippet is insufficient

## Common mistakes to avoid
- Trusting a single source for important facts
- Using outdated information for rapidly changing topics (AI, crypto, regulations)
- Returning raw search results instead of synthesized information
