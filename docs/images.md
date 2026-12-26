# Check an image tag for updates

As a global administrator, open **Images** in the desired Docker environment and check a specific tag. Zentauri contacts the registry only when you request this check. Refreshing the inventory uses the selected Docker engine. Checking a tag leaves local images, containers and stacks unchanged.

## Requirements

- Install the Docker CLI and Buildx plugin on the system running Zentauri. Verify `docker buildx version` as the service user. The plugin must support the JSON manifest format of [docker buildx imagetools inspect](https://docs.docker.com/reference/cli/docker/buildx/imagetools/inspect/#format-the-output---format).
- The service needs network access to the registry and credentials for private repositories. Registry rate limits apply. Each CLI read has a 20-second timeout.
- The selected tag must already exist in that environment with one unambiguous SHA-256 registry digest reported by [docker image ls --digests](https://docs.docker.com/reference/cli/docker/image/ls/). Untagged images, IDs, digest-pinned references and local builds without a registry digest cannot be checked.

## Interpret the result

The `image.check` action takes one `name`, such as `nginx:stable`. It returns `local` and `remote` digests and an `update` flag. A change means the registry tag points to different content. It can reflect a rollback or a change to another platform in a multi-platform index. When the local digest still appears among the index's platform manifests, Zentauri returns that matching digest and reports no change.

An unavailable registry, missing Buildx plugin, or invalid manifest produces an error. Recheck before deploying because tags can change. Pulling an image and recreating the affected workloads are separate operations.
