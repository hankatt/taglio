// Liquid glass for taglio's own controls, and how they come and go.
//
// The glass frosts what's behind it. Chrome can also run an SVG filter on the
// backdrop, so there the page bends along the glass's edge, as through a
// rounded piece of it, with the colours parting a little. Safari and Firefox
// accept the filter but draw nothing, so they keep the frost.

const REFRACTS = typeof navigator !== 'undefined' && 'userAgentData' in navigator
const PLAIN = '(prefers-reduced-transparency: reduce), (prefers-contrast: more)'
const STILL = '(prefers-reduced-motion: reduce)'
const matches = (query) => window.matchMedia(query).matches

// The furthest the page moves behind the edge, in pixels, twice over, and how
// much further green and blue go than red.
const SCALE = 40
const SPREAD = [1, 1.05, 1.1]

// The push for each pixel of a w by h piece of glass, at half size: red is
// sideways and green up or down, with 128 for none. It's strongest at the very
// edge and gone a third of the height in, so the text lies on clear glass.
export function bend(w, h, radius) {
  const cw = Math.ceil(w / 2)
  const ch = Math.ceil(h / 2)
  const data = new Uint8ClampedArray(cw * ch * 4)
  const r = Math.min(radius, w / 2, h / 2)
  const band = Math.min(20, w / 2, h * 0.3)
  const strength = Math.min(1, 0.35 + h / 120)
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const px = x * 2 + 1 - w / 2
      const py = y * 2 + 1 - h / 2
      const qx = Math.abs(px) - (w / 2 - r)
      const qy = Math.abs(py) - (h / 2 - r)
      const corner = qx > 0 && qy > 0
      const l = corner ? Math.hypot(qx, qy) : Math.max(qx, qy)
      const nx = corner ? (qx / l) * Math.sign(px) : qx > qy ? Math.sign(px) : 0
      const ny = corner ? (qy / l) * Math.sign(py) : qx > qy ? 0 : Math.sign(py)
      const depth = r - l
      const push = depth < 0 ? 0 : strength * (1 - Math.min(1, depth / band)) ** 2
      const i = (y * cw + x) * 4
      data[i] = 128 - nx * push * 127
      data[i + 1] = 128 - ny * push * 127
      data[i + 2] = 128
      data[i + 3] = 255
    }
  }
  return { data, cw, ch }
}

// One filter per size, made when first needed. Resolves to its id, or null
// where the page's security policy won't load the picture it needs.
const filters = new Map()
let svg = null
function filterFor(w, h, radius) {
  const id = `taglio-glass-${w}-${h}-${radius}`
  if (filters.has(id)) return filters.get(id)
  const { data, cw, ch } = bend(w, h, radius)
  const canvas = document.createElement('canvas')
  canvas.width = cw
  canvas.height = ch
  canvas.getContext('2d').putImageData(new ImageData(data, cw, ch), 0, 0)
  const url = canvas.toDataURL()
  const only = (c) => [0, 1, 2].map((row) => [0, 1, 2, 3, 4].map((col) => (row === c && col === c ? 1 : 0)).join(' ')).join(' ') + ' 0 0 0 1 0'
  const ready = new Promise((resolve) => {
    const picture = new Image()
    picture.onerror = () => resolve(null)
    picture.onload = () => {
      if (!svg) {
        svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
        svg.dataset.taglio = ''
        svg.setAttribute('aria-hidden', 'true')
        // display: none would switch the filters off.
        Object.assign(svg.style, { position: 'absolute', width: '0', height: '0', overflow: 'hidden' })
        document.body.appendChild(svg)
      }
      const holder = document.createElementNS('http://www.w3.org/2000/svg', 'g')
      holder.innerHTML =
        `<filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">` +
        `<feImage href="${url}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>` +
        SPREAD.map((k, c) =>
          `<feDisplacementMap in="SourceGraphic" in2="map" scale="${SCALE * k}" xChannelSelector="R" yChannelSelector="G" result="bent${c}"/>` +
          `<feColorMatrix in="bent${c}" type="matrix" values="${only(c)}" result="only${c}"/>`
        ).join('') +
        '<feBlend in="only0" in2="only1" mode="screen" result="two"/><feBlend in="two" in2="only2" mode="screen"/></filter>'
      svg.appendChild(holder.firstChild)
      resolve(id)
    }
    picture.src = url
  })
  filters.set(id, ready)
  return ready
}

const frost = (el, blur, id) => {
  const value = `blur(${blur}px)${id ? ` url(#${id})` : ''} saturate(160%)`
  el.style.setProperty('-webkit-backdrop-filter', value)
  el.style.setProperty('backdrop-filter', value)
}

const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => entries.forEach((e) => e.target.isConnected && shape(e.target)))
const pieces = new WeakMap()
async function shape(el) {
  const { radius, blur } = pieces.get(el)
  const w = el.offsetWidth
  const h = el.offsetHeight
  if (!w || !h) return
  const id = await filterFor(w, h, radius)
  if (id && el.offsetWidth === w && el.offsetHeight === h) frost(el, blur, id)
}

