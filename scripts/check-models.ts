// Compares kie.ai's live models, prices and settings with the Studio catalog.
// Free: it only reads public pages and never starts a generation.
//
//   deno run --no-lock --node-modules-dir=none --allow-net=docs.kie.ai,api.kie.ai --allow-read=. scripts/check-models.ts [--json]
//
// Exit code: 0 = image models are current, 1 = something needs a decision,
// 2 = kie.ai could not be read (never treated as "no change").
//
// scripts/model-watch.json records decisions: models we skip and why, how to
// find a model's price rows, and price differences we accept. An accepted
// difference is tied to the feed prices at the time, so it resurfaces if kie.ai
// changes them.

import { parse as parseYaml } from 'jsr:@std/yaml@1';
import { ALL_SPECS, MODEL_CATALOG } from '../supabase/functions/_shared/catalog/index.ts';
import type { ModelSpec } from '../supabase/functions/_shared/catalog/types.ts';

interface Watch {
  skip: Record<string, string>;
  priceRows: Record<string, string>;
  acceptedPrices: Record<string, { feed: string; why: string }>;
  /** Exact report lines we accept, with the reason. */
  acceptedSettings: Record<string, string>;
}
interface Row { modelDescription: string; interfaceType: string; creditPrice: string; anchor?: string }
interface Doc { url: string; kind: 'image' | 'video'; ids: string[]; input: Record<string, Schema>; required: string[] }
interface Schema { enum?: unknown[]; maxItems?: number; maxLength?: number }

const watch: Watch = JSON.parse(await Deno.readTextFile(new URL('./model-watch.json', import.meta.url)));

async function get(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
      if (res.ok) return res;
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (attempt === 3) throw new Error(`${url}: ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

async function fetchFeed(): Promise<Row[]> {
  const page = async (n: number) => (await (await get('https://api.kie.ai/client/v1/model-pricing/page', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pageNum: n, pageSize: 100 }),
  })).json()).data;
  const first = await page(1);
  const rest = await Promise.all(Array.from({ length: first.pages - 1 }, (_, i) => page(i + 2)));
  const rows: Row[] = [first, ...rest].flatMap((d) => d.records);
  if (rows.length < 100) throw new Error(`price feed returned only ${rows.length} rows`);
  return rows;
}

async function fetchDocs(): Promise<{ docs: Doc[]; broken: string[] }> {
  const index = await (await get('https://docs.kie.ai/llms.txt')).text();
  const pages = [...index.matchAll(/^- (Image|Video)\s+Models.*?\((https:\/\/docs\.kie\.ai\/(?!cn\/)[^)]+\.md)\)/gm)]
    .map((m) => ({ kind: m[1].toLowerCase() as Doc['kind'], url: m[2] }));
  if (pages.length < 50) throw new Error(`docs index lists only ${pages.length} image/video pages`);
  const broken: string[] = [];
  const docs = await pool(pages, 12, async ({ kind, url }): Promise<Doc | null> => {
    try {
      const text = await (await get(url)).text();
      const yaml = text.match(/```yaml\n([\s\S]*?)\n```/)?.[1];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const spec = yaml ? parseYaml(yaml) as any : null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const post = (Object.values(spec?.paths ?? {})[0] as any)?.post;
      const props = post?.requestBody?.content?.['application/json']?.schema?.properties;
      if (!props?.model) return null; // helper endpoints (get task, extend…)
      return { kind, url, ids: props.model.enum ?? [], input: props.input?.properties ?? {}, required: props.input?.required ?? [] };
    } catch (err) {
      broken.push(`${url} (${(err as Error).message.split('\n')[0]})`);
      return null;
    }
  });
  return { docs: docs.filter((d): d is Doc => !!d), broken };
}

const rowId = (r: Row) => {
  const m = r.anchor?.match(/[?&]model=([^&]+)/);
  return m ? decodeURIComponent(m[1]) : r.modelDescription.split(',')[0].trim();
};

/** The catalog's prices for a model, as a sorted list like the feed's. */
function catalogPrices(spec: ModelSpec): number[] {
  const p = spec.pricing;
  const base = 'credits' in p ? [p.credits] : Object.values(p.table);
  return uniq([...base, ...(p.perMedia ? [p.perMedia.credits] : [])]);
}
const uniq = (ns: number[]) => [...new Set(ns)].sort((a, b) => a - b);

function settingsProblems(spec: ModelSpec, doc: Doc): string[] {
  const out: string[] = [];
  const sent = new Set(['prompt', ...Object.keys(spec.fixed ?? {})]);
  for (const f of spec.fields) {
    const api = f.api ?? f.key;
    sent.add(api);
    const schema = doc.input[api];
    if (!schema) { out.push(`sends "${api}", which the docs don't list`); continue; }
    if (!schema.enum || !f.options) continue;
    const allowed = new Set(schema.enum.map(String));
    const mine = f.options.map((o) => String(o.value));
    const bad = mine.filter((v) => !allowed.has(v));
    const missing = [...allowed].filter((v) => !mine.includes(v));
    if (bad.length) out.push(`${api}: offers ${bad.join(', ')}, not in the docs`);
    if (missing.length && ['resolution', 'size', 'quality'].includes(api)) out.push(`${api}: docs also allow ${missing.join(', ')}`);
  }
  for (const m of spec.media) {
    sent.add(m.api);
    const schema = doc.input[m.api];
    if (!schema) out.push(`sends "${m.api}", which the docs don't list`);
    else if (schema.maxItems && m.max > schema.maxItems) out.push(`${m.api}: allows ${m.max} files, docs allow ${schema.maxItems}`);
  }
  for (const r of doc.required) if (!sent.has(r)) out.push(`docs require "${r}", which is never sent`);
  const maxLength = doc.input.prompt?.maxLength;
  if (maxLength && spec.promptMax && spec.promptMax > maxLength) out.push(`prompt limit ${spec.promptMax}, docs allow ${maxLength}`);
  return out;
}

