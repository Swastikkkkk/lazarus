Fixed. The S2871 issue at lib/oauth.js:82 was `.sort()` with no comparator in `concatParams`. I added a comparator that reproduces the default order exactly (UTF-16 code-unit comparison, per the job's required form — not `localeCompare`):

```js
}).sort(function (a, b) {
  return a < b ? -1 : a > b ? 1 : 0
})
```

Since `Object.keys` yields strings, this is byte-for-byte the same ordering the default sort produced (and OAuth param names are ASCII, so there's no edge divergence). No algorithms, tests, or suppressions touched.

Verification: `tests/test-oauth.js` — 45/45 pass (`# pass 45 ... # ok`), and the module loads cleanly.