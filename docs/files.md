# Files and storage locations

## Pick the right folder

Open **Files** on the unrestricted local Compose controller as a global administrator. **Storage locations** saves a short name and absolute host directory for a custom app or game deployment. Verify a disk or NAS is mounted at the intended path before you deploy. A saved location is a browser shortcut. It does not mount a disk or grant the controller access to arbitrary host files.

**Storage map** lists available application, game and migration directories below the controller data directory, normally /srv/zentauri. An operator can also mount a dedicated working directory at /library in the controller. Limit that mount to data you intend to manage through this interface. Exclude credentials, system directories, the Docker socket and the controller's own state.

Size estimates use regular file sizes, with a lower bound when scanning is incomplete. A growth notice compares complete observations saved in this browser. **Unused?** means the scan did not associate a folder with a current Docker bind. Stopped projects, a disconnected disk, custom path mappings and external processes may still depend on it. Verify ownership before removing anything.

## Edit and recover

1. Open a project folder. Use **New name** to create a file or subdirectory inside it, or select an existing small UTF-8 text file. Stop other processes that might write this file before saving. External programs do not share the editor lock.
2. Edit the text and select **Save version**. JSON and TOML are checked before saving. A stale copy is rejected. Reload the latest contents and reapply the changes manually. Applications may require a separate restart.
3. Use **Download** to save an editor copy. Treat configuration files as sensitive. The text editor handles regular files up to 384 KiB. It skips symbolic links, hard links and special files. Files owned by another user may be inaccessible.
4. Open **Versions & trash** to recover a prior copy. A previous version replaces the current contents and saves a copy of the current file first. A trashed file can return only if its path is free. Recreate missing parent folders first.

Old copies live under file-history in the controller data directory and can include secrets that were present in files. Restrict host access to that directory. Entries older than 30 days are pruned on use. This history is separate from controller backups. Use [incremental archives](archive-center.md) or an application-aware backup for durable recovery. Avoid editing database files, active world data or service-owned binary formats by hand.
