# Visual Compose builder

Open **Stacks**, start a deployment and select **Compose editor**. Choose **Visual builder** above `compose.yaml`. You can also start with an App Store draft. The diagram and text editor share the same unsaved main document. It does not resolve Git revisions, override files or interpolated values.

## Build a local service

1. Enter a stack name such as `demo`. Select the Nginx starter or drag it to the dotted canvas. For other images enter a unique service name and image reference, then choose **Add service**.
2. Select the web service. Enter local TCP port `8080` and container port `80`. **Publish locally** adds `127.0.0.1:8080:80`. A warning means the same host port and protocol appear elsewhere. Different host addresses can still work. Check ranges and variables separately.
3. To serve your own content, choose a host folder and enter `/usr/share/nginx/html` as the container folder. **Bind folder** writes a bind mount. The initial host path is `/srv/zentauri/apps/demo/web`. Supply your files there. An empty bind hides the image's bundled files.
4. Check the resulting YAML. **Undo diagram change** reverses the last visual edit while the draft is unchanged. Deployment still requires the regular review and confirmation.

## Connect services

Choose **Depends on** and drag the dependent service onto its prerequisite. On a phone, choose **Other service** and press **Connect services**. The arrow points to the prerequisite. Startup order alone does not guarantee readiness. Use a health check and a suitable Compose condition where needed.

To give a service access to an existing network, choose **Join first network of**. Review the network labels and the generated YAML. Choose **Detach** to remove individual mounts, ports or dependency entries. Remove dependencies before deleting a referenced service. Use the text editor for network removal and advanced settings.

## Keep complex files intact

The builder edits YAML nodes, preserving unrelated fields and ordinary comments. Formatting can change. Complex merges, unsupported tags, ambiguous aliases, multiple documents, projects over 80 services or files over 256 KiB may require text editing. Check the final diff, secrets, mount permissions and network exposure before deploying. Starter images still need application-specific settings such as database credentials.
