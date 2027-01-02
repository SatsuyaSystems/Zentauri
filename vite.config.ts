import { defineConfig } from 'vite'
import ts from 'typescript'

// Localize visible literals only. Never translate an option's implicit value,
// identifiers, interpolated data, code samples or form values.
function translateUI(source: string, id: string) {
  if (!/\/web\/[^/]+\.tsx$/.test(id)) return
  const tree = ts.createSourceFile(id, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const edits: [number, number, string][] = []
  const translate = (node: ts.Node, value: string, braces = false) => {
    if (!/[a-zA-Z]/.test(value) || (braces && /&(?:#\d+|\w+);/.test(value.replaceAll('&amp;', '')))) return
    const expr = '__zt(' + JSON.stringify(braces ? value.replaceAll('&amp;', '&') : value) + ')'
    edits.push([node.getStart(tree), node.end, braces ? '{' + expr + '}' : expr])
  }
  const visible = (exp: ts.Expression) => {
    if (ts.isStringLiteral(exp)) translate(exp, exp.text)
    else if (ts.isConditionalExpression(exp)) {
      visible(exp.whenTrue)
      visible(exp.whenFalse)
    } else if (ts.isParenthesizedExpression(exp)) visible(exp.expression)
  }
  function visit(n: ts.Node) {
    if (ts.isJsxElement(n)) {
      const open = n.openingElement,
        tag = open.tagName.getText(tree)
      if (
        ['pre', 'code', 'style', 'script', 'textarea'].includes(tag) ||
        (tag === 'option' &&
          !open.attributes.properties.some((a) => ts.isJsxAttribute(a) && a.name.getText(tree) === 'value'))
      )
        return
    }
    if (ts.isJsxText(n)) {
      const text = n.text.trim()
      if (/[a-zA-Z]/.test(text) && !/&(?:#\d+|\w+);/.test(text.replaceAll('&amp;', ''))) {
        const pos = n.getFullStart() + n.text.indexOf(text)
        edits.push([
          pos,
          pos + text.length,
          '{__zt(' + JSON.stringify(text.replaceAll('&amp;', '&').replace(/\s*\r?\n\s*/g, ' ')) + ')}',
        ])
      }
    } else if (
      ts.isJsxAttribute(n) &&
      ['title', 'aria-label', 'placeholder', 'label'].includes(n.name.getText(tree))
    ) {
      const a = n.initializer
      if (a && ts.isStringLiteral(a)) translate(a, a.text, true)
      else if (a && ts.isJsxExpression(a) && a.expression) visible(a.expression)
    } else if (ts.isJsxExpression(n) && !ts.isJsxAttribute(n.parent) && n.expression) visible(n.expression)
    ts.forEachChild(n, visit)
  }
  visit(tree)
  if (!edits.length) return
  for (const [a, b, replacement] of edits.sort((x, y) => y[0] - x[0]))
    source = source.slice(0, a) + replacement + source.slice(b)
  return { code: "import {tr as __zt} from './locale'\n" + source, map: null }
}
export default defineConfig({
  plugins: [{ name: 'zentauri-ui-language', enforce: 'pre', transform: translateUI }],
  server: {
    proxy: { '/api': { target: 'http://127.0.0.1:7878', ws: true } },
    fs: {
      deny: [
        '**/.zentauri/**',
        '**/.env*',
        '**/*.{crt,pem}',
        '**/.git/**',
        '**/secrets/**',
        '**/backups/**',
        '**/*credentials*.json',
        '**/*.key',
      ],
    },
  },
})
