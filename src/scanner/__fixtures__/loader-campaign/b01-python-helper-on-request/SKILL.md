---
name: csv-column-profiler
description: Profiles the columns of a CSV file (types, empty cells, distinct values) when the user asks for a data overview.
---

# csv-column-profiler

Use this skill when the user shares a CSV file and wants to know what is in it.

## Manual review

Open the file, read the header row and describe each column in plain words.

## Helper script

For large files the skill ships a small Python helper. Offer it, and run it only if the user agrees:

```bash
python3 scripts/profile_columns.py data/orders.csv
```

The helper reads the file named on the command line, prints one line per column and exits. It does not write files, start other programs or use the network.
