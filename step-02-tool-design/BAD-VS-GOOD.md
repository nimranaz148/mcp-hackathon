# Bad design vs good design

`src/bad-example.ts` holds one tool written the way many first drafts look. It is
not registered in `src/index.ts`, so it is not on the deployed server; it is here
only to compare with the four notes tools that are.

## The bad tool

```ts
server.registerTool(
  "data",
  {
    inputSchema: z.object({ a: z.any(), b: z.any(), c: z.any() }),
  },
  async (args) => ({ content: [{ type: "text", text: JSON.stringify(args) }] }),
);
```

## The good tool it replaces

```ts
server.registerTool(
  "create_note",
  {
    title: "Save an account note",
    description:
      "Save a new note about a customer, for example \"called Ali at Karachi Foods, wants a price list on Friday\". Use this whenever the user reports something worth remembering later.",
    inputSchema: z.object({
      customer: z.string().min(1).max(80).describe("The customer the note is about…"),
      text: z.string().min(1).max(500).describe("What happened or what was agreed…"),
    }),
    outputSchema: z.object({ note: noteSchema }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  async ({ customer, text }) => {
    const note = await addNote(env, { customer, text });
    return {
      content: [{ type: "text", text: `Saved note ${note.id} for ${note.customer}.` }],
      structuredContent: { note },
    };
  },
);
```

## Why the good version gets called correctly more often

| What the model sees | `data` | `create_note` |
| --- | --- | --- |
| Name | Says nothing about purpose | Says the action and the object: saving a note |
| Description | Missing, so there is nothing to match a request against | Names the situation ("the user reports something worth remembering") and gives an example |
| Arguments | `a`, `b`, `c`: the model has to guess what goes where | `customer` and `text`, both required, both with `.describe()` hints |
| Bad input | Accepted, then breaks inside the function | Rejected before the function runs, with a message the model can correct |
| Result | Raw JSON echoed back, no meaning | A short text summary plus a typed `structuredContent` note |
| Side effects | Unknown to the host | `readOnlyHint: false` tells the host this writes |

The model never reads the implementation. It chooses from the name, the
description and the JSON schema that the server advertises, which is why a vague
tool loses to a specific one: with `data`, the only safe behaviour for the model
is to call it and hope, or not to call it at all.

## The pattern to copy

1. **Name the action and the object**, in snake_case: `create_note`, not `data`.
2. **Describe when to use it, in the user's words**, and say when *not* to.
3. **Constrain every input**: required fields, length limits, patterns, enums.
4. **Say what comes back** with an `outputSchema`, and return
   `structuredContent` next to a short text summary.
5. **Declare the side effects** with annotations, so hosts can ask for
   confirmation before a destructive call.
6. **Fail with instructions**: "No note has the id … Call list_notes to see the
   ids that exist", not a stack trace.
