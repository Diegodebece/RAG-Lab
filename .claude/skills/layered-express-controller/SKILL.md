---
name: layered-express-controller
description: How to write Express controllers. Use when creating or editing any v1/controllers/*.controller.ts file or adding a handler for an endpoint.
---

# Express controllers

## 1. Location & naming

- File: `v1/controllers/<entities>.controller.ts` (e.g. `products.controller.ts`).
- Functions: `get<Entities>`, `get<Entity>ById`, `create<Entity>`, `update<Entity>`, `delete<Entity>`; custom actions are `<verb><Entity>` (e.g. `changeUserRole`).
- Each controller calls the service of the same name with a `Service` suffix (`createProduct` → `createProductService`).

## 2. Responsibilities

- Does: extract inputs from `req`, call **one** service, send the success response.
- Never: business rules, data access, building error responses, or `res.status(4xx/5xx)`.

## 3. Template

[templates/products.controller.ts](templates/products.controller.ts)

[templates/requireUserId.util.ts](templates/requireUserId.util.ts) — goes in `utils/`

[templates/documentIndexes.controller.ts](templates/documentIndexes.controller.ts) — a 202 for accepted background work and a 200 for "ensure" semantics, with the params of a nested route

## 4. Rules

- Signature is always `export const name = async (req: Request, res: Response, next: NextFunction) => { ... };`, with `import type { Request, Response, NextFunction } from "express";`. Let TypeScript infer the return type.
- The whole body is wrapped in `try { ... } catch (error) { next(error); }`. No exceptions, even for one-liners.
- Inputs come only from:
  - `req.params` (ids are UUID strings: `const { id } = req.params;`, passed as they are). A handler that reads params declares them in its signature, `req: Request<{ id: string }>`; with a plain `Request`, Express 5 types each param as `string | string[]`. `req.query` (`page`, `limit`, filters),
  - `req.validatedBody` (**never** `req.body`), cast to the input type exported by the validator: `req.validatedBody as CreateProductInput`,
  - `req.user` (logged-in user: `id`, `role` from the database, `expiresAt`), read through `requireUserId(req)` (and `requireTokenExpiry(req)` when the token's expiry matters, as for a stream) from `utils/requireUserId.util.ts`. Never `req.user!.id`, and never `req.decoded`: `req.decoded` is only what the token says, which nothing has checked against the account yet. If a router is ever mounted without `currentUserMiddleware`, `requireUserId` throws a 401 `AppError` (forwarded by the `catch`) instead of crashing into a 500.
- When the service can take long (it waits for a shared resource or an external model), the controller creates an `AbortController`, aborts it from `res.on("close")` when `!res.writableFinished` (the client left before the response), and passes `signal` as the service's last argument. The service then stops the work nobody will receive. A client that is already gone when the controller starts never raises "close" again, so abort at once when `res.closed || req.socket.destroyed`. Do not test `req.destroyed`: Node destroys the request stream once a compressed body has been read, with the client still there. Controllers of the same kind share that helper (`toCancelSignal` in RAG Lab's `runs.controller.ts`, used by `searchDocument` and `askDocument`).
- Pass plain values to the service, never `req` or `res`. When ownership matters, pass the user id as the first argument: `createWatchlistItemService(requireUserId(req), req.validatedBody as CreateWatchlistItemInput)`.
- A streaming endpoint (Server-Sent Events) is the one exception to the JSON response: it checks what can refuse the request (limits) before sending the headers, so a refusal gets the usual error body; then sets `text/event-stream`, calls `res.flushHeaders()`, writes messages over time, and cleans up its timers and subscriptions in `res.on("close")`. Errors after the headers are handled by `errorMiddleware`'s `res.headersSent` check.
- Always `return res.status(<code>).json({ success: true, message, data })`:
  - 200 for get/update/delete, 201 for create.
  - 202 when the request was accepted and the work finishes later, such as a document whose index is built in the background: the body is the thing as it is now (its `status` says how far the work is) and the client polls it. A create route with "ensure" semantics answers 202 when the service says it queued something (`created: true`) and 200 when the thing was already there (`created: false`), with its own message each ("Index queued for building", "Index already exists"). The controller picks the status from what the service returned; the service never knows about HTTP.
  - `message` is a short English sentence: "Product created successfully".
  - `delete` responds without `data`.
  - Extra top-level fields (e.g. `token` for login and a password change, with the user in `data`) only when the client needs them outside `data`.
- An empty list is a success: `200` with `data: []`. Never 404 for an empty list.
- Errors: let the service throw `AppError`; the `catch` forwards it. A controller never creates errors itself.
- Even trivial endpoints go through a service.

## 5. Checklist

- [ ] `async (req: Request, res: Response, next: NextFunction)` + full `try/catch → next(error)`.
- [ ] Reads `req.validatedBody` cast to the validator's input type, not `req.body`.
- [ ] Calls exactly one service.
- [ ] Responds with `return res.status(...).json({ success: true, message, data })`.
