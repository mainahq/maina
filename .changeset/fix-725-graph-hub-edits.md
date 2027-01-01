---
"@mainahq/core": patch
---

The code graph stays fast after an edit to a file that thousands of others import. Only the files that use a symbol the edit changed are resolved again; before, every importer was, which took 32 seconds on 8,000 Python files and now takes about 0.1. The first index is quicker too. An existing graph is rebuilt once, from the parses it already holds.
