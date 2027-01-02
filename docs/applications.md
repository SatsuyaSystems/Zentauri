# Application Center

Open **Applications** in the default environment of an unrestricted packaged controller as a global administrator. Search by project, service, container or image. Open a card to follow the application across Docker, storage and recovery.

## Understand a project

Zentauri reads Compose project and service labels, including projects launched from a terminal. Each standalone container gets its own card keyed by the full container ID. Compose one-off jobs and Swarm tasks are left out. A common network or image alone never groups two projects. Two unrelated Compose deployments using the same project label on one Docker engine can appear together. Check the service IDs before acting.

For a Nextcloud project, identify the web service, its MariaDB service and Redis. Open the published address or a configured proxy name. Check the Docker networks and declared dependencies. Database labels are image-name hints. External connections inside application configuration cannot always be inferred. Check the app itself for dependencies across projects.

- **Managed** means Zentauri knows the deployment or managed container.
- **External** means Docker knows the workload. It remains visible and the original Compose source stays in charge.
- **Add to Zentauri** records the current identities without recreating the services. A tracked resource can still have an external owner. Changing to an editable managed stack requires a separate source review.

## Diagnose and maintain an app

1. Open a service for health, inspect, terminal and attach tools. Use **Live logs** to follow up to eight sources per group. Filter messages and compare source labels before restarting anything.
2. Check writable-layer size and persistent mounts. **Measure host folders** can cause disk I/O. A missing measurement is unknown. A mount reused outside this app deserves separate review, even when both services are stopped.
3. Use **Recovery** to check coverage and rehearse a restore. Include all application data and the database. Back up shared services independently. See [Storage protection and recovery](resilience.md).
4. Use **Shared secrets** to review consumers and **Update Center** to check versions. The app page never displays saved passwords.
5. For eligible dedicated App Store installs, choose **Review uninstall**. Inspect the exact resources before confirming. Independent backups stay in place. Shared database accounts, unrelated mounts and external folders require separate review. For external projects, remove resources through their actual owner.

## Resume your work

Recent resources in the sidebar are scoped to this browser, account and environment. The list stores up to six resource routes. It excludes query strings and hides resources absent from the current inventory.

A short **Undo** prompt follows supported preference changes such as favorites and dashboard layout. It checks the current saved value before reverting. Container removal, secret rotation and deployments have their own confirmation and recovery procedures.

Container forms keep an optional draft of numeric limits and restart policy in the current tab. Recover those fields when returning to the form. Re-enter passwords, environment values and commands. The network and volume creation pages can also restore names, driver selection and supported address fields. Re-enter labels, exclusions and driver options. Closing the tab can remove the draft.
