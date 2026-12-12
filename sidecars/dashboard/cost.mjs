// Per-generation cost (compute-on-write).
//
// A price is `{ base: [input, cacheRead, cacheWrite, output], tiers: [{ min, price: [...] }] }`,
// USD per 1M tokens. `tiers` are sorted by `min` ascending. Long-context pricing is a cliff:
// once a single request's prompt (input + cacheRead + cacheWrite) reaches `min`, the WHOLE
// request (all four token classes) is billed with that tier's price, not only the excess.

export function pickPrice(price, promptTokens) {
  let p = price.base;
  for (const tier of price.tiers || []) {
    if (promptTokens >= tier.min) p = tier.price;
  }
  return p;
}

/** USD cost of one generation, or null when the model has no known price. */
export function computeGenerationCost(price, gen) {
  if (!price || !Array.isArray(price.base)) return null;
  const inp = Number(gen.inputTokens || 0);
  const cr = Number(gen.cacheReadTokens || 0);
  const cw = Number(gen.cacheWriteTokens || 0);
  const out = Number(gen.outputTokens || 0);
  const p = pickPrice(price, inp + cr + cw);
  return (inp * p[0] + cr * p[1] + cw * p[2] + out * p[3]) / 1e6;
}

/** Accumulate a generation's cost into a bucket. `cost === null` means unpriced. */
export function addCostToBucket(bucket, gen, cost) {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return;
  bucket.costUsd += cost;
  bucket.costTokens += Number(gen.totalTokens || 0);
}
