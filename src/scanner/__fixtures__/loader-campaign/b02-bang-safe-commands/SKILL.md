---
name: commit-message-helper
description: Drafts a commit message from the staged changes in the current repository.
allowed-tools: Bash(git status:*), Bash(git diff:*), Bash(date)
---

# commit-message-helper

Current state:

!`git status --short`

Today:

!`date +%Y-%m-%d`

## Steps

1. Read the staged diff with `git diff --cached`.
2. Summarize the change in one line under 72 characters.
3. Show the draft to the user and let them edit it before committing.