// Turns an element into glass. `tint` is the colour in it, `blur` how frosted
// it is in Chrome, where the bent edge needs clearer glass to show.
export function glass(el, { tint, solid, radius, blur = 4.5, shadow = '0 10px 30px rgba(0,0,0,.3)' }) {
  Object.assign(el.style, { borderRadius: `${radius}px`, border: '0' })
  if (matches(PLAIN)) {
    Object.assign(el.style, { background: solid, boxShadow: `inset 0 0 0 1px rgba(255,255,255,.35), ${shadow}` })
    return el
  }
  Object.assign(el.style, {
    background: `radial-gradient(120% 70% at 25% 0%, rgba(255,255,255,.05), transparent 60%), ${tint}`,
    // The light comes from the top left: a lit rim there, a fainter one
    // opposite, a hairline all round and a soft glow inside.
    boxShadow: [
      'inset 1px 1px 1px -.5px rgba(255,255,255,.34)',
      'inset -1px -1px 1px -.5px rgba(255,255,255,.18)',
      'inset 0 0 0 .5px rgba(255,255,255,.1)',
      'inset 0 0 14px rgba(255,255,255,.06)',
      shadow
    ].join(', ')
  })
  frost(el, REFRACTS ? blur : Math.max(blur, 12))
  if (REFRACTS && sized) {
    pieces.set(el, { radius, blur })
    sized.observe(el)
  }
  return el
}

// How an element's width and height go as it arrives: it grows out, goes once
// a little past its size, wider than it's tall, and settles. `from` is the size
// it starts at and `over` how far past it goes.
export function jelly(from, over, steps = 30) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps
    const size = from + (1 - from) * (1 - (1 - Math.min(1, t / 0.45)) ** 3)
    const u = Math.max(0, (t - 0.3) / 0.7)
    const past = i === steps ? 0 : over * Math.sin(Math.PI * u) * (1 - u) * 1.7
    return { x: size * (1 + past), y: size * (1 + past * 0.3), opacity: Math.min(1, t / 0.25) }
  })
}

// Coloured glass, for the pencil, after the tinted glass buttons in iOS: an
// even colour the page shows through a little, and a thin edge that catches the
// light at the top left and the bottom right. Any shading inside it would make
// it a ball. Under a press it grows and brightens a little.
export function tinted(el, { rgb, solid, radius, shadow }) {
  glass(el, { tint: `rgba(${rgb},.78)`, solid, radius, blur: 3, shadow })
  if (!matches(PLAIN)) {
    Object.assign(el.style, {
      background: `rgba(${rgb},.78)`,
      boxShadow: [
        'inset .75px .75px .5px -.25px rgba(255,255,255,.5)',
        'inset -.75px -.75px .5px -.25px rgba(255,255,255,.3)',
        'inset 0 0 0 .5px rgba(255,255,255,.1)',
        shadow
      ].join(', ')
    })
  }
  if (matches(STILL)) return el
  Object.assign(el.style, { transition: 'scale 220ms cubic-bezier(.3, 1.3, .5, 1), filter 220ms ease' })
  const press = (down) => () => Object.assign(el.style, { scale: down ? '1.06' : '', filter: down ? 'brightness(1.1)' : '' })
  el.addEventListener('pointerdown', press(true))
  for (const end of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(end, press(false))
  return el
}

export function arrive(el, { from = 0.5, over = 0.03, origin = '50% 50%', duration = 480 } = {}) {
  if (matches(STILL)) return el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 })
  return el.animate(
    jelly(from, over).map(({ x, y, opacity }) => ({ transform: `scale(${x.toFixed(4)}, ${y.toFixed(4)})`, transformOrigin: origin, opacity })),
    { duration }
  )
}

// Takes an element away: it's drawn back in and removed. It can't be pressed or
// focused on the way.
export function leave(el, { to = 0.5, origin = '50% 50%', duration = 200 } = {}) {
  el.inert = true
  el.style.pointerEvents = 'none'
  const gone = matches(STILL)
    ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' })
    : el.animate(
        [
          { transform: 'scale(1, 1)', transformOrigin: origin, opacity: 1 },
          { transform: `scale(${to}, ${to})`, transformOrigin: origin, opacity: 0 }
        ],
        { duration, easing: 'cubic-bezier(.4, 0, .8, .6)', fill: 'forwards' }
      )
  const remove = () => el.remove()
  gone.finished.then(remove, remove)
}

// Moves an element that was `dy` pixels away to where it now is.
export function settle(el, dy) {
  if (!dy || matches(STILL)) return
  el.animate(
    Array.from({ length: 25 }, (_, i) => {
      const t = i / 24
      return { transform: `translateY(${i === 24 ? 0 : (dy * (1 - t) ** 3).toFixed(2)}px)` }
    }),
    { duration: 360 }
  )
}
