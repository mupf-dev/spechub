---
id: ADR-5
title: Web UI with React, Vite, CodeMirror and a typed message catalogue
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.26]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-5: Web UI with React, Vite, CodeMirror and a typed message catalogue

## Context

German UI prepared for more languages; dense, keyboard-operable, light/dark mode, Markdown
editor with preview.

## Options

### Server-rendered templates

**Pros**

- Little JavaScript.

**Cons**

- Diff views, anchored comments and editor previews become awkward.

### React SPA with Vite (chosen)

**Pros**

- Mature ecosystem; CodeMirror 6 for the Markdown editor; TanStack Query for data.

**Cons**

- Build step; bundle size must be watched.

## Decision

React 19 + Vite + React Router + TanStack Query. Markdown rendering with `markdown-it`
(raw HTML disabled, links sanitised). Styling with plain CSS custom properties (light/dark via
`prefers-color-scheme` plus manual toggle). i18n via a typed message catalogue
(`de` complete, `en` keys present) and a small `t()` helper; no runtime i18n framework.
Keyboard: global shortcuts with a help overlay (`?`).

## Consequences

- Missing catalogue keys fail type checking.
