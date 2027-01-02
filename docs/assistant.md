# Local assistant and extensions

**Zentauri AI** and **Extensions** require a local administrator on the default environment. No model is downloaded during a normal installation. Docker command conversion, card review and the Compose builder work without a model.

## Convert a command

Paste a trusted `docker run` command in **Docker run to Compose**, then choose **Convert command**. For example, try `docker run --name web -p 127.0.0.1:8080:80 nginx:stable-alpine`. The browser parses supported arguments and shows warnings. Choose **Open stack editor** to review. The command is never executed. Remove credentials before pasting. Do not copy untrusted host mounts or privileged options into a deployment.

## Enable local inference

The optional source checkout overlay stores model files in `/srv/zentauri/ollama` by default. Allow enough disk space and RAM. It does not publish a model port. Use the same Compose project and base file you used to install the controller.

```sh
docker compose -f compose.yaml -f compose.ollama.yaml up -d
docker compose -f compose.yaml -f compose.ollama.yaml exec ollama ollama pull <local-model>
```

Replace `<local-model>` with a model tag you have chosen. Pulling a model contacts its registry. For an existing trusted local Ollama server set `ZENTAURI_OLLAMA_URL` on the controller through a Compose override, for example `http://ollama:11434`. Only a fixed local hostname, loopback or private IPv4 address with an explicit port is accepted. Keep the network private. The connection is plain HTTP. Use a local-only model server and verify its outbound policy. To disable inference, recreate the controller without this environment variable and stop the optional model service.

## Ask a question

Choose **Load local models**, select a task and review the question. The controller reads the [installed models](https://docs.ollama.com/api/tags) and uses the [chat API](https://docs.ollama.com/api/chat). Choosing a container includes state, exit code, out-of-memory flag, restart count, configured memory and CPU limits and predefined symptom categories found in up to 100 recent log lines. The automatic context omits raw logs, names, environment variables and credentials. Filtering cannot detect every secret in typed text.

Answers are suggestions. Verify advice against the actual workload. Only a validated single-service recipe can create a draft. For an automation request, the model can propose a template with a trigger, condition and up to five approved steps. Zentauri checks the schema and rejects arbitrary commands. Download it, import into [Automation Studio](automation-studio.md), inspect each step, choose a test target and simulate before enabling. The model cannot invoke Docker actions.

## Install a local card

Choose a built-in card or use **Import a JSON card**. Inspect the requested capability, turn on **Enable** and **Save extensions**. Only enabled cards appear in the shared administrator shelf. Disable or remove one and save again to revoke it. Up to 16 cards are stored in the controller backup. Files are limited to 16 KiB.

```json
{"title":"Container status","kind":"health"}
```

Supported kinds are `health`, `usage`, `games`, `backups`, `apps`, `updates`, `database` and `template`. Only the first two display counts. Navigation cards open existing tools. A template includes a recipe with `name`, `image`, `port`, `target`, `storage` and `description`. Use the editable example to try it. Cards accept no scripts or arbitrary network destinations. Review any image and its publisher before deploying.
