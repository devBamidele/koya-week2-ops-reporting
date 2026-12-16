// Claude proposes, code checks: every number Claude cites must match the data it was given.
const asked = $('Pick New Periods').all();
const reports = Object.fromEntries($('Build Reports').all().map((i) => [i.json.period_key, i.json]));
return $input.all().map((out, idx) => {
  const k = out.pairedItem && typeof out.pairedItem.item === 'number' ? out.pairedItem.item : idx;
  const src = asked[k].json;
  let res;
  try {
    res = verifyInsights(out.json, reports[src.period_key].claude_input);
  } catch (e) {
    // Never let one odd answer stop the run: treat it as no insight, keep the metrics, alert.
    res = { status: 'unavailable', content: null, verification: { reason: `checker could not read the answer: ${e.message}` } };
  }
  return { json: { period_key: src.period_key, fingerprint: src.fingerprint, ...res } };
});
