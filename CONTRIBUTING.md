# Contributing to Blocklog TypeScript SDK

Thank you for contributing to the **Blocklog TypeScript SDK** (`@blocklog/sdk`).

## Prerequisites

- Node.js `20+`

## Local Verification

Run these checks from `sdk/blocklog-typescript/` before opening a pull request:

```bash
npm ci
npm run lint
npm run build
npm run test
```

## Guidelines

- Maintain full TypeScript type definitions and strict typechecking (`tsc --noEmit`).
- Add unit tests in `tests/` for all new API endpoints and client features.
