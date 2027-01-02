// Interface strings only. Keep Docker literals, paths and typed confirmations intact.
export const deFour: Record<string, string> = {
  'Sidebar layout': 'Seitenleiste anpassen',
  'Filter log lines': 'Protokollzeilen filtern',
  'Bulk edit': 'Mehrere Container bearbeiten',
  'Live settings only. Leave a field blank to keep its current value. Changes run in order and stop on the first failure. Earlier changes stay applied.':
    'Hier lassen sich nur Einstellungen für den laufenden Betrieb ändern. Leere Felder behalten ihren bisherigen Wert. Die Änderungen werden nacheinander angewendet. Beim ersten Fehler stoppt der Vorgang. Bereits angewendete Änderungen bleiben erhalten.',
  'Type UPDATE to apply': 'Zur Bestätigung UPDATE eingeben',
  'Container selection changed. Select the containers again.':
    'Die Auswahl hat sich geändert. Wähle die Container erneut aus.',
  Notes: 'Notizen',
  'Local notes only. Avoid credentials.': 'Nur lokale Notizen. Hier keine Zugangsdaten speichern.',
  'Docked logs': 'Angedockte Protokolle',
  'Log container': 'Container für Protokolle',
  'Close logs': 'Protokolle schließen',
  'Inspect container': 'Container untersuchen',
  'Review connectivity, recent crashes, resource trends, privileges and dependency health.':
    'Prüfe Netzwerkverbindungen, letzte Abstürze, Ressourcenverlauf, Berechtigungen und den Zustand der abhängigen Dienste.',
  'Recent events and resource history': 'Letzte Ereignisse und Ressourcenverlauf',
  'Check ports': 'Ports prüfen',
  'Anonymous support report': 'Anonymer Supportbericht',
  'Contains state, counts and resource samples. Excludes names, timestamps, addresses, configuration and raw logs.':
    'Enthält Status, Anzahl und Messwerte zur Ressourcennutzung. Namen, Zeitstempel, Adressen, Konfiguration und Rohprotokolle werden ausgelassen.',
  'All-interface bindings': 'Portbindungen an allen Schnittstellen',
  'These ports may be reachable outside your PC. Firewall rules and external reachability are not tested.':
    'Diese Ports könnten von anderen Geräten aus erreichbar sein. Firewallregeln und externe Erreichbarkeit werden nicht geprüft.',
  'No wildcard bindings detected.': 'Keine Portbindungen an alle Schnittstellen gefunden.',
  'Storage map': 'Speicherübersicht',
  'Versions & trash': 'Versionen & Papierkorb',
  Up: 'Eine Ebene höher',
  'Managed folders under /srv/zentauri and the optional library mount. Unused means no direct Docker bind was found. Verify host usage before removing files.':
    'Verwaltete Ordner unter /srv/zentauri und die optional eingebundene Bibliothek. „Ungenutzt“ bedeutet, dass Docker den Ordner nicht direkt eingebunden hat. Prüfe vor dem Löschen, ob er auf dem Host verwendet wird.',
  '· Rapid growth since the last scan in this browser':
    '· Starkes Wachstum seit der letzten Prüfung in diesem Browser',
  ' · Unused?': ' · Ungenutzt?',
  'No managed data folders found.': 'Keine verwalteten Datenordner gefunden.',
  'Versions and deleted files are kept for 30 days. Restoring a version saves a copy of the current file first.':
    'Versionen und gelöschte Dateien bleiben 30 Tage erhalten. Vor dem Wiederherstellen einer Version wird eine Kopie der aktuellen Datei gespeichert.',
  'Confirm restore': 'Wiederherstellung bestätigen',
  'New file': 'Neue Datei',
  'UTF-8 text · up to 384 KiB. Stop writers before editing. A private copy is saved before every change.':
    'UTF-8-Text · bis 384 KiB. Stoppe vor dem Bearbeiten alle schreibenden Prozesse. Vor jeder Änderung wird eine private Kopie gespeichert.',
  'Save version': 'Version speichern',
  'Confirm removal': 'Entfernen bestätigen',
  'Move to trash': 'In den Papierkorb verschieben',
  'Storage location': 'Speicherort',
  'Choose a saved folder': 'Gespeicherten Ordner auswählen',
  'Storage locations': 'Speicherorte',
  'Save an existing SSD, HDD or mounted NAS path for custom deployments in this browser. Check the drive is mounted before deployment.':
    'Speichere in diesem Browser einen vorhandenen Pfad auf SSD, HDD oder einem eingebundenen NAS für eigene Bereitstellungen. Prüfe vorher, ob das Laufwerk eingebunden ist.',
  'Save location': 'Speicherort speichern',
  copied: 'kopiert',
  'Cancel maintenance': 'Wartung abbrechen',
  'Pull the candidate tag first. The test uses a disposable, offline clone without host mounts, published ports or access to Docker.':
    'Lade zuerst das gewünschte Image mit dem entsprechenden Tag herunter. Der Test läuft in einer temporären Offline-Kopie ohne Host-Verzeichnisse, veröffentlichte Ports oder Docker-Zugriff.',
  'Standalone container': 'Eigenständiger Container',
  'Choose a running container': 'Laufenden Container auswählen',
  'Application check': 'Anwendungsprüfung',
  'Process and Docker health': 'Prozess und Docker-Zustand',
  'TCP connection': 'TCP-Verbindung',
  'Read-only HTTP path': 'HTTP-Pfad für Lesezugriffe',
  'I trust the local image with the container environment and temporary copies of supported data folders.':
    'Ich vertraue dem lokalen Image die Umgebungsvariablen des Containers und temporäre Kopien der unterstützten Datenordner an.',
  'Apply the tested image to': 'Getestetes Image anwenden auf',
  'Zentauri backs up named volumes, then replaces the live container. Back up bind mounts separately. A failed application check rolls the container back. Changes to live data remain.':
    'Zentauri sichert benannte Volumes und ersetzt dann den laufenden Container. Sichere Bind-Mounts separat. Schlägt die Anwendungsprüfung fehl, stellt Zentauri den vorherigen Container wieder her. Änderungen an den Daten bleiben erhalten.',
  'Maintenance window': 'Wartungsfenster',
  'Start now': 'Jetzt starten',
  'Schedule within seven days': 'Innerhalb von sieben Tagen planen',
  'Start · local time': 'Start · Ortszeit',
  'Window in minutes': 'Dauer in Minuten',
  'to approve': 'zur Bestätigung eingeben',
  'Schedule update': 'Update planen',
  Compare: 'Vergleichen',
  cpus: 'CPU-Kerne',
  memory: 'Arbeitsspeicher',
  user: 'Benutzer',
  workdir: 'Arbeitsverzeichnis',
  ports: 'Ports',
  mounts: 'Einhängepunkte',
  hostname: 'Hostname',
  readOnly: 'Schreibgeschützt',
  privileged: 'Privilegiert',
  error: 'Fehler',
  'Security review': 'Sicherheitsprüfung',
  Connectivity: 'Verbindung',
  'Last exit': 'Letzter Exit-Code',
  Low: 'Niedrig',
  High: 'Hoch',
  'High risk': 'Hohes Risiko',
  'No active Docker port': 'Kein aktiver Docker-Port',
  'Host network': 'Host-Netzwerk',
  'Host networking': 'Host-Netzwerk',
  "Review the application's listener and the host firewall.":
    'Prüfe, an welchen Adressen und Ports die Anwendung lauscht, sowie die Firewall des Hosts.',
  'Shared host namespace': 'Gemeinsamer Namensraum mit dem Host',
  'Use an isolated namespace where possible.': 'Verwende möglichst einen isolierten Namensraum.',
  'Additional capabilities': 'Zusätzliche Berechtigungen',
  'Review each capability and drop unneeded privileges.':
    'Prüfe jede Berechtigung und entferne nicht benötigte Privilegien.',
  'Docker control socket': 'Docker-Steuersocket',
  'Limit access to trusted management components.':
    'Beschränke den Zugriff auf vertrauenswürdige Verwaltungskomponenten.',
  'Writable host system mount': 'Beschreibbares Systemverzeichnis des Hosts',
  'Remove or narrow this bind mount.': 'Entferne diesen Bind-Mount oder beschränke seinen Umfang.',
  'Writable root filesystem': 'Beschreibbares Root-Dateisystem',
  'Consider a read-only root with dedicated writable paths.':
    'Prüfe, ob ein schreibgeschütztes Root-Dateisystem mit einzelnen beschreibbaren Pfaden ausreicht.',
  'Default or root user': 'Standardbenutzer oder root',
  'Check the actual process user. Some images drop privileges after startup.':
    'Prüfe, unter welchem Benutzer der Prozess tatsächlich läuft. Manche Images geben nach dem Start Privilegien ab.',
  'Conflicting lifecycle settings': 'Widersprüchliche Einstellungen für den Containerbetrieb',
  'Review removal and restart behavior.': 'Prüfe das Verhalten bei Neustart und Entfernen.',
  'Networking disabled': 'Netzwerk deaktiviert',
  'Only the container loopback is available.': 'Nur die Loopback-Schnittstelle des Containers ist verfügbar.',
  'Missing publication': 'Fehlende Portfreigabe',
  'Review the saved port mapping against the current Docker binding.':
    'Vergleiche die gespeicherte Portzuordnung mit der aktuellen Docker-Portbindung.',
  'Declared dependency missing': 'Angegebene Abhängigkeit fehlt',
  'Check Compose service names and the active project.':
    'Prüfe die Namen der Compose-Dienste und das aktive Projekt.',
  'Sustained memory growth': 'Anhaltend steigender Speicherverbrauch',
  'Compare cache and traffic growth with memory. Check for a leak if growth continues.':
    'Vergleiche den Speicherverbrauch mit Cache-Größe und Datenverkehr. Prüfe bei weiterem Anstieg, ob ein Speicherleck vorliegt.',
  'Sustained CPU usage': 'Anhaltend hohe CPU-Auslastung',
  'Review recent workload changes and allocated cores.':
    'Prüfe die letzten Änderungen an der Arbeitslast und die zugewiesenen CPU-Kerne.',
  'Close to memory limit': 'Speicherlimit fast erreicht',
  'Inspect peak use and recent out-of-memory events.':
    'Prüfe die Spitzenlast und die letzten Ereignisse wegen Speichermangels.',
  'Check the last exit and logs before starting this container.':
    'Prüfe vor dem Starten den letzten Exit-Code und die Protokolle des Containers.',
  'Managed bind source unavailable': 'Quelle des verwalteten Bind-Mounts nicht verfügbar',
  'Verify the host path and mount permissions before recreating.':
    'Prüfe vor dem Neuerstellen den Host-Pfad und die Zugriffsrechte.',
  'Dependency unavailable': 'Abhängigkeit nicht verfügbar',
  'Check the linked service before restarting this application.':
    'Prüfe den verknüpften Dienst, bevor du diese Anwendung neu startest.',
  'No published port': 'Kein veröffentlichter Port',
  'Other containers can use a shared network. Publish a port or configure a proxy for browser access.':
    'Andere Container können ein gemeinsames Netzwerk nutzen. Veröffentliche einen Port oder richte einen Proxy für den Browserzugriff ein.',
  'All host interfaces': 'Alle Host-Schnittstellen',
  'Broad port binding': 'Port an allen Schnittstellen',
  'Check trusted interfaces, firewall rules and router forwarding. Internet reachability is unknown.':
    'Prüfe vertrauenswürdige Schnittstellen, Firewallregeln und Portweiterleitungen am Router. Die Erreichbarkeit aus dem Internet ist unbekannt.',
  'Selected interface': 'Ausgewählte Schnittstelle',
  'Loopback only': 'Nur Loopback',
  'A phone cannot reach this mapped port directly. Use a protected LAN proxy for a web application.':
    'Ein Smartphone kann diesen Port nicht direkt erreichen. Nutze für Webanwendungen einen geschützten LAN-Proxy.',
  'Backup type': 'Sicherungstyp',
  'Configuration protection': 'Konfiguration schützen',
  'Installation key loaded': 'Installationsschlüssel geladen',
  'No installation key': 'Kein Installationsschlüssel',
  'Refresh backup status': 'Sicherungsstatus aktualisieren',
  'Snapshots cover this Zentauri installation across environments. Docker volume data, bind mounts and external credentials need separate backups.':
    'Sicherungen enthalten die Konfiguration dieser Zentauri-Installation für alle Umgebungen. Sichere Docker-Volumes, Bind-Mounts und externe Zugangsdaten separat.',
  'Latest local snapshot': 'Letzte lokale Sicherung',
  'Local retention': 'Lokale Aufbewahrung',
  'Next local snapshot': 'Nächste lokale Sicherung',
  'Manual only': 'Nur manuell',
  'The latest scheduled local backup failed. Check free space, key configuration and the audit log.':
    'Die letzte geplante lokale Sicherung ist fehlgeschlagen. Prüfe den freien Speicherplatz, die Schlüsselkonfiguration und das Audit-Protokoll.',
  'Read-only mode. Backup changes and decryption are paused.':
    'Schreibgeschützter Modus. Änderungen an Sicherungen und die Entschlüsselung sind ausgesetzt.',
  'Backup location': 'Sicherungsort',
  'Local schedule': 'Lokaler Zeitplan',
  'Set ZENTAURI_KEY_FILE to retain encrypted snapshots on the server. You can still':
    'Setze ZENTAURI_KEY_FILE, um verschlüsselte Sicherungen auf dem Server aufzubewahren. Du kannst weiterhin',
  'download a protected backup': 'eine geschützte Sicherung herunterladen',
  'Older snapshots beyond the retention count are removed after the next successful local capture, including manual captures.':
    'Wenn es mehr als die festgelegte Anzahl von Sicherungen gibt, entfernt Zentauri die ältesten nach der nächsten erfolgreichen lokalen Sicherung. Das gilt auch für manuelle Sicherungen.',
  'Interval in hours · 0 to pause': 'Intervall in Stunden · 0 zum Pausieren',
  'Snapshots to keep': 'Anzahl aufzubewahrender Sicherungen',
  'Search local snapshots': 'Lokale Sicherungen durchsuchen',
  'Find date or file': 'Datum oder Datei suchen',
  Captured: 'Erstellt',
  'Encrypted file': 'Verschlüsselte Datei',
  'No matching snapshots.': 'Keine passenden Sicherungen.',
  'No local snapshots yet. Save a snapshot or enable a schedule above.':
    'Noch keine lokalen Sicherungen. Speichere eine Sicherung oder aktiviere oben einen Zeitplan.',
  'Local copies share the server’s failure domain. Keep a separate copy off the host.':
    'Bei einem Serverausfall können auch lokale Kopien verloren gehen. Bewahre eine separate Kopie auf einem anderen Gerät auf.',
  'Use a trusted HTTPS connection. Passphrases are sent to this server for encryption or decryption. Keep the original installation key for any encrypted records inside the archive.':
    'Verwende eine vertrauenswürdige HTTPS-Verbindung. Passphrasen werden zum Ver- oder Entschlüsseln an diesen Server gesendet. Bewahre den ursprünglichen Installationsschlüssel für verschlüsselte Datensätze im Archiv auf.',
  'Download protected backup': 'Geschützte Sicherung herunterladen',
  'Configuration source': 'Konfigurationsquelle',
  'Capture current configuration': 'Aktuelle Konfiguration sichern',
  'Snapshot unavailable': 'Sicherung nicht verfügbar',
  'Backup passphrase': 'Passphrase für Sicherung',
  'Confirm passphrase': 'Passphrase bestätigen',
  'Use 12 to 256 UTF-8 bytes. Lost passphrases cannot be recovered.':
    'Verwende 12 bis 256 UTF-8-Bytes. Verlorene Passphrasen lassen sich nicht wiederherstellen.',
  'Download .ztb': '.ztb herunterladen',
  'Test or unlock a backup': 'Sicherung testen oder entsperren',
  'Choose a trusted .ztb under 40 MiB. This checks decryption without restoring files or changing the running installation.':
    'Wähle eine vertrauenswürdige .ztb-Datei unter 40 MiB. Zentauri prüft die Entschlüsselung, ohne Dateien wiederherzustellen oder die laufende Installation zu verändern.',
  'Protected file': 'Geschützte Datei',
  'Download decrypted .tar.gz after verification': 'Entschlüsselte .tar.gz nach der Prüfung herunterladen',
  'The decrypted archive can contain credentials. Test mode receives it in browser memory and skips saving it to disk.':
    'Das entschlüsselte Archiv kann Zugangsdaten enthalten. Im Testmodus bleibt es im Arbeitsspeicher des Browsers und wird nicht auf dem Datenträger gespeichert.',
  'Verify and unlock': 'Prüfen und entsperren',
  'Use a private S3 bucket with server-side encryption, limited write permissions and separate recovery credentials.':
    'Nutze einen privaten S3-Bucket mit serverseitiger Verschlüsselung, eingeschränkten Schreibrechten und separaten Zugangsdaten für die Wiederherstellung.',
  'Recovery checklist': 'Checkliste für die Wiederherstellung',
  'Unlock a trusted portable backup or obtain a verified S3 configuration archive.':
    'Entsperre eine vertrauenswürdige portable Sicherung oder besorge ein geprüftes S3-Konfigurationsarchiv.',
  'Restore into an unused private directory. Supply the original installation key and any separate identity, registry and Git credentials.':
    'Stelle die Daten in einem ungenutzten privaten Verzeichnis wieder her. Gib den ursprünglichen Installationsschlüssel sowie separate Zugangsdaten für Identitätsdienste, Registrys und Git an.',
  'Start the isolated copy in maintenance mode. Review policies, users, schedules and webhooks before reconnecting Docker.':
    'Starte die isolierte Kopie im Wartungsmodus. Prüfe Richtlinien, Benutzer, Zeitpläne und Webhooks, bevor du Docker erneut verbindest.',
  'Restore a volume': 'Volume wiederherstellen',
  'Install Zentauri': 'Zentauri installieren',
  'Install app': 'App installieren',
  'Open Zentauri over trusted HTTPS or on localhost to install it.':
    'Öffne Zentauri zur Installation über eine vertrauenswürdige HTTPS-Verbindung oder auf localhost.',
  'Zentauri opens in its own app window. Keep this controller reachable.':
    'Zentauri öffnet sich in einem eigenen App-Fenster. Halte diesen Controller erreichbar.',
  'Open your Docker dashboard from the desktop or home screen.':
    'Öffne dein Docker-Dashboard vom Desktop oder Startbildschirm aus.',
  'Requires a live connection to this controller.': 'Erfordert eine aktive Verbindung zu diesem Controller.',
  'Installation guide': 'Installationsanleitung',
  'Check the storage, network and configuration that belong to this installation.':
    'Prüfe Speicher, Netzwerk und Konfiguration dieser Installation.',
  'Reviewing removal stops all app services and disconnects their clients. If you cancel, the app stays stopped.':
    'Zu Beginn der Prüfung werden alle Dienste dieser App gestoppt und ihre Clients getrennt. Bei Abbruch bleibt die App gestoppt.',
  'You can check the list before deleting anything.': 'Du kannst die Liste vor dem Löschen prüfen.',
  saved: 'gespeichert',
  revision: 'Version',
  revisions: 'Versionen',
  'Mounted at': 'Eingebunden unter',
  'Docker images, independent backups, recovery points and audit history are kept.':
    'Docker-Images, unabhängige Sicherungen, Wiederherstellungspunkte und das Audit-Protokoll bleiben erhalten.',
  'Permanent removal': 'Endgültige Löschung',
  'This deletes all files in the listed storage, including database contents, along with saved Compose files and generated credentials. This cannot be undone.':
    'Alle Dateien an den aufgeführten Speicherorten einschließlich der Datenbankinhalte sowie gespeicherte Compose-Dateien und generierte Zugangsdaten werden gelöscht. Dies lässt sich nicht rückgängig machen.',
  'CPU and memory utilization of all containers as a percentage of host capacity':
    'CPU- und Speicherauslastung aller Container in Prozent der Host-Kapazität',
  Now: 'Jetzt',
  'Waiting for more samples…': 'Warte auf weitere Messwerte…',
  'Up to 200 recent actions, including up to 100 Docker events from the past 24 hours.':
    'Bis zu 200 aktuelle Aktionen, davon bis zu 100 Docker-Ereignisse aus den letzten 24 Stunden.',
  'This clears all events from Activity and Recent activity for everyone, including filtered events. Audit records and Docker logs are preserved.':
    'Alle Ereignisse werden für alle Benutzer aus „Aktivität“ und „Letzte Aktivitäten“ entfernt. Dies schließt gefilterte Ereignisse ein. Audit-Einträge und Docker-Protokolle bleiben erhalten.',
  inactive: 'inaktiv',
  stopped: 'gestoppt',
  active: 'aktiv',
  'Local Docker': 'Lokales Docker',
  'Start with your Docker host': 'Mit deinem Docker-Host beginnen',
  'Connect an engine, explore what’s running and decide which workloads to manage.':
    'Verbinde eine Docker Engine, sieh dir die laufenden Dienste an und entscheide, welche du verwalten möchtest.',
  'Read the first steps': 'Erste Schritte lesen',
  'Browse by topic': 'Nach Thema suchen',
  guides: 'Anleitungen',
  'On this page': 'Auf dieser Seite',
  'Back to top ↑': 'Nach oben ↑',
  Documentation: 'Dokumentation',
  'Search documentation': 'Dokumentation durchsuchen',
  'Search guides, settings and commands': 'Anleitungen, Einstellungen und Befehle suchen',
  'Clear documentation search': 'Suche in Dokumentation zurücksetzen',
  'Hide topics': 'Themen ausblenden',
  'Browse topics': 'Themen anzeigen',
  'Documentation topics': 'Dokumentationsthemen',
  'All guides': 'Alle Anleitungen',
  result: 'Treffer',
  'Close search': 'Suche schließen',
  'No matching guide. Try': 'Keine passende Anleitung. Versuche es mit',
  logs: 'Protokolle',
  or: 'oder',
  'Guide unavailable': 'Anleitung nicht verfügbar',
  'Search the current documentation or': 'Durchsuche die aktuelle Dokumentation oder',
  'browse all guides': 'alle Anleitungen anzeigen',
  'added ·': 'hinzugefügt ·',
  processed: 'verarbeitet',
  'Local repositories live under /srv/zentauri/recovery-points/archives-v1/repositories. Use an independent destination for disaster recovery.':
    'Lokale Repositorys liegen unter /srv/zentauri/recovery-points/archives-v1/repositories. Verwende zur Notfallwiederherstellung ein unabhängiges Ziel.',
  'Verify the restored files and check the controller database in a disposable, offline container. Workloads and database dumps are not started.':
    'Prüfe die wiederhergestellten Dateien und die Controller-Datenbank in einem temporären Offline-Container. Anwendungen und Datenbankimporte werden dabei nicht gestartet.',
  'to an initialized repository with its own passphrase.':
    'in ein initialisiertes Repository mit eigener Passphrase.',
  'Keep one snapshot per period for each interval. Review the combined result before removing references. Shared chunks remain on disk.':
    'Behalte für jedes Intervall eine Sicherung pro Zeitraum. Prüfe das Gesamtergebnis, bevor du Verweise entfernst. Gemeinsam genutzte Datenblöcke bleiben gespeichert.',
  '· Remove': '· Entfernen',
  'Split view': 'Geteilte Ansicht',
  'Read the setup-token file in the server’s data directory (default .zentauri).':
    'Lies die Datei setup-token im Datenverzeichnis des Servers (standardmäßig .zentauri).',
  'Expires ·': 'Läuft ab ·',
  'Expires (optional, local time)': 'Ablauf (optional, Ortszeit)',
  'Invalid container': 'Ungültiger Container',
  'Container changed': 'Container wurde geändert',
  'Docker recorded an out-of-memory kill': 'Docker meldet einen Abbruch wegen Speichermangels',
  'Compare peak memory with the container limit and host pressure before increasing the limit.':
    'Vergleiche vor einer Erhöhung des Limits den Spitzenverbrauch mit dem Containerlimit und der Speicherauslastung des Hosts.',
  'Repeated restarts': 'Wiederholte Neustarts',
  'Compare restart times with dependency readiness and recent deployments.':
    'Vergleiche die Neustartzeiten mit der Verfügbarkeit abhängiger Dienste und den letzten Bereitstellungen.',
  'Health check is failing': 'Zustandsprüfung schlägt fehl',
  'Test the probe inside the container. Check the internal port and startup grace period.':
    'Teste die Prüfung im Container. Kontrolliere den internen Port und die Startfrist.',
  'Privileged container': 'Privilegierter Container',
  'Review whether the service can use specific devices or capabilities instead.':
    'Prüfe, ob dem Dienst der Zugriff auf einzelne Geräte oder gezielte Berechtigungen ausreichen.',
  'Docker socket mounted': 'Docker-Socket eingebunden',
  'Confirm that this workload needs control of the Docker daemon.':
    'Prüfe, ob diese Anwendung den Docker-Daemon steuern muss.',
  'Storage pressure': 'Speicherplatz wird knapp',
  'Check free space, quotas and inodes on the affected mount.':
    'Prüfe freien Speicherplatz, Kontingente und Inodes am betroffenen Einhängepunkt.',
  'Port conflict': 'Portkonflikt',
  'Compare published ports and host listeners, then choose a free port.':
    'Vergleiche die veröffentlichten Ports mit den auf dem Host belegten Ports und wähle einen freien aus.',
  'Write or access denied': 'Schreibzugriff oder Zugriff verweigert',
  'Compare the process UID and GID with mount permissions and read-only flags.':
    'Vergleiche die UID und GID des Prozesses mit den Zugriffsrechten und dem Schreibschutz der eingebundenen Verzeichnisse.',
  'Dependency unreachable': 'Abhängigkeit nicht erreichbar',
  'Check service names, shared networks and the internal port.':
    'Prüfe Dienstnamen, gemeinsame Netzwerke und den internen Port.',
  'Executable format mismatch': 'Inkompatibles Programmformat',
  'Verify the image architecture and entrypoint interpreter.':
    'Prüfe die Architektur des Images und den Interpreter des Entrypoints.',
  'Exit 137 · forced termination': 'Exit 137 · Beendigung erzwungen',
  'Check stop timeouts, manual kills and host memory events. Docker did not confirm an OOM kill.':
    'Prüfe Zeitlimits beim Stoppen, manuelle Abbrüche und Speichermeldungen des Hosts. Docker hat keinen Abbruch wegen Speichermangels bestätigt.',
  'Entrypoint could not run': 'Entrypoint konnte nicht gestartet werden',
  'Check the executable path, architecture, execute bit and mounts covering the command.':
    'Prüfe Programmpfad, Architektur und Ausführungsrecht. Achte auf eingebundene Verzeichnisse, die das Programm verdecken.',
  'Check the last application logs and compare the last working configuration.':
    'Prüfe die letzten Anwendungsprotokolle und vergleiche die Einstellungen mit der letzten funktionierenden Konfiguration.',
  'The network certificate expires within 30 days or has expired. Check automatic renewal and the local CA.':
    'Das Netzwerkzertifikat läuft in den nächsten 30 Tagen ab oder ist bereits abgelaufen. Prüfe die automatische Erneuerung und die lokale Zertifizierungsstelle.',
}
