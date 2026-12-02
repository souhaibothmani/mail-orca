// Who the composer suggests (src/people.ts), run by `orca plugin test .`.
import { assert, test } from 'orca/testing'
import * as P from './people'

test('matching: name words, address parts, accents, every word must match', () => {
  const ruben = { name: 'Rubén Van Dam', email: 'ruben.vandam@boardofinnovation.com' }
  assert.ok(P.score(ruben, 'rube') > 0)
  assert.ok(P.score(ruben, 'ruben') > 0, 'accents do not matter')
  assert.ok(P.score(ruben, 'van') > 0)
  assert.ok(P.score(ruben, 'vandam') > 0, 'a part of the address')
  assert.ok(P.score(ruben, 'board') > 0, 'the domain')
  assert.ok(P.score(ruben, 'ruben van') > 0)
  assert.equal(P.score(ruben, 'ruben smith'), 0)
  assert.equal(P.score(ruben, 'ben'), 0, 'only starts of words, not the middle')
  assert.ok(P.score(ruben, 'ruben.van') > P.score(ruben, 'van'), 'the address itself counts most')
})

test('ranking: better match first, then the people you write to, then the newest', () => {
  const index: P.Index = {}
  P.remember(index, [{ name: 'Rubi Old', email: 'rubi@old.io' }], 1, 100)
  P.remember(index, [{ name: 'Ruben Often', email: 'often@x.io' }], 3, 50)
  P.remember(index, [{ name: '', email: 'rubenx@y.io' }], 1, 200)
  P.remember(index, [{ name: 'No Reply', email: 'noreply@rub.io' }], 9, 300)
  assert.equal(index['noreply@rub.io'], undefined, 'no-reply addresses are never kept')
  assert.deepEqual(P.suggest(index, 'rube').map((p) => p.email), ['rubenx@y.io', 'often@x.io'])
  // "rub" starts rubi's address, which counts more than starting Ruben's name.
  assert.deepEqual(P.suggest(index, 'rub', 8, ['rubenx@y.io']).map((p) => p.email), ['rubi@old.io', 'often@x.io'])
  // Same match: the one you write to more comes first.
  P.remember(index, [{ name: 'Ruben Few', email: 'few@x.io' }], 1, 999)
  assert.deepEqual(P.suggest(index, 'ruben').map((p) => p.email).slice(-2), ['often@x.io', 'few@x.io'])
  // A name learnt later fills an address seen without one; an empty name never erases it.
  P.remember(index, [{ name: 'Ruben X', email: 'RUBENX@y.io' }], 1, 400)
  P.remember(index, [{ name: '', email: 'rubenx@y.io' }], 1, 500)
  assert.deepEqual(index['rubenx@y.io'], { name: 'Ruben X', email: 'rubenx@y.io', count: 3, last: 500 })
})

test('the index stays bounded: the least seen go first', () => {
  const index: P.Index = {}
  for (let i = 0; i < P.KEPT_PEOPLE + 10; i++) P.remember(index, [{ name: '', email: `p${i}@x.io` }], i < 10 ? 1 : 2, i)
  assert.equal(Object.keys(index).length, P.KEPT_PEOPLE)
  assert.equal(index['p0@x.io'], undefined)
  assert.ok(index['p10@x.io'])
})
