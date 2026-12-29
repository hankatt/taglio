import { test } from 'node:test'
import assert from 'node:assert/strict'
import { difference, takeBack, writeText } from '../client/text.js'

const nodes = (...texts) => texts.map((data) => ({ data }))
const all = (list) => list.map((n) => n.data)

test('new text goes in the node where the change starts', () => {
  for (const [before, after, want] of [
    [['Hello ', 'Bob', '!'], 'Hello Ann!', ['Hello ', 'Ann', '!']],
    [['Hello ', 'Bob', '!'], 'Hi Bob!', ['Hi ', 'Bob', '!']],
    [['Hello ', 'Bob', '!'], 'Hello Bob!!', ['Hello ', 'Bob', '!!']],
    [['Hello ', 'Bob', '!'], 'Goodbye', ['Goodbye', '', '']],
    [['Hello ', 'Bob', '!'], '', ['', '', '']],
    [['', 'Buy'], 'Buy now', ['', 'Buy now']],
    [['aaa'], 'aa', ['aa']],
    [['Hej 👋'], 'Hej 👍', ['Hej 👍']]
  ]) {
    const list = nodes(...before)
    const wrote = writeText(list, after)
    assert.deepEqual(all(list), want)
    takeBack(wrote)
    assert.deepEqual(all(list), before)
  }
})

test('text the page changed since is left alone', () => {
  const list = nodes('Hello ', 'Bob')
  const wrote = writeText(list, 'Hi')
  list[0].data = 'Welcome '
  takeBack(wrote)
  assert.deepEqual(all(list), ['Welcome ', 'Bob'])
})

test('a typed non-breaking space becomes a plain one, and an old one is kept', () => {
  assert.equal(difference('Buy', 'Buy\u00a0now').text, ' now')
  const list = nodes('10\u00a0kr')
  writeText(list, '20\u00a0kr')
  assert.deepEqual(all(list), ['20\u00a0kr'])
})
