# Workflow Canvas — Plan

Node-based visual canvas where users wire prompts, references, LLMs, and image/video models into reusable pipelines. Reference products: Freepik Spaces, Higgsfield Canvas, Figma Weave (Weavy), Krea Nodes, FLORA, Runway Workflows, ComfyUI.

## 1. What the market converged on

| Pattern | Who does it | Adopt? |
|---|---|---|
| Handles coloured by data type; only compatible handles connect | Everyone | Yes, v1 |
| Drag wire into empty space → menu of compatible nodes | Krea | Yes, v1 |
| Run single node / run downstream / run all (topological) | FLORA, Freepik | Yes (single v1, others v2) |
| Per-node output history; selected result = "active" output feeding downstream | FLORA | Yes, v1 — maps onto `generations` rows |
| Credit cost shown on Run button hover; total before Run all | FLORA, Krea, Freepik | Yes |
| Never auto-rerun paid nodes when upstream changes — mark stale instead | FLORA (vs Krea cache) | Yes |
| List + Iterator for batch ("for each") | Weave, FLORA, Freepik | v3 |
| LLM/Assistant node | All | v2 |
| Compare A/B slider node | Weave | v2 |
| App mode: expose 5–7 inputs, publish as simple form | Krea, Weave, ComfyUI, FLORA | v3 |
| Minimap, Space/`/` quick-add, sticky notes, groups | All | v1/v2 |
| Real-time multiplayer, comments | Freepik, FLORA, Higgsfield | Later |

Pitfalls to avoid: exposing every model param on the node (fal), hiding too much (Weave) → essentials on node, rest in inspector. Hard-coding model lists → derive nodes from catalog.

## 2. Fit with current codebase

- Stack: Vite + React 18 + react-router v6 + zustand + React Query + shadcn/Tailwind. No graph lib yet.
- **Add `@xyflow/react` v12** (latest 12.12). Use `isValidConnection`, `NodeToolbar`, `NodeResizer`, `MiniMap`, `Background`, `Controls`, `colorMode`. Undo/redo via zustand + `zundo` middleware.
- **Generation entry point:** `startGeneration()` in `src/lib/startGeneration.ts` (headless: validates, prices, inserts `generations` row, invokes `generate`). Pass `extraParams: { source: 'workflow', workflow_id, node_id }`.
- **Status:** existing React Query polling (`useGeneration`, `useMultipleGenerationProgress`). Reuse.
- **Model catalog** (`@catalog`): `ModelSpec.fields` → node settings; `ModelSpec.media` (`MediaSlot` kind image/video/audio, min/max) → **input handles generated automatically per model**. Prompt → text handle unless `noPrompt`.
- **Reusable UI:** `SchemaControls.tsx` (inspector), `ModelPicker.tsx`, `MediaUpload.tsx`, `LibraryViewer.tsx`, `CostPreview.tsx`, `MentionMenu.tsx`, `EditPicker.tsx`, `StylePicker.tsx`.
- **Reusable logic:** `optimizePrompt` (brain), `expandElements` (@Name), `PHOTO_EDITS`, `calculateCost`, `uploadToLibrary`, folders.
- **LLM:** edge functions already call Anthropic via fetch; new `workflow-llm` function copies the brain helper.
- Naming: `StudioCanvas` already exists → new component is `FlowCanvas` / folder `src/components/workflows/`.

## 3. Data types & handle colours

| Type | Colour | Value shape |
|---|---|---|
| text | amber | `string` |
| image | emerald | `string[]` (URLs) |
| video | rose | `string[]` |
| audio | sky | `string[]` |
| list (v3) | violet | `string[]` of text |

Connection rule: `sourceType === targetType` (image→image slot etc.). Text → prompt handle replaces typed prompt; node shows "Prompt from ⟵ Node name" and locks textarea (explicit, avoids FLORA ambiguity). Multiple image edges into one slot merge up to `slot.max`.

## 4. Node catalogue

**Inputs**
- **Prompt** — textarea, @Name mention support. Out: text.
- **Image** — upload / pick from library / paste URL. Out: image.
- **Video**, **Audio** — same pattern.
- **Element** — pick saved character/product (`elements`). Out: image (its `image_urls`) + text (name/description).

