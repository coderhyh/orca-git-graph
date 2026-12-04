import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { pathFromWorkspaceId } from '../src/workspaceId.ts';

describe('pathFromWorkspaceId', () => {
	it('Given a worktree id with a POSIX path, Then the path is returned', () => {
		assert.equal(pathFromWorkspaceId('682e8aaf-6324::/home/tom/orca/workspaces/api-server/ur-615'), '/home/tom/orca/workspaces/api-server/ur-615');
	});

	it('Given a worktree id with a Windows drive path, Then the path is returned', () => {
		assert.equal(pathFromWorkspaceId('abc::C:\\repos\\app'), 'C:\\repos\\app');
	});

	it('Given a path that itself contains the separator, Then everything after the first separator is kept', () => {
		assert.equal(pathFromWorkspaceId('abc::/home/tom/a::b'), '/home/tom/a::b');
	});

	it('Given an id without a separator, Then no path is returned', () => {
		assert.equal(pathFromWorkspaceId('682e8aaf-6324'), null);
	});

	it('Given an id whose suffix is not an absolute path, Then no path is returned', () => {
		assert.equal(pathFromWorkspaceId('abc::relative/dir'), null);
		assert.equal(pathFromWorkspaceId('abc::'), null);
	});
});
