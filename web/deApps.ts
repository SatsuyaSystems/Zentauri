// Exact UI strings only. Names, host paths and administrator content stay intact.
export const deApps: Record<string, string> = {
  'My rating': 'Meine Bewertung',
  Prerequisites: 'Voraussetzungen',
  'Storage plan': 'Speicherplan',
  'First launch': 'Erster Start',
  'Template saved.': 'Vorlage gespeichert.',
  'Queue stopped.': 'Warteschlange angehalten.',
  'Group deployed.': 'Gruppe bereitgestellt.',
  'Ports or stack names changed. Review again.':
    'Ports oder Stack-Namen haben sich geändert. Prüfe die Angaben erneut.',
  'No persistent storage': 'Kein dauerhafter Speicher',
  'Enter a valid image tag.': 'Wähle einen gültigen Image-Tag.',
  'The tag is unchanged. Check the registry digest before pulling.':
    'Der Tag ist unverändert. Prüfe den Registry-Digest vor dem Download.',
  'Floating or non-numeric tag. Major version compatibility is unknown.':
    'Variabler oder nicht numerischer Tag. Die Kompatibilität der Hauptversion ist unbekannt.',
  'Major downgrade. Restore a matching data backup first.':
    'Wechsel zu einer älteren Hauptversion. Stelle zuerst ein passendes Datenbackup wieder her.',
  'Major version change. Check the migration guide before deploying.':
    'Wechsel der Hauptversion. Prüfe vorab die Migrationsanleitung.',
  'Database format may change. Test a logical export and restore first.':
    'Das Datenbankformat kann sich ändern. Teste zuerst einen logischen Export und die Wiederherstellung.',
  'Use intermediate Nextcloud releases. Do not skip major versions.':
    'Verwende die Zwischenversionen von Nextcloud. Überspringe keine Hauptversion.',
  'Back up the external database separately and check its server version.':
    'Sichere die externe Datenbank separat und prüfe ihre Serverversion.',
  'App groups': 'App-Gruppen',
  'Import configuration': 'Konfiguration importieren',
  'Personal filters': 'Persönliche Filter',
  'My ratings': 'Meine Bewertungen',
  Rate: 'Bewerten',
  'Deploy two to eight apps as independent local stacks. Each gets its own storage and credentials. Groups are saved in this browser.':
    'Stelle zwei bis acht Apps als eigenständige lokale Stacks bereit. Jede erhält eigenen Speicher und eigene Zugangsdaten. Gruppen bleiben in diesem Browser gespeichert.',
  'Stop after current app': 'Nach aktueller App stoppen',
  'Find an app': 'App suchen',
  'Stack prefix (optional)': 'Stack-Präfix (optional)',
  'Save group': 'Gruppe speichern',
  'Review group': 'Gruppe prüfen',
  'Deployment order': 'Bereitstellungsreihenfolge',
  'Each stack passes a separate Compose review. You can switch pages. Keep this browser tab open. A failure keeps completed stacks. Find generated credentials in each stack’s .env file.':
    'Für jeden Stack wird die Compose-Konfiguration separat geprüft. Du kannst die Seite wechseln. Lasse diesen Tab geöffnet. Bei einem Fehler bleiben fertige Stacks erhalten. Generierte Zugangsdaten findest du in der .env-Datei des jeweiligen Stacks.',
  'Deploy group': 'Gruppe bereitstellen',
  'From container': 'Aus Container',
  'From host': 'Vom Host',
  'Generate a reusable template from a Docker container. Secrets and commands become placeholders. Host folders, published ports, networks, devices and elevated privileges are excluded.':
    'Erstelle eine wiederverwendbare Vorlage aus einem Docker-Container. Geheimnisse und Befehle werden durch Platzhalter ersetzt. Hostverzeichnisse, Portfreigaben, Netzwerke, Geräte und erhöhte Berechtigungen werden ausgelassen.',
  'Generate template': 'Vorlage erzeugen',
  'Choose Compose YAML inside the read-only project directory configured with ZENTAURI_BROWSE_ROOT. Only the selected file is copied. Replace relative paths and provide environment values in the editor.':
    'Wähle eine Compose-Datei im schreibgeschützten Projektverzeichnis aus ZENTAURI_BROWSE_ROOT. Nur die gewählte Datei wird kopiert. Ersetze relative Pfade und ergänze die Umgebungsvariablen im Editor.',
  'No Compose files in this folder.': 'Keine Compose-Dateien in diesem Ordner.',
  'I reviewed paths and permissions and removed sensitive values.':
    'Ich habe Pfade und Berechtigungen geprüft und vertrauliche Werte entfernt.',
  'Update compatibility': 'Update-Kompatibilität',
  'Candidate image tag': 'Neuer Image-Tag',
  'No major version change detected.': 'Kein Wechsel der Hauptversion erkannt.',
  'Local tag and dependency comparison only. Confirm registry availability and migration requirements before upgrading.':
    'Lokaler Vergleich von Tags und Abhängigkeiten. Prüfe vor dem Upgrade die Verfügbarkeit in der Registry und die Migrationsanforderungen.',
  'Suggested memory ·': 'Empfohlener Arbeitsspeicher ·',
  'Available memory or your selected limit is below the suggestion.':
    'Der verfügbare Speicher oder das gewählte Limit liegt unter der Empfehlung.',
  Cached: 'Lokal vorhanden',
  'Pull required': 'Download erforderlich',
  'Local access only': 'Nur lokaler Zugriff',
  'Network access enabled': 'Netzwerkzugriff aktiviert',
  'Back up these locations together before changing versions.':
    'Sichere diese Speicherorte vor einem Versionswechsel gemeinsam.',
  'Complete setup with your dedicated database account.':
    'Schließe die Einrichtung mit deinem eigenen Datenbankkonto ab.',
  'Managed database account': 'Verwaltetes Datenbankkonto',
  'For local App Store database stacks. Assign one database and login to this app and stack name. Manual credentials above still work for external databases.':
    'Für lokale Datenbank-Stacks aus dem App Store. Weise dieser App und diesem Stack-Namen eine Datenbank und ein Konto zu. Für externe Datenbanken kannst du oben eigene Zugangsdaten eintragen.',
  'Credentials filled. Save the stack to keep them. The database survives cancelled installations.':
    'Zugangsdaten eingefügt. Speichere den Stack, um sie zu behalten. Die Datenbank bleibt auch nach einem Installationsabbruch erhalten.',
  'Check database': 'Datenbank prüfen',
  'Create a new database and user now. Removing the app will keep this data.':
    'Jetzt eine neue Datenbank und einen Benutzer erstellen. Beim Entfernen der App bleiben diese Daten erhalten.',
  'This account already exists. Rotating its password interrupts existing clients. Update their credentials separately.':
    'Dieses Konto existiert bereits. Ein Passwortwechsel unterbricht verbundene Clients. Aktualisiere deren Zugangsdaten separat.',
  'Create database and user': 'Datenbank und Benutzer erstellen',
  'Rotate password': 'Passwort wechseln',
  'Check compatibility': 'Kompatibilität prüfen',
  'Override defaults in a separate .env file. Empty values are omitted. Use a secret manager for credentials.':
    'Überschreibe Standardwerte in einer separaten .env-Datei. Leere Werte werden ausgelassen. Verwende einen Secret Manager für Zugangsdaten.',
  'I trust this source and will review the resolved permissions before deployment.':
    'Ich vertraue dieser Quelle und prüfe vor der Bereitstellung die tatsächlichen Berechtigungen.',
  'Review configuration': 'Konfiguration prüfen',
  Saved: 'Gespeichert',
  'Checksum verified': 'Prüfsumme bestätigt',
  'Unpinned snapshot': 'Momentaufnahme ohne Prüfsumme des Anbieters',
  'Publisher SHA-256': 'SHA-256 des Anbieters',
  'Compare the exact JSON file with a checksum from a separate trusted source. A match verifies the file, not its safety.':
    'Vergleiche die genaue JSON-Datei mit einer Prüfsumme aus einer unabhängigen vertrauenswürdigen Quelle. Prüfe den Inhalt auch nach einem erfolgreichen Abgleich.',
  'This changes the catalog for all deployment administrators. Existing stacks and saved templates stay unchanged. Review sources separately before deploying.':
    'Die Änderung gilt für alle Bereitstellungsadministratoren. Bestehende Stacks und gespeicherte Vorlagen bleiben unverändert. Prüfe die Quellen vor der Bereitstellung einzeln.',
  'Import a shared snapshot from a trusted public HTTPS URL or upload JSON. The catalog does not update automatically. Credentials and remote logos are unsupported. Maximum 1 MiB and 300 entries.':
    'Importiere einen Katalog von einer vertrauenswürdigen öffentlichen HTTPS-Adresse oder lade eine JSON-Datei hoch. Der Katalog wird nur manuell aktualisiert. Zugangsdaten und externe Logos sind nicht unterstützt. Maximal 1 MiB und 300 Einträge.',
  'Git-only policy': 'Nur Git erlaubt',
  'App Store': 'App Store',
  'One-click install': 'Installation mit einem Klick',
  'Installed apps': 'Installierte Apps',
  'Installed apps unavailable.': 'Installierte Apps sind nicht verfügbar.',
  'Search apps…': 'Apps suchen…',
  'Search imported apps…': 'Importierte Apps suchen…',
  'All apps': 'Alle Apps',
  'No matching apps.': 'Keine passenden Apps.',
  'Clear filters': 'Filter zurücksetzen',
  'Generated password': 'Generiertes Passwort',
  Install: 'Installieren',
  Customize: 'Anpassen',
  'Open app': 'App öffnen',
  'Manage stack': 'Stack verwalten',
  'Check stack': 'Stack prüfen',
  'Stack editor': 'Stack-Editor',
  'Stack name': 'Stack-Name',
  'Image tag': 'Image-Tag',
  'Bind address': 'Bind-Adresse',
  'Local only · 127.0.0.1': 'Nur lokal · 127.0.0.1',
  'All IPv4 interfaces · 0.0.0.0': 'Alle IPv4-Schnittstellen · 0.0.0.0',
  'Local address': 'Lokale Adresse',
  'Host port': 'Host-Port',
  'Find port': 'Port suchen',
  'Checking…': 'Wird geprüft…',
  'Checked host TCP listeners and Docker bindings. Ports are not reserved.':
    'TCP-Ports des Hosts und Docker-Zuordnungen wurden geprüft. Ports werden nicht reserviert.',
  'Checked Docker bindings only. Other host programs may use this port.':
    'Nur die Docker-Zuordnungen wurden geprüft. Andere Programme auf dem Host könnten diesen Port belegen.',
  'No available TCP port found.': 'Kein freier TCP-Port gefunden.',
  'Included services': 'Enthaltene Dienste',
  'Only the main service exposes a port. Runtime limits apply to each service individually.':
    'Nur der Hauptdienst veröffentlicht einen Port. Die Ressourcenlimits gelten für jeden Dienst einzeln.',
  'Other computers may reach this app. Restrict access before deployment, especially for databases and first-time setup pages.':
    'Andere Computer können diese App erreichen. Beschränke vor der Bereitstellung den Zugriff, besonders bei Datenbanken und Einrichtungsseiten.',
  Runtime: 'Laufzeit',
  'CPU limit (cores)': 'CPU-Limit (Kerne)',
  'Memory limit (MiB)': 'Arbeitsspeicherlimit (MiB)',
  'Host policy requires both limits.': 'Die Host-Richtlinie erfordert beide Limits.',
  'Leave either field empty for no limit on that resource.':
    'Lass das jeweilige Feld leer, wenn du die Ressource nicht begrenzen möchtest.',
  Unlimited: 'Unbegrenzt',
  Required: 'Erforderlich',
  'Restart policy': 'Neustartverhalten',
  'Unless stopped': 'Außer bei manuellem Stopp',
  Always: 'Immer',
  'On failure': 'Bei Fehler',
  Never: 'Nie',
  'Storage & environment': 'Speicher und Umgebung',
  'Zentauri app directory': 'Zentauri-App-Verzeichnis',
  'Custom host directory': 'Eigenes Verzeichnis auf dem Host',
  'Docker volume': 'Docker-Volume',
  'Host directory': 'Host-Verzeichnis',
  'Create the listed subdirectories on the Docker host before deploying. Back up any existing data.':
    'Erstelle die angegebenen Unterverzeichnisse auf dem Docker-Host vor der Bereitstellung. Sichere vorhandene Daten.',
  'Zentauri creates these folders on first deployment and keeps them when you remove the stack.':
    'Zentauri legt diese Ordner beim ersten Start an. Beim Entfernen des Stacks bleiben sie erhalten.',
  'This app has no persistent storage. Export any work you want to keep.':
    'Diese App hat keinen dauerhaften Speicher. Exportiere alle Daten, die du behalten möchtest.',
  'Environment variables (optional)': 'Umgebungsvariablen (optional)',
  'Enter one variable per line. Values go in the stack’s .env file.':
    'Gib eine Variable pro Zeile ein. Die Werte werden in der .env-Datei des Stacks gespeichert.',
  'Access preview': 'Zugriffsvorschau',
  'Create your administrator account on first launch.': 'Erstelle beim ersten Start dein Administratorkonto.',
  'Review your custom settings before deploying.': 'Prüfe deine Einstellungen vor der Bereitstellung.',
  'You can leave this page. Installation continues in the background.':
    'Du kannst diese Seite verlassen. Die Installation läuft im Hintergrund weiter.',
  'New stacks use /srv/zentauri/apps by default. Ports stay local unless you change the binding.':
    'Neue Stacks verwenden standardmäßig /srv/zentauri/apps. Ports bleiben lokal, bis du die Bindung änderst.',
  'Open the saved stack to retry': 'Gespeicherten Stack öffnen und erneut versuchen',
  'Reveal password': 'Passwort anzeigen',
  'Hide password': 'Passwort ausblenden',
  'Copy password': 'Passwort kopieren',
  'Save this password before leaving. Administrators can retrieve it from the stack’s .env file.':
    'Sichere dieses Passwort, bevor du die Seite verlässt. Administratoren finden es in der .env-Datei des Stacks.',
  'Version history': 'Versionsverlauf',
  'Loading versions…': 'Versionen werden geladen…',
  'No applied app versions yet.': 'Bisher wurde keine App-Version bereitgestellt.',
  'Saved image tags can change. Review revisions under Manage stack before rollback.':
    'Gespeicherte Image-Tags können sich ändern. Prüfe vor dem Zurücksetzen die Versionen unter „Stack verwalten“.',
  'Release notes': 'Versionshinweise',
  'Upstream changelog': 'Änderungsprotokoll des Projekts',
  'Load latest notes from GitHub': 'Aktuelle Versionshinweise von GitHub laden',
  'See the upstream changelog for details.': 'Details findest du im Änderungsprotokoll des Projekts.',
  'Shared templates': 'Gemeinsame Vorlagen',
  'Save as template': 'Als Vorlage speichern',
  'Save as shared template': 'Als gemeinsame Vorlage speichern',
  'Template name': 'Vorlagenname',
  'New template name': 'Neuer Vorlagenname',
  'Save template': 'Vorlage speichern',
  'Use template': 'Vorlage verwenden',
  'Save preset': 'Voreinstellung speichern',
  'Delete template': 'Vorlage löschen',
  'Delete this template?': 'Diese Vorlage löschen?',
  'Add Compose template': 'Compose-Vorlage hinzufügen',
  'Saved templates': 'Gespeicherte Vorlagen',
  'Built-in apps': 'Integrierte Apps',
  'External catalog': 'Externer Katalog',
  'Manage external source': 'Externe Quelle verwalten',
  'Public catalog URL': 'Öffentliche Katalog-URL',
  'Import from URL': 'Von URL importieren',
  'Refresh snapshot': 'Momentaufnahme aktualisieren',
  'Remove catalog': 'Katalog entfernen',
  'Or upload a local catalog': 'Oder einen lokalen Katalog hochladen',
  'Import shared catalog?': 'Gemeinsamen Katalog importieren?',
  'Remove the shared catalog?': 'Gemeinsamen Katalog entfernen?',
  'Import JSON': 'JSON importieren',
  Configure: 'Einrichten',
  Category: 'Kategorie',
  'All categories': 'Alle Kategorien',
  'No matching catalog entries.': 'Keine passenden Katalogeinträge.',
  'Template access': 'Vorlagenzugriff',
  'Inspect Compose definition': 'Compose-Konfiguration prüfen',
  Variables: 'Variablen',
  Database: 'Datenbank',
  'Database name': 'Datenbankname',
  'Database user': 'Datenbankbenutzer',
  'Database password': 'Datenbankpasswort',
  'Built-in SQLite': 'Integriertes SQLite',
  'Dedicated MariaDB service': 'Eigener MariaDB-Dienst',
  'Choose a running database above to share an existing Docker network.':
    'Wähle oben eine laufende Datenbank, um ein vorhandenes Docker-Netzwerk gemeinsam zu nutzen.',
  'Shared database · manage removal in Stacks': 'Gemeinsame Datenbank · Entfernung unter Stacks verwalten',
  'Set up proxy': 'Proxy einrichten',
  'App label': 'App-Name',
  'Proxy user': 'Proxy-Benutzer',
  'Proxy password': 'Proxy-Passwort',
  'Add HTTPS route': 'HTTPS-Route hinzufügen',
  'At least 12 characters': 'Mindestens 12 Zeichen',
  'Allow access from the trusted network through this proxy':
    'Zugriff aus dem vertrauenswürdigen Netzwerk über diesen Proxy zulassen',
  'App proxy is enabled.': 'Der App-Proxy ist aktiviert.',
  'Saving will enable App proxy.': 'Beim Speichern wird der App-Proxy aktiviert.',
  'Local DNS is enabled.': 'Lokales DNS ist aktiviert.',
  'Configure a local DNS record for this hostname.':
    'Richte für diesen Hostnamen einen lokalen DNS-Eintrag ein.',
  'Review removal': 'Entfernung prüfen',
  'Stop and review': 'Stoppen und prüfen',
  'What will be deleted': 'Was gelöscht wird',
  'Open backups': 'Backups öffnen',
  'Permanently remove': 'Endgültig entfernen',
  'This storage belongs only to this app. Delete all its data.':
    'Dieser Speicher gehört nur zu dieser App. Alle enthaltenen Daten löschen.',
  'The empty app directory will also be removed.': 'Das leere App-Verzeichnis wird ebenfalls entfernt.',
  'The custom parent folder and its other contents will stay in place.':
    'Der eigene übergeordnete Ordner und seine übrigen Inhalte bleiben erhalten.',
  'Volume schedules': 'Volume-Zeitpläne',
  'Checking storage…': 'Speicher wird geprüft…',
  'Stopping app…': 'App wird gestoppt…',
  Data: 'Daten',
  Productivity: 'Produktivität',
  Development: 'Entwicklung',
  Media: 'Medien',
  Security: 'Sicherheit',
  Monitoring: 'Überwachung',
  AI: 'KI',
  Files: 'Dateien',
  Home: 'Zuhause',
  'Store and query JSON-like documents.': 'JSON-ähnliche Dokumente speichern und abfragen.',
  'Choose admin as the authentication database in your MongoDB client.':
    'Wähle in deinem MongoDB-Client admin als Datenbank für die Authentifizierung.',
  'Run a relational database for your applications.':
    'Eine relationale Datenbank für deine Anwendungen betreiben.',
  'Connect to the postgres database using your SQL client.':
    'Verbinde dich über deinen SQL-Client mit der Datenbank postgres.',
  'Serve static files from a read-only directory.':
    'Statische Dateien aus einem schreibgeschützten Verzeichnis bereitstellen.',
  'Nginx serves the site read-only. Edit index.html in the data directory.':
    'Nginx stellt die Website schreibgeschützt bereit. Bearbeite index.html im Datenverzeichnis.',
  'Start a MySQL-compatible SQL database.': 'Eine MySQL-kompatible Datenbank starten.',
  'Connect with a MySQL-compatible client. Create a separate account for your application.':
    'Verbinde dich mit einem MySQL-kompatiblen Client. Erstelle ein eigenes Konto für deine Anwendung.',
  'Cache application data with append-only persistence.':
    'Anwendungsdaten mit dauerhaftem Append-only-Protokoll zwischenspeichern.',
  'Use the default user and the generated password in your Redis client.':
    'Verwende den Benutzer default und das generierte Passwort in deinem Redis-Client.',
  'Store fast-changing data in a persistent key-value store.':
    'Häufig geänderte Daten dauerhaft als Schlüssel-Wert-Paare speichern.',
  'Use the default user and the generated password in your Valkey client.':
    'Verwende den Benutzer default und das generierte Passwort in deinem Valkey-Client.',
  'Build dashboards from your metrics and logs.': 'Dashboards aus Messwerten und Protokollen erstellen.',
  'Sign in with the generated password to add your first data source.':
    'Melde dich mit dem generierten Passwort an, um deine erste Datenquelle hinzuzufügen.',
  'Monitor service availability and response times.':
    'Verfügbarkeit und Antwortzeiten von Diensten überwachen.',
  'Open the local setup page and create the administrator account before sharing access.':
    'Öffne die lokale Einrichtungsseite und erstelle das Administratorkonto, bevor du den Zugriff freigibst.',
  'Stream films, music and TV from your own library.':
    'Filme, Musik und Fernsehen aus deiner eigenen Bibliothek streamen.',
  'Put media in the media directory. Add /media as your read-only library during setup.':
    'Lege Medien im Medienverzeichnis ab. Füge bei der Einrichtung /media als schreibgeschützte Bibliothek hinzu.',
  'Organize photos with machine learning, PostgreSQL and Valkey.':
    'Fotos mit maschinellem Lernen, PostgreSQL und Valkey organisieren.',
  'Create the first administrator in Immich. The generated password is for the database only.':
    'Erstelle den ersten Administrator in Immich. Das generierte Passwort gilt nur für die Datenbank.',
  'Share files and calendars with MariaDB and Redis.': 'Dateien und Kalender mit MariaDB und Redis teilen.',
  'Create the first administrator in Nextcloud. The generated password is for the database only.':
    'Erstelle den ersten Administrator in Nextcloud. Das generierte Passwort gilt nur für die Datenbank.',
  'Host your own password vault and sync your devices.':
    'Eigenen Passworttresor betreiben und Geräte synchronisieren.',
  'Create your account locally, then set SIGNUPS_ALLOWED=false in the stack. Use a trusted HTTPS proxy for non-local access.':
    'Erstelle dein Konto lokal und setze anschließend SIGNUPS_ALLOWED=false im Stack. Nutze für Zugriffe von außen einen vertrauenswürdigen HTTPS-Proxy.',
  'Control your smart home with manual device setup.':
    'Dein Smart Home mit manuell eingerichteten Geräten steuern.',
  'Create an owner account. Bridge networking limits automatic discovery and direct device access.':
    'Erstelle ein Eigentümerkonto. Das Bridge-Netzwerk schränkt die automatische Erkennung und den direkten Gerätezugriff ein.',
  'Run local language models through an HTTP API.': 'Lokale Sprachmodelle über eine HTTP-API ausführen.',
  'This CPU-only installation starts with no models. Use the Ollama client to download one.':
    'Diese reine CPU-Installation startet ohne Modelle. Lade eines über den Ollama-Client herunter.',
  'Publish a site with a private MariaDB database.':
    'Eine Website mit eigener MariaDB-Datenbank veröffentlichen.',
  'Complete the local installer and create your administrator. The generated password belongs to the database.':
    'Schließe die lokale Einrichtung ab und erstelle dein Administratorkonto. Das generierte Passwort gehört zur Datenbank.',
  'Host Git repositories with a built-in SQLite option.':
    'Git-Repositorys mit optionaler SQLite-Datenbank bereitstellen.',
  'Choose SQLite during setup. Use HTTP clone URLs. SSH is not published.':
    'Wähle bei der Einrichtung SQLite und verwende HTTP-URLs zum Klonen. SSH ist nicht freigegeben.',
  'Organize bookmarks with tags and full-text search.':
    'Lesezeichen mit Tags und Volltextsuche organisieren.',
  'Capture short notes and share selected posts.': 'Kurze Notizen erfassen und ausgewählte Beiträge teilen.',
  'Organize a personal budget and sync local files.':
    'Ein persönliches Budget verwalten und lokale Dateien synchronisieren.',
  'Open on localhost or use a trusted HTTPS domain for browser support.':
    'Öffne die App über localhost oder eine vertrauenswürdige HTTPS-Domain, damit dein Browser sie unterstützt.',
  'Collect recipes and plan meals with a local database.':
    'Rezepte sammeln und Mahlzeiten mit einer lokalen Datenbank planen.',
  'Create an owner account, then close public sign-ups before sharing.':
    'Erstelle ein Eigentümerkonto und deaktiviere die öffentliche Registrierung, bevor du den Zugriff freigibst.',
  'Browse a dedicated file directory from the web.': 'Ein eigenes Dateiverzeichnis im Browser durchsuchen.',
  'Check first-run logs for the administrator password. Only the dedicated app directory is shared.':
    'Das Administratorpasswort steht in den Protokollen des ersten Starts. Nur das eigene App-Verzeichnis wird freigegeben.',
  'Stream your personal music collection.': 'Die eigene Musiksammlung streamen.',
  'Copy albums to the folder mounted at /music and create the administrator in the browser.':
    'Kopiere Alben in den unter /music eingebundenen Ordner und erstelle das Administratorkonto im Browser.',
  'Manage audiobooks and podcasts in separate libraries.':
    'Hörbücher und Podcasts in getrennten Bibliotheken verwalten.',
  'Organize digital comics and books.': 'Digitale Comics und Bücher organisieren.',
  'Create a user and add /data as a library.': 'Erstelle einen Benutzer und füge /data als Bibliothek hinzu.',
  'Chat with models through configurable AI endpoints.':
    'Über konfigurierbare KI-Endpunkte mit Modellen chatten.',
  'Create the first administrator and configure an accessible model endpoint. No model is downloaded.':
    'Erstelle den ersten Administrator und konfiguriere einen erreichbaren Modellendpunkt. Es wird kein Modell heruntergeladen.',
  'Store and search embeddings over the HTTP API.': 'Embeddings über die HTTP-API speichern und durchsuchen.',
  'The vector API is available locally. Configure authentication before sharing.':
    'Die Vektor-API ist lokal verfügbar. Richte vor der Freigabe die Authentifizierung ein.',
  'Collect time-series data with the InfluxDB 2 UI.':
    'Zeitreihendaten über die Oberfläche von InfluxDB 2 sammeln.',
  'Create an organization, user and bucket in the initial setup wizard.':
    'Erstelle bei der Ersteinrichtung eine Organisation, einen Benutzer und einen Bucket.',
  'Run a message broker with a management console.': 'Einen Message Broker mit Verwaltungskonsole betreiben.',
  'Use the generated password for the console. AMQP stays internal on port 5672.':
    'Nutze für die Konsole das generierte Passwort. AMQP bleibt intern auf Port 5672.',
  'Run a local message bus with JetStream enabled.':
    'Einen lokalen Nachrichtenbus mit aktiviertem JetStream betreiben.',
  'Connect a NATS client to this local TCP port.': 'Verbinde einen NATS-Client mit diesem lokalen TCP-Port.',
  'Cache ephemeral data in memory.': 'Kurzlebige Daten im Arbeitsspeicher zwischenspeichern.',
  'Connect a Memcached client. Data is lost when the service stops.':
    'Verbinde einen Memcached-Client. Beim Stoppen des Dienstes gehen die Daten verloren.',
  'Store local OCI images and tags.': 'OCI-Images und Tags lokal speichern.',
  'Use the loopback address in Docker tags. Configure authentication and TLS before sharing.':
    'Verwende die Loopback-Adresse in Docker-Tags. Richte vor der Freigabe Authentifizierung und TLS ein.',
  'Mock HTTP endpoints and test client integrations.':
    'HTTP-Endpunkte simulieren und Client-Integrationen testen.',
  'Add JSON mappings under /home/wiremock/mappings or use the local admin API.':
    'Lege JSON-Zuordnungen unter /home/wiremock/mappings ab oder verwende die lokale Admin-API.',
  'Preview test email with a web inbox and HTTP API.':
    'Test-E-Mails im Webpostfach und über eine HTTP-API prüfen.',
  'Use the HTTP API or attach a test app to this stack network for internal SMTP on port 1025.':
    'Verwende die HTTP-API oder verbinde eine Test-App mit diesem Stack-Netzwerk für internes SMTP auf Port 1025.',
  'Convert HTML and office documents to PDF via HTTP.':
    'HTML und Office-Dokumente über HTTP in PDF umwandeln.',
  'Use the conversion API. Documents are processed without a persistent library.':
    'Verwende die Konvertierungs-API. Dokumente werden ohne dauerhafte Bibliothek verarbeitet.',
  'Connect to a database from a lightweight browser UI.':
    'Über eine schlanke Browseroberfläche auf eine Datenbank zugreifen.',
  'Use a database reachable from this container. Localhost inside the app is the app itself.':
    'Verwende eine Datenbank, die von diesem Container aus erreichbar ist. localhost bezeichnet innerhalb der App die App selbst.',
  'Inspect and query an existing MySQL or MariaDB server.':
    'Einen vorhandenen MySQL- oder MariaDB-Server prüfen und abfragen.',
  'Enter a database server hostname reachable from this container.':
    'Gib den Hostnamen eines Datenbankservers ein, der von diesem Container aus erreichbar ist.',
  'Run developer utilities in your browser.': 'Entwicklungswerkzeuge im Browser nutzen.',
  'Sketch diagrams on a browser-based whiteboard.': 'Diagramme auf einem Whiteboard im Browser skizzieren.',
  'Drawings are stored in the browser. Export important work to a file.':
    'Zeichnungen werden im Browser gespeichert. Exportiere wichtige Arbeiten in eine Datei.',
  'Create and export diagrams in a browser.': 'Diagramme im Browser erstellen und exportieren.',
  'Render diagrams from PlantUML text.': 'Diagramme aus PlantUML-Text erstellen.',
  'Render diagrams through a local HTTP API.': 'Diagramme über eine lokale HTTP-API erzeugen.',
  'Use bundled renderers such as Graphviz. Optional companion renderers are excluded.':
    'Verwende die mitgelieferten Renderer wie Graphviz. Optionale Zusatzrenderer sind nicht enthalten.',
  'Explore OpenAPI specifications in the browser.': 'OpenAPI-Spezifikationen im Browser erkunden.',
  'Measure browser-to-server network throughput.': 'Netzwerkdurchsatz zwischen Browser und Server messen.',
  'Exercise HTTP clients against a local request inspector.':
    'HTTP-Clients mit einem lokalen Anfrageprüfer testen.',
  'Check reverse proxy routing and forwarded headers.':
    'Routing des Reverse-Proxys und weitergeleitete Header prüfen.',
  'Build a personal application dashboard.': 'Ein persönliches App-Dashboard erstellen.',
  'Read and organize RSS subscriptions.': 'RSS-Abonnements lesen und organisieren.',
  'Browse an existing Calibre library.': 'Eine vorhandene Calibre-Bibliothek durchsuchen.',
  'Read ebooks, comics and manga.': 'E-Books, Comics und Manga lesen.',
  'Manage two isolated sync folders using the web UI.':
    'Zwei getrennte Synchronisierungsordner über die Weboberfläche verwalten.',
  'Organize TV libraries and track episodes.': 'Serienbibliotheken organisieren und Folgen nachverfolgen.',
  'Manage a personal movie library.': 'Die eigene Filmbibliothek verwalten.',
  'Organize albums and music metadata.': 'Alben und Musikmetadaten organisieren.',
  'Manage indexer connections for media tools.': 'Indexer-Verbindungen für Medienwerkzeuge verwalten.',
  'Manage subtitles for movie and TV libraries.': 'Untertitel für Film- und Serienbibliotheken verwalten.',
  'Monitor an existing Plex Media Server.': 'Einen vorhandenen Plex Media Server überwachen.',
  'Manage a local BitTorrent client from the browser.':
    'Einen lokalen BitTorrent-Client im Browser verwalten.',
  'Configure a download client for your Usenet account.':
    'Einen Download-Client für dein Usenet-Konto einrichten.',
  'Share files between browsers without persistent storage.':
    'Dateien zwischen Browsern ohne dauerhafte Speicherung teilen.',
  apps: 'Apps',
  'Complete local setup before enabling network access.':
    'Schließe die lokale Einrichtung ab, bevor du den Netzwerkzugriff aktivierst.',
  'Sign in with the generated password.': 'Melde dich mit dem generierten Passwort an.',
  'Startup can take a moment.': 'Der Start kann einen Moment dauern.',
  'New stack ·': 'Neuer Stack ·',
  'Dedicated volumes for': 'Eigene Volumes für',
  installed: 'installiert',
  volume: 'Volume',
  directory: 'Verzeichnis',
  ' · default': ' · Standard',
  'Zentauri generates a password for': 'Zentauri erstellt ein Passwort für',
  'and saves it in the stack’s .env file.': 'und speichert es in der .env-Datei des Stacks.',
  'and its app data.': 'und die zugehörigen App-Daten.',
  'Docker host': 'Docker-Host',
  'Host only': 'Nur Host',
  'Prepare an empty database and a dedicated user with access to it on the existing MySQL or MariaDB service.':
    'Erstelle eine leere Datenbank und einen eigenen Benutzer mit passenden Rechten im bestehenden MySQL- oder MariaDB-Dienst.',
  'Prepare an empty database and a dedicated user with access to it on the existing PostgreSQL service.':
    'Erstelle eine leere Datenbank und einen eigenen Benutzer mit passenden Rechten im bestehenden PostgreSQL-Dienst.',
  'The app joins the selected Docker network. Other containers there can reach it. Review the external network in the stack editor.':
    'Die App tritt dem ausgewählten Docker-Netzwerk bei. Andere Container in diesem Netzwerk können sie erreichen. Prüfe das externe Netzwerk im Stack-Editor.',
  'No running MySQL or MariaDB instance found on a user-defined network.':
    'Keine laufende MySQL- oder MariaDB-Instanz in einem benutzerdefinierten Netzwerk gefunden.',
  'No running PostgreSQL instance found on a user-defined network.':
    'Keine laufende PostgreSQL-Instanz in einem benutzerdefinierten Netzwerk gefunden.',
  'The password goes into the stack’s private environment file. Back up the shared database separately. Full removal is unavailable.':
    'Das Passwort wird in der privaten Umgebungsdatei des Stacks gespeichert. Sichere die gemeinsame Datenbank separat. Eine vollständige Entfernung ist nicht verfügbar.',
  'Installed reference': 'Installierte Referenz',
  '. Compare upstream release notes with this image before upgrading. Registry tags and upstream versions can differ.':
    '. Vergleiche dieses Image vor dem Upgrade mit den Versionshinweisen des Projekts. Registry-Tags und Projektversionen können voneinander abweichen.',
  'Share the saved image tag, restart policy, resource limits and storage type. Each reuse gets fresh local access, credentials and dedicated storage. Custom files, variable values and shared database settings are excluded.':
    'Teile den gespeicherten Image-Tag, die Neustartrichtlinie, Ressourcenlimits und den Speichertyp. Jede Installation erhält einen neuen lokalen Zugang, eigene Zugangsdaten und eigenen Speicher. Eigene Dateien, Variablenwerte und Einstellungen gemeinsamer Datenbanken bleiben privat.',
  'Review the HTTPS address and require a separate proxy login. Complete initial app setup first. Existing routes and DNS settings are preserved.':
    'Prüfe die HTTPS-Adresse und verlange eine separate Proxy-Anmeldung. Schließe zuerst die Einrichtung der App ab. Bestehende Routen und DNS-Einstellungen bleiben erhalten.',
  'Keep this tag, restart policy, resource limits and storage type. New installations get fresh names, ports, credentials and local access. Custom folders revert to the Zentauri app directory. Environment variables are excluded.':
    'Speichere diesen Tag, die Neustartrichtlinie, Ressourcenlimits und den Speichertyp. Neue Installationen erhalten eigene Namen, Ports, Zugangsdaten und lokalen Zugriff. Statt eigener Ordner wird das Zentauri-App-Verzeichnis verwendet. Umgebungsvariablen werden ausgelassen.',
  'Shared templates ·': 'Gemeinsame Vorlagen ·',
  'Save a recipe from Customize or add your own Compose file. Other administrators can use these templates. Review each deployment in the stack editor.':
    'Speichere eine Vorlage unter „Anpassen“ oder füge deine eigene Compose-Datei hinzu. Andere Administratoren können diese Vorlagen verwenden. Prüfe jede Bereitstellung im Stack-Editor.',
  'Leave secrets out of the file. Reference environment variables and provide their values in the stack editor at deployment.':
    'Speichere keine Geheimnisse in der Datei. Verweise auf Umgebungsvariablen und gib die Werte beim Bereitstellen im Stack-Editor ein.',
  'Reconnect to Docker before installing an app.': 'Verbinde Docker erneut, bevor du eine App installierst.',
  'Installation is paused during maintenance.': 'Während der Wartung ist die Installation pausiert.',
  'This host only allows Git deployments.': 'Dieser Host erlaubt nur Bereitstellungen über Git.',
  'Another deployment is in progress.': 'Eine andere Bereitstellung läuft.',
  'Clipboard unavailable. Reveal the password to copy it manually.':
    'Zwischenablage nicht verfügbar. Blende das Passwort ein und kopiere es manuell.',
  'Installation failed. Check Docker and try again.':
    'Installation fehlgeschlagen. Prüfe Docker und versuche es erneut.',
}
