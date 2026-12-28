import { test, expect } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageList } from '../../src/client/components/messages/MessageList';
import type { ComposerDraft } from '../../src/client/hooks/useComposerDraft';
import type { Message } from '../../src/client/types';

const noop = () => {};

function countTrailStarts(messages: Message[], activeRunId?: string): number {
    const html = renderToStaticMarkup(
        <MessageList
            messages={messages}
            conversationId="c1"
            onDeleteMessage={noop}
            onEditMessage={noop}
            onForkConversation={noop}
            onBillingContinue={noop}
            onBillingDismiss={noop}
            onAuthSignIn={noop}
            onAuthDismiss={noop}
            onRunErrorDismiss={noop}
            draft={{} as ComposerDraft}
            isProcessing={activeRunId !== undefined}
            activeRunId={activeRunId}
        />
    );
    return html.split('trail-start').length - 1;
}

test('only the active run shows a live trail, whatever other messages are left streaming', () => {
    const messages: Message[] = ['run-1', 'run-2'].map(runId => (
        { id: runId, stableId: runId, role: 'assistant', content: '', isStreaming: true }
    ));
    expect(countTrailStarts(messages, 'run-2')).toBe(1);
    expect(countTrailStarts(messages)).toBe(0);
});
