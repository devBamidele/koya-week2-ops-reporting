// Only periods whose numbers changed since the last analysis go to Claude.
const have = new Set($('Find Cached Insights').all().map((i) => i.json && i.json.fingerprint).filter(Boolean));
return $('Build Reports').all()
  .filter((i) => !have.has(i.json.fingerprint))
  .map((i) => ({ json: { period_key: i.json.period_key, fingerprint: i.json.fingerprint, prompt: i.json.prompt } }));
