// supabase/functions/neeran-inspire/index.ts
// Neeran Studio inspiration. Two modes:
//  - project: work out the project's style from its rooms, finalised materials
//    and pictures, then give 2-3 options for each place not finalised yet, so
//    the designer can show the client choices.
//  - style: for a style and a kind of room, 3 options for each key element.
// Options prefer the app's catalog (they have photos); free text otherwise.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import Anthropic from 'npm:@anthropic-ai/sdk';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const MODEL = 'claude-sonnet-5-5';

const SYSTEM = `You are a senior Indian interior designer preparing options to show a client.
Be practical for Indian homes and what Indian vendors actually stock (Italian and Indian marbles, granite, quartz, veneers, laminates, PU and duco finishes, fluted panels, cane, jaali, brass, rugs, curtains, false ceilings with cove light).
For each place, give 3 genuinely different options that all fit the style, tagged so a client understands the choice: one "Classic" (safe, timeless), one "Statement" (bolder) and one "Budget-friendly" (same look for less money). Never repeat the same material across the three.
Prefer items from the catalog given (use their exact surface and id). When nothing in the catalog fits, give catalog_id null and describe the item precisely (material, colour, finish, pattern, size) so a render model can draw it.
Every "why" is one short plain-English sentence a client would understand.`;

const OPTION = {
  type: 'object',
  properties: {
    tag: { type: 'string', enum: ['Classic', 'Statement', 'Budget-friendly'] },
    name: { type: 'string', description: 'Short name, e.g. "Walnut fluted veneer".' },
    prompt: { type: 'string', description: 'Precise description for a render model.' },
    catalog_surface: { type: ['string', 'null'] },
    catalog_id: { type: ['string', 'null'] },
    why: { type: 'string' },
  },
  required: ['tag', 'name', 'prompt', 'why'],
};
const BOARD = {
  type: 'object',
  properties: {
    room_id: { type: ['string', 'null'], description: 'The room id given, or null.' },
    room: { type: 'string' },
    where: { type: 'string', description: 'Place in the room, e.g. "TV wall", "Wardrobe shutters".' },
    why: { type: 'string', description: 'Why this place matters for the look, one sentence.' },
    options: { type: 'array', minItems: 2, maxItems: 3, items: OPTION },
  },
  required: ['room', 'where', 'options'],
};
const PROJECT_SCHEMA = {
  type: 'object',
  properties: {
    style: {
      type: 'object',
      properties: { id: { type: 'string', description: 'One of the style ids given.' }, name: { type: 'string' }, why: { type: 'string', description: 'What in the project shows this style, one or two sentences.' } },
      required: ['id', 'name', 'why'],
    },
    next: { type: 'string', description: 'One sentence: what to decide first and why.' },
    boards: { type: 'array', maxItems: 14, items: BOARD },
  },
  required: ['style', 'boards'],
};
const STYLE_SCHEMA = {
  type: 'object',
  properties: { boards: { type: 'array', maxItems: 10, items: BOARD } },
  required: ['boards'],
};

const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.slice(0, n) : '');

