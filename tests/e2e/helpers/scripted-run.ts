import type { Page } from '@playwright/test';

/**
 * The mock model streams nothing, so a spec plays the server's part for one run. Events
 * published through this reach the page on its chat socket, addressed to the conversation
 * the server last spoke about. `fields` go beside `data`, where a few events keep theirs.
 */
export async function scriptRun(page: Page, runId: string): Promise<(type: string, data?: object, fields?: object) => void> {
    let publish: (event: object) => void = () => { throw new Error('No conversation to publish to yet'); };
    await page.routeWebSocket(/\/ws\/chat/, socket => {
        const server = socket.connectToServer();
        socket.onMessage(message => server.send(message));
        server.onMessage(message => {
            socket.send(message);
            const { conversationId } = JSON.parse(String(message));
            if (conversationId) publish = event => socket.send(JSON.stringify({ conversationId, runId, ...event }));
        });
    });
    return (type, data, fields) => publish({ type, data, ...fields });
}
