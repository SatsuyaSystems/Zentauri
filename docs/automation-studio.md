# Automation Studio

Open **Automation Studio** as a global administrator on the unrestricted local Compose controller. Every workflow applies to one exact Docker container ID and name in the default environment. Recreating, protecting or renaming the container can invalidate the workflow. Use a fresh template and select the new target before re-enabling it.

## Back up an idle game before stopping it

1. Choose **Game backup and stop** and select a supported game container. Keep **Game server empty** and 30 continuous minutes. Confirm that Zentauri can obtain a player count and create a game checkpoint.
2. Keep the **Running** and **No players** conditions in the same AND group.
3. Put **Save and verify game backup** before **Recheck players and stop if empty**. Java uses RCON to save the world. The backup action captures the game directory and verifies the archive. For other servers, live backups may include in-flight writes.
4. Configure the Discord webhook in notification settings and keep **Send Discord outcome** last with **Both outcomes**. Remove the step if you do not want notifications. The webhook is separate from the optional player bot.
5. Choose **Simulate now**. The report lists the exact target, observed state, trigger, conditions, skipped branches and planned steps. Simulation reads live state and can query a game. It does not advance the timer, run the actions, write a backup or send a notification. It cannot predict backup success or deliverability.
6. Review the action sequence. Type the exact container name and save. Leave automatic execution off for a draft. To arm the workflow, select it, enable automatic execution, confirm the name and update. Saving resets the trigger baseline.
7. Select the workflow and refresh to see the last 20 executions. Expand a run to inspect attempts, durations, timeouts, skipped actions and failures. Check **Game servers → Backups** for the resulting archives. Workflow checkpoints are retained as manual checkpoints. Monitor disk usage and remove unneeded copies.

Idle detection requires a continuous sequence of successful zero observations. A missing or unreadable count, changed start time, occupied sample or gap over three minutes resets the timer. A failure during backup or verification skips shutdown. The same run must have confirmed the checkpoint. Immediately before stopping, the controller rechecks player count and process identity. There is a short race between the final check and Docker stopping the container. Avoid concurrent scheduled restarts or updates on that target.

## Trigger and condition behavior

- Daily and weekly schedules use an hour in UTC. A schedule can fire once in that hour. A missed window is skipped.
- Process start, exit and restart-counter events compare consecutive observations. Existing state establishes a baseline. Brief changes between samples may be missed.
- Unhealthy and idle triggers fire once while the condition persists. Recovery rearms the trigger. Docker health checks must exist for health conditions.
- The scheduler targets roughly one pass per minute. Long-running backups and other operations can delay it. Maintenance mode pauses automatic execution.
- Choose AND or OR on a condition to create a subgroup. Add conditions inside it. Use up to 24 nodes and four levels below the root. Unknown is distinct from false. AND stops on a false result and OR stops on a true result. Skipped children appear in simulation. Only a definite match can execute.

## Actions and failure handling

Drag the numbered handle or use the up and down arrows to order up to eight actions. Restart is limited to unhealthy and scheduled triggers to prevent self-triggering loops. Each action can have a timeout between 5 and 1,800 seconds. Docker and backup operations also apply their own limits. Explicit failures can retry twice after short delays. Restart and stop actions never retry. Timeouts stop waiting without automatic retries. Always inspect the target after a timeout because work already accepted by Docker can continue.

A failed step skips all remaining success-only steps. Only Discord can be configured to run after failure or for both outcomes. Place notifications last for the final outcome. Retrying a notification after a delivery error can produce duplicates. Successful earlier changes are retained. The controller records an interruption marker before executing. After a crash, inspect Docker and backup state before re-enabling an interrupted plan.

## Reusable templates

**Export template** downloads the trigger, conditions and ordered action definitions. Targets, confirmation, enabled state, run history, endpoint addresses and credentials are excluded. **Import** opens a disabled draft with no target. Review and simulate it against a local container before enabling. The editor accepts a closed JSON format under 32 KiB and rejects unknown properties and arbitrary commands. Controller state is stored in `automation-studio.json`. Backups of controller settings may contain enabled schedules. Review them before resuming automation after restore.

