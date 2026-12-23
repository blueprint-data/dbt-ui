# @blueprint-data/dbt-ui

## 0.6.0

### Minor Changes

- e65d56c: Show the dbt semantic layer. Semantic models, metrics and saved queries from `manifest.json` now have their own pages and appear in search, the project tree, the filters and the lineage graph. Projects without a semantic layer look the same as before. Run `dbt-ui generate` again after upgrading.

  Search now returns models before columns, with name matches first, and the project tree no longer stops at 200 items.

### Patch Changes

- 8a9d935: Fix `dbt-ui generate` in the npm package: lineage edges were stored in the wrong direction, and sources and column search were missing. Run `dbt-ui generate` again after upgrading, and remove `DBT_UI_EDGE_DIRECTION=dep_model` if you set it to work around this.

## 0.5.2

### Patch Changes

- 58f4984: Security: Docker image and CLI now require patched Node.js 22.23.4 (CVE-2026-111497, Brotli OOB write via fetch).

## 0.5.1

### Patch Changes

- 135684b: fix(security): upgrade Next.js to 16.2.5 in bundled app — patches CVE-2026-44578 (SSRF, CVSS 8.6)

## 0.5.0

### Minor Changes

- 940d0a4: Bump

## 0.4.0

### Minor Changes

- b4a92b5: UI / UX improvements and fixes

## 0.3.2

### Patch Changes

- 2c7f6d5: Fix nextjs cache on manifest route

## 0.3.1

### Patch Changes

- cdfd12d: Docker platform deployment

## 0.3.0

### Minor Changes

- 8a85dd8: Add manifest.json compatibility route

## 0.2.1

### Patch Changes

- e64f8f6: Fix release

## 0.2.0

### Minor Changes

- d3c8433: Manifest API refresh & Dockerization

## 0.1.2

### Patch Changes

- 1ab7906: correct inverted lineage graph direction and add sources support

## 0.1.1

### Patch Changes

- 1eb4f97: improve README, fix CI workflows and npm package setup
