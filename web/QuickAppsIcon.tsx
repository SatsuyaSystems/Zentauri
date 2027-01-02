import {
  siMariadb,
  siWordpress,
  siGitea,
  siActualbudget,
  siMealie,
  siAudiobookshelf,
  siInfluxdb,
  siAdminer,
  siPhpmyadmin,
  siExcalidraw,
  siFreshrss,
  siCalibreweb,
  siSyncthing,
  siSonarr,
  siRadarr,
  siTransmission,
  siSwagger,
  siOllama,
  siUptimekuma,
  siHomeassistant,
  siJellyfin,
  siNextcloud,
  siImmich,
  siVaultwarden,
} from 'simple-icons'
import { AppIcon } from './ui'
import {
  Bookmark,
  NotebookPen,
  FolderOpen,
  Music,
  Library,
  MessagesSquare,
  Database,
  Radio,
  MemoryStick,
  Boxes,
  Cable,
  Mail,
  FileText,
  Wrench,
  Workflow,
  Network,
  Shapes,
  Gauge,
  Globe,
  Fingerprint,
  LayoutDashboard,
  BookOpen,
  AudioLines,
  Search,
  Captions,
  ChartNoAxesCombined,
  Download,
  Send,
  KeyRound,
} from 'lucide-react'
const fallback: Record<string, typeof KeyRound> = {
  Linkding: Bookmark,
  Memos: NotebookPen,
  'File Browser': FolderOpen,
  Navidrome: Music,
  Komga: Library,
  'Open WebUI': MessagesSquare,
  Qdrant: Database,
  NATS: Radio,
  Memcached: MemoryStick,
  'Distribution Registry': Boxes,
  WireMock: Cable,
  Mailpit: Mail,
  Gotenberg: FileText,
  'IT Tools': Wrench,
  'Draw.io': Workflow,
  PlantUML: Network,
  Kroki: Shapes,
  OpenSpeedTest: Gauge,
  HTTPBin: Globe,
  Whoami: Fingerprint,
  Heimdall: LayoutDashboard,
  Kavita: BookOpen,
  Lidarr: AudioLines,
  Prowlarr: Search,
  Bazarr: Captions,
  Tautulli: ChartNoAxesCombined,
  SABnzbd: Download,
  PairDrop: Send,
  Valkey: KeyRound,
}

const extraIcons: Record<string, [typeof siMariadb, string]> = {
  WordPress: [siWordpress, '#' + siWordpress.hex],
  Gitea: [siGitea, '#' + siGitea.hex],
  'Actual Budget': [siActualbudget, '#' + siActualbudget.hex],
  Mealie: [siMealie, '#' + siMealie.hex],
  Audiobookshelf: [siAudiobookshelf, '#' + siAudiobookshelf.hex],
  InfluxDB: [siInfluxdb, '#' + siInfluxdb.hex],
  Adminer: [siAdminer, '#' + siAdminer.hex],
  phpMyAdmin: [siPhpmyadmin, '#' + siPhpmyadmin.hex],
  Excalidraw: [siExcalidraw, '#' + siExcalidraw.hex],
  FreshRSS: [siFreshrss, '#' + siFreshrss.hex],
  'Calibre Web': [siCalibreweb, '#' + siCalibreweb.hex],
  Syncthing: [siSyncthing, '#' + siSyncthing.hex],
  Sonarr: [siSonarr, '#' + siSonarr.hex],
  Radarr: [siRadarr, '#' + siRadarr.hex],
  Transmission: [siTransmission, '#' + siTransmission.hex],
  'Swagger UI': [siSwagger, '#' + siSwagger.hex],
  Jellyfin: [siJellyfin, '#aa8eff'],
  Immich: [siImmich, '#f18189'],
  Nextcloud: [siNextcloud, '#45bdf9'],
  Vaultwarden: [siVaultwarden, '#b9becf'],
  'Home Assistant': [siHomeassistant, '#46c7fe'],
  MariaDB: [siMariadb, '#6dc8dc'],
  Ollama: [siOllama, '#dfdce7'],
  'Uptime Kuma': [siUptimekuma, '#5cdbb4'],
}

export function StoreIcon({ name, image }: { name: string; image: string }) {
  const logo = extraIcons[name]
  const Icon = fallback[name]
  return logo ? (
    <span className="app-icon">
      <svg viewBox="0 0 24 24" fill={logo[1]} aria-hidden="true">
        <path d={logo[0].path} />
      </svg>
    </span>
  ) : Icon ? (
    <span className="app-icon">
      <Icon />
    </span>
  ) : (
    <AppIcon image={image} />
  )
}