**AI (cost credits)**
- **Image Generate** — ModelPicker filtered to `output: image`. Handles from spec. Out: image.
- **Video Generate** — ModelPicker filtered to `output: video`. Handles from spec (start/end frame, refs, audio). Out: video.
- **Edit Image** — photo-edit presets (`PHOTO_EDITS`) + edit models. In: image (+ optional text). Out: image.
- **Upscale / Remove BG** — thin presets over catalog models (`topaz-image-upscale`, `recraft-remove-background`). In: image. Out: image.
- **LLM** (v2) — Claude; system instruction + inputs (text, image). Out: text. Use cases: write shot prompts, describe image.
- **Enhance Prompt** (v2) — wraps `optimizePrompt` for target model. In: text. Out: text.

**Utility (free)**
- **Concat Text** (v2) — template with `{a} {b}` slots.
- **Compare** (v2) — A/B slider of two images.
- **Output** — saves active result to folder; download; end of graph marker for App mode.
- **List + Iterator** (v3) — split lines → run downstream per item.
- **Sticky note**, **Group** (v2).

## 5. UI layout

```
┌──────────────────────────────────────────────────────────────────────┐
│ ← Workflows  ▸ "Product launch v2" ✎   Saved ✓   ↶ ↷   ~240 cr  [▶ Run all] [Share] │
├────────┬─────────────────────────────────────────────────┬───────────┤
│ Nodes  │                                                 │ Inspector │
│ 🔍     │   [Prompt]──text──►[Image Gen: NB 2.1]──img──┐  │ (selected │
│ Inputs │                         ▲                    ▼  │  node)    │
│  Prompt│   [Element @Maya]──img──┘           [Video Gen: │ Model ▾   │
│  Image │                                      Kling 3]──►│ Aspect    │
│  Video │                                          │      │ Duration  │
│ AI     │                                          ▼      │ Advanced ▸│
│  Image │                                       [Output]  │ History   │
│  Video │                                                 │ ▢▢▢▢      │
│  LLM   │  ┌minimap┐                       [− 100% + ⤢]   │           │
│ Utility│  └───────┘                                     │           │
└────────┴─────────────────────────────────────────────────┴───────────┘
```

**Node anatomy (shadcn-styled BaseNode):**
- Header: type icon, editable title, model chip, status pill (Idle / Queued / Generating 45% / Done / Error / Stale).
- Body: preview (image/video thumbnail of active output) or prompt textarea; 1–3 essential fields inline (aspect, duration).
- Footer: credit cost, history strip (thumbnails, click = set active), ▶ Run button (hover = exact cost; Enter shortcut).
- Left/right typed handles with labels on hover ("Start frame", "Refs 0/4").
- `NodeToolbar` on select: Run, Run from here, Duplicate, Download, Delete.

**Interactions:**
- Drag from library, double-click canvas or Space / `/` → spotlight search.
- Drag a wire into empty space → compatible-node menu, auto-wires.
- Right-click context menu; ⌘Z/⇧⌘Z; ⌘D duplicate; Backspace delete; ⌘A select.
- Multi-select same type → inspector shows bulk edit ("Mixed" values) (v2).
- Run all → confirm dialog with per-node cost breakdown + total vs balance.
- Mobile: read-only view + run; editing desktop-only.

**Workflows list page (`/workflows`):** grid of cards (thumbnail = last output, name, updated), New blank, Templates row ("Product shot → video", "Character sheet → 3 shots", "Photo restore + upscale").

## 6. Execution model

**v1 — client orchestrator.**
- `runNode(id)`: resolve inputs from upstream nodes' *active outputs*; if any required input missing → "Waiting for <Node>" (don't auto-run upstream, avoids surprise spend). Build `controls` (fields + `media.<slot>` URLs), call `startGeneration`, append generation id to node history, set active on success.
- `runDownstream(id)` / `runAll()` (v2): topological sort (cycle check on connect), run nodes in waves; each wave waits for previous generations to hit `done`. Concurrency cap (e.g. 6).
- Upstream change → downstream nodes flagged **Stale** (amber dot), never auto-rerun.
- Generations still complete server-side if tab closes; only dispatch of later waves needs the tab open.

