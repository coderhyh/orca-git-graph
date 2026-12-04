/* Orca 插件桥接层:替代原 VS Code WebView 的 acquireVsCodeApi 通信通道。
 *
 * - sendMessage:命令经 plugin.request 发给 worker,响应喂给 setResponseMessageHandler 注册的分发器
 * - getViewState/setViewState:视图状态存插件 storage(storage:own,键 viewState)
 * - openExternal / copyToClipboard:frame 本地能力,替代原 vscode 环境命令
 */
import type { JsonValue } from 'orca';
import type * as GG from '../src/types';

type ResponseMessageHandler = (msg: GG.ResponseMessage) => void;

let responseHandler: ResponseMessageHandler | null = null;

export function setResponseMessageHandler(handler: ResponseMessageHandler): void {
	responseHandler = handler;
}

function dispatch(response: GG.ResponseMessage): void {
	if (responseHandler !== null) {
		responseHandler(response);
	}
}

/**
 * 发送请求消息并等待 worker 的同名响应消息。
 * worker 内部抛错时构造一个仅含错误的响应消息,保证每个请求都有响应。
 */
export async function request(msg: GG.RequestMessage): Promise<GG.ResponseMessage> {
	try {
		// Orca validates the payload as JSON; a JSON round-trip drops `undefined` fields that it would reject.
		const payload = JSON.parse(JSON.stringify(msg)) as JsonValue;
		const output = await orca.plugin.request(msg.command as string, payload, { timeoutMs: 120000 });
		return output as unknown as GG.ResponseMessage;
	} catch (err) {
		const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : 'unknown';
		const message = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message: unknown }).message) : String(err);
		console.error(`[Git Graph] worker 请求失败: command=${msg.command} code=${code} message=${message}`);
		return {
			command: msg.command,
			error: `Git Graph worker 请求失败 (${code}): ${message}`,
		} as unknown as GG.ResponseMessage;
	}
}

/**
 * 发送命令,响应异步送回分发器(与原 sendMessage 的 fire-and-forget 语义一致)。
 */
export function sendMessage(msg: GG.RequestMessage): void {
	void request(msg).then(dispatch);
}

/* ---------- 视图状态(原 VSCODE_API.getState/setState) ---------- */

export async function getViewState(): Promise<unknown> {
	try {
		const stored = (await orca.storage.get('viewState')) as { value?: unknown } | null;
		return (stored !== null && stored !== undefined ? stored.value : null) ?? null;
	} catch (err) {
		console.error('[Git Graph] getViewState 失败:', err instanceof Error ? err.message : err);
		return null;
	}
}

export function setViewState(state: unknown): void {
	void orca.storage.set('viewState', state as JsonValue).catch((err: unknown) => {
		let size = -1;
		try {
			size = JSON.stringify(state).length;
		} catch {
			size = -2; /* 含不可序列化内容 */
		}
		console.error(`[Git Graph] setViewState 失败: ${err instanceof Error ? err.message : err} 序列化大小=${size}`);
	});
}

/* ---------- frame 本地能力 ---------- */

/** 当前聚焦 workspace 的上下文(打开 Git Graph 的来源项目),用于默认选中对应仓库。 */
export async function readWorkspaceContext(): Promise<{ workspaceId?: string; branch: string; displayName: string } | null> {
	try {
		const ctx = (await orca.host.call('workspace.readContext')) as unknown as { workspaceId?: string; branch: string; displayName: string } | null;
		return ctx ?? null;
	} catch {
		return null;
	}
}

export function openExternal(url: string): void {
	void orca.shell?.openExternal(url);
}

export async function copyToClipboard(text: string): Promise<boolean> {
	/* execCommand('copy') 虽已废弃,但在未授予 clipboard-write 权限的 webview 中常是唯一可用途径,
	 * 且必须在用户手势内同步调用,故放在异步剪贴板 API 之前尝试。 */
	try {
		const ta = document.createElement('textarea');
		ta.value = text;
		ta.setAttribute('readonly', '');
		ta.style.position = 'fixed';
		ta.style.opacity = '0';
		document.body.appendChild(ta);
		ta.select();
		ta.setSelectionRange(0, text.length);
		const ok = document.execCommand('copy');
		ta.remove();
		if (ok) return true;
	} catch { /* 降级到异步剪贴板 API */ }
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

/** 订阅 Orca workspace 事件(焦点变化/工作区增删),用于刷新仓库列表。 */
export function onWorkspaceChanged(handler: () => void): void {
	orca.on('workspace.changed', () => handler());
	orca.on('workspace.created', () => handler());
	orca.on('workspace.removed', () => handler());
}

/** 订阅 worker 的仓库变化通知(worker 定期检查 HEAD/stash,变化时 post repo.refresh)。 */
export function onRepoRefresh(handler: (repo: string) => void): void {
	orca.plugin.on('repo.refresh', (payload) => handler(payload.repo));
}