async function toImageBlock(url: string): Promise<Anthropic.ImageBlockParam | null> {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StudioInspire/1.0)' } });
    if (!r.ok) return null;
    let mediaType = (r.headers.get('content-type') ?? '').split(';')[0].trim();
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mediaType)) mediaType = 'image/jpeg';
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.byteLength > 4 * 1024 * 1024) return null;
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { type: 'image', source: { type: 'base64', media_type: mediaType as 'image/jpeg', data: btoa(bin) } };
  } catch {
    return null;
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  });
  const { data: auth } = await supabase.auth.getUser();
  if (!auth?.user) return json({ error: 'Not signed in' }, 401);

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) return json({ error: 'ANTHROPIC_API_KEY not configured' }, 503);

  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const mode = body?.mode === 'style' ? 'style' : 'project';
  const catalog = clip(body?.catalog, 30000);
  const styles = clip(body?.styles, 3000);
  const wants = clip(body?.wants, 400);

  const images: Anthropic.ImageBlockParam[] = [];
  let text: string;
  let schema: unknown;

  if (mode === 'style') {
    schema = STYLE_SCHEMA;
    text = [
      `Style: ${clip(body?.style, 400)}`,
      `Room: ${clip(body?.room_kind, 40)}`,
      wants ? `The designer asks: ${wants}` : '',
      'Pick the 6 to 8 places in this kind of room that define the look (for example floor, feature wall, ceiling, main furniture, storage shutters, lights, soft furnishings) and give options for each. room_id is null and room is the kind of room.',
      `Catalog (surface: id = name):\n${catalog}`,
      `Reply with ONLY a JSON object (no prose, no code fence) matching this JSON Schema:\n${JSON.stringify(schema)}`,
    ].filter(Boolean).join('\n\n');
  } else {
    schema = PROJECT_SCHEMA;
    // deno-lint-ignore no-explicit-any
    const rooms: any[] = Array.isArray(body?.rooms) ? body.rooms.slice(0, 20) : [];
    const roomText = rooms.map((r) => {
      // deno-lint-ignore no-explicit-any
      const items: any[] = Array.isArray(r?.items) ? r.items.slice(0, 30) : [];
      const fin = items.filter((i) => i?.locked).map((i) => `${clip(i.where, 60)}: ${clip(i.name, 120)}`);
      const ideas = items.filter((i) => !i?.locked).map((i) => `${clip(i.where, 60)}: ${clip(i.name, 120)}`);
      return `- Room id ${clip(r?.id, 40)}: ${clip(r?.name, 80)} (${clip(r?.kind, 30)})${fin.length ? `\n  Finalised: ${fin.join('; ')}` : '\n  Nothing finalised yet'}${ideas.length ? `\n  Ideas so far (not decided): ${ideas.join('; ')}` : ''}`;
    }).join('\n');
    const photos: string[] = Array.isArray(body?.images) ? body.images.filter((u: unknown) => typeof u === 'string' && /^https:\/\//.test(u)).slice(0, 5) : [];
    for (const u of photos) {
      const b = await toImageBlock(u);
      if (b) images.push(b);
    }
    text = [
      `Project: ${clip(body?.project, 200)}`,
      body?.drawing ? `From the drawings: ${clip(body.drawing, 1500)}` : '',
      roomText ? `Rooms:\n${roomText}` : 'No rooms set up yet.',
      clip(body?.spaces, 1500) ? `Spaces in the drawings (use these as rooms when there are no rooms; room_id null): ${clip(body.spaces, 1500)}` : '',
      images.length ? `The ${images.length} attached picture(s) are the designer's reference pictures, finalised material photos or renders they liked for this project.` : '',
      wants ? `The designer asks: ${wants}` : '',
      `Styles to choose from (id = name): ${styles}`,
      'First decide which style the project is, from the finalised materials and pictures. Then, room by room, give options for the places that are NOT finalised yet and matter most for the look (up to 4 places per room, most important rooms first). Each option must go with what is already finalised in that room. Use the room ids given.',
      `Catalog (surface: id = name):\n${catalog}`,
      `Reply with ONLY a JSON object (no prose, no code fence) matching this JSON Schema:\n${JSON.stringify(schema)}`,
    ].filter(Boolean).join('\n\n');
  }

  try {
    const anthropic = new Anthropic({ apiKey });
    const res = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 8000,
      system: SYSTEM,
      messages: [{ role: 'user', content: [...images, { type: 'text', text }] }],
    });
    const out = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    const match = out.match(/\{[\s\S]*\}/);
    // deno-lint-ignore no-explicit-any
    let parsed: any = null;
    try { parsed = match ? JSON.parse(match[0]) : null; } catch { parsed = null; }
    if (!parsed || !Array.isArray(parsed.boards)) {
      console.error('neeran-inspire: unparseable reply', out.slice(0, 500));
      return json({ error: 'Could not come up with ideas. Try again.' }, 502);
    }
    return json(parsed);
  } catch (err) {
    const ref = crypto.randomUUID().slice(0, 8);
    console.error(`neeran-inspire ${ref}:`, err);
    return json({ error: `Could not get ideas (ref ${ref})` }, 500);
  }
});
