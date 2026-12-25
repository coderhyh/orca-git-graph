const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

// 使用项目现有 TypeScript 依赖运行 worker 入口,无需 Orca UI 或额外测试框架。
require.extensions['.ts'] = (module, filename) => {
	const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	});
	module._compile(outputText, filename);
};
const { getBootstrap, handleMessage, openGitGraphView } = require('../worker/handlers.ts');
const { CommitOrdering } = require('../src/types.ts');

function normalize(file) {
	return file.split(path.sep).join('/');
}
function fixture(t) {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-graph-test-'));
	t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	return normalize(base);
}
function initRepo(dir, subject) {
	fs.mkdirSync(dir, { recursive: true });
	execFileSync('git', ['init', '-q', dir]);
	fs.writeFileSync(path.join(dir, 'file.txt'), subject);
	execFileSync('git', ['-C', dir, 'add', 'file.txt']);
	execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', subject]);
	return normalize(dir);
}
function mockOrca(workspaces, projects, focus, lastRepo = null) {
	const opened = [];
	const state = new Map([['gg:lastActiveRepo', lastRepo]]);
	const orca = {
		host: { async call(method, params) {
			switch (method) {
				case 'workspace.list': return { workspaces };
				case 'project.list':
					if (projects === null) throw new Error('unknown_method');
					return { projects };
				case 'workspace.readContext': return { workspaceId: focus };
				case 'editor.open': opened.push(params); return { opened: true };
				default: throw new Error(method);
			}
		} },
		storage: {
			async get(key) { return { value: state.get(key) ?? null }; },
			async set(key, value) { state.set(key, value); }
		},
		log() {}
	};
	return { orca, opened };
}
const row = (id, repoPath, kind = 'worktree', hostId = 'local') => ({ id, path: repoPath, kind, hostId });
const project = (id, repoPath, hostId = 'local') => ({ id, path: repoPath, kind: 'git', hostId });
const relative = (...parts) => path.join(...parts);

test('folder workspace: lists both linked repositories, opens graph and files with workspace-relative paths, loads distinct histories', async (t) => {
	const base = fixture(t);
	const root = normalize(path.join(base, 'group'));
	const a = initRepo(path.join(root, 'a'), 'repo A');
	const b = initRepo(path.join(root, 'nested', 'b'), 'repo B');
	const outside = initRepo(path.join(base, 'group-other'), 'outside');
	const unregistered = initRepo(path.join(root, 'unregistered'), 'unregistered');
	const remote = initRepo(path.join(root, 'remote'), 'remote');
	const { orca, opened } = mockOrca([row('folder', root, 'folder', null)],
		[project('a', a), project('b', b), project('outside', outside), project('remote', remote, 'ssh:remote')], 'folder', b);
	const boot = await getBootstrap(orca, { workspaceId: 'folder' });
	assert.deepEqual(Object.keys(boot.initialState.repos).sort(), [a, b].sort());
	assert.equal(boot.initialState.lastActiveRepo, b);
	assert.equal(boot.initialState.repos[unregistered], undefined);
	// 下拉分组:工作区内的仓库置顶,工作区外的仓库(即使已注册)不进入分组
	assert.deepEqual(boot.workspaceRepos, [a, b].sort());
	assert.equal(boot.workspacePath, root);
	const byViewFile = await getBootstrap(orca, { workspaceId: null, repo: a });
	assert.deepEqual(byViewFile.workspaceRepos, [a, b].sort());
	assert.equal(byViewFile.workspacePath, root);
	await openGitGraphView(orca);
	assert.deepEqual(opened[0], { workspaceId: 'folder', path: relative('nested', 'b', '.git', 'graph-view', 'b.gitgraph') });
	assert.equal(JSON.parse(fs.readFileSync(path.join(root, opened[0].path))).repo, b);
	for (const [repo, subject] of [[a, 'repo A'], [b, 'repo B']]) {
		const result = await handleMessage(orca, { command: 'loadCommits', repo, refreshId: 1,
			branches: null, maxCommits: 10, showTags: true, showRemoteBranches: true,
			includeCommitsMentionedByReflogs: false, onlyFollowFirstParent: false, commitOrdering: CommitOrdering.Date,
			remotes: [], hideRemotes: [], stashes: [] });
		assert.equal(result.error, null);
		assert.ok(result.commits.some(commit => commit.message === subject), JSON.stringify(result.commits));
	}
	assert.equal((await handleMessage(orca, { command: 'openFile', repo: a, filePath: 'file.txt', hash: '' })).error, null);
	assert.deepEqual(opened[1], { workspaceId: 'folder', path: relative('a', 'file.txt') });
	const invalid = await handleMessage(orca, { command: 'openFile', repo: a, filePath: '../nested/b/file.txt', hash: '' });
	assert.notEqual(invalid.error, null);
	assert.equal(opened.length, 2);
});

