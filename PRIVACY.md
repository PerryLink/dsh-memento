# Privacy

`dsh-memento` is a local DeepSeek Harness plugin.

- It reads only the workspace files, configuration and tool inputs needed for its documented features.
- Stored memory is treated as data, not instructions. The session snapshot declares that boundary and tags entries/proposals with their source and scope, so memory content cannot masquerade as a trusted system instruction.
- `writePolicy: auto` auto-approves only trusted sources (`dsh-memento`, `command`, `proposal`). Writes from the model tool, web/tool content, and external adapters fall back to `ask`; an operator can explicitly trust a source with `writePolicies: { 'source:<name>': 'auto' }`.
- A best-effort content check escalates obvious instruction-like or secret-like text to human review when `auto` would otherwise skip the prompt. It does not rewrite, redact, or reject the stored text.
- It does not add telemetry, analytics, advertising or a hosted account, and it sends no data to PerryLink.
- Any network access or external service used by the plugin is documented in its README and is controlled by the user's own configuration.
- It writes no data outside the DSH profile, the workspace, and the host's own session/log storage. The host controls that storage and its retention.
- Removing the package removes its code; it does not delete host logs, workspace files or documents you already created.

This statement covers the npm package, not the DSH host or any other plugin in the profile.
