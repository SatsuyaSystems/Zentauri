import { useEffect, useState } from 'react'
import { ArrowUpRight, CheckCircle2, CircleAlert, LoaderCircle, X } from 'lucide-react'
import { dismissDeployment, useTaskClock, useTasks, type Task } from './tasks'
import { resourceHash } from './resourceRoutes'
import { IconButton } from './ui'
import './deployment-progress.css'

const labels: Record<string, [string, string, string]> = {
  'deploy.preview': ['Reviewing', '', 'Could not review'],
  'deploy.movePreview': ['Reviewing move to', '', 'Could not review move to'],
  'deploy.save': ['Deploying', 'Deployed', 'Could not deploy'],
  'deploy.sync': ['Redeploying', 'Redeployed', 'Could not redeploy'],
  'deploy.rollback': ['Rolling back', 'Rolled back', 'Could not roll back'],
  'deploy.move': ['Moving container to', 'Container moved to', 'Could not move container to'],
  'deploy.remove': ['Removing', 'Removed', 'Could not remove'],
}

function elapsed(task: Task, now: number) {
  const seconds = Math.max(0, Math.floor(((task.end ?? now) - task.start) / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes ? minutes + 'm ' + String(seconds % 60).padStart(2, '0') + 's' : seconds + 's'
}

export function DeploymentProgress({ scope }: { scope: string }) {
  const tasks = useTasks(scope).filter((t) => t.deployment)
  const running = tasks.filter((t) => !t.end && !t.deployment?.dismissed)
  const latest = tasks
    .filter((t) => t.end && (!t.deployment?.preview || t.status === 'Failed'))
    .reduce<Task | undefined>(
      (last, t) => (!last || (t.end ?? t.start) > (last.end ?? last.start) ? t : last),
      undefined,
    )
  const task = running.find((t) => !t.deployment?.preview) || running[0] || latest
  const active = !!task && !task.end && !task.deployment?.dismissed
  const now = useTaskClock(active)
  const [delayed, show] = useState('')
  const preview = active && task?.deployment?.preview ? task.id : ''
  useEffect(() => {
    if (!preview) return
    const timeout = setTimeout(() => show(preview), 600)
    return () => clearTimeout(timeout)
  }, [preview])

  if (
    !task?.deployment ||
    task.deployment.dismissed ||
    (task.deployment.preview && active && delayed !== task.id)
  )
    return null
  const { stack } = task.deployment
  const failed = task.status === 'Failed'
  const state = active ? 'running' : failed ? 'failed' : 'completed'
  const Icon = active ? LoaderCircle : failed ? CircleAlert : CheckCircle2
  const label = labels[task.op]?.[active ? 0 : failed ? 2 : 1] || task.status
  const stackLink =
    stack && task.op !== 'deploy.remove' && !failed && resourceHash({ op: 'stack', name: stack })
  const href = active ? '#/operations/tasks' : stackLink || '#/stacks'
  const link = active
    ? running.length > 1
      ? running.length + ' active tasks'
      : 'Tasks'
    : stackLink
      ? 'Open stack'
      : 'View stacks'

  return (
    <section className="deployment-progress" data-state={state} aria-label="Deployment progress">
      <div className="deployment-summary">
        <Icon className={active ? 'spin' : ''} aria-hidden="true" />
        <div className="deployment-message" role="status" aria-atomic="true">
          <strong>
            {label}
            {stack && (
              <>
                {' '}
                <bdi>{stack}</bdi>
              </>
            )}
          </strong>
          {active && <span>{task.status}</span>}
          {failed && (
            <span>
              {task.deployment.preview
                ? 'Check the settings and try again.'
                : 'Check the stack and audit log before retrying.'}
            </span>
          )}
        </div>
        <span className="deployment-elapsed" role="timer" aria-label="Elapsed time">
          {elapsed(task, now)}
        </span>
        <a
          href={href}
          aria-label={
            active ? 'View deployment tasks' : stackLink ? 'Open deployed stack ' + stack : 'View stacks'
          }
        >
          {link}
          <ArrowUpRight aria-hidden="true" />
        </a>
        <IconButton
          label={active ? 'Hide deployment progress' : 'Dismiss deployment result'}
          onClick={() => dismissDeployment(task.id)}
        >
          <X />
        </IconButton>
      </div>
    </section>
  )
}
