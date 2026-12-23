import { apiFetch } from './api';
import type { EmailRecipient } from '../../shared';

async function read<T>(res: Response): Promise<T> {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `Request failed: ${res.status}`);
    return data as T;
}

const request = async (path: string, init: RequestInit) =>
    read(await apiFetch(`/api/email-recipients${path}`, init));

/** Undefined if the platform has no recipients endpoint. One that does lists none as an empty array */
export async function listEmailRecipients(): Promise<EmailRecipient[] | undefined> {
    const res = await apiFetch('/api/email-recipients');
    if (res.status === 404) return undefined;
    return (await read<{ recipients: EmailRecipient[] }>(res)).recipients;
}

type Approval = Record<string, string>;

const write = (method: string, approval: Approval, body?: object): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json', ...approval },
    body: body && JSON.stringify(body),
});

/** Adds an address and emails its owner to approve. Adding a pending address again resends that email */
export const addEmailRecipient = (email: string, approval: Approval) =>
    request('', write('POST', approval, { email }));

export const setEmailAutoApprove = (id: string, autoApprove: boolean, approval: Approval) =>
    request(`/${id}`, write('PATCH', approval, { autoApprove }));

export const removeEmailRecipient = (id: string, approval: Approval) =>
    request(`/${id}`, write('DELETE', approval));
