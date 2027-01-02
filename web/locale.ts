let translations: Record<string, string> = {}
export async function initLocale() {
  if (language === 'de') translations = (await import('./dictionary')).translations
}
export const language = (() => {
  try {
    return localStorage.getItem('zentauri-lang') === 'de' ? 'de' : 'en'
  } catch {
    return 'en'
  }
})()
export function chooseLanguage(next: string) {
  if (next !== language && ['en', 'de'].includes(next)) {
    localStorage.setItem('zentauri-lang', next)
    location.reload()
  }
}
if (typeof document !== 'undefined') document.documentElement.lang = language
export function tr(message: string) {
  return language === 'de' && Object.hasOwn(translations, message) ? translations[message] : message
}
