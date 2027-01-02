# Storage cleaner

Open **Storage cleaner** as a local administrator on the default environment. The page measures free space on the filesystem backing Zentauri's data directory. Docker's own storage can reside on a different disk.

## Measure before deleting

1. Read the free space estimate and choose **Measure folders** when the host can tolerate additional disk reads.
2. Select a rectangle to inspect its path and size. The map shows up to 40 large measured mounts and writable layers. Unknown sizes and empty folders are omitted. The same source path appears once. Parent and nested paths can overlap.
3. Review **Unused images**. Any container, including a stopped one, keeps its image out of this list. The label `io.zentauri.protected=true` also excludes an image. Unique sizes are estimates from Docker when available. They can differ from the change in free space.

**Docker cleanup** opens the separate cleanup tools for cache and other categories. Check [storage protection](resilience.md) for missing disks, recovery and orphan review.

## Keep selected versions

Automatic removal starts off. To protect a rollback version, choose **Pin**, then **Save policy**. Protection follows the local image ID. Retagging it does not remove that pin. The policy covers Zentauri's cleanup tools. A direct Docker operation can still remove it.

For example, enter `example/web`, keep **2** versions and observe unused images for **7** days. With tags `1.8`, `1.9` and `1.10`, only `1.8` qualifies if nothing uses it. Use exact repository names including any registry port. The schedule ignores prerelease labels, `latest`, ambiguous multi-tag images and digest-only references. Tags are ordered by up to four numeric components with an optional leading `v`.

Enable **Automatic removal**, type `ENABLE` and save. This authorizes repeated deletions on this engine. Checks run about hourly, with at most ten removals per pass. The delay uses consecutive observations. Gaps over two hours or a new saved policy restart observation. Usage between observations can go undetected. The free-space threshold is a warning in the activity feed. It does not shorten the waiting period.

## Remove an image now

Select up to 50 unused images, check their IDs, type `REMOVE` and choose **Remove selected**. Manual selection bypasses the repository and age filters. Zentauri checks current IDs, usage, tags and saved pins. Docker runs without force or parent pruning. If an item changes during a batch, refresh and check which earlier items already succeeded. Removal cannot be undone. Keep a reproducible build or an image archive for local-only versions.
