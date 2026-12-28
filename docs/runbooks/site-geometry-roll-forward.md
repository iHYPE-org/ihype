# Page builder geometry release / rollback

The optional `sectionGeometry` map is part of the existing JSON `Profile.siteConfig` workspace (live, draft, previous live, draft history). There is no database migration. The new reader defaults the missing map to an empty map, leaving pre-existing publications and automatic layouts unchanged.

**Do not blind-roll back to an app build from before the geometry schema.** Its strict Zod site schema rejects the unknown map, including inside a draft/history snapshot. The old `readSiteWorkspace` fallback can treat the whole workspace as invalid and return a new unpublished site, even if a member only saved a private drawing. This is a visibility/data-preservation hazard, not a reason to delete the record. A later write with that old build could overwrite the original stored workspace.

Prefer a forward fix retaining the geometry parser and fields. If a rollback is unavoidable, use a schema-compatible rollback build that still parses and round-trips the full geometry maps and workspace, even if the drawing interface is removed. Preserve an encrypted backup of the workspace and check existing published and draft-only artist/venue sites in a scratch restore before any release; do not strip geometry or overwrite member layouts to make an old version accept the record. No live data remediation is authorized by this runbook.

Geometry is normalized and stored as horizontal percentages plus vertical minimum height and space above. The renderer clamps positions to the available width and allows content to grow; automatic sections omit the map entry. Public geometry changes only on explicit publication or section publication. Restore and undo reuse the existing versioned workspace pipeline.
