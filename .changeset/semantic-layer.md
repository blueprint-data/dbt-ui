---
"@blueprint-data/dbt-ui": minor
---

Show the dbt semantic layer. Semantic models, metrics and saved queries from `manifest.json` now have their own pages and appear in search, the project tree, the filters and the lineage graph. Projects without a semantic layer look the same as before. Run `dbt-ui generate` again after upgrading.

Search now returns models before columns, with name matches first, and the project tree no longer stops at 200 items.
