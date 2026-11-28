# Upstream issues for Bifrost (ready to paste)

Drafts only. Nothing has been posted. All file and line references are for the tag
`transports/v2.5.1` (commit `7cb75fb`). Re-check them against `dev` before posting, because
`dev` moves fast.

## Which to post first, and why

Post **Issue 1** (`.so` plugins and A2A events) first. It is small, it has a close precedent that
the maintainers have already seen (issue #9710 and PR #9711 do the same thing for Relay hooks),
and a PR is mostly copying that pattern. Post **Issue 2** (`required` plugins) second. It is the
more valuable one for security plugins, but it touches config, the database and the schema, so
maintainers will want to choose the design first.

Before posting, please:
- Tick the "I have searched existing issues" box only after you search once more yourself.
- Read the three notes at the end ("Things to check or be honest about").
- Do not paste the issue title with the "[Feature]:" prefix twice. The template adds it.

Bifrost's own template is `.github/ISSUE_TEMPLATE/feature_request.yml`. Its fields are:
Prerequisites (checkbox), Problem to solve, Proposed solution, Alternatives considered,
Area(s) (dropdown), Additional context. The title format is `[Feature]: <short summary>`.

---

## Issue 1

**Title:** `[Feature]: Let shared-object (.so) plugins receive A2A stream events (ObserveA2AEvent)`

**Prerequisites:** tick "I have searched existing issues and discussions to avoid duplicates".

**Problem to solve:**

Bifrost has an optional interface for plugins that want to see each event of an Agent Gateway
(A2A) stream: `schemas.A2AEventObserver`, with one method,
`ObserveA2AEvent(ctx, event)` (`core/schemas/a2a.go:231-236`). The pipeline calls it for every
event, but only on plugins that satisfy that interface through a type assertion
(`core/bifrost.go:10430`, called from `core/agent/pluginpipeline.go:310-314`).

`DynamicPlugin`, the wrapper used for `.so` plugins, has no such method. The loader looks up
`PreA2AHook` and `PostA2AHook` (`framework/plugins/soloader.go:195-206`) but not
`ObserveA2AEvent`, and `framework/plugins/soplugin.go:47-51,166-182` has no field or method for it.
So a `.so` plugin can see the start and the end of an A2A call, but not the task states and
artifacts in between. The built-in logging plugin can (`plugins/logging/main.go:3579`).
The docs for Go plugins do not mention the interface (`docs/plugins/`).

Why it matters: a security or audit plugin that is loaded as a `.so` cannot record what an agent
produced during a streamed task, for example a task that moved to `failed` after a tool call, or
an artifact that was sent back. This is the same kind of gap as #9710 (Relay hooks missing from
`.so` plugins).

**Proposed solution:**

Follow the pattern of the existing optional hooks, and the pattern of #9711:

- In `soloader.go`, look up an optional exported function
  `ObserveA2AEvent(ctx *schemas.BifrostContext, event *schemas.BifrostA2AEvent)` and store it.
- In `soplugin.go`, add the field and a `DynamicPlugin.ObserveA2AEvent` method that does nothing
  when the symbol is missing.
- Add the function to `examples/plugins/hello-world`, a short section in
  `docs/plugins/writing-go-plugin.mdx`, a line in `framework/changelog.md`, and a test in
  `framework/plugins/soplugin_test.go` (symbol present, symbol absent, wrong signature).

Open question for the maintainers: #8827 (and PR #8828) skips building the event body when no
consumer needs it, and keeps it for "unknown or custom observers". If `DynamicPlugin` always has
the method, every pipeline that contains any `.so` plugin would look like it has a body consumer.
Should the loader return a wrapper that has the method only when the `.so` exports the symbol?
I would do that unless you prefer otherwise.

**Compatibility:** none for existing plugins. A `.so` that does not export the symbol behaves
as today. The hook is observation-only, so it cannot change or stop a stream.

**Test plan:** the unit tests above, plus a benchmark of the per-event dispatch with `-benchmem`
(the contributor guide asks for one on request-path code), comparing a pipeline with no `.so`
observer against one with a no-op observer.

**Alternatives considered:**

- Keep the observer built-in only. Then any security or audit plugin for the Agent Gateway has to
  be built into the Bifrost binary, which defeats the point of the `.so` loader.
- Reconstruct events from `PostA2AHook`. For a stream, the post hook sees only the final result,
  so the events in between are lost.

**Area(s):** Framework, Plugins, Docs.

**Additional context:**

We are building Gjallarhorn, an open-source security plugin for Bifrost that checks and logs
agent, tool and model calls: https://github.com/shdra06/Gjallarhorn (it uses `PreA2AHook`
and `PostA2AHook` today). We would use this hook to add stream events to its tamper-evident
audit log. To be clear, we do not use `ObserveA2AEvent` yet, so the change is written from the
interface, not from a finished feature. We are happy to send the PR (target `dev`) once you
confirm the direction, and to rebase on #9711, since both touch `hello-world` and `soplugin.go`.

