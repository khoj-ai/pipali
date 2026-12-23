import type { ChatModelInfo, ChatModelTier } from '../types';
import { PLATFORM_AUTO_MODEL, PLATFORM_TIER_MODELS } from '../../shared';

type ModelSection = { key: 'auto' | 'tiers' | ChatModelTier | 'other'; models: ChatModelInfo[] };

const TIERS = ['flagship', 'balanced', 'lite'] as const;

/** The platform's entry for a whole tier, as opposed to a model in it */
export const isTierEntry = (model: ChatModelInfo) => model.tier !== null && model.name === PLATFORM_TIER_MODELS[model.tier];

/**
 * Auto gets a section of its own, whatever tier the platform lists it under, and
 * models without a tier, like local ones, share the last. The rest group by tier,
 * unless each is a tier's own entry: those name their tier already, so they share
 * one section with no header.
 */
export function modelSections(models: ChatModelInfo[]): ModelSection[] {
    const keyOf = (model: ChatModelInfo) => model.name === PLATFORM_AUTO_MODEL ? 'auto' : model.tier ?? 'other';
    const section = (key: ModelSection['key']): ModelSection => ({ key, models: models.filter(model => keyOf(model) === key) });
    const tierSections = TIERS.map(section);
    const tiered = tierSections.flatMap(({ models }) => models);
    return [
        section('auto'),
        ...(tiered.every(isTierEntry) ? [{ key: 'tiers' as const, models: tiered }] : tierSections),
        section('other'),
    ].filter(({ models }) => models.length > 0);
}
