# Personal cloud skills

[简体中文](zh-CN/skills.md) · [Documentation index](README.md) · [Client authorizations](my-authorizations.md)

Use an authenticated Console session. Administrators and operators have `skills.manage.self` by default. Other roles can receive it explicitly. Each user manages a private library, including administrators.

## Upload and publish

1. Open **Workspace → Skills → Upload skill**. Choose a single `SKILL.md`, a folder, or a ZIP containing one skill. Include dependencies in the folder or ZIP. Remove credentials, local configuration and unrelated files before uploading.
2. Choose **Scan and save**. The dialog previews the first 20 scan issues. **Export scan report** lists up to 1,024 issues and indicates truncation. Each entry contains only the package-relative file name, line and reason code. Correct the source and retry. Rejected content is not saved as a version.
3. Review the saved version, its files and SHA-256. **Publish version** makes it eligible for assignment. Identical content reuses its version. A changed upload with the same name adds a version and leaves the published version unchanged.
4. Select a business client with read access. Choose **Review change**, check the name, authentication type and identifier, then confirm. You can also choose **Grant client access** later. This changes only the selected skill for that authorization.
5. Refresh the client or reconnect to update cached descriptions and tools. Publishing a different version, including a previous one, switches subsequent reads for existing assignments.

### Which version does a client read?

Compare **Published** and **Latest** in the Skills library. Here, v3 of `release-review` has been uploaded. Clients still read v2, marked **Published**. Open **Versions** to inspect the files and SHA-256. Existing assignments switch to v3 when you confirm **Publish version**.

![Reviewing the SKILL.md and digest for v3 while v2 remains published](images/console/en-US/v0.5.18-skill-version.png)

To assign several skills to one client, open [Client authorizations](my-authorizations.md#select-skills).

## Manage client access

Use **Workspace → Client authorizations → Select skills** to manage one API token, built-in business OAuth grant or external OAuth delegation. Selection requires `credentials.manage.self`, `skills.manage.self` and `tools.read`. Each authorization starts empty and can select up to 512 skills. Browsing the client list uses no write tickets. If the grant or version changes during review, reload the selection before confirming. If the result is unclear, check the saved list before retrying.

Gate checks the current read scope and individual assignment on each request. Changing an external delegation’s Client ID clears its assignments. If you see **Tool scope changed, skills available**, ordinary tools and skills have different access states. Use **Grant client access → Revoke this skill** on the published skill, or clear its checkbox under **Select skills**. Other assignments and tool permissions stay unchanged.

Revocation blocks subsequent reads. **Disable skill** clears all assignments for the skill. Publishing it again requires new assignments. Previously delivered content may remain in client history.

## Package requirements

A package contains one `SKILL.md` at the root or under a single enclosing directory. Start the file with YAML front matter. Include the referenced `references/checklist.md` file in the folder or ZIP when using this example.

```markdown
---
name: release-review
description: Review a release checklist and identify missing evidence before sign-off.
---

Read references/checklist.md and summarize missing evidence.
```

Names contain 1–64 lowercase ASCII letters, digits or single internal hyphens. Descriptions contain 1–1,024 characters. ZIP and single-file limits are 4 MiB each. The expanded limit is 16 MiB with up to 512 entries and paths up to 512 characters. Use stored or deflated ZIP entries. Links, traversal, encryption, duplicate names and case collisions are rejected. All text must use UTF-8. Only signature-checked PNG, JPEG, GIF and WebP files under `assets/` are accepted as binary assets.

The scanner checks metadata, documentation, scripts, examples and other text. Use package-relative paths such as `references/checklist.md`. Drive paths, UNC shares, local file URIs, home-directory references and explicit absolute POSIX paths block import. HTTP URLs and identifiable HTTP routes are allowed. Bare routes and regular expressions can be ambiguous. The scanner cannot determine every path computed at runtime or detect every secret.

## MCP delivery

Business `/mcp` returns a short first-line guide and the selected names, descriptions and IDs in `initialize` or `server/discover` instructions. Both on-demand and full tool discovery expose two read-only tools when the current selection is readable. No selection leaves the existing instructions and tool list unchanged. Only the business endpoint distributes skills.

| Tool | Request and result |
| --- | --- |
| `gate_skill_search` | Pass `query` keywords or an empty string to list. All terms must match the name or description. Optional `offset` and `limit` page results. Each row includes `id`, `digest` and version. |
| `gate_skill_read` | Start with `{"id":"<id>"}` for `SKILL.md`. Keep the returned `digest` for all subsequent requests. Use `list_files: true` to list paths, or `path` to read a file. Pass `next_offset` back as `offset` until it is null. Concatenate chunks before decoding Base64. |

A version change returns `skill_version_changed` when a previous digest is supplied. Start again with the current entry. Result budgets can shorten individual pages. Each page rechecks authorization. Gate stores versions in SQLite, records changes and call decisions without file contents, and never runs package scripts. Review instructions before following them. Clients decide how much of the catalog to display and when to request a skill. Automatic selection is not guaranteed.
