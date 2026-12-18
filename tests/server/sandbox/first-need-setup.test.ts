/**
 * On Windows the sandbox needs a one-time setup, behind a UAC prompt. The first command that
 * needs it raises that prompt, once, and a "no" is not asked again. A sandbox that is only
 * starting or restarting does not need it, and commands on any platform wait for it.
 *
 * The runtime's failure to start is produced by making its initialize throw, the way it does
 * before the sandbox account exists, and setup stands in for the install behind the prompt.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { SandboxManager, type WindowsInstallResult } from '@anthropic-ai/sandbox-runtime';
import { getDefaultConfig } from '../../../src/server/sandbox/config';
import {
    initializeSandbox,
    initializeSandboxWithConfig,
    isSandboxActive,
    setUpSandboxOnFirstNeed,
    setUpWindowsSandbox,
} from '../../../src/server/sandbox';

const realInitialize = SandboxManager.initialize;
const realDataDir = process.env.PIPALI_DATA_DIR;
let dataDir: string;

async function startWithoutSetup() {
    SandboxManager.initialize = async () => {
        throw new Error('Sandbox dependencies not available: Sandbox user is not provisioned');
    };
    await initializeSandboxWithConfig(getDefaultConfig());
}

describe('Windows sandbox setup on first need', () => {
    beforeEach(async () => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipali-first-need-'));
        process.env.PIPALI_DATA_DIR = dataDir;
        await startWithoutSetup();
    });

    afterEach(async () => {
        SandboxManager.initialize = realInitialize;
        globalThis.__pipaliUnitDb = undefined;
        await initializeSandboxWithConfig({ ...getDefaultConfig(), enabled: false });
        if (realDataDir === undefined) delete process.env.PIPALI_DATA_DIR;
        else process.env.PIPALI_DATA_DIR = realDataDir;
        fs.rmSync(path.join(dataDir, 'sandbox-setup-declined'), { force: true });
        fs.rmdirSync(dataDir);
    });

    test('commands arriving together raise one prompt, and a no is not asked again', async () => {
        let prompts = 0;
        const declined = async () => {
            prompts++;
            await Bun.sleep(10);
            return { cancelled: true };
        };

        await setUpSandboxOnFirstNeed({ platform: 'darwin', setUp: declined });
        expect(prompts).toBe(0);

        await Promise.all([
            setUpSandboxOnFirstNeed({ platform: 'win32', setUp: declined }),
            setUpSandboxOnFirstNeed({ platform: 'win32', setUp: declined }),
        ]);
        expect(prompts).toBe(1);

        await setUpSandboxOnFirstNeed({ platform: 'win32', setUp: declined });
        expect(prompts).toBe(1);
        expect(isSandboxActive()).toBe(false);
    });

    test('commands wait for the prompt to be answered, not for the profile grant after it', async () => {
        let prompts = 0;
        const grant = Promise.withResolvers<void>();
        const granted = Promise.withResolvers<void>();
        const approved = async (onElevated: () => void) => {
            prompts++;
            onElevated();
            await grant.promise;
            SandboxManager.initialize = async () => {};
            await initializeSandboxWithConfig(getDefaultConfig());
            granted.resolve();
            return { cancelled: false };
        };

        // Both go on to ask for confirmation while the grant runs, and neither prompts again
        await setUpSandboxOnFirstNeed({ platform: 'win32', setUp: approved });
        await setUpSandboxOnFirstNeed({ platform: 'win32', setUp: approved });
        expect(prompts).toBe(1);
        expect(isSandboxActive()).toBe(false);

        grant.resolve();
        await granted.promise;
        expect(isSandboxActive()).toBe(true);
    });

    test('a setup that brings the sandbox up is not remembered, so a later breakage is repaired', async () => {
        let prompts = 0;
        const approved = async () => {
            prompts++;
            SandboxManager.initialize = async () => {};
            await initializeSandboxWithConfig(getDefaultConfig());
            return { cancelled: false };
        };

        await setUpSandboxOnFirstNeed({ platform: 'win32', setUp: approved });
        expect(isSandboxActive()).toBe(true);

        // An update that needs the setup redone stops the sandbox again
        await startWithoutSetup();
        await setUpSandboxOnFirstNeed({ platform: 'win32', setUp: approved });
        expect(prompts).toBe(2);
        expect(isSandboxActive()).toBe(true);
    });

    test('a command arriving while a working sandbox restarts runs in it, without a prompt', async () => {
        let prompts = 0;
        const declined = async () => {
            prompts++;
            return { cancelled: true };
        };
        SandboxManager.initialize = async () => {};
        await initializeSandboxWithConfig(getDefaultConfig());

        // As when a protected path is replaced: the runtime takes a moment to come back
        SandboxManager.initialize = () => Bun.sleep(50);
        const restart = initializeSandboxWithConfig(getDefaultConfig());
        await Bun.sleep(10);

        await setUpSandboxOnFirstNeed({ platform: 'win32', setUp: declined });
        expect(prompts).toBe(0);
        expect(isSandboxActive()).toBe(true);
        await restart;
    });

    test('the server starts without waiting on the sandbox, and a command waits for it', async () => {
        const savedSettings = {
            id: 1, enabled: true, allowLocalBinding: true,
            allowedWritePaths: [], deniedWritePaths: [], deniedReadPaths: [], allowedDomains: [],
        };
        globalThis.__pipaliUnitDb = { select: () => ({ limit: async () => [savedSettings] }) };
        // As on Windows with a large profile, where the start takes minutes
        const start = Promise.withResolvers<void>();
        SandboxManager.initialize = () => start.promise;

        await initializeSandbox();
        expect(isSandboxActive()).toBe(false);

        let ready = false;
        const command = setUpSandboxOnFirstNeed({ platform: 'darwin' }).then(() => { ready = true; });
        await Bun.sleep(10);
        expect(ready).toBe(false);

        start.resolve();
        await command;
        expect(isSandboxActive()).toBe(true);
    });

    test('declining the setup leaves a sandbox that was running, running', async () => {
        SandboxManager.initialize = async () => {};
        await initializeSandboxWithConfig(getDefaultConfig());

        const declined = async () => ({ cancelled: true }) as WindowsInstallResult;
        expect(await setUpWindowsSandbox(undefined, declined)).toEqual({ cancelled: true });
        expect(isSandboxActive()).toBe(true);
    });
});
