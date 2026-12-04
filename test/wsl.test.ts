import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { buildGitInvocation, isWslPath, parseDistroName, toHostPath } from '../src/git/wsl.ts';

describe('isWslPath', () => {
	it('Given a Windows host and a POSIX absolute path, Then it is a WSL path', () => {
		assert.equal(isWslPath('/home/user/repo', 'win32'), true);
	});

	it('Given a Windows host and a drive letter path, Then it is not a WSL path', () => {
		assert.equal(isWslPath('C:/Users/user/repo', 'win32'), false);
	});

	it('Given a Windows host and a UNC-like path, Then it is not a WSL path', () => {
		assert.equal(isWslPath('//server/share/repo', 'win32'), false);
	});

	it('Given a Linux host and a POSIX path, Then it is not a WSL path', () => {
		assert.equal(isWslPath('/home/user/repo', 'linux'), false);
	});
});

describe('toHostPath', () => {
	it('Given a WSL path on a Windows host, When converted, Then it becomes a wsl.localhost UNC path', () => {
		assert.equal(toHostPath('/home/user/repo/.git', 'Ubuntu', 'win32'), '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo\\.git');
	});

	it('Given no WSL distro, When converted, Then the path is unchanged', () => {
		assert.equal(toHostPath('/home/user/repo', null, 'win32'), '/home/user/repo');
	});

	it('Given a Linux host, When converted, Then the path is unchanged', () => {
		assert.equal(toHostPath('/home/user/repo', 'Ubuntu', 'linux'), '/home/user/repo');
	});
});

describe('buildGitInvocation', () => {
	it('Given a WSL repo on a Windows host, Then git runs inside the distro without a host cwd', () => {
		const invocation = buildGitInvocation('git', ['log', '--format=%H'], '/home/user/repo', 'Ubuntu', 'win32');
		assert.deepEqual(invocation, {
			command: 'wsl.exe',
			args: ['-d', 'Ubuntu', '--cd', '/home/user/repo', '--exec', 'git', 'log', '--format=%H'],
			cwd: undefined
		});
	});

	it('Given a native repo path, Then git runs directly with the repo as cwd', () => {
		const invocation = buildGitInvocation('git', ['status'], 'C:/repo', 'Ubuntu', 'win32');
		assert.deepEqual(invocation, { command: 'git', args: ['status'], cwd: 'C:/repo' });
	});

	it('Given a Linux host, Then git runs directly with the repo as cwd', () => {
		const invocation = buildGitInvocation('/usr/bin/git', ['status'], '/home/user/repo', null, 'linux');
		assert.deepEqual(invocation, { command: '/usr/bin/git', args: ['status'], cwd: '/home/user/repo' });
	});
});

describe('parseDistroName', () => {
	it('Given printenv output with a trailing newline, Then the distro name is returned', () => {
		assert.equal(parseDistroName('Ubuntu-22.04\n'), 'Ubuntu-22.04');
	});

	it('Given empty output, Then no distro is returned', () => {
		assert.equal(parseDistroName('  \n'), null);
	});

	it('Given output with path or shell characters, Then it is rejected', () => {
		assert.equal(parseDistroName('Ubuntu\\..\\x'), null);
		assert.equal(parseDistroName('a b'), null);
	});
});
