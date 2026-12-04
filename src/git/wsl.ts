/* WSL bridge: lets a worker running on a Windows host operate on repositories that live inside WSL.
 *
 * Orca reports WSL workspaces with POSIX paths (e.g. /home/user/repo). On a Windows host those paths
 * must be accessed through the \\wsl.localhost\<distro> share for filesystem calls, and git must run
 * inside the distro (wsl.exe --exec) because the host may not have git and cannot use a POSIX cwd.
 * On non-Windows hosts every helper is a no-op, so existing behaviour is preserved.
 */
import * as cp from 'child_process';

export interface GitInvocation {
	readonly command: string;
	readonly args: readonly string[];
	readonly cwd: string | undefined;
}

const WSL_EXECUTABLE = 'wsl.exe';
const DISTRO_NAME_REGEX = /^[A-Za-z0-9._-]+$/;
const DETECT_TIMEOUT_MS = 10000;

/**
 * Whether the path is a WSL (POSIX absolute) path seen from a Windows host.
 */
export function isWslPath(p: string, platform: NodeJS.Platform = process.platform): boolean {
	return platform === 'win32' && p.startsWith('/') && !p.startsWith('//');
}

/**
 * Convert a WSL path into a path the host filesystem APIs can open. Other paths are returned unchanged.
 */
export function toHostPath(p: string, distro: string | null, platform: NodeJS.Platform = process.platform): string {
	if (distro === null || !isWslPath(p, platform)) return p;
	return '\\\\wsl.localhost\\' + distro + p.replace(/\//g, '\\');
}

/**
 * Build the process invocation that runs git for the given repository.
 * WSL repositories run git inside the distro via `wsl.exe --exec` (no shell, so arguments are not interpreted).
 */
export function buildGitInvocation(gitPath: string, args: readonly string[], repo: string, distro: string | null, platform: NodeJS.Platform = process.platform): GitInvocation {
	if (distro !== null && isWslPath(repo, platform)) {
		return { command: WSL_EXECUTABLE, args: ['-d', distro, '--cd', repo, '--exec', gitPath, ...args], cwd: undefined };
	}
	return { command: gitPath, args: [...args], cwd: repo };
}

/**
 * Parse the output of `printenv WSL_DISTRO_NAME`. Rejects anything that is not a plain distro name,
 * since the value is embedded into UNC paths and wsl.exe arguments.
 */
export function parseDistroName(stdout: string): string | null {
	const name = stdout.trim();
	return DISTRO_NAME_REGEX.test(name) ? name : null;
}

/**
 * Detect the default WSL distro. Resolves to NULL when not on Windows or when WSL is unavailable.
 */
export function detectWslDistro(platform: NodeJS.Platform = process.platform): Promise<string | null> {
	if (platform !== 'win32') return Promise.resolve(null);
	return new Promise((resolve) => {
		cp.execFile(WSL_EXECUTABLE, ['--exec', 'printenv', 'WSL_DISTRO_NAME'], { timeout: DETECT_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
			resolve(err === null ? parseDistroName(stdout.toString()) : null);
		});
	});
}
