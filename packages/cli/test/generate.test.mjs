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

let projectDir;
let db;

function rows(sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const result = [];
    while (stmt.step()) result.push(stmt.get());
    stmt.free();
    return result;
}

before(async () => {
    // Run from a directory without node_modules, like a dbt project.
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbt-ui-cli-"));
    fs.mkdirSync(path.join(projectDir, "target"));
    fs.copyFileSync(fixture, path.join(projectDir, "target/manifest.json"));
    execFileSync(process.execPath, [cli, "generate"], { cwd: projectDir, stdio: "pipe" });

    const SQL = await initSqlJs();
    db = new SQL.Database(fs.readFileSync(path.join(projectDir, "target/dbt_ui.sqlite")));
});

after(() => {
    db?.close();
    if (projectDir) fs.rmSync(projectDir, { recursive: true, force: true });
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
