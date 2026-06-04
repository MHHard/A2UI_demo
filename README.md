# A2UI MVP

A2UI means Agent to UI: the agent returns structured UI schema instead of raw page code, and the frontend renders only trusted components.

This MVP focuses on enterprise form building:

1. User describes a business form goal.
2. Ark or the local mock agent returns an `A2UIResponse`.
3. React renders schema components such as cards, forms, steps, tables, progress, and actions.
4. User actions call `handleA2UIAction`.
5. The workflow moves from form requirements to fields, approval rules, publishing, and operations.

The demo uses a controlled UI contract:

- The agent never outputs CSS, `className`, inline `style`, colors, spacing, or typography.
- The renderer only maps whitelisted schema components to the fixed Ant Design enterprise UI kit.
- First user requests generate a complete `A2UIResponse`.
- Follow-up user requests generate a `Patch` only.
- The server validates and normalizes the patch, applies it to the current schema, then returns the updated full UI response to the frontend.

## Run

```bash
npm install
npm run dev
```

## Important Files

- `server.mjs`: Local API proxy for Ark, schema normalization, patch generation, and patch application.
- `src/a2ui.ts`: UI schema types, enterprise form mock responses, and action handler.
- `src/App.tsx`: Shell, conversation state, and Ant Design schema renderer.
- `src/App.css`: MVP workspace styling.

## UI Kit Contract

Generated schema is rendered through Ant Design components:

- `card` -> `Card`
- `form` -> `Form`, `Input`, `Select`, `Input.TextArea`, `Button`
- `steps` -> `Steps`
- `table` -> `Table`
- `progress` -> `Progress`
- `actions` -> `Button` groups

The model is not allowed to control Ant Design props related to visual styling. The renderer and `ConfigProvider` own the enterprise theme tokens.

## Next Product Decisions

- Which enterprise form scenario should be the first real template: expense reimbursement, leave request, purchase request, customer onboarding, or asset inventory.
- Which components should be first-class: editable field table, conditional logic builder, approval workflow designer, permission matrix, data table, mobile preview.
- Whether submitted forms should persist to a database, a workflow engine, or a generated JSON schema first.
