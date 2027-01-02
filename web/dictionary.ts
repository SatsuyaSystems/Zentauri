import { deSix } from './deSix'
import { deFour } from './deFour'
import { deApps } from './deApps'
import { deGames } from './deGames'
import { deArchive } from './deArchive'
import { deResources } from './deResources'
import { deAdmin } from './deAdmin'
import { deUI } from './deUI'
export const translations: Record<string, string> = {
  ...deResources,
  ...deAdmin,
  ...deApps,
  ...deGames,
  ...deArchive,
  ...deUI,
  ...deFour,
  Home: 'Startseite',
  'Customize Home': 'Startseite anpassen',
  'Check players': 'Spielerzahl prüfen',
  'Open Home after sign in': 'Nach der Anmeldung die Startseite öffnen',
  'Reset Home': 'Startseite zurücksetzen',
  'No visible apps': 'Keine sichtbaren Apps',
  Clock: 'Uhr',
  Accent: 'Akzentfarbe',
  'Background image': 'Hintergrundbild',
  Weather: 'Wetter',
  'Load weather': 'Wetter abrufen',
  Latitude: 'Breitengrad',
  Longitude: 'Längengrad',
  'Choose a PNG, JPEG or WebP under 700 KB.': 'Wähle ein PNG-, JPEG- oder WebP-Bild unter 700 KB.',
  'Browser storage is full. Choose a smaller image.':
    'Der Browserspeicher ist voll. Wähle ein kleineres Bild.',
  'Sign in with a passkey': 'Mit Passkey anmelden',
  'Active sessions': 'Aktive Sitzungen',
  'This session': 'Aktuelle Sitzung',
  'Refresh sessions': 'Sitzungen aktualisieren',
  'Revoke session': 'Sitzung beenden',
  'Each passkey works on the exact address where you registered it. Changing your password invalidates your passkeys.':
    'Passkeys gelten für die genaue Adresse, unter der du sie registriert hast. Wenn du dein Passwort änderst, werden sie ungültig.',
  'Use a supported browser on an HTTPS hostname or localhost.':
    'Öffne einen HTTPS-Hostnamen oder localhost in einem unterstützten Browser.',
  'Passkey name': 'Passkey-Name',
  'Add passkey': 'Passkey hinzufügen',
  'Remove passkey': 'Passkey entfernen',
  'Shared secrets': 'Gemeinsame Geheimnisse',
  'Secret name': 'Name des Geheimnisses',
  'Secret value': 'Geheimer Wert',
  'Save secret': 'Geheimnis speichern',
  'Local administrators can read these encrypted values. Enter your current password above for each change or reveal.':
    'Lokale Administratoren können die verschlüsselten Werte lesen. Gib oben vor jeder Änderung oder Anzeige dein aktuelles Passwort ein.',
  'Reveal for 30 seconds': '30 Sekunden anzeigen',
  'Confirm deletion': 'Löschen bestätigen',
  'The network certificate expires within 30 days or has expired. Check automatic renewal and the local CA.':
    'Das Netzwerkzertifikat läuft in den nächsten 30 Tagen ab oder ist schon abgelaufen. Prüfe die automatische Verlängerung und die lokale Zertifizierungsstelle.',
  ...deSix,
}
