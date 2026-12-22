import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bend, jelly } from '../client/glass.js'

test('the glass bends at its edge and is clear in the middle', () => {
  const { data, cw, ch } = bend(200, 44, 22)
  const at = (x, y) => [...data.slice((y * cw + x) * 4, (y * cw + x) * 4 + 2)]
  assert.deepEqual(at(cw / 2, ch / 2), [128, 128])
  assert.ok(at(0, ch / 2)[0] > 180, 'the left edge pushes one way')
  assert.ok(at(cw - 1, ch / 2)[0] < 76, 'the right edge the other')
  assert.ok(at(cw / 2, 0)[1] > 180 && at(cw / 2, ch - 1)[1] < 76)
})

test('a piece arrives a little past its size, once, and ends as it is', () => {
  const steps = jelly(0.5, 0.03)
  assert.deepEqual(steps.at(-1), { x: 1, y: 1, opacity: 1 })
  assert.equal(steps[0].opacity, 0)
  const widest = Math.max(...steps.map((s) => s.x))
  assert.ok(widest > 1.015 && widest < 1.04, String(widest))
  const top = steps.findIndex((s) => s.x === widest)
  // Up to its widest, then down to its size, with no second swing.
  assert.ok(steps.every((s, i) => !i || (i <= top ? s.x >= steps[i - 1].x : s.x <= steps[i - 1].x)))
})
