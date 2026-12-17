/**
 * Steps as the chat shows them, for the history the client loads on opening a conversation.
 *
 * Stored steps also carry what only the model reads (its raw output, the memory catalogue,
 * usage) and every image a tool returned, inline as base64. A long-lived routine piles up
 * a hundred megabytes of these. The chat leaves them out and fetches an image by its link
 * when a step showing it is opened.
 */

import type { ATIFStep } from './atif.types';
import { isBase64Image, type ContentItem } from '../images';

/** The step extras buildChatHistory reads */
const CHAT_STEP_EXTRAS = ['kind', 'memory_paths', 'is_compaction'];

function isLinkableImage(item: ContentItem): boolean {
    return isBase64Image(item) && !!item.mime_type?.startsWith('image/');
}

/** A step's images in the order its chat view numbers their links */
export function stepImages(step: ATIFStep): ContentItem[] {
    return (step.observation?.results ?? []).flatMap(result =>
        Array.isArray(result.content) ? result.content.filter(isLinkableImage) : []);
}

export function chatViewStep(conversationId: string, step: ATIFStep): ATIFStep {
    const { metrics: _metrics, extra, observation, ...shown } = step;
    let image = 0;
    const linkImage = (item: ContentItem): ContentItem => isLinkableImage(item)
        ? { type: 'image', mime_type: item.mime_type!, url: `/api/chat/${conversationId}/steps/${step.step_id}/images/${image++}` }
        : item;

    const chatExtra = Object.fromEntries(Object.entries(extra ?? {}).filter(([key]) => CHAT_STEP_EXTRAS.includes(key)));
    return {
        ...shown,
        ...(observation && {
            observation: {
                results: observation.results.map(result => Array.isArray(result.content)
                    ? { ...result, content: result.content.map(linkImage) }
                    : result),
            },
        }),
        ...(Object.keys(chatExtra).length > 0 && { extra: chatExtra }),
    };
}
