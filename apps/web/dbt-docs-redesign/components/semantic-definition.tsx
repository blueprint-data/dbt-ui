import Link from "next/link";
import { Sigma } from "lucide-react";
import type { ModelDetail, ModelSummary } from "@/lib/types";

type Field = { name: string; type?: string; agg?: string; expr?: string | null; description?: string | null };

/** Manifest lists, without trusting that they are lists. */
function list<T = any>(value: unknown): T[] {
  return Array.isArray(value) ? value.filter((item) => item != null) : [];
}

function filterText(filter: any): string | null {
  const parts = list(filter?.where_filters).map((f) => f.where_sql_template).filter(Boolean);
  return parts.length ? parts.join(" AND ") : null;
}

type MetricInput = {
  name: string;
  alias?: string | null;
  filter?: any;
  offset_window?: string | { count: number; granularity: string } | null;
  offset_to_grain?: string | null;
};

function windowText(w: any): string {
  return typeof w === "string" ? w : `${w.count} ${w.granularity}${w.count === 1 ? "" : "s"}`;
}

/** Inputs that change what the formula means: filtered, shifted in time or renamed. */
function inputNotes(def: Record<string, any>): string[] {
  const p = def.type_params ?? {};
  const inputs: MetricInput[] = [p.measure, p.numerator, p.denominator, ...list(p.metrics)].filter(Boolean);
  return inputs.flatMap((input) => {
    const where = filterText(input.filter);
    const notes = [
      input.alias && `as ${input.alias}`,
      input.offset_window && `offset ${windowText(input.offset_window)}`,
      input.offset_to_grain && `offset to ${input.offset_to_grain}`,
      where && `where ${where}`,
    ].filter(Boolean);
    return notes.length ? [`${input.name} ${notes.join(", ")}`] : [];
  });
}

/** Metric formula in one line, for both the measure-based and the measure-less spec. */
function formula(def: Record<string, any>): string | null {
  const p = def.type_params ?? {};
  const agg = p.metric_aggregation_params;
  const base = agg ? `${String(agg.agg).toUpperCase()}(${p.expr ?? "*"})` : p.measure?.name;
  switch (def.type) {
    case "ratio":
      return p.numerator?.name && p.denominator?.name ? `${p.numerator.name} / ${p.denominator.name}` : null;
    case "derived":
      return p.expr ?? null;
    case "cumulative": {
      const c = p.cumulative_type_params ?? {};
      const input = c.metric?.name ?? base;
      if (!input) return null;
      const w = c.window ?? p.window;
      const grain = c.grain_to_date ?? p.grain_to_date;
      return `${input}${w ? ` over ${windowText(w)}` : grain ? ` to date by ${grain}` : ", all time"}`;
    }
    case "conversion": {
      const c = p.conversion_type_params ?? {};
      const from = c.base_metric?.name ?? c.base_measure?.name;
      const to = c.conversion_metric?.name ?? c.conversion_measure?.name;
      if (!from || !to) return null;
      return `${to} ${c.calculation === "conversions" ? "after" : "/"} ${from}${c.entity ? ` by ${c.entity}` : ""}${c.window ? ` within ${windowText(c.window)}` : ""}`;
    }
    default:
      return base ?? p.expr ?? null;
  }
}

/** Formula text with the metrics it uses turned into links. */
function LinkedFormula({ text, upstream }: { text: string; upstream: ModelSummary[] }) {
  const byName = new Map(upstream.filter((m) => m.resource_type === "metric").map((m) => [m.name, m.unique_id]));
  return (
    <>
      {text.split(/(\w+)/).map((token, i) => {
        const id = byName.get(token);
        return id ? (
          <Link key={i} href={`/model/${encodeURIComponent(id)}`} className="text-sky-600 underline underline-offset-4 dark:text-sky-400">
            {token}
          </Link>
        ) : (
          <span key={i}>{token}</span>
        );
      })}
    </>
  );
}

function FieldTable({ title, fields }: { title: string; fields: Field[] }) {
  if (!fields.length) return null;
  return (
    <div>
      <h4 className="mb-2 text-sm font-bold text-foreground">
        {title} <span className="font-mono font-normal text-muted-foreground">{fields.length}</span>
      </h4>
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-sm">
          <tbody className="divide-y divide-border/60">
            {fields.map((f) => (
              <tr key={f.name}>
                <td className="px-4 py-2.5 font-mono text-xs font-semibold text-foreground">{f.name}</td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground whitespace-nowrap">{f.agg ?? f.type}</td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground">{f.description || f.expr || ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:gap-6">
      <dt className="w-32 shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words font-mono text-sm text-foreground">{children}</dd>
    </div>
  );
}

export function SemanticDefinition({ model, upstream }: { model: ModelDetail; upstream: ModelSummary[] }) {
  const def = model.definition;
  if (!def) return null;
  const agg = def.type_params?.metric_aggregation_params;
  const text = model.resource_type === "metric" ? formula(def) : null;
  const inputs = model.resource_type === "metric" ? inputNotes(def) : [];
  const query = def.query_params;
  const where = filterText(def.filter ?? query?.where);
  const timeDimension = agg?.agg_time_dimension ?? def.defaults?.agg_time_dimension;
  const metrics = list<string>(query?.metrics);
  const groupBy = list<string>(query?.group_by);
  const hasRows =
    def.label || def.type || text || inputs.length || agg?.semantic_model || timeDimension || where || metrics.length || groupBy.length;
  const entities = list<Field>(def.entities);
  const dimensions = list<Field>(def.dimensions);
  const measures = list<Field>(def.measures);
  if (!hasRows && !entities.length && !dimensions.length && !measures.length) return null;

  return (
    <section className="space-y-6">
      <div className="flex items-center gap-3">
        <Sigma className="h-4 w-4 text-sky-500" />
        <h3 className="text-[10px] font-bold uppercase tracking-[0.2em] text-sky-600 dark:text-sky-400">Definition</h3>
      </div>
      {Boolean(hasRows) && (
        <dl className="divide-y divide-border/60 rounded-xl border border-border bg-card">
          {def.label && <Row label="Label">{def.label}</Row>}
          {def.type && <Row label="Type">{def.type}</Row>}
          {text && <Row label="Formula"><LinkedFormula text={text} upstream={upstream} /></Row>}
          {inputs.length > 0 && (
            <Row label="Inputs">
              {inputs.map((note) => (
                <div key={note}>{note}</div>
              ))}
            </Row>
          )}
          {agg?.semantic_model && <Row label="Semantic model">{agg.semantic_model}</Row>}
          {timeDimension && <Row label="Time dimension">{timeDimension}</Row>}
          {where && <Row label="Filter">{where}</Row>}
          {metrics.length > 0 && <Row label="Metrics"><LinkedFormula text={metrics.join(", ")} upstream={upstream} /></Row>}
          {groupBy.length > 0 && <Row label="Group by">{groupBy.join(", ")}</Row>}
        </dl>
      )}
      <FieldTable title="Entities" fields={entities} />
      <FieldTable title="Dimensions" fields={dimensions} />
      <FieldTable title="Measures" fields={measures} />
    </section>
  );
}
