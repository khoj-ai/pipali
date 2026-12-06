/**
 * Model pricing helpers for calculating API costs (USD per million tokens)
 */

export interface PricingConfig {
    inputCostPerMillion?: number | null;
    outputCostPerMillion?: number | null;
    cacheReadCostPerMillion?: number | null;
    cacheWriteCostPerMillion?: number | null;
}

/** Calculate the USD cost of a chat turn from DB pricing, or 0 when unpriced. */
export function calculateCost(
    inputTokens: number = 0,
    outputTokens: number = 0,
    cacheReadTokens: number = 0,
    cacheWriteTokens: number = 0,
    thoughtTokens: number = 0,
    dbPricing?: PricingConfig,
): number {
    if (dbPricing?.inputCostPerMillion == null || dbPricing?.outputCostPerMillion == null) {
        return 0;
    }

    const inputCostPerMillion = dbPricing.inputCostPerMillion;
    const outputCostPerMillion = dbPricing.outputCostPerMillion;
    const cacheReadCostPerMillion = dbPricing.cacheReadCostPerMillion ?? 0;
    const cacheWriteCostPerMillion = dbPricing.cacheWriteCostPerMillion ?? 0;

    const inputCost = inputCostPerMillion * (inputTokens / 1e6);
    const outputCost = outputCostPerMillion * (outputTokens / 1e6);
    const cachedReadCost = cacheReadCostPerMillion * (cacheReadTokens / 1e6);
    const cacheWriteCost = cacheWriteCostPerMillion * (cacheWriteTokens / 1e6);
    const thoughtCost = outputCostPerMillion * (thoughtTokens / 1e6);

    return inputCost + outputCost + cachedReadCost + cacheWriteCost + thoughtCost;
}
