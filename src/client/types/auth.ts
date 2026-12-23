// Auth-related types

export interface PlatformUser {
    id: string;
    email: string;
    name?: string;
    profilePictureUrl?: string | null;
    isServerOwner?: boolean;
    /** Admins of their active organization manage its billing */
    isOrgAdmin?: boolean;
}

export interface AuthStatus {
    anonMode: boolean;
    authenticated: boolean;
    user: PlatformUser | null;
    version?: string;
}
