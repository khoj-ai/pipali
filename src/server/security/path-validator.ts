/**
 * Path validation utilities for detecting sensitive file paths.
 * Used to request user confirmation before accessing sensitive files.
 */

import path from 'path';
import os from 'os';
import { isCaseInsensitiveFS } from '../utils';
import { getActiveDatabaseDir } from '../paths';

/** Pipali's database, holding sign-in tokens, provider keys and MCP server secrets, where the app keeps it on macOS, Linux and Windows */
const DATABASE_PATH_PATTERNS: RegExp[] = [
    /[\/\\]library[\/\\]application support[\/\\]pipali[\/\\]db([\/\\]|$)/i,
    /[\/\\]\.local[\/\\]share[\/\\]pipali[\/\\]db([\/\\]|$)/,
    /[\/\\]appdata[\/\\]roaming[\/\\]pipali[\/\\]db([\/\\]|$)/i,
];

/**
 * Patterns that match sensitive file paths requiring user confirmation.
 * Includes SSH keys, credentials, system configs, etc.
 */
const SENSITIVE_PATH_PATTERNS: RegExp[] = [
    // System directories
    /^\/etc\//,
    /^\/var\/log\//,
    /^\/private\/etc\//,  // macOS
    /^\/private\/var\/log\//,  // macOS (not /private/var, which holds every user's temp folder)

    // SSH and security keys
    /[\/\\]\.ssh[\/\\]/,
    /[\/\\]\.ssh$/,
    /[\/\\]\.gnupg[\/\\]/,
    /[\/\\]\.gnupg$/,
    /[\/\\]\.gpg[\/\\]/,

    // Cloud credentials
    /[\/\\]\.aws[\/\\]/,
    /[\/\\]\.aws$/,
    /[\/\\]\.azure[\/\\]/,
    /[\/\\]\.gcloud[\/\\]/,
    /[\/\\]\.config\/gcloud[\/\\]/,

    // Package manager credentials
    /[\/\\]\.npmrc$/,
    /[\/\\]\.yarnrc$/,
    /[\/\\]\.pypirc$/,
    /[\/\\]\.netrc$/,
    /[\/\\]\.docker[\/\\]config\.json$/,

    // Environment files (may contain secrets)
    /[\/\\]\.env$/,
    /[\/\\]\.env\.[a-zA-Z]+$/,  // .env.local, .env.production, etc.

    // Keychain and credential stores
    /[\/\\]\.password-store[\/\\]/,
    /[\/\\]\.local\/share\/keyrings[\/\\]/,

    // Browser data
    /[\/\\]\.mozilla[\/\\]/,
    /[\/\\]\.config\/google-chrome[\/\\]/,
    /[\/\\]\.config\/chromium[\/\\]/,

    // Shell history (may contain secrets)
    /[\/\\]\.bash_history$/,
    /[\/\\]\.zsh_history$/,
    /[\/\\]\.history$/,
];

/**
 * Check if a file path is considered sensitive and should require user confirmation.
 *
 * @param filePath - The file path to check (absolute or relative)
 * @returns true if the path matches sensitive patterns
 */
export function isSensitivePath(filePath: string): boolean {
    const comparable = toComparable(filePath);
    return SENSITIVE_PATH_PATTERNS.some(pattern => pattern.test(comparable)) || isDatabasePath(comparable);
}

/** Whether a comparable path is in Pipali's database, where the app keeps it or wherever this server's was moved */
function isDatabasePath(comparable: string): boolean {
    if (DATABASE_PATH_PATTERNS.some(pattern => pattern.test(comparable))) return true;
    const dbDir = getActiveDatabaseDir();
    if (!dbDir) return false;
    const relative = path.relative(toComparable(dbDir), comparable);
    return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * The path with ~ expanded, lowercased where the filesystem ignores case, so it meets the
 * lowercase patterns however it is cased.
 */
function toComparable(filePath: string): string {
    const normalizedPath = path.normalize(filePath);
    const expandedPath = normalizedPath.startsWith('~/')
        ? path.join(os.homedir(), normalizedPath.slice(2))
        : normalizedPath === '~'
            ? os.homedir()
            : normalizedPath;
    return isCaseInsensitiveFS ? expandedPath.toLowerCase() : expandedPath;
}

/**
 * Whether a path may lead to another host: on Windows, any path opening with two separators
 * but a drive's long form (\\?\C:\). Resolving one connects, and signs in, to that host.
 */
export function isNetworkPath(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
    if (platform !== 'win32') return false;
    const p = filePath.replaceAll('/', '\\');
    return p.startsWith('\\\\') && !/^\\\\[?.]\\[a-z]:(\\|$)/i.test(p);
}

/**
 * Get a human-readable description of why a path is sensitive.
 *
 * @param filePath - The file path to describe
 * @returns Description of the sensitive path type, or null if not sensitive
 */
export function getSensitivePathReason(filePath: string): string | null {
    const expandedPath = toComparable(filePath);

    if (/[\/\\]\.ssh[\/\\]|[\/\\]\.ssh$/.test(expandedPath)) {
        return 'SSH keys and configuration';
    }
    if (/[\/\\]\.gnupg[\/\\]|[\/\\]\.gnupg$|[\/\\]\.gpg[\/\\]/.test(expandedPath)) {
        return 'GPG keys and configuration';
    }
    if (/[\/\\]\.aws[\/\\]|[\/\\]\.aws$/.test(expandedPath)) {
        return 'AWS credentials and configuration';
    }
    if (/[\/\\]\.azure[\/\\]/.test(expandedPath)) {
        return 'Azure credentials';
    }
    if (/[\/\\]\.gcloud[\/\\]|[\/\\]\.config\/gcloud[\/\\]/.test(expandedPath)) {
        return 'Google Cloud credentials';
    }
    if (/^\/etc\/|^\/private\/etc\//.test(expandedPath)) {
        return 'system configuration files';
    }
    if (/^\/var\/log\/|^\/private\/var\/log\//.test(expandedPath)) {
        return 'system log files';
    }
    if (/[\/\\]\.npmrc$|[\/\\]\.yarnrc$|[\/\\]\.pypirc$/.test(expandedPath)) {
        return 'package manager credentials';
    }
    if (/[\/\\]\.netrc$/.test(expandedPath)) {
        return 'network credentials (.netrc)';
    }
    if (/[\/\\]\.docker[\/\\]config\.json$/.test(expandedPath)) {
        return 'Docker registry credentials';
    }
    if (/[\/\\]\.env$|[\/\\]\.env\.[a-zA-Z]+$/.test(expandedPath)) {
        return 'environment variables (may contain secrets)';
    }
    if (/[\/\\]\.password-store[\/\\]/.test(expandedPath)) {
        return 'password store';
    }
    if (isDatabasePath(expandedPath)) {
        return "Pipali's database (may contain secrets)";
    }
    if (/[\/\\]\.bash_history$|[\/\\]\.zsh_history$|[\/\\]\.history$/.test(expandedPath)) {
        return 'shell history (may contain secrets)';
    }
    if (/[\/\\]\.mozilla[\/\\]|[\/\\]\.config\/google-chrome[\/\\]|[\/\\]\.config\/chromium[\/\\]/.test(expandedPath)) {
        return 'browser data';
    }

    return null;
}
