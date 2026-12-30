---
"@mainahq/core": minor
---

`maina verify` and `maina commit` warn when a changed line holds the home folder of the person running Maina, which shows their user name and breaks on other machines. The warning never blocks and doesn't repeat the folder (#730).
