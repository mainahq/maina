---
"@mainahq/cli": patch
---

On a machine enrolled in Maina Cloud, `maina run` exits as soon as its run is over. Before, it could stay for up to 10 seconds, waiting for an answer from the run board that nobody needed any more.
