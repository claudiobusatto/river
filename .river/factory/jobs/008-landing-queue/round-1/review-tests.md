VERDICT: CHANGES
- engine/test/landing.test.ts: expect(find(f('a'), f('a', 'b'), f('a'), `${f('a')}\ntest.skip('b', () => {})`)).toHaveLength(1)
- engine/test/landing.test.ts: expect(find(f('a'), `${f('a')}\ntest.skip('b')`, f('a', 'c'), `${f('a', 'c')}\ntest.skip('b')`)).toEqual([])
- engine/test/landing.test.ts: c.repo.write(c.tree, { 'a.test.ts': t('a', 'job', 'main').replace('test(', 'test.skip(') })
- engine/test/landing.test.ts: expect(c.inspect().tests).toEqual(["a.test.ts: test.skip('a', () => {})"])
