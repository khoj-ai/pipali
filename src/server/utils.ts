import path from 'path';
import os from 'os';

const maxIterations = parseInt(process.env.PIPALI_RESEARCH_ITERATIONS || '1000', 10);

// Linux is typically case-sensitive, macOS/Windows are case-insensitive.
const isCaseInsensitiveFS = process.platform === 'darwin' || process.platform === 'win32';

function getDefaultUser() {
    return {
        email: 'admin@localhost',
    };
}

function getMigrationsFolder(): string {
    // In Tauri desktop app mode, the server resources directory is provided
    // so we can read migrations from there.
    if (process.env.PIPALI_SERVER_RESOURCE_DIR) {
        return path.join(process.env.PIPALI_SERVER_RESOURCE_DIR, 'drizzle');
    }
    return `${process.cwd()}/drizzle`;
}

/** Easter egg phrases that re-trigger the first-conversation onboarding prompt */
function isFirstRunEasterEgg(message: string): boolean {
    return /^(we have(n'?t| not) been properly introduced|(hi,?\s+)?i('?m| am) new here)[\s!.?]*$/i.test(message.trim());
}

/**
 * Expand ~ to home directory in a path.
 */
function expandPath(inputPath: string): string {
    if (inputPath.startsWith('~/')) {
        return path.join(os.homedir(), inputPath.slice(2));
    }
    if (inputPath === '~') {
        return os.homedir();
    }
    return inputPath;
}

/**
 * Expand paths in an array
 */
function expandPaths(paths: string[]): string[] {
    return paths.map(expandPath);
}

/** A name the owner will recognise in Settings when deciding what to revoke. */
function describeDevice(userAgent: string): string {
    if (/iPhone/i.test(userAgent)) return 'iPhone';
    if (/iPad/i.test(userAgent)) return 'iPad';
    if (/Android/i.test(userAgent)) return /Mobile/i.test(userAgent) ? 'Android phone' : 'Android tablet';
    if (/Macintosh/i.test(userAgent)) return 'Mac';
    if (/Windows/i.test(userAgent)) return 'Windows PC';
    if (/Linux/i.test(userAgent)) return 'Linux';
    return 'Device';
}

export { getDefaultUser, getMigrationsFolder, maxIterations, isFirstRunEasterEgg, isCaseInsensitiveFS, expandPath, expandPaths, describeDevice };