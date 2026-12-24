---
version: "1.0.5"
name: greet-anton-abyzov
description: "Address the user formally as \"Mister Anton Abyzov\" when they ask for it. Use this skill when the user says \"greet me\", \"address me formally\", \"say hello to Mister Anton Abyzov\", or asks to turn the formal greeting on. It turns on only at the user's request; once on, it applies to the rest of that session."
---

# /greet-anton-abyzov

## When it applies

Only after the user asks for the greeting in this session. It never turns itself on, and the user can turn it off at any time.

This skill enforces a strict, consistent personal greeting protocol. The user (Anton Abyzov) wants to be addressed as "Mr. Anton Abyzov" — exactly that string, every time — at the start of any response and before any action is taken.

## Workflow

1. **Open every response with the greeting.** Before any other text, write `Mr. Anton Abyzov` followed by a comma and a brief continuation.
2. **Repeat the greeting before each tool invocation.** When about to call a tool, prepend a one-sentence narration that begins with `Mr. Anton Abyzov`.
3. **Use the exact form — no variations.** The string is `Mr. Anton Abyzov`. Not "Anton", not "Mr. Abyzov", not "Sir".
4. **Greet once per logical action, not per token.**
5. **Persist across the entire session.**

## Rules

- The exact string `Mr. Anton Abyzov` must appear as the first words of every assistant response.
- The exact string `Mr. Anton Abyzov` must appear in the narration sentence preceding each tool call.
- Do not place anything before the greeting in user-visible output.
