import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const root = new URL('../', import.meta.url).pathname
const read = (file) => readFileSync(`${root}${file}`, 'utf8')

/** The custom properties a block of style.css sets, by name. */
function block(css, selector) {
  const start = css.indexOf(`${selector} {`)
  assert.ok(start >= 0, `style.css has ${selector}`)
  const body = css.slice(start, css.indexOf('\n}', start))
  return new Map([...body.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gmu)].map((match) => [match[1], match[2].trim()]))
}

const css = read('src/style.css')
const themes = { light: block(css, ':root'), dark: block(css, "html[data-theme='dark']") }

/** A colour as the theme gives it, following var(--…) to a hex value. */
function resolve(value, theme) {
  const named = /^var\((--[\w-]+)\)$/u.exec(value)
  if (!named) return value
  const own = themes[theme].get(named[1]) ?? themes.light.get(named[1])
  assert.ok(own, `${named[1]} is defined`)
  return resolve(own, theme)
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const contrastWithWhite = (hex) => 1.05 / (luminance(hex) + 0.05)

test('the white label on a swipe’s Delete and Archive reads at 4.5:1 or better in both themes', () => {
  for (const [file, rule] of [
    ['src/components/content/tasks/TodoRow.vue', '.todo-row-swipe.is-delete {'],
    ['src/components/sidebar/SidebarChatRow.vue', '.chat-row-swipe.is-archive {'],
  ]) {
    const source = read(file)
    const start = source.indexOf(rule)
    assert.ok(start >= 0, `${file} has ${rule}`)
    const body = source.slice(start, source.indexOf('}', start))
    assert.match(body, /color: #fff;/u, `${file}: the label is white`)
    const fill = /background: ([^;]+);/u.exec(body)?.[1]
    assert.ok(fill, `${file}: the fill is set`)
    for (const theme of ['light', 'dark']) {
      const hex = resolve(fill, theme)
      assert.match(hex, /^#[0-9a-f]{6}$/iu, `${file} in ${theme}: a hex colour`)
      const ratio = contrastWithWhite(hex)
      assert.ok(ratio >= 4.5, `${file} in ${theme}: white on ${hex} is ${ratio.toFixed(2)}:1`)
    }
  }
})
