/* global describe, it, expect */
// A tagged suite followed by an untagged one: the second must not inherit the first's tags.
describe('Tagged', { tags: ['@a'] }, () => {
  it('one', () => {
    expect(true).to.equal(true);
  });
});

describe('Plain', () => {
  it('two', () => {
    expect(true).to.equal(true);
  });
});
