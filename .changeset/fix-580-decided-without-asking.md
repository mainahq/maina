---
"@mainahq/core": patch
---

Promotion reports count an action as decided without asking only when it is allowed, or denied and the label agrees. A wrong or unlabelled deny now counts as an ask, so a candidate can't look more useful by denying what it should ask about (#580).
