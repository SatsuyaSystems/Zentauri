import { makeTopic, type Meta } from './docs-model.ts'

// This list is the publishing boundary. Never ship all repository files or a directory of generated reports.
export const sources = [
  'local-v1',
  'docker-v1',
  'stack-v1',
  'access-v1',
  'backup-v1',
  'registry-permissions',
  'workloads',
  'external',
  'stacks',
  'git',
  'changes',
  'images',
  'updates',
  'storage',
  'local-tools',
  'monitoring',
  'groups',
  'governance',
  'policy',
  'audit',
  'directory',
  'sso',
  'https',
  'providers',
  'gateway-tests',
  'backup',
  'config-backup',
  'swarm',
  'kubernetes',
  'omni',
  'podman',
  'operations',
]
export const groups = [
  'Getting started',
  'Containers',
  'Compose & Git',
  'Images & storage',
  'People & access',
  'Operations',
  'Other platforms',
  'Reference',
]
const catalog: [number, string, string, string, string?][] = [
  [
    0,
    'quickstart',
    'First steps',
    'Explore the demo, connect an engine and check a workload without changing it.',
    'getting started beginner setup dashboard demo',
  ],
  [
    0,
    'local-v1',
    'Daily Docker operations',
    'Find an incident, trace ports and storage, interpret image checks and review automatic updates.',
    'Docker Doctor Port Manager Dependency Map tasks label filters project files notifications history command preview',
  ],
  [
    1,
    'docker-v1',
    'Advanced Docker tools',
    'Choose GPUs, tune resources, build from a folder, compare image layers and scan locally.',
    'Trivy security scanner NVIDIA CUDA Image Explorer PCI dual-stack tmpfs',
  ],
  [
    2,
    'stack-v1',
    'Stack ownership and automation',
    'Choose a source, verify an external project, manage credentials and track readiness.',
    'App Store updates templates webhook relative paths Git force redeploy',
  ],
  [
    4,
    'access-v1',
    'Resource access and sign-in',
    'Grant ownership, restrict resources, configure terminal access and connect OpenID.',
    'OAuth OIDC sessions password team role security grants',
  ],
  [
    5,
    'backup-v1',
    'Backup Center',
    'Protect settings, test a password-protected download and recover the installation.',
    'local vault encryption key recovery retention schedule',
  ],
  [
    0,
    'installation',
    'Install Zentauri',
    'Start the 1.3.0 Compose service or the native Linux executable and create a local administrator.',
    'install localhost port setup token login',
  ],
  [
    0,
    'dashboard',
    'Dashboard, Host & Activity',
    'Read health, usage, engine information and recent changes on the selected Docker host.',
    'CPU memory metrics disk events',
  ],
  [
    0,
    'external',
    'Track existing workloads',
    'Choose between tracking, importing and deploying a project you already run.',
    'external adoption enrollment add to zentauri replacement',
  ],
  [
    0,
    'troubleshooting',
    'Troubleshooting',
    'Find the next check when access, deployment or workload diagnostics fail.',
    'error unavailable failed unhealthy missing permission denied',
  ],
  [
    1,
    'containers',
    'Create a container',
    'Publish a loopback port, test a web server and understand lifecycle actions.',
    'docker run nginx start stop pause resume restart remove ports move container transfer to stack',
  ],
  [
    1,
    'workloads',
    'Edit, duplicate & roll back',
    'Change a standalone container, create an image, recover an older version or trigger an update.',
    'rename webhook commit recreate recovery points export compose',
  ],
  [
    1,
    'logs',
    'Logs',
    'Search output by time or stream and correlate several containers.',
    'stdout stderr follow live logs tail download clear view show history',
  ],
  [
    1,
    'stats',
    'Stats & processes',
    'Read Docker CPU, memory, I/O rates and the live process table.',
    'statistics processes metrics top',
  ],
  [
    1,
    'inspect',
    'Inspect & configuration',
    'Read runtime settings and handle sensitive values safely.',
    'json redacted tree reveal configuration',
  ],
  [
    1,
    'console',
    'Console',
    'Run a shell or executable in a separate process as a specific user.',
    'terminal docker exec websocket bash shell sh command',
  ],
  [
    1,
    'attach',
    'Attach',
    'Observe the main process live and decide whether to send input to PID 1.',
    'docker attach stdin tty detach interactive',
  ],
  [
    1,
    'gpu',
    'GPU & devices',
    'Choose an NVIDIA runtime request or direct GPU 0 mappings for a container or service.',
    'nvidia direct cuda gpu 0 nvidia-smi',
  ],
  [
    2,
    'compose',
    'Deploy a first stack',
    'Follow a small Compose example from YAML through deployment review and readiness.',
    'compose yaml nginx deploy stack services',
  ],
  [
    2,
    'stacks',
    'Files, revisions & rollback',
    'Merge overrides, supply .env values, inspect drift and protect service data.',
    'compose multiple files review orphans remove roll back deployment progress background tasks',
  ],
  [
    2,
    'templates',
    'App Store templates',
    'Install an app in one click, customize a template or reuse a saved draft.',
    'template library nginx redis ollama mongodb postgres postgresql quick install one click',
  ],
  [
    2,
    'game-servers',
    'Game servers',
    'Configure seven game server presets, manage files and restore world backups.',
    'gameserver Minecraft Java Bedrock Factorio Terraria Valheim Satisfactory Palworld game data files restore scheduled backups host folder host path bind mount itzg EULA Paper Vanilla Forge Fabric NetherNet UDP 25565 19132 34197 multiplayer',
  ],
  [
    2,
    'git',
    'Git sources & webhooks',
    'Check HTTPS access, choose a branch or tag, compare commits and manage automated updates.',
    'gitops git private repository poll webhook',
  ],
  [
    2,
    'changes',
    'Change approvals',
    'Require a time-limited, exact-commit approval before a Git deployment.',
    'ticket approval git only window',
  ],
  [
    3,
    'images',
    'Images & tag checks',
    'Run a local image, pull a new version and understand manifest differences.',
    'image id pull digest buildx',
  ],
  [
    3,
    'local-tools',
    'Build, transfer & cleanup',
    'Build from a Dockerfile, move Docker save archives and review storage reclamation.',
    'dockerfile build tar export import prune scheduled cleanup cache',
  ],
  [
    3,
    'registry',
    'Registries',
    'Pull public images, connect a private registry, test access and review remote writes.',
    'registry push rename remove tag Docker Hub GitHub GHCR Quay Kubernetes public login credentials',
  ],
  [
    3,
    'registry-permissions',
    'Registry permissions',
    'Restrict pulls and container creation to selected people and teams on each host.',
    'registry access allowlist teams',
  ],
  [
    3,
    'updates',
    'Update Center',
    'Compare the container image, local tag and remote digest before an update.',
    'update center image monitor scan changes digest status',
  ],
  [
    3,
    'networks',
    'Networks & ports',
    'Create networks, read IP ranges and change live connections.',
    'network bridge alias subnet static ip ipv6 macvlan',
  ],
  [
    3,
    'storage',
    'Volumes & files',
    'Browse files, create archives and restore into new volumes. Connect NFS and SMB storage.',
    'external storage volume backup restore files cifS network volume',
  ],
  [
    4,
    'accounts',
    'Users, teams & roles',
    'Set up local accounts and trace permissions for individual containers.',
    'accounts helpdesk RBAC password administrator effective access',
  ],
  [
    4,
    'groups',
    'Environment groups',
    'Grant access to several Docker contexts through teams and tagged groups.',
    'teams permissions environment groups',
  ],
  [
    4,
    'directory',
    'LDAP & Active Directory',
    'Configure trusted LDAPS sign-in and synchronize mapped groups.',
    'authentication directory LDAP active directory',
  ],
  [
    4,
    'https',
    'HTTPS gateway',
    'Install the TLS overlay and choose whether to enable the OIDC proxy.',
    'nginx reverse proxy TLS HTTPS oauth2',
  ],
  [
    4,
    'providers',
    'OIDC providers',
    'Configure Keycloak, Microsoft Entra ID or Okta with the supplied profiles.',
    'OIDC SSO groups identity provider',
  ],
  [
    4,
    'sso',
    'Trusted proxy SSO',
    'Map authenticated proxy users to existing local teams.',
    'sign in sso mapping identity',
  ],
  [
    5,
    'recovery',
    'Choose a recovery path',
    'Identify which backup covers your incident and test it before a cutover.',
    'restore backup verify safety recovery',
  ],
  [
    5,
    'backup',
    'Offline backup & restore',
    'Protect local Zentauri state and rehearse a maintenance-mode recovery.',
    'offline backup restore recovery maintenance',
  ],
  [
    5,
    'config-backup',
    'S3 configuration backups',
    'Schedule configuration uploads and recover records from trusted object storage.',
    'S3 scheduled online backup',
  ],
  [
    5,
    'monitoring',
    'Environments & metrics',
    'Connect additional hosts, schedule background collection and expose Prometheus metrics.',
    'environment context monitoring health prometheus',
  ],
  [
    5,
    'alerts',
    'Alerts & notifications',
    'Test a delivery channel and understand what triggers an alert.',
    'discord telegram smtp email notification',
  ],
  [
    5,
    'audit',
    'Audit log & syslog',
    'Find and export recorded actions, clear old entries or forward events to a local socket.',
    'audit CSV history syslog clear logs retention',
  ],
  [
    5,
    'policy',
    'Deployment policies',
    'Restrict registries and Compose settings or require CPU and memory limits.',
    'admission controls git-only policy',
  ],
  [
    5,
    'governance',
    'Governance & drift',
    'Compare runtime state to a policy and review optional repairs.',
    'governance automatic reconcile drift repair',
  ],
  [
    5,
    'operations',
    'Maintenance & upgrades',
    'Migrate a named volume, verify access and plan maintenance on the management host.',
    'operations maintenance upgrade migration local database SQLite retention data directory',
  ],
  [
    6,
    'swarm',
    'Docker Swarm',
    'Inspect an active manager and control supported services and tasks.',
    'swarm nodes services secrets configs',
  ],
  [
    6,
    'kubernetes',
    'Kubernetes & Helm',
    'Connect approved clusters, inspect namespaces and manage reviewed releases.',
    'kubernetes kubeconfig helm deployments pods',
  ],
  [
    6,
    'omni',
    'Talos & Omni',
    'Review the prerequisites and limits for provisioning a new Talos cluster.',
    'sidero omni talos kubernetes',
  ],
  [
    6,
    'podman',
    'Podman',
    'Register a local compatibility socket and test supported operations.',
    'podman docker socket',
  ],
  [
    7,
    'api',
    'API & personal tokens',
    'Issue a credential and use read-only examples to query an authorized environment.',
    'api access token bearer curl snapshot authentication',
  ],
  [
    7,
    'configuration',
    'Server configuration',
    'Find environment variables and the service files behind each setting.',
    'environment variables config port security',
  ],
  [
    7,
    'release',
    'Version 1.3.0',
    'Review local workflows, important limits and how to build the bundled release.',
    'release version scope build',
  ],
  [
    7,
    'gateway-tests',
    'Gateway tests',
    'Check the HTTPS and OIDC profiles using disposable local fixtures.',
    'testing verification',
  ],
]
export const metadata: Meta[] = catalog.map(([index, id, title, description, keywords]) => ({
  id,
  group: groups[index],
  title,
  description,
  keywords: keywords || '',
}))

