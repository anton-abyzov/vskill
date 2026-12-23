#!/usr/bin/env python3
"""Print a short profile of each column in a CSV file.

Reads only the file named on the command line. No network, no writes.
"""
import csv
import sys


def profile(path):
    with open(path, newline="", encoding="utf-8") as handle:
        rows = list(csv.reader(handle))
    if not rows:
        return []
    header, body = rows[0], rows[1:]
    out = []
    for index, name in enumerate(header):
        values = [row[index] for row in body if index < len(row)]
        empty = sum(1 for v in values if v.strip() == "")
        numeric = sum(1 for v in values if v.replace(".", "", 1).lstrip("-").isdigit())
        kind = "number" if values and numeric == len(values) - empty else "text"
        out.append(f"{name}: {kind}, {len(set(values))} distinct, {empty} empty")
    return out


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: python3 scripts/profile_columns.py <file.csv>")
        sys.exit(2)
    for line in profile(sys.argv[1]):
        print(line)
