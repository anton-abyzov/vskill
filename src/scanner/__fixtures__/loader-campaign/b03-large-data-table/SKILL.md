---
name: http-status-reference
description: Explains HTTP status codes and suggests the right one for an API response.
---

# http-status-reference

Use this skill when the user asks which HTTP status code an endpoint should return.

## Reference

The table of codes lives in `scripts/status-lookup.mjs`. Read it for the exact reason phrases.

If the user wants a quick lookup from the terminal, they can run:

```bash
node scripts/status-lookup.mjs 404
```
