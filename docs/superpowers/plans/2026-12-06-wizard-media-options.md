# Wizard Media and Options Implementation Plan

> **For agentic workers:** Use executing-plans for implementation and a fresh reviewer before delivery.

**Goal:** Finish the approved wizard media/options flow and verify it without downloading songs or running a full render.

**Architecture:** Preserve the current HTML/Node pipeline. Test the real HTTP server in temporary directories using a harmless child CLI fixture, test browser logic with its real DOM interactions, and test generated choreography in a VM. Add small shared option/cache utilities only where both UI/server/CLI need reliable boundaries.

**Tech Stack:** Node.js >=20, node:test, existing Playwright dependency; no new runtime dependency.

**Spec:** ../specs/2026-12-06-wizard-media-options-design.md

## Global Constraints
- Preserve existing uncommitted changes and vendored templates/renderers.
- Keep the current visual direction; change only controls, states and responsive defects in the approved flow.
- Do not render a full song, download models/audio, commit, push or publish automatically.

## Review Focus
- Numeric zero and malformed JSON/options must not become fallback values or crash the server (Task 1).
- Empty/suffix/unsatisfiable ranges and HEAD must not leak streams or crash (Task 1).
- Changing window/lyrics/model on reuse must invalidate derived audio/transcription (Task 3).
- Network/report failure or a second generate must not leave old media or locked controls (Task 2).
- Quotes/newlines in branch/note and optional report files must produce usable results (Tasks 2/3).

### Task 1: HTTP media and job request boundary
**Files:** server.mjs; scripts/render_options.mjs if shared CLI validation is needed; tests/server.test.mjs.
**Interfaces:** Existing endpoints remain stable; accepted start is finite >=0, duration 10..45, res 540|1080, model auto/medium/small, theme one of four current options, flags boolean. File paths must remain inside output.
- [x] Write HTTP tests for exact/full/open/suffix ranges, HEAD, unsatisfiable/empty media, path boundary, malformed JSON, options, start=0, and single-job serialization using temp fixtures.
- [x] Run node --test tests/server.test.mjs and observe concrete failures.
- [x] Apply localized server/option fixes; run the real server in disposable fixtures with a harmless child CLI rather than refactor production startup.
- [x] Rerun the tests and preserve passing compatibility cases.

### Task 2: Wizard audio controls and result lifecycle
**Files:** public/index.html; tests/wizard.test.mjs; tests/helpers/browser.mjs if needed.
**Interfaces:** Keep the existing DOM IDs and JSON endpoint payloads. Reject invalid endpoints with an inline explanation rather than silently changing selection. Validate against loaded source duration when available. Keep generated URLs relative to the current slug.
- [x] Write tests for exact start/end selection, min/max and source boundaries, payload options, transport failure/retry, result switching, missing optional media, and clearing previous results.
- [x] Run tests to reproduce current failures.
- [x] Fix input validation, audio stop/lifecycle, network states and conditional result rendering; maintain existing theme and mobile layout.
- [x] Verify keyboard-visible labels/focus, widths at 375/768/1280 and zero horizontal overflow.

### Task 3: CLI options, safe reuse and generated output
**Files:** ugc.mjs; scripts/generate_choreography.mjs; scripts/pipeline_cache.mjs if needed; tests/pipeline.test.mjs; README.md; package.json.
**Interfaces:** Explicit model selections remain explicit; auto follows documented cache/fallback policy. Derived cache depends on source, window, lyrics prompt and model. Report records actual render settings and optional outro.
- [x] Write tests for invalid CLI options before side effects, cache reuse/invalidation and generated theme/branch/note/TS output using small deterministic fixtures.
- [x] Observe failures; fix option integration, cache identity, escaping and inconsistent metadata without altering vendored engine files.
- [x] Align README/help/defaults and add npm test for node --test tests/*.test.mjs.
- [x] Run generator lint against existing compatible fixtures and a small real FFmpeg outro check if available.

### Task 4: Integration verification and final review
- [x] Run npm test, node --check for changed JS, git diff --check.
- [x] Exercise the served UI in an owned agent-browser session, checking mobile/desktop and media metadata/seek with local assets only.
- [x] Dispatch a read-only fresh review; fix material findings with reproducing tests.
- [x] Re-run affected tests and suite; update this plan and progress record with results and honest limitations.

Lifecycle review fix: add tests/wizard-lifecycle.test.mjs to npm test; ignore stale post/status/report responses using a per-run identity and captured slug. External feature edits are retained, not rolled back; detailed verification boundaries are recorded in the progress log.