---

## Issue 2

**Title:** `[Feature]: Add a "required" flag for plugins, so Bifrost refuses to start if one fails to load`

**Prerequisites:** tick "I have searched existing issues and discussions to avoid duplicates".

**Problem to solve:**

When a custom plugin fails to load, Bifrost logs the error and keeps serving traffic without it.
In `transports/bifrost-http/server/plugins.go`, `loadCustomPlugins` (`:378`) logs
`failed to load plugin %s` and does `continue` (`:412-416`); a nil plugin takes the same path
(`:419-424`). The function ends with `return nil` (`:433`), so `LoadPlugins` (`:223-236`)
succeeds either way. The failure is visible only as a log line and a plugin status of `error`
(`core/schemas/plugin.go:14`).

For an observability plugin this is the right choice. For a plugin that enforces policy (access
rules, budgets, lockdowns), it fails open: every request goes through unchecked, and the
operator may not notice.

Reproduction: load a `.so` plugin whose `Init` returns an error. Bifrost logs the error, answers
`/health` with 200, and serves `/v1/chat/completions` and MCP tool calls without the plugin. We
checked this on v2.5.1 with a call that the plugin would have refused; it returned 200.

**Proposed solution:**

An optional `required` field on a plugin entry, default `false`:

```json
{ "name": "my-policy", "path": "/app/plugins/policy.so", "enabled": true, "required": true }
```

- At start-up, if an enabled plugin with `required: true` does not load, `loadCustomPlugins`
  returns an error and Bifrost exits non-zero, so the orchestrator restarts it or alerts.
- Through the plugins API, disabling or deleting a required plugin is refused with a clear
  message. (A failed config update already keeps the running instance and returns an error, see
  `handlers/plugins.go:567-569`, so nothing new is needed there.)
- The plugin list shows `required`, so a dashboard can tell which errors matter.

Touch points: `core.schemas.PluginConfig` (`core/schemas/plugin.go:521`), `TablePlugin` plus a
migration (`framework/configstore/tables/plugin.go:15`, and the config hash),
`transports/config.schema.json` (plugin entry, near `:4225`), `server/plugins.go`,
`handlers/plugins.go`, and the plugin docs.

**Compatibility:** nothing changes unless an operator sets the flag. Open point: a required
plugin that is also on the enterprise skip list (`:407-410`) should still fail start-up.

**Test plan:** start-up tests (required plugin fails: error; optional plugin fails: continues, as
today; required plugin loads: starts), an API test for disable and delete, and a config
round-trip test through the file and the database. This is config-load code, not request-path
code, so no benchmark is needed.

**Alternatives considered:**

- A smaller change: an environment variable such as `BIFROST_REQUIRED_PLUGINS=a,b`, checked at
  start-up only. No schema or database change. Happy to do this instead.
- An external wrapper that waits for the plugin's own health endpoint and stops Bifrost. We ship
  one (`deploy/guard.sh` in our repo). It works, but every plugin author must write their own,
  and it cannot see plugins without a health endpoint.

**Area(s):** Core (Go), Framework, Transports (HTTP), Plugins, Docs.

**Additional context:**

We hit this while building Gjallarhorn, an open-source security plugin for Bifrost:
https://github.com/shdra06/Gjallarhorn. The test and our mitigation are described in its
`docs/security-review.md` (section "Plugin start-up failure"), with raw output in
`results/startup-failure-20261115T060217Z.txt`. The wrapper script is the only working code we
have for this; the `required` flag itself is not written. We can open the PR for whichever
variant you prefer.

---

## Things to check or be honest about before posting

1. **Issue 1: Gjallarhorn does not use `ObserveA2AEvent` today.** The issue says so. Do not
   describe the change as "extracted from a working implementation". Only Issue 2 has working
   code behind it, and that is the wrapper script, not the flag.
2. **Issue 2: this was only checked on v2.5.1.** Run it once more on current `dev` (and
   check `dev` for the line numbers) so nobody can reply "already fixed".
3. **Not proposed here: forwarded-key identity.** The PLAN notes mention a signed delegation header
   for forwarded keys. Bifrost already documents `x-bf-session-id` and `x-bf-agent-correlation-id`
   (`docs/features/agent-gateway/integrating-your-agent.mdx:19-29`) for linking an agent's calls to
   its task, so the gap is smaller than our `upstream.md` says: those headers link the calls, but
   they are not signed, so they do not prove which agent made them. That is a larger design, so it
   stays in `upstream.md` for a later discussion.
4. **Existing issues found (nothing already covers either proposal):**
   - https://github.com/maximhq/bifrost/issues/9710 and PR
     https://github.com/maximhq/bifrost/pull/9711 (`.so` plugins and Relay hooks; related to
     Issue 1; it does not touch A2A observer code).
   - https://github.com/maximhq/bifrost/issues/8827 and PR #8828 (skip A2A body encoding when no
     consumer needs it; related to the open question in Issue 1).
