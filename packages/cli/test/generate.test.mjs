import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import initSqlJs from "sql.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, "../bin/dbt-ui.js");
// Written by `dbt docs generate` on dbt 2.0.8 (manifest schema v12), without macros and docs.
const fixture = path.join(here, "fixtures/manifest-dbt-v2.json");

// Same dbt version, limited to one model and the semantic layer built on it.
const semanticFixture = path.join(here, "fixtures/manifest-semantic-layer.json");

const projectDirs = [];
let db;
let semanticDb;

function rows(sql, params = [], database = db) {
    const stmt = database.prepare(sql);
    stmt.bind(params);
    const result = [];
    while (stmt.step()) result.push(stmt.get());
    stmt.free();
    return result;
}

async function generate(manifest) {
    // Run from a directory without node_modules, like a dbt project.
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbt-ui-cli-"));
    projectDirs.push(projectDir);
    fs.mkdirSync(path.join(projectDir, "target"));
    fs.copyFileSync(manifest, path.join(projectDir, "target/manifest.json"));
    execFileSync(process.execPath, [cli, "generate"], { cwd: projectDir, stdio: "pipe" });

    const SQL = await initSqlJs();
    return new SQL.Database(fs.readFileSync(path.join(projectDir, "target/dbt_ui.sqlite")));
}

before(async () => {
    db = await generate(fixture);
    semanticDb = await generate(semanticFixture);
});

after(() => {
    db?.close();
    semanticDb?.close();
    for (const dir of projectDirs) fs.rmSync(dir, { recursive: true, force: true });
});

test("loads models and sources", () => {
    assert.deepEqual(rows("SELECT unique_id, resource_type FROM model ORDER BY unique_id"), [
        ["model.demo.mart.v1", "model"],
        ["model.demo.mart.v2", "model"],
        ["model.demo.stg_events", "model"],
        ["source.demo.raw.events", "source"],
    ]);
});

test("stores edges from dependency to dependent", () => {
    const upstream = rows("SELECT src_unique_id FROM edge WHERE dst_unique_id = ?", ["model.demo.stg_events"]);
    const downstream = rows(
        "SELECT dst_unique_id FROM edge WHERE src_unique_id = ? ORDER BY dst_unique_id",
        ["model.demo.stg_events"]
    );
    assert.deepEqual(upstream, [["source.demo.raw.events"]]);
    assert.deepEqual(downstream, [["model.demo.mart.v1"], ["model.demo.mart.v2"]]);
});

test("keeps SQL and indexes columns for search", () => {
    const [[rawCode, compiledCode]] = rows("SELECT raw_code, compiled_code FROM model WHERE unique_id = ?", [
        "model.demo.stg_events",
    ]);
    assert.match(rawCode, /source\('raw','events'\)/);
    assert.match(compiledCode, /"main"\."events"/);
    assert.deepEqual(rows("SELECT doc_id FROM search_docs WHERE doc_type = 'column' ORDER BY doc_id"), [
        ["model.demo.stg_events::id"],
        ["model.demo.stg_events::kind"],
        ["source.demo.raw.events::id"],
    ]);
});

test("loads the semantic layer without a database or schema", () => {
    const sql = `SELECT resource_type, COUNT(*), COUNT(database_name), COUNT(schema_name), COUNT(definition_json)
                 FROM model GROUP BY resource_type ORDER BY resource_type`;
    assert.deepEqual(rows(sql, [], semanticDb), [
        ["metric", 7, 0, 0, 7],
        ["model", 1, 1, 1, 0],
        ["saved_query", 1, 0, 0, 1],
        ["semantic_model", 1, 0, 0, 1],
    ]);
});

test("links models, semantic models, metrics and saved queries", () => {
    const upstream = (id) =>
        rows("SELECT src_unique_id FROM edge WHERE dst_unique_id = ? ORDER BY src_unique_id", [id], semanticDb).flat();
    assert.deepEqual(upstream("semantic_model.demo.visits"), ["model.demo.visits"]);
    assert.deepEqual(upstream("metric.demo.revenue"), ["semantic_model.demo.visits"]);
    assert.deepEqual(upstream("saved_query.demo.weekly_revenue"), [
        "metric.demo.revenue",
        "metric.demo.revenue_per_visit",
    ]);
    // dbt v2 only lists the semantic model in depends_on for these.
    assert.deepEqual(upstream("metric.demo.revenue_per_visit"), ["metric.demo.revenue", "metric.demo.total_visits"]);
    assert.deepEqual(upstream("metric.demo.revenue_growth"), ["metric.demo.revenue"]);
    assert.deepEqual(upstream("metric.demo.revenue_7d"), ["metric.demo.revenue"]);
    assert.deepEqual(upstream("metric.demo.visit_to_buy"), ["metric.demo.buys", "metric.demo.total_visits"]);
});

test("keeps the semantic model when the input metrics do not cover the metric", async () => {
    const manifest = JSON.parse(fs.readFileSync(semanticFixture, "utf8"));
    const { metrics } = manifest;
    metrics["metric.demo.revenue_per_visit"].type_params.denominator.name = "missing";
    // Measure-based metrics, as dbt v1 writes them.
    const measure = { name: "visits" };
    metrics["metric.demo.revenue_7d"].type_params = { measure, cumulative_type_params: { metric: null } };
    Object.assign(metrics["metric.demo.visit_to_buy"].type_params.conversion_type_params, {
        base_metric: null,
        base_measure: measure,
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbt-ui-manifest-"));
    projectDirs.push(dir);
    const file = path.join(dir, "manifest.json");
    fs.writeFileSync(file, JSON.stringify(manifest));

    const partialDb = await generate(file);
    const upstream = (id) =>
        rows("SELECT src_unique_id FROM edge WHERE dst_unique_id = ? ORDER BY src_unique_id", [id], partialDb).flat();
    try {
        assert.deepEqual(upstream("metric.demo.revenue_per_visit"), ["metric.demo.revenue", "semantic_model.demo.visits"]);
        assert.deepEqual(upstream("metric.demo.revenue_7d"), ["semantic_model.demo.visits"]);
        assert.deepEqual(upstream("metric.demo.visit_to_buy"), ["metric.demo.buys", "semantic_model.demo.visits"]);
    } finally {
        partialDb.close();
    }
});

test("keeps metric definitions and indexes metrics for search", () => {
    const [[definition]] = rows(
        "SELECT definition_json FROM model WHERE unique_id = ?",
        ["metric.demo.revenue_per_visit"],
        semanticDb
    );
    const { type, type_params } = JSON.parse(definition);
    assert.equal(type, "ratio");
    assert.equal(type_params.denominator.name, "total_visits");
    assert.deepEqual(
        rows("SELECT description FROM search_docs WHERE doc_id = ?", ["metric.demo.total_visits"], semanticDb),
        [["All visits"]]
    );
});
