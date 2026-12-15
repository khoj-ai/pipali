// Find in page component with Cmd/Ctrl+F support.
//
// Cross conversation search also opens this when jump into a conversation for search.
// Searches for words in any order, "quoted phrases" as written, consistent with global search.
// Matches are Ranges, so the page's DOM is never rewritten.

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FindBar } from './FindBar';
import { parseConversationSearch } from '../../shared/conversation-search';
import { clearMatches, findTermRanges, paintMatches, scrollToRange } from '../utils/find-matches';

const PAGE_FIND_HIGHLIGHT = 'page-find';

export interface FindRequest {
    /** The query to find; none keeps the one in the bar */
    query?: string;
    /** New for every request, so asking again refocuses the bar and lands on the best match */
    id: number;
}

interface FindInPageProps {
    request: FindRequest;
    /** Changes whenever the page's content may have, so its matches are found again */
    contentKey: unknown;
    onClose: () => void;
    containerSelector?: string;
}

interface Found {
    root: Element;
    ranges: Range[];
    index: number;
    /** Bring the active match into view */
    reveal: boolean;
}

export function FindInPage({ request, contentKey, onClose, containerSelector = '.main-content' }: FindInPageProps) {
    const { t } = useTranslation();
    const [query, setQuery] = useState(request.query ?? '');
    const [found, setFound] = useState<Found | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    // A new query lands on its best match as soon as there is one, which may be only once the
    // conversation it opened has loaded. Content changing after that keeps the reader's place.
    const landingRef = useRef(true);

    useEffect(() => {
        if (request.query !== undefined) setQuery(request.query);
        landingRef.current = true;
        inputRef.current?.focus();
        inputRef.current?.select();
    }, [request]);

    useEffect(() => {
        const timer = setTimeout(() => {
            const root = document.querySelector(containerSelector);
            const terms = parseConversationSearch(query).terms;
            if (!root || terms.length === 0) {
                setFound(null);
                return;
            }
            const { ranges, best } = findTermRanges(root, terms);
            const landing = landingRef.current && ranges.length > 0;
            if (landing) landingRef.current = false;
            setFound(previous => {
                // Ranges follow their text as the page changes, so the active match is kept by
                // where it is rather than its index, which shifts when earlier messages load
                const was = previous?.ranges[previous.index];
                const kept = was ? ranges.findIndex(range => range.startContainer === was.startContainer && range.startOffset === was.startOffset) : -1;
                return {
                    root,
                    ranges,
                    index: landing ? best : kept >= 0 ? kept : Math.min(previous?.index ?? 0, Math.max(0, ranges.length - 1)),
                    reveal: landing,
                };
            });
        }, 150);
        return () => clearTimeout(timer);
    }, [query, contentKey, request, containerSelector]);

    useEffect(() => {
        if (!found) return;
        const active = found.ranges[found.index];
        paintMatches(found.root, found.ranges, active, PAGE_FIND_HIGHLIGHT);
        if (active && found.reveal) scrollToRange(active, found.root);
        return () => clearMatches(found.root, PAGE_FIND_HIGHLIGHT);
    }, [found]);

    const total = found?.ranges.length ?? 0;
    const step = (by: number) => setFound(current => current && current.ranges.length > 0
        ? { ...current, index: (current.index + by + current.ranges.length) % current.ranges.length, reveal: true }
        : current);

    return (
        <FindBar
            query={query}
            onQueryChange={(next) => {
                landingRef.current = true;
                setQuery(next);
            }}
            placeholder={t('findInPage.placeholder')}
            current={found?.index ?? 0}
            total={total}
            onNext={() => step(1)}
            onPrevious={() => step(-1)}
            onClose={onClose}
            inputRef={inputRef}
        />
    );
}
