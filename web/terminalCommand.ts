// A single-line input strips newlines from clipboard data. Validate the
// original paste too, so several commands are never joined implicitly.
export function attachLine(value: string) {
  if (!value || new TextEncoder().encode(value).length > 4096) return false
  for (const char of value) {
    const n = char.codePointAt(0)!
    if (n < 32 || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029) return false
  }
  return true
}

// Split a command into argv without invoking a shell or interpolating variables.
// Quotes group words. Only an explicitly selected in-container shell can
// interpret shell syntax, for example when given -c and one quoted argument.
export function commandArgs(value: string) {
  const argv: string[] = []
  let quote = ''
  let word = ''
  let started = false
  let escape = false
  for (const char of value) {
    if (escape) {
      word += char
      escape = false
    } else if (char === '\\' && quote !== "'") {
      escape = true
    } else if (quote) {
      if (char === quote) quote = ''
      else word += char
    } else if (char === "'" || char === '"') {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      if (started) argv.push(word)
      started = false
      word = ''
      continue
    } else word += char
    started = true
  }
  if (quote || escape) throw new Error('Close the quote or finish the escaped character.')
  if (started) argv.push(word)
  if (!argv[0]?.trim() || argv[0].startsWith('-')) throw new Error('Enter a command or shell path.')
  if (argv.length > 64) throw new Error('Use 64 arguments or fewer, including the command.')
  return argv
}