function between(text: string, start: string, end: string) {
  const from = text.indexOf(start),
    to = text.indexOf(end, from + start.length)
  return from < 0 ? '' : text.slice(from + start.length, to < 0 ? undefined : to).trim()
}

export function compileGuides(manual: string, readme: string, files: Record<string, string>) {
  const custom = Object.fromEntries(
    manual
      .trim()
      .split(/^# /m)
      .filter(Boolean)
      .map((part) => {
        const i = part.indexOf('\n')
        return [part.slice(0, i).trim(), part.slice(i).trim()]
      }),
  )
  const local = files['local-tools']
  const images = between(local, '## Images, cleanup and registries', '- **Registries')
  const details: Record<string, string> = {
    registry: between(local, '### Remote tag changes', 'Run `python3 -B scripts/test_registry_tags.py'),
    'local-tools':
      images + '\n\n## Cleanup rules\n\n' + between(local, '### Cleanup rules', '### Verification'),
    gpu: between(files.workloads, '### NVIDIA direct (GPU 0)', '## Update and roll back'),
    networks: between(local, '## Networks and volumes', 'Use the [file browser'),
    configuration: between(readme, '## Configuration', '## Build and test'),
    release: between(readme, '## Build and test', 'The default automated suite'),
    groups: files.groups.replace(
      '**Viewer**, **Operator**, then **Admin**',
      '**Viewer**, **Helpdesk**, **Operator**, then **Admin**',
    ),
    operations: files.operations.split('## Release verification')[0],
    workloads: files.workloads.replace(
      /### NVIDIA direct \(GPU 0\)[\s\S]*?(?=## Update and roll back)/,
      'See [GPU and device setup](#/docs/gpu) for driver and Compose requirements.\n\n',
    ),
  }
  return metadata.map((meta) => {
    const project = details[meta.id] ?? files[meta.id] ?? ''
    const content = [custom[meta.id], project].filter(Boolean).join('\n\n')
    if (!content) throw new Error('Empty documentation topic ' + meta.id)
    return makeTopic(meta, content)
  })
}
