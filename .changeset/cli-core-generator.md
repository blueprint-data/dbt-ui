---
"@blueprint-data/dbt-ui": patch
---

Fix `dbt-ui generate` in the npm package: lineage edges were stored in the wrong direction, and sources and column search were missing. Run `dbt-ui generate` again after upgrading, and remove `DBT_UI_EDGE_DIRECTION=dep_model` if you set it to work around this.
