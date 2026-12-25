import * as GG from '../src/types';

declare global {

	/* frame 启动时由 main.ts 挂载到 window 的初始数据(类型仅供编译,运行时来自 worker 的 getBootstrap 响应) */

	const initialState: GG.GitGraphViewInitialState;
	const globalState: GG.GitGraphViewGlobalState;
	const workspaceState: GG.GitGraphViewWorkspaceState;
	/** 视图所属工作区内的仓库(已排序);非多仓库场景由 main.ts 初始化为 null。 */
	const workspaceRepos: ReadonlyArray<string> | null;
	/** 所属工作区的根路径,用于下拉分组标题;与 workspaceRepos 同时为 null/有效。 */
	const workspacePath: string | null;

	type Config = GG.GitGraphViewConfig;

	type AvatarImageCollection = { [email: string]: string };

	interface ExpandedCommit {
		index: number;
		commitHash: string;
		commitElem: HTMLElement | null;
		compareWithHash: string | null;
		compareWithElem: HTMLElement | null;
		commitDetails: GG.GitCommitDetails | null;
		fileChanges: ReadonlyArray<GG.GitFileChange> | null;
		fileTree: FileTreeFolder | null;
		avatar: string | null;
		codeReview: GG.CodeReview | null;
		lastViewedFile: string | null;
		loading: boolean;
		scrollTop: {
			summary: number,
			fileView: number
		};
		contextMenuOpen: {
			summary: boolean,
			fileView: number
		};
	}

	interface WebViewState {
		readonly currentRepo: string;
		readonly currentRepoLoading: boolean;
		readonly gitRepos: GG.GitRepoSet;
		readonly gitBranches: ReadonlyArray<string>;
		readonly gitBranchHead: string | null;
		readonly gitConfig: GG.GitRepoConfig | null;
		readonly gitRemotes: ReadonlyArray<string>;
		readonly gitStashes: ReadonlyArray<GG.GitStash>;
		readonly gitTags: ReadonlyArray<string>;
		readonly commits: GG.GitCommit[];
		readonly commitHead: string | null;
		readonly avatars: AvatarImageCollection;
		readonly currentBranches: string[] | null;
		readonly moreCommitsAvailable: boolean;
		readonly maxCommits: number;
		readonly onlyFollowFirstParent: boolean;
		readonly expandedCommit: ExpandedCommit | null;
		readonly scrollTop: number;
		readonly findWidget: import('./findWidget').FindWidgetState;
		readonly settingsWidget: import('./settingsWidget').SettingsWidgetState;
	}


	/* Commit Details / Comparison View File Tree Types */

	interface FileTreeFile {
		readonly type: 'file';
		readonly name: string;
		readonly index: number;
		reviewed: boolean;
	}

	interface FileTreeRepo {
		readonly type: 'repo';
		readonly name: string;
		readonly path: string;
	}

	interface FileTreeFolder {
		readonly type: 'folder';
		readonly name: string;
		readonly folderPath: string;
		readonly contents: FileTreeFolderContents;
		open: boolean;
		reviewed: boolean;
	}

	type FileTreeLeaf = FileTreeFile | FileTreeRepo;
	type FileTreeNode = FileTreeFolder | FileTreeLeaf;
	type FileTreeFolderContents = { [name: string]: FileTreeNode };

	interface CommitOrRefTarget {
		type: import('./globalEnums').TargetType.Commit | import('./globalEnums').TargetType.Ref | import('./globalEnums').TargetType.CommitDetailsView;
		elem: HTMLElement;
	}

	interface RepoTarget {
		type: import('./globalEnums').TargetType.Repo;
	}

	interface CommitTarget extends CommitOrRefTarget {
		hash: string;
	}

	interface RefTarget extends CommitTarget {
		ref: string;
	}
}

export as namespace GG;
export = GG;
