import fs from "node:fs";
import path from "node:path";
import { createDb, saveDb, initSchema, resetData, type Db } from "./sqlite";
import type { Manifest, DbtNode } from "./manifest";

function safeJson(value: unknown): string | null {
    if (value === undefined) return null;
    try {
        return JSON.stringify(value);
    } catch {
        return null;
    }
}

function normalizeTags(tags: unknown): string[] {
    if (!Array.isArray(tags)) return [];
    return tags.filter((t) => typeof t === "string") as string[];
}

function pickPath(node: DbtNode): string | null {
    return (
        (typeof node.original_file_path === "string" && node.original_file_path) ||
        (typeof node.path === "string" && node.path) ||
        null
    );
}

function pickMaterialized(node: DbtNode): string | null {
    if (node.resource_type === "source" || isSemantic(node)) return node.resource_type;
    const config = node.config as Record<string, unknown> | undefined;
    const m = config?.materialized;
    return typeof m === "string" ? m : null;
}

function pickSqlText(value: unknown): string | null {
    return typeof value === "string" && value.length > 0 ? value : null;
}

function pickRawCode(node: DbtNode): string | null {
    return pickSqlText(node.raw_code) ?? pickSqlText(node.raw_sql);
}

function pickCompiledCode(node: DbtNode): string | null {
    return pickSqlText(node.compiled_code) ?? pickSqlText(node.compiled_sql);
}

const SEMANTIC_TYPES = ["semantic_model", "metric", "saved_query"];
const DEFINITION_KEYS = ["label", "type", "type_params", "filter", "entities", "dimensions", "measures", "defaults", "query_params", "exports"];

function isSemantic(node: DbtNode): boolean {
    return SEMANTIC_TYPES.includes(node.resource_type);
}

/** Names of the metrics that a ratio, derived, cumulative or conversion metric is built from. */
function inputMetricNames(metric: DbtNode): string[] {
    const p = ((metric as unknown as Record<string, unknown>).type_params ?? {}) as Record<string, any>;
    const inputs = [
        p.numerator,
        p.denominator,
        ...(Array.isArray(p.metrics) ? p.metrics : []),
        p.cumulative_type_params?.metric,
        p.conversion_type_params?.base_metric,
        p.conversion_type_params?.conversion_metric,
    ];
    return inputs.map((input) => input?.name).filter((name) => typeof name === "string");
}

/** True for conversion metrics (dbt v1) that read measures straight from a semantic model. */
function readsMeasures(metric: DbtNode): boolean {
    const c = (metric as unknown as Record<string, any>).type_params?.conversion_type_params;
    return Boolean(c?.base_measure || c?.conversion_measure);
}

/**
 * dbt v1 lists the input metrics in `depends_on`; dbt v2 lists only the semantic model behind them.
 * Resolve the inputs by name so both versions give the same metric-to-metric lineage.
 */
function metricDependencies(metric: DbtNode, metricsByName: Map<string, DbtNode[]>): string[] {
    const declared = (metric.depends_on?.nodes ?? []).filter((id) => typeof id === "string");
    const names = inputMetricNames(metric);
    const inputs = names.flatMap((name) => {
        const matches = metricsByName.get(name) ?? [];
        const match = matches.find((m) => m.package_name === metric.package_name) ?? matches[0];
        return match ? [match.unique_id] : [];
    });
    // The semantic model is redundant only when the input metrics cover everything the metric reads.
    const covered = names.length > 0 && inputs.length === names.length && !readsMeasures(metric);
    return [...new Set([...declared.filter((id) => !covered || !id.startsWith("semantic_model.")), ...inputs])];
}

/** Semantic models, metrics and saved queries, shaped like the other nodes. */
function collectSemanticNodes(manifest: Manifest): DbtNode[] {
    const groups: Array<[string, Record<string, DbtNode> | undefined]> = [
        ["semantic_model", manifest.semantic_models],
        ["metric", manifest.metrics],
        ["saved_query", manifest.saved_queries],
    ];
    const metricsByName = new Map<string, DbtNode[]>();
    for (const m of Object.values(manifest.metrics ?? {})) {
        if (!m || typeof m.unique_id !== "string") continue;
        metricsByName.set(m.name, [...(metricsByName.get(m.name) ?? []), m]);
    }
    return groups.flatMap(([resourceType, group]) =>
        Object.values(group ?? {})
            .filter((n) => n && typeof n.unique_id === "string")
            .map((n) => {
                const raw = n as unknown as Record<string, unknown>;
                const meta = n.meta && Object.keys(n.meta).length > 0 ? n.meta : n.config?.meta;
                return {
                    ...n,
                    resource_type: resourceType,
                    // Not relations: they have no database or schema of their own.
                    database: undefined,
                    schema: undefined,
                    meta: meta as DbtNode["meta"],
                    columns: undefined,
                    depends_on:
                        resourceType === "metric" ? { nodes: metricDependencies(n, metricsByName) } : n.depends_on,
                    definition: Object.fromEntries(
                        DEFINITION_KEYS.filter((k) => raw[k] != null).map((k) => [k, raw[k]])
                    ),
                };
            })
    );
}

