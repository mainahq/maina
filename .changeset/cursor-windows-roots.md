---
"@mainahq/cli": patch
---

On Windows, the Cursor hooks find the repository again. Cursor sends the workspace as `/c:/Users/...`, which maina took for a folder outside any repository, so it asked about every action and logged none.