async function check() {
  const [feed, { docs, broken }, paths] = await Promise.all([
    fetchFeed(), fetchDocs(),
    get('https://api.kie.ai/api/v1/playground/model-paths').then((r) => r.text()),
  ]);
  const live = new Set([...paths.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  const rows = new Map<string, Row[]>();
  for (const r of feed) rows.set(rowId(r), [...(rows.get(rowId(r)) ?? []), r]);

  const kinds = new Map<string, 'image' | 'video'>();
  for (const [id, rs] of rows) {
    const kind = rs[0].interfaceType;
    if (live.has(id) && (kind === 'image' || kind === 'video')) kinds.set(id, kind);
  }
  for (const d of docs) for (const id of d.ids) kinds.set(id, d.kind);
  const known = new Set(ALL_SPECS.map((s) => s.kieModel));
  const fresh = (kind: string) => [...kinds].filter(([id, k]) => k === kind && !known.has(id) && !(id in watch.skip)).map(([id]) => id).sort();

  const image = MODEL_CATALOG.filter((s) => s.api === 'market' && s.output === 'image');
  const removed: string[] = [], prices: string[] = [], settings: string[] = [];
  let priced = 0;
  for (const s of image) {
    const id = s.kieModel!;
    const doc = docs.find((d) => d.ids.includes(id));
    if (!live.has(id) && !doc) { removed.push(`${s.id} (${id})`); continue; }
    if (doc) settings.push(...settingsProblems(s, doc).map((p) => `${s.id}: ${p}`).filter((l) => !(l in watch.acceptedSettings)));

    const pattern = watch.priceRows[id];
    const matched = pattern ? feed.filter((r) => new RegExp(pattern, 'i').test(r.modelDescription)) : rows.get(id) ?? [];
    const theirs = uniq(matched.map((r) => Number(r.creditPrice)).filter((n) => n > 0));
    const mine = catalogPrices(s);
    const sig = theirs.join('/') || 'none';
    if (sig === mine.join('/') || watch.acceptedPrices[s.id]?.feed === sig) { priced++; continue; }
    prices.push(`${s.id}: Studio ${mine.join('/')}, kie.ai ${sig}`);
  }
  return {
    checkedAt: new Date().toISOString(),
    counts: { catalogImageModels: image.length, pricesConfirmedOrAccepted: priced, docsPages: docs.length, feedRows: feed.length },
    newImageModels: fresh('image'), removedImageModels: removed, priceDifferences: prices, settingsDifferences: settings,
    info: { newVideoModels: fresh('video'), unreadableDocs: broken, skipped: watch.skip },
  };
}

if (import.meta.main) {
  let report: Awaited<ReturnType<typeof check>>;
  try {
    report = await check();
  } catch (err) {
    console.error(`Could not read kie.ai: ${(err as Error).message}`);
    Deno.exit(2);
  }
  const blocks: Array<[string, string[]]> = [
    ['New image models', report.newImageModels], ['Removed by kie.ai', report.removedImageModels],
    ['Price differences', report.priceDifferences], ['Settings differences', report.settingsDifferences],
  ];
  if (Deno.args.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Checked ${report.counts.catalogImageModels} image models against ${report.counts.docsPages} docs pages and ${report.counts.feedRows} prices.`);
    for (const [title, list] of blocks) console.log(`\n${title}: ${list.length || 'none'}${list.map((l) => `\n  - ${l}`).join('')}`);
    console.log(`\nVideo models not in Studio (for information): ${report.info.newVideoModels.length}${report.info.newVideoModels.map((l) => `\n  - ${l}`).join('')}`);
    if (report.info.unreadableDocs.length) console.log(`\nDocs pages that could not be read:\n  - ${report.info.unreadableDocs.join('\n  - ')}`);
  }
  Deno.exit(blocks.some(([, list]) => list.length) ? 1 : 0);
}
