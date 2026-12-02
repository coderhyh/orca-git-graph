/* 原 web/global.d.ts 中的 const enum 在 ESM/转译环境下无法跨文件内联,改为运行时普通 enum。 */

export enum TargetType {
	Commit = 'commit',
	CommitDetailsView = 'cdv',
	Ref = 'ref',
	Repo = 'repo'
}