function insertModels(db: Db, nodes: DbtNode[]) {
    const rows = nodes.map((n) => [
        n.unique_id,
        n.name,
        n.resource_type,
        n.package_name ?? null,
        pickPath(n),
        n.database ?? null,
        n.schema ?? null,
        n.alias ?? null,
        pickMaterialized(n),
        n.description ?? null,
        safeJson(normalizeTags(n.tags)),
        safeJson(n.meta),
        safeJson(n.config),
        pickRawCode(n),
        pickCompiledCode(n),
        safeJson(n.definition),
    ]);

    db.transaction(() => {
        for (const r of rows) {
            db.run(
                `INSERT INTO model (
                    unique_id, name, resource_type, package_name, path, database_name, schema_name,
                    alias, materialized, description, tags_json, meta_json, config_json, raw_code, compiled_code,
                    definition_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                r
            );
        }
    });
}

function insertColumns(db: Db, nodes: DbtNode[]) {
    const rows: any[] = [];
    for (const n of nodes) {
        const cols = n.columns ?? {};
        for (const [colName, colDef] of Object.entries(cols)) {
            const dt = colDef?.data_type;
            rows.push([
                n.unique_id,
                colName,
                colDef?.description ?? null,
                safeJson(colDef?.meta),
                typeof dt === "string" && dt.length > 0 ? dt : null,
            ]);
        }
    }

    db.transaction(() => {
        for (const r of rows) {
            db.run(
                `INSERT INTO column_def (model_unique_id, name, description, meta_json, data_type) VALUES (?, ?, ?, ?, ?)`,
                r
            );
        }
    });
}

function insertEdges(db: Db, nodes: DbtNode[]) {
    const rows: any[] = [];
    for (const n of nodes) {
        const deps: unknown = n.depends_on?.nodes;
        const depNodes = Array.isArray(deps) ? (deps.filter((x) => typeof x === "string") as string[]) : [];
        for (const dst of depNodes) {
            rows.push([dst, n.unique_id, "depends_on"]);
        }
    }

    db.transaction(() => {
        for (const r of rows) {
            db.run(
                `INSERT OR IGNORE INTO edge (src_unique_id, dst_unique_id, edge_type) VALUES (?, ?, ?)`,
                r
            );
        }
    });
}

function populateSearchDocs(db: Db, nodes: DbtNode[]) {
    const rows: any[] = [];

    for (const n of nodes) {
        const tagsArr = normalizeTags(n.tags);
        const tags = tagsArr.join(" ");

        rows.push([
            "model",
            n.unique_id,
            n.unique_id,
            n.name ?? "",
            n.description ?? "",
            tags,
            n.schema ?? "",
            n.package_name ?? "",
            pickPath(n) ?? "",
        ]);

        const cols = n.columns ?? {};
        for (const [colName, colDef] of Object.entries(cols)) {
            rows.push([
                "column",
                `${n.unique_id}::${colName}`,
                n.unique_id,
                colName,
                colDef?.description ?? "",
                tags,
                n.schema ?? "",
                n.package_name ?? "",
                pickPath(n) ?? "",
            ]);
        }
    }

    db.transaction(() => {
        for (const r of rows) {
            db.run(
                `INSERT INTO search_docs (
                    doc_type, doc_id, model_unique_id, name, description, tags, schema_name, package_name, path
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                r
            );
        }
    });
}

export async function buildFromManifestPayload(manifestPayload: unknown, sqlitePath: string) {
    if (!manifestPayload || typeof manifestPayload !== "object") {
        throw new Error("Invalid manifest payload: expected JSON object.");
    }

    const manifest = manifestPayload as Manifest;
    const nodes = Object.values(manifest.nodes ?? {}) as DbtNode[];
    const models = nodes.filter((n) => n && n.resource_type === "model" && typeof n.unique_id === "string");
    const sources = (Object.values(manifest.sources ?? {}) as DbtNode[])
        .filter((n) => n && typeof n.unique_id === "string");

    const semantic = collectSemanticNodes(manifest);

    const db = await createDb();
    try {
        initSchema(db);
        resetData(db);

        insertModels(db, [...models, ...sources, ...semantic]);
        insertColumns(db, models);
        insertEdges(db, [...models, ...semantic]);
        populateSearchDocs(db, [...models, ...sources, ...semantic]);

        await saveDb(db, sqlitePath);
    } finally {
        db.close();
    }
}

export async function buildFromManifest(manifestPath: string, sqlitePath: string) {
    const resolvedManifest = path.resolve(manifestPath);
    if (!fs.existsSync(resolvedManifest)) {
        throw new Error(`manifest.json no existe: ${resolvedManifest}`);
    }

    const manifest = JSON.parse(fs.readFileSync(resolvedManifest, "utf-8"));
    await buildFromManifestPayload(manifest, sqlitePath);
}
