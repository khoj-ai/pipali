import { describe, expect, test } from 'bun:test';
import { modelSections } from '../../src/client/utils/model-sections';
import type { ChatModelInfo, ChatModelTier } from '../../src/client/types';

let nextId = 1;
const model = (name: string, tier: ChatModelTier | null): ChatModelInfo => ({
    id: nextId++, name, tier, friendlyName: null, modelType: 'openai',
    inputCostPerMillion: null, outputCostPerMillion: null, tagline: null, costTier: null, recommended: false,
});
const sectionKeys = (models: ChatModelInfo[]) => modelSections(models).map(s => [s.key, s.models.map(m => m.name)]);

const auto = model('pipali:auto', 'flagship');
const tierEntries = [model('pipali:flagship', 'flagship'), model('pipali:balanced', 'balanced'), model('pipali:lite', 'lite')];

describe('model selector sections', () => {
    test('tier entries share one headerless section, apart from Auto and local models', () => {
        expect(sectionKeys([auto, ...tierEntries, model('local-llm', null)])).toEqual([
            ['auto', ['pipali:auto']],
            ['tiers', ['pipali:flagship', 'pipali:balanced', 'pipali:lite']],
            ['other', ['local-llm']],
        ]);
    });

    test('a model within a tier groups every tier under its header', () => {
        expect(sectionKeys([auto, ...tierEntries, model('big', 'flagship'), model('local-llm', null)])).toEqual([
            ['auto', ['pipali:auto']],
            ['flagship', ['pipali:flagship', 'big']],
            ['balanced', ['pipali:balanced']],
            ['lite', ['pipali:lite']],
            ['other', ['local-llm']],
        ]);
    });
});
