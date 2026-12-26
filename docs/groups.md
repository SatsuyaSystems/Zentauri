# Environment groups and team access

A team contains people. An environment group contains Docker contexts. Global administrators can grant a role to a team or a local account across every environment in a group.

## Assign a role to several hosts

1. Open **Environments** and select **Discover contexts**. Confirm that each name points to the intended Docker host.
2. Open **Users & teams → Teams**. Create a team such as `On call` and select its local members.
3. Switch to **Groups** and select **Add group**. Name the group `EU production`, add a description and enter comma-separated tags such as `eu, production`.
4. Select the environments that belong to this group. Choose **Operator** for `On call`, then save.
5. Check the **Effective access** column on **Users** and **Teams**. Review changes in **Audit log**.

A group can contain up to 32 distinct tags, each up to 40 characters. The description accepts one line up to 500 characters. Group names are unique regardless of ASCII case. Search the Groups tab by name, description, tag, context, user or team. Keep confidential data out of names and tags because members with access to a grouped context can see that information.

## How permissions combine

The server takes the highest applicable role for each environment from direct grants, team membership, group grants and team grants on groups. The order is **Viewer**, **Operator**, then **Admin**. The highest role here applies to one environment. Global administration is a separate account flag.

For example, Alex has **Viewer** on `east`, belongs to `On call` with **Operator** on a group containing `east` and `west`, and has **Admin** on `west`. Alex gets **Operator** on `east` and **Admin** on `west`. Selecting **No group role** removes only that assignment. To remove effective access, check all other assignments as well.

New requests use current grants, including requests from existing sessions. An open browser may need a refresh to update visible menus. Removing a user or team clears its group assignments. Deleting a group leaves the Docker contexts, workloads and independent role assignments in place.

## Identity providers

Externally provisioned accounts display a provider label. Their memberships come from explicit provider mappings to existing local teams. Assign their roles to those teams. The application rejects direct user grants, manual membership changes, local passwords and global administration for these accounts. Local accounts can still use the pre-provisioned proxy flow when synchronization is disabled.

Provider IDs and synchronized usernames must remain stable and match exactly. A new mapped identity cannot take over a local username or a username from another provider, including differently capitalized versions. A changed team mapping at sign-in ends existing sessions for that identity. An empty mapping or a mapping to a missing team denies sign-in and clears previous synchronized memberships. Proxy sessions recheck identity and team claims on requests. Directory sessions reconcile on successful directory authentication. For immediate removal, revoke upstream access and remove the account from Zentauri. Removing it only from Zentauri allows an authorized upstream identity to return at its next sign-in.

## Operational precautions

Group membership uses exact Docker context names. Tags do not automatically add hosts. An unavailable context remains assigned until removed, so reusing its name for a different host can carry existing permissions over. Review group and direct grants before renaming or repointing a context. When a group is used by a governance policy, review the policy scope after changing its environments.

Group records persist in `access.json` in the private data directory. Existing installations start with an empty group list. Follow the [backup guide](backup.md) before upgrading or restoring an access directory. Restore provider mapping files separately.
