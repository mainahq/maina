---
"@mainahq/cli": patch
---

When a line of the queue for Maina Cloud is damaged on disk, the queue now records which event was lost and why, next to its other gaps. Before, the event disappeared without a local trace, and only the cloud saw that a number was missing.
