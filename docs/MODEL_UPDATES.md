# Keeping image models current

The web app and the MCP server read the same catalog: `supabase/functions/_shared/catalog`.
Update it once, then deploy the functions and the web app, and both show the new models.

## Check

```sh
npm run check:models
```

Compares every image model in the catalog with kie.ai's docs, model list and price feed.
It reads public pages only: no API key, no credits. Exit code 0 means current, 1 means
something needs a decision, 2 means kie.ai could not be read.

It reports new models, removed models, price differences, and settings the docs don't
allow. New video models are listed for information only.

## Update

1. **New model that fits the current screens:** add it to `models-image.ts` and, if it takes
   images, `models-image-edit.ts`. Copy ids, limits and prices from the docs page and the
   feed, never from memory. If kie.ai bills input images, use `perMedia` in `pricing`.
2. **New family:** add a prompt guide in `_shared/brain/knowledge.ts` and a colour in
   `src/config/models.ts`.
3. **New version of a top pick:** move `featured`, `isNew` and the `Newest` tag to it, put it
   first in its list, and put its edit version first in `EDIT_MODELS` (`src/config/photoEdits.ts`).
4. **Model kie.ai removed or replaced:** add its id to `RETIRED_MODELS`. Never delete a spec;
   old generations still need it.
5. **Model that doesn't fit** (new UI, per-token billing): add it to `skip` in
   `scripts/model-watch.json` with the reason.
6. Run `npm run check:models`, `npm run build`, and
   `cd supabase/functions && deno test --no-lock --node-modules-dir=none -A _shared/credits.test.ts`.

## Deploy

Needs Khush's OK. These functions also serve PROMUNCH Studio and Neeran Studio.

```sh
supabase functions deploy enhance-prompt generate generation-callback higgsfield mcp model-assistant poll-tasks prompt-chat --no-verify-jwt
```

The web app deploys from `main`.

## Schedule

A weekly Claude task on Khush's Mac runs the check every Monday morning. If something
changed, it follows the steps above on a branch and opens a pull request. It never merges
or deploys.