test('single repo on older host preserves the original editor paths', async (t) => {
	const root = initRepo(path.join(fixture(t), 'single'), 'single');
	const { orca, opened } = mockOrca([row('single', root)], null, 'single');
	const boot = await getBootstrap(orca, { workspaceId: 'single' });
	assert.deepEqual(Object.keys(boot.initialState.repos), [root]);
	assert.equal(boot.initialState.lastActiveRepo, root);
	// 单仓库不产生下拉分组
	assert.equal(boot.workspaceRepos, undefined);
	assert.equal(boot.workspacePath, undefined);
	await openGitGraphView(orca);
	await handleMessage(orca, { command: 'openFile', repo: root, filePath: 'file.txt', hash: '' });
	assert.deepEqual(opened, [
		{ workspaceId: 'single', path: relative('.git', 'graph-view', 'single.gitgraph') },
		{ workspaceId: 'single', path: 'file.txt' }
	]);
});

test('group with repo workspaces uses the existing list if project.list is unavailable and does not duplicate repos', async (t) => {
	const root = normalize(path.join(fixture(t), 'group'));
	const a = initRepo(path.join(root, 'a'), 'repo A');
	const b = initRepo(path.join(root, 'b'), 'repo B');
	const { orca, opened } = mockOrca([row('folder', root, 'folder'), row('a', a), row('b', b)], null, 'folder');
	const boot = await getBootstrap(orca, { workspaceId: 'folder' });
	assert.deepEqual(Object.keys(boot.initialState.repos).sort(), [a, b].sort());
	assert.equal(boot.initialState.lastActiveRepo, a);
	await openGitGraphView(orca);
	await handleMessage(orca, { command: 'openFile', repo: b, filePath: 'file.txt', hash: '' });
	assert.deepEqual(opened, [
		{ workspaceId: 'folder', path: relative('a', '.git', 'graph-view', 'a.gitgraph') },
		{ workspaceId: 'folder', path: relative('b', 'file.txt') }
	]);
	const exact = await getBootstrap(orca, { workspaceId: 'b' });
	assert.equal(exact.initialState.lastActiveRepo, b);
});

test('nested project is deduplicated with its worktree row and refresh picks up newly linked repos', async (t) => {
	const root = initRepo(path.join(fixture(t), 'group'), 'root');
	const a = initRepo(path.join(root, 'a'), 'repo A');
	const b = initRepo(path.join(root, 'b'), 'repo B');
	const projects = [project('a', a)];
	const { orca, opened } = mockOrca([row('root', root, 'folder'), row('a', a)], projects, 'root');
	const boot = await getBootstrap(orca, { workspaceId: 'root' });
	assert.deepEqual(Object.keys(boot.initialState.repos).sort(), [root, a].sort());
	assert.equal(boot.initialState.lastActiveRepo, root);
	projects.push(project('b', b));
	const refreshed = await handleMessage(orca, { command: 'loadRepos', check: true, repo: a });
	assert.deepEqual(Object.keys(refreshed.repos).sort(), [root, a, b].sort());
	// 刷新响应同样携带下拉分组信息(以 frame 传入的当前仓库为分组依据)
	assert.deepEqual(refreshed.workspaceRepos, [root, a, b].sort());
	assert.equal(refreshed.workspacePath, root);
	await handleMessage(orca, { command: 'openFile', repo: a, filePath: 'file.txt', hash: '' });
	assert.deepEqual(opened[0], { workspaceId: 'root', path: relative('a', 'file.txt') });
});

test('worktree .git file remains supported', async (t) => {
	const base = fixture(t);
	const root = initRepo(path.join(base, 'repo'), 'main');
	const worktree = normalize(path.join(base, 'worktree'));
	execFileSync('git', ['-C', root, 'worktree', 'add', '-qb', 'feature', worktree]);
	const { orca, opened } = mockOrca([row('worktree', worktree)], null, 'worktree');
	await openGitGraphView(orca);
	assert.equal(opened[0].workspaceId, 'worktree');
	assert.match(opened[0].path, /\.gitgraph-view[\\/]worktree\.[a-f0-9]{8}\.gitgraph$/);
	assert.equal(JSON.parse(fs.readFileSync(path.join(worktree, opened[0].path))).repo, worktree);
});