**v3 — server runner (for App mode / API / MCP).** `workflow_runs` table + `workflow-run` edge function; `generation-callback` advances the run when a generation tied to a run completes. Same graph JSON, same resolver logic in `_shared/workflow/` so client and server share it (like `@catalog`).

## 7. Data model

```sql
create table workflows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  name text not null default 'Untitled workflow',
  graph jsonb not null default '{"nodes":[],"edges":[],"viewport":{}}',
  thumbnail_url text,
  is_template boolean not null default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
-- RLS: auth.uid() = user_id for select/insert/update/delete (same as elements)

alter table generations
  add column workflow_id uuid references workflows on delete set null,
  add column workflow_node_id text;
create index on generations (workflow_id);
```

- Node data stored in `graph`: `{ type, title, modelId, controls, inputsOverride, history: generationId[], activeId }`. Outputs resolved from `generations` (single source of truth for URLs/status).
- Autosave debounced (~800 ms) to `workflows.graph`.
- Apply migration with `supabase db query --linked -f <file>` (not `db push`).
- `generate` edge function: persist `workflow_id` / `workflow_node_id` from `extraParams`.
- Library: workflow outputs appear as normal generations; filter chip "From workflows".

## 8. File layout

```
src/pages/Workflows.tsx              list
src/pages/WorkflowEditor.tsx         canvas page
src/components/workflows/
  FlowCanvas.tsx                     ReactFlow wrapper, isValidConnection, DnD
  NodeLibrary.tsx  Spotlight.tsx  Inspector.tsx  RunAllDialog.tsx  TopBar.tsx
  nodes/BaseNode.tsx PromptNode.tsx MediaInputNode.tsx ElementNode.tsx
        GenerateNode.tsx (image+video, spec-driven handles) EditNode.tsx
        LlmNode.tsx ConcatNode.tsx CompareNode.tsx OutputNode.tsx NoteNode.tsx
  handles.ts                         type → colour, compat rules
src/store/workflowStore.ts           zustand + zundo (nodes, edges, run state)
src/hooks/useWorkflows.ts            React Query CRUD + autosave
src/lib/workflow/resolve.ts          input resolution, topo sort, stale propagation
src/lib/workflow/run.ts              runNode / runDownstream / runAll
supabase/functions/workflow-llm/     LLM node (v2)
supabase/migrations/<ts>_workflows.sql
```

Nav: add `{ to: '/workflows', label: 'Workflows', icon: Workflow }` to `AppShell.tsx` nav array; lazy route in `App.tsx`.

## 9. Phases

**Phase 1 — MVP (≈1 week)**
- Dependency, routes, nav, `workflows` table + generations columns.
- Canvas: library panel, drag-add, Space spotlight, minimap, controls, typed handles + validation, autosave, undo/redo.
- Nodes: Prompt, Image, Video, Element, Image Generate, Video Generate, Output, Note.
- Single-node run, status pill, history strip + active output, per-node cost, stale marking.
- Inspector reusing `SchemaControls`.

**Phase 2 — Power (≈1 week)**
- Run from here / Run all with cost dialog, concurrency cap.
- Nodes: LLM, Enhance Prompt, Concat Text, Edit Image (presets), Upscale/Remove BG, Compare.
- Groups, multi-select bulk edit, wire-to-empty quick add, duplicate workflow, 3–5 templates.

**Phase 3 — Scale & share**
- List + Iterator batch runs; Run ×N.
- Server runner (`workflow_runs`), App mode (pick exposed inputs → form page), MCP tool `studio_run_workflow`.
- Sharing (read-only link / clone), comments, collaboration later.

## 10. Risks

- **Spend surprises** → no auto-upstream, no auto-rerun, confirm dialog with total for multi-node runs, balance check already in `generate`.
- **Long video runs + tab closed** → v1 acceptable (generations finish, user reruns downstream); v3 server runner fixes.
- **Catalog churn / retired models** → node shows "Model retired — pick replacement" using `activeSpec`; graphs store `modelId` only.
- **Graph JSON growth** → history stores ids only; cap history per node (e.g. 50).
- **Perf** with many video previews → thumbnails/poster frames via storage worker previews; video plays on hover only.
