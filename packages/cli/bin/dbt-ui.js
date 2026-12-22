#!/usr/bin/env node

import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

// ESM-compatible __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = process.argv.slice(2);
const command = args[0];

// Load version from package.json
const pkgPath = path.resolve(__dirname, "../package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
const VERSION = pkg.version;

function getArgValue(flag, defaultValue) {
    const index = args.indexOf(flag);
    if (index !== -1 && args[index + 1]) {
        return args[index + 1];
    }
    return defaultValue;
}

function printUsage() {
    console.log(`
dbt-ui v${VERSION} - Modern documentation viewer for dbt projects

Usage:
  dbt-ui generate [options]    Generate SQLite database from manifest
  dbt-ui serve [options]       Start the documentation server
  dbt-ui --version             Show version number

Generate Options:
  --manifest <path>    Path to manifest.json (default: target/manifest.json)
  --out <path>         Output SQLite file path (default: target/dbt_ui.sqlite)

Serve Options:
  --db <path>          Path to SQLite database (default: target/dbt_ui.sqlite)
  --port <port>        Port to run server on (default: 3000)

Examples:
  # Step 1: Generate the database from your dbt manifest
  dbt-ui generate

  # Step 2: Start the documentation server  
  dbt-ui serve

  # Or with custom paths:
  dbt-ui generate --manifest ./target/manifest.json --out ./docs.sqlite
  dbt-ui serve --db ./docs.sqlite --port 8080
`);
}

function saveManifestCopy(manifestPath, outputPath) {
    const sourceManifest = path.resolve(manifestPath);
    const targetManifest = path.join(path.dirname(path.resolve(outputPath)), "manifest.json");

    if (sourceManifest === targetManifest) {
        return targetManifest;
    }

    const targetDir = path.dirname(targetManifest);
    const tempManifest = path.join(targetDir, `.manifest.json.tmp-${process.pid}-${Date.now()}`);

    fs.mkdirSync(targetDir, { recursive: true });
    try {
        fs.copyFileSync(sourceManifest, tempManifest);
        fs.renameSync(tempManifest, targetManifest);
    } catch (error) {
        if (fs.existsSync(tempManifest)) {
            fs.rmSync(tempManifest, { force: true });
        }
        throw error;
    }

    return targetManifest;
}

async function generate() {
    const manifestPath = getArgValue("--manifest", "target/manifest.json");
    const outputPath = getArgValue("--out", "target/dbt_ui.sqlite");

    const absManifest = path.resolve(manifestPath);
    const absOutput = path.resolve(outputPath);

    console.log("\n============================================================");
    console.log("📦 dbt-ui generate");
    console.log("============================================================\n");

    // Check if manifest exists
    if (!fs.existsSync(absManifest)) {
        throw new CliError(
           `Manifest not found: ${absManifest}`,
           `Make sure you run this command from your dbt project root.\nIf your manifest is in a different location, use:\n  dbt-ui generate --manifest <path-to-manifest.json>\nTo generate the manifest, run:\n  dbt docs generate`
        );
    }

    console.log(`📄 Manifest: ${absManifest}`);
    console.log(`📂 Output:   ${absOutput}`);
    console.log("");

    const { buildFromManifest, openDb, setWasmPath } = await loadCore();

    console.log("🔧 Processing manifest...");
    // Resolve the WASM next to the installed sql.js: the CLI runs from the user's dbt
    // project, where core's cwd-based lookup would not find it.
    setWasmPath(createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"));
    await buildFromManifest(absManifest, absOutput);

    const db = await openDb(absOutput);
    try {
        const counts = db.get(`SELECT
            (SELECT count(*) FROM model WHERE resource_type = 'model') AS models,
            (SELECT count(*) FROM model WHERE resource_type = 'source') AS sources`);
        console.log(`   Found ${counts.models} models and ${counts.sources} sources`);
    } finally {
        db.close();
    }

    const copiedManifestPath = saveManifestCopy(absManifest, absOutput);
    console.log(`🧾 Manifest copy: ${copiedManifestPath}`);
    console.log("\n✅ Database generated successfully!");
    console.log(`\nTo start the documentation server, run:`);
    console.log(`  dbt-ui serve`);
    console.log("");
}

// lib/core.js is packages/core bundled by `build:cli-core`, so the CLI and the web app
// share a single manifest -> SQLite implementation.
async function loadCore() {
    const corePath = path.resolve(__dirname, "../lib/core.js");
    if (!fs.existsSync(corePath)) {
        throw new CliError(
            `CLI build not found at ${corePath}`,
            `If you are working from the repository, run:\n  pnpm run build:cli-core\nOtherwise, reinstall @blueprint-data/dbt-ui.`
        );
    }
    return import(pathToFileURL(corePath).href);
}

function serve() {
    const port = getArgValue("--port", "3000");
    const dbPath = getArgValue("--db", "target/dbt_ui.sqlite");
    const absDb = path.resolve(dbPath);

    if (!fs.existsSync(absDb)) {
        throw new CliError(
            `SQLite not found: ${absDb}`,
            `To fix this, run 'dbt-ui generate' first.\nOr specify the database path: dbt-ui serve --db <path>`
        );
    }

    console.log("\n============================================================");
    console.log("🚀 dbt-ui is starting...");
    console.log("============================================================\n");
    console.log(`📂 Database: ${absDb}`);
    console.log(`🌐 URL:      http://localhost:${port}`);
    console.log("\nPress Ctrl+C to stop.");
    console.log("------------------------------------------------------------\n");

    const webAppDir = path.resolve(__dirname, "../web-app");

    if (!fs.existsSync(webAppDir)) {
        throw new CliError(
            `Web application not found at ${webAppDir}`,
            `Please reinstall dbt-ui:\n  npm install -g dbt-ui`
        );
    }

    const childEnv = {
        ...process.env,
        DBT_UI_DB_PATH: absDb,
        PORT: port,
        NODE_ENV: "production",
    };

    spawnSync("node", ["server.js"], {
        stdio: "inherit",
        env: childEnv,
        cwd: webAppDir,
    });
}

// Centralized Error Handling
class CliError extends Error {
    constructor(message, suggestion) {
        super(message);
        this.suggestion = suggestion;
        this.name = 'CliError';
    }
}

function handleError(err) {
    if (err instanceof CliError) {
        console.error(`\n❌ Error: ${err.message}`);
        if (err.suggestion) {
            console.error(`\n💡 Sugerencia:\n${err.suggestion}`);
        }
    } else {
        console.error(`\n❌ Unexpected Error: ${err.message}`);
        if (process.env.DEBUG) console.error(err.stack);
    }
    process.exit(1);
}

// Global Exception Catchers
process.on('unhandledRejection', (reason) => handleError(reason instanceof Error ? reason : new Error(String(reason))));
process.on('uncaughtException', handleError);

// Main Workflow Router
async function run() {
    if (command === "generate") {
        await generate();
    } else if (command === "serve") {
        serve();
    } else if (command === "--version" || command === "-v") {
        console.log(VERSION);
    } else if (command === "help" || command === "--help" || command === "-h") {
        printUsage();
    } else {
        printUsage();
    }
}

run().catch(handleError);
